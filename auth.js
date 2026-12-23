const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const otpSender = require("./otpSender");
const db = require("./db");

const DATA_DIR = path.join(__dirname, "data");
const AUTH_FILE = path.join(DATA_DIR, "auth.json");
let authCache = null;

const OTP_EXPIRY_MS = 5 * 60 * 1000; // 5 minutes
const OTP_COOLDOWN_MS = 30 * 1000; // 30 seconds
const OTP_MAX_ATTEMPTS = 5;
const SESSION_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const ACTIVE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

function ensureAuthStore() {
    if (authCache) {
        return authCache;
    }
    if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    if (!fs.existsSync(AUTH_FILE)) {
        const empty = { users: [], otps: [], sessions: [] };
        fs.writeFileSync(AUTH_FILE, JSON.stringify(empty, null, 2), "utf8");
        authCache = empty;
        return empty;
    }
    try {
        const parsed = JSON.parse(fs.readFileSync(AUTH_FILE, "utf8"));
        const users = Array.isArray(parsed.users) ? parsed.users : [];
        users.forEach(u => {
            if (u.role !== "admin" && u.role !== "user") {
                u.role = "user";
            }
        });
        authCache = {
            users,
            otps: Array.isArray(parsed.otps) ? parsed.otps : [],
            sessions: Array.isArray(parsed.sessions) ? parsed.sessions : []
        };
        return authCache;
    } catch (err) {
        console.error("Failed to read auth.json, recreating:", err);
        const empty = { users: [], otps: [], sessions: [] };
        fs.writeFileSync(AUTH_FILE, JSON.stringify(empty, null, 2), "utf8");
        authCache = empty;
        return empty;
    }
}

async function hydrateAuthFromMongo() {
    if (!db.isMongoConnected()) return;
    const remote = await db.loadAuthFromMongo();
    if (remote && remote.users.length > 0) {
        authCache = remote;
        console.log(`[WishLink DB] Loaded ${remote.users.length} user(s) from MongoDB.`);
    } else {
        // Migrate existing local auth.json users into MongoDB on first connect
        const local = ensureAuthStore();
        authCache = local;
        if (local.users.length > 0) {
            await db.writeAuthToMongo(local);
            console.log(`[WishLink DB] Migrated ${local.users.length} user(s) into MongoDB.`);
        }
    }
}

function saveAuthStore(store) {
    if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const now = Date.now();
    store.otps = store.otps.filter(o => new Date(o.expiresAt).getTime() > now);
    store.sessions = store.sessions.filter(s => new Date(s.expiresAt).getTime() > now);
    authCache = store;

    const temp = AUTH_FILE + ".tmp";
    fs.writeFileSync(temp, JSON.stringify(store, null, 2), "utf8");
    fs.renameSync(temp, AUTH_FILE);
    db.queueAuthSync(store);
}

function normalizeEmail(email) {
    return String(email || "").trim().toLowerCase();
}

function isValidEmail(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function normalizePhone(raw) {
    const cleaned = String(raw || "").trim().replace(/[\s\-()]/g, "");
    if (!cleaned) return "";
    if (/^\d{10}$/.test(cleaned)) return "+91" + cleaned;
    if (/^91\d{10}$/.test(cleaned)) return "+" + cleaned;
    if (/^\+[1-9]\d{7,14}$/.test(cleaned)) return cleaned;
    return "";
}

function parseIdentifier(rawValue, preferredChannel = null) {
    const str = String(rawValue || "").trim();
    if (!str) return null;

    if (preferredChannel === "email") {
        const email = normalizeEmail(str);
        return isValidEmail(email) ? { channel: "email", value: email } : null;
    }
    if (preferredChannel === "sms") {
        const phone = normalizePhone(str);
        return phone ? { channel: "sms", value: phone } : null;
    }

    if (str.includes("@")) {
        const email = normalizeEmail(str);
        return isValidEmail(email) ? { channel: "email", value: email } : null;
    }
    const phone = normalizePhone(str);
    if (phone) return { channel: "sms", value: phone };
    return null;
}

function findUserByIdentifier(store, value) {
    return store.users.find(
        u => (u.email && u.email === value) || (u.phone && u.phone === value)
    );
}

function makeInitials(name) {
    const parts = String(name || "")
        .trim()
        .split(/\s+/)
        .filter(Boolean);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return (parts[0] || "U").slice(0, 2).toUpperCase();
}

function hashPassword(password) {
    const salt = crypto.randomBytes(16).toString("hex");
    const derived = crypto.scryptSync(String(password), salt, 64).toString("hex");
    return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
    if (!storedHash || !storedHash.includes(":")) return false;
    const [salt, keyHex] = storedHash.split(":");
    const keyBuf = Buffer.from(keyHex, "hex");
    const derivedBuf = crypto.scryptSync(String(password), salt, keyBuf.length);
    if (keyBuf.length !== derivedBuf.length) return false;
    return crypto.timingSafeEqual(keyBuf, derivedBuf);
}

function sha256(value) {
    return crypto.createHash("sha256").update(String(value)).digest("hex");
}

function publicUser(user) {
    return {
        id: user.id,
        name: user.name,
        email: user.email || "",
        phone: user.phone || "",
        initials: user.initials || makeInitials(user.name),
        role: user.role === "admin" ? "admin" : "user",
        verified: Boolean(user.verified),
        verifiedVia: user.verifiedVia || (user.email ? "email" : "sms"),
        lastActiveAt: user.lastActiveAt || user.updatedAt || user.createdAt,
        createdAt: user.createdAt
    };
}

// Securely initialize an admin account from environment variables (never hardcoded!)
function ensureAdminFromEnv() {
    const rawId = process.env.ADMIN_EMAIL || process.env.ADMIN_PHONE || "";
    const rawPass = process.env.ADMIN_PASSWORD || "";
    if (!rawId || !rawPass) return { created: false, reason: "env_not_set" };
    if (rawPass.length < 8) {
        console.warn("[WishLink Admin] ADMIN_PASSWORD must be at least 8 characters. Skipping env admin bootstrap.");
        return { created: false, reason: "weak_password" };
    }

    const parsed = parseIdentifier(rawId);
    if (!parsed) {
        console.warn("[WishLink Admin] ADMIN_EMAIL / ADMIN_PHONE is invalid. Skipping env admin bootstrap.");
        return { created: false, reason: "invalid_identifier" };
    }

    const store = ensureAuthStore();
    const existing = findUserByIdentifier(store, parsed.value);
    const now = new Date().toISOString();
    const adminName = String(process.env.ADMIN_NAME || "WishLink Admin").trim().slice(0, 60);

    if (existing) {
        let changed = false;
        if (existing.role !== "admin") {
            existing.role = "admin";
            changed = true;
        }
        if (!existing.verified) {
            existing.verified = true;
            changed = true;
        }
        if (process.env.ADMIN_RESET_PASSWORD === "true") {
            existing.passwordHash = hashPassword(rawPass);
            changed = true;
        }
        if (changed) {
            existing.updatedAt = now;
            saveAuthStore(store);
            console.log(`[WishLink Admin] Promoted existing account (${parsed.value}) to admin.`);
        }
        return { created: false, promoted: changed, identifier: parsed.value };
    }

    const adminUser = {
        id: "u_admin_" + crypto.randomUUID().slice(0, 6),
        name: adminName,
        email: parsed.channel === "email" ? parsed.value : "",
        phone: parsed.channel === "sms" ? parsed.value : "",
        initials: makeInitials(adminName),
        role: "admin",
        passwordHash: hashPassword(rawPass),
        verified: true,
        verifiedVia: parsed.channel,
        createdAt: now,
        updatedAt: now,
        lastActiveAt: now
    };
    store.users.push(adminUser);
    saveAuthStore(store);
    console.log(`[WishLink Admin] Initialized admin account from env: ${parsed.value}`);
    return { created: true, identifier: parsed.value };
}

function createAdminAccount({ name, identifier, password }) {
    const cleanName = String(name || "WishLink Admin").trim().slice(0, 60);
    const parsed = parseIdentifier(identifier);
    const cleanPassword = String(password || "");

    if (!parsed) throw new Error("Enter a valid email address or mobile number.");
    if (cleanPassword.length < 8) throw new Error("Admin password must be at least 8 characters long.");

    const store = ensureAuthStore();
    const existing = findUserByIdentifier(store, parsed.value);
    const now = new Date().toISOString();

    if (existing) {
        existing.role = "admin";
        existing.verified = true;
        existing.passwordHash = hashPassword(cleanPassword);
        if (cleanName) {
            existing.name = cleanName;
            existing.initials = makeInitials(cleanName);
        }
        existing.updatedAt = now;
        saveAuthStore(store);
        return { action: "updated", user: publicUser(existing) };
    }

    const user = {
        id: "u_admin_" + crypto.randomUUID().slice(0, 6),
        name: cleanName,
        email: parsed.channel === "email" ? parsed.value : "",
        phone: parsed.channel === "sms" ? parsed.value : "",
        initials: makeInitials(cleanName),
        role: "admin",
        passwordHash: hashPassword(cleanPassword),
        verified: true,
        verifiedVia: parsed.channel,
        createdAt: now,
        updatedAt: now,
        lastActiveAt: now
    };
    store.users.push(user);
    saveAuthStore(store);
    return { action: "created", user: publicUser(user) };
}

function createOtpEntry(store, target, channel, purpose) {
    const now = Date.now();
    const existing = store.otps.find(
        o => o.target === target && o.purpose === purpose && new Date(o.expiresAt).getTime() > now
    );

    if (existing && now - new Date(existing.lastSentAt).getTime() < OTP_COOLDOWN_MS) {
        const waitSec = Math.ceil(
            (OTP_COOLDOWN_MS - (now - new Date(existing.lastSentAt).getTime())) / 1000
        );
        const err = new Error(`Please wait ${waitSec}s before requesting another OTP.`);
        err.status = 429;
        err.retryAfterSeconds = waitSec;
        throw err;
    }

    const code = String(crypto.randomInt(100000, 1000000));
    store.otps = store.otps.filter(o => !(o.target === target && o.purpose === purpose));
    store.otps.push({
        id: "otp_" + crypto.randomUUID().slice(0, 8),
        target,
        channel,
        purpose,
        codeHash: sha256(code),
        attempts: 0,
        lastSentAt: new Date(now).toISOString(),
        expiresAt: new Date(now + OTP_EXPIRY_MS).toISOString()
    });

    return {
        code,
        expiresInSeconds: Math.floor(OTP_EXPIRY_MS / 1000),
        cooldownSeconds: Math.floor(OTP_COOLDOWN_MS / 1000)
    };
}

function checkOtp(store, target, purpose, rawCode) {
    const code = String(rawCode || "").replace(/\s+/g, "");
    if (!/^\d{6}$/.test(code)) {
        const err = new Error("Enter the 6-digit numeric OTP code.");
        err.status = 400;
        throw err;
    }

    const now = Date.now();
    const record = store.otps.find(o => o.target === target && o.purpose === purpose);
    if (!record || new Date(record.expiresAt).getTime() <= now) {
        const err = new Error("OTP has expired or was not found. Please request a new one.");
        err.status = 400;
        throw err;
    }

    if (record.attempts >= OTP_MAX_ATTEMPTS) {
        store.otps = store.otps.filter(o => o.id !== record.id);
        saveAuthStore(store);
        const err = new Error("Too many invalid attempts. Please request a new OTP.");
        err.status = 429;
        throw err;
    }

    const candidateHash = Buffer.from(sha256(code), "hex");
    const expectedHash = Buffer.from(record.codeHash, "hex");
    if (!crypto.timingSafeEqual(candidateHash, expectedHash)) {
        record.attempts += 1;
        saveAuthStore(store);
        const left = OTP_MAX_ATTEMPTS - record.attempts;
        const err = new Error(`Invalid OTP code. ${left} attempt${left === 1 ? "" : "s"} remaining.`);
        err.status = 400;
        throw err;
    }

    store.otps = store.otps.filter(o => o.id !== record.id);
}

function createSession(store, userId) {
    const token = crypto.randomBytes(32).toString("hex");
    const now = Date.now();
    store.sessions.push({
        id: "ses_" + crypto.randomUUID().slice(0, 8),
        userId,
        tokenHash: sha256(token),
        createdAt: new Date(now).toISOString(),
        expiresAt: new Date(now + SESSION_EXPIRY_MS).toISOString()
    });
    return token;
}

function extractToken(req) {
    const header = req.headers.authorization || "";
    if (header.startsWith("Bearer ")) {
        return header.slice(7).trim();
    }
    return "";
}

function getAuthenticatedUser(req) {
    const token = extractToken(req);
    if (!token) return null;

    const store = ensureAuthStore();
    const hash = sha256(token);
    const now = Date.now();
    const session = store.sessions.find(
        s => s.tokenHash === hash && new Date(s.expiresAt).getTime() > now
    );
    if (!session) return null;

    const user = store.users.find(u => u.id === session.userId);
    if (!user || !user.verified) return null;

    return { user: publicUser(user), sessionId: session.id, tokenHash: hash };
}

function requireAuth(req, res, next) {
    const auth = getAuthenticatedUser(req);
    if (!auth) {
        return res.status(401).json({ message: "Please sign in to access your wishlist." });
    }
    req.user = auth.user;
    req.sessionTokenHash = auth.tokenHash;
    next();
}

function requireAdmin(req, res, next) {
    if (!req.user) {
        return res.status(401).json({ message: "Please sign in first." });
    }
    if (req.user.role !== "admin") {
        return res.status(403).json({ message: "Admin access required." });
    }
    next();
}

function buildOtpResponse(target, channel, purpose, otpInfo, delivery) {
    const channelLabel =
        delivery.deliveredVia === "gmail"
            ? "your Gmail inbox"
            : delivery.deliveredVia === "twilio" || delivery.deliveredVia === "fast2sms"
                ? `SMS (${target})`
                : `${target} (Demo Mode)`;

    const payload = {
        message: `OTP sent to ${channelLabel}.`,
        email: target,
        target,
        channel,
        purpose,
        deliveredVia: delivery.deliveredVia,
        demoMode: delivery.demoMode,
        expiresInSeconds: otpInfo.expiresInSeconds,
        cooldownSeconds: otpInfo.cooldownSeconds
    };
    if (delivery.demoMode) {
        payload.demoOtp = otpInfo.code;
    }
    return payload;
}

async function registerUser({ name, email, phone, password, channel = "email" }) {
    const cleanName = String(name || "").trim().slice(0, 60);
    const cleanChannel = channel === "sms" ? "sms" : "email";
    const cleanEmail = email ? normalizeEmail(email) : "";
    const cleanPhone = phone ? normalizePhone(phone) : "";
    const cleanPassword = String(password || "");

    if (cleanName.length < 2) {
        const err = new Error("Please enter your full name (at least 2 characters).");
        err.status = 400;
        throw err;
    }
    if (cleanChannel === "email" && !isValidEmail(cleanEmail)) {
        const err = new Error("Please enter a valid Gmail / email address.");
        err.status = 400;
        throw err;
    }
    if (cleanChannel === "sms" && !cleanPhone) {
        const err = new Error("Please enter a valid 10-digit mobile number or E.164 format (+91...).");
        err.status = 400;
        throw err;
    }
    if (cleanEmail && !isValidEmail(cleanEmail)) {
        const err = new Error("The optional email address is invalid.");
        err.status = 400;
        throw err;
    }
    if (phone && !cleanPhone) {
        const err = new Error("The optional mobile number is invalid.");
        err.status = 400;
        throw err;
    }
    if (cleanPassword.length < 6) {
        const err = new Error("Password must be at least 6 characters long.");
        err.status = 400;
        throw err;
    }

    const store = ensureAuthStore();
    const existingByEmail = cleanEmail ? store.users.find(u => u.email === cleanEmail) : null;
    const existingByPhone = cleanPhone ? store.users.find(u => u.phone === cleanPhone) : null;
    const existing = existingByEmail || existingByPhone;

    if (existing && existing.verified) {
        const err = new Error(
            "An account with this email or mobile number already exists. Please sign in."
        );
        err.status = 409;
        throw err;
    }

    const now = new Date().toISOString();
    if (existing) {
        existing.name = cleanName;
        existing.initials = makeInitials(cleanName);
        if (cleanEmail) existing.email = cleanEmail;
        if (cleanPhone) existing.phone = cleanPhone;
        existing.passwordHash = hashPassword(cleanPassword);
        existing.verifiedVia = cleanChannel;
        existing.updatedAt = now;
    } else {
        store.users.push({
            id: "u_" + crypto.randomUUID().slice(0, 8),
            name: cleanName,
            email: cleanEmail,
            phone: cleanPhone,
            initials: makeInitials(cleanName),
            role: "user", // Always default to normal user
            passwordHash: hashPassword(cleanPassword),
            verified: false,
            verifiedVia: cleanChannel,
            createdAt: now,
            updatedAt: now,
            lastActiveAt: now
        });
    }

    const target = cleanChannel === "sms" ? cleanPhone : cleanEmail;
    const otpInfo = createOtpEntry(store, target, cleanChannel, "verify");
    const delivery = await otpSender.sendOtp({
        channel: cleanChannel,
        destination: target,
        code: otpInfo.code,
        purpose: "verify"
    });
    saveAuthStore(store);

    return buildOtpResponse(target, cleanChannel, "verify", otpInfo, delivery);
}

function verifyOtpAndSignIn({ email, target, otp, purpose = "verify", channel }) {
    const rawTarget = target || email;
    const parsed = parseIdentifier(rawTarget, channel || null);
    const validPurpose = purpose === "login" ? "login" : "verify";

    if (!parsed) {
        const err = new Error("Please enter a valid email address or mobile number.");
        err.status = 400;
        throw err;
    }

    const store = ensureAuthStore();
    const user = findUserByIdentifier(store, parsed.value);
    if (!user) {
        const err = new Error("No account found for this email or mobile number.");
        err.status = 404;
        throw err;
    }

    checkOtp(store, parsed.value, validPurpose, otp);

    const wasUnverified = !user.verified;
    const now = new Date().toISOString();
    user.verified = true;
    user.verifiedVia = parsed.channel;
    user.updatedAt = now;
    user.lastActiveAt = now;

    const token = createSession(store, user.id);
    saveAuthStore(store);

    return {
        token,
        user: publicUser(user),
        isNewAccount: wasUnverified
    };
}

async function resendOtp({ email, target, purpose = "verify", channel }) {
    const rawTarget = target || email;
    const parsed = parseIdentifier(rawTarget, channel || null);
    const allowed = new Set(["verify", "login", "reset"]);
    const validPurpose = allowed.has(purpose) ? purpose : "verify";

    if (!parsed) {
        const err = new Error("Please enter a valid email address or mobile number.");
        err.status = 400;
        throw err;
    }

    const store = ensureAuthStore();
    const user = findUserByIdentifier(store, parsed.value);
    if (!user) {
        const err = new Error("No account found for this email or mobile number.");
        err.status = 404;
        throw err;
    }
    if (validPurpose === "verify" && user.verified) {
        const err = new Error("This account is already verified. Please sign in.");
        err.status = 400;
        throw err;
    }
    if (validPurpose === "login" && !user.verified) {
        const err = new Error("Please verify your account first.");
        err.status = 403;
        throw err;
    }

    const otpInfo = createOtpEntry(store, parsed.value, parsed.channel, validPurpose);
    const delivery = await otpSender.sendOtp({
        channel: parsed.channel,
        destination: parsed.value,
        code: otpInfo.code,
        purpose: validPurpose
    });
    saveAuthStore(store);

    return buildOtpResponse(parsed.value, parsed.channel, validPurpose, otpInfo, delivery);
}

async function loginWithPassword({ email, identifier, password }) {
    const parsed = parseIdentifier(identifier || email);
    const cleanPassword = String(password || "");

    if (!parsed || !cleanPassword) {
        const err = new Error("Please enter your email/mobile number and password.");
        err.status = 400;
        throw err;
    }

    const store = ensureAuthStore();
    const user = findUserByIdentifier(store, parsed.value);
    if (!user || !verifyPassword(cleanPassword, user.passwordHash)) {
        const err = new Error("Invalid email/mobile number or password.");
        err.status = 401;
        throw err;
    }

    if (!user.verified) {
        const channel = user.verifiedVia === "sms" && user.phone ? "sms" : (user.email ? "email" : "sms");
        const target = channel === "sms" ? user.phone : user.email;
        let payload;
        try {
            const otpInfo = createOtpEntry(store, target, channel, "verify");
            const delivery = await otpSender.sendOtp({
                channel,
                destination: target,
                code: otpInfo.code,
                purpose: "verify"
            });
            saveAuthStore(store);
            payload = buildOtpResponse(target, channel, "verify", otpInfo, delivery);
            payload.message = `Account not verified yet. ${payload.message}`;
        } catch (err) {
            if (err.status === 429) {
                payload = {
                    message: "Account not verified yet. Please use the OTP already sent.",
                    target,
                    email: target,
                    channel,
                    purpose: "verify",
                    demoMode: otpSender.isDemoOtpAllowed()
                };
            } else {
                throw err;
            }
        }
        return { needsVerification: true, ...payload };
    }

    user.lastActiveAt = new Date().toISOString();
    const token = createSession(store, user.id);
    saveAuthStore(store);

    return {
        token,
        user: publicUser(user)
    };
}

// Separate strictly enforced Admin Login
function loginAsAdmin({ identifier, email, password }) {
    const parsed = parseIdentifier(identifier || email);
    const cleanPassword = String(password || "");

    if (!parsed || !cleanPassword) {
        const err = new Error("Please enter admin email/mobile and password.");
        err.status = 400;
        throw err;
    }

    const store = ensureAuthStore();
    const user = findUserByIdentifier(store, parsed.value);
    if (!user || !verifyPassword(cleanPassword, user.passwordHash)) {
        const err = new Error("Invalid admin credentials.");
        err.status = 401;
        throw err;
    }
    if (user.role !== "admin") {
        const err = new Error("This account does not have admin privileges.");
        err.status = 403;
        throw err;
    }

    user.verified = true;
    user.lastActiveAt = new Date().toISOString();
    const token = createSession(store, user.id);
    saveAuthStore(store);

    return {
        token,
        user: publicUser(user)
    };
}

async function requestLoginOtp({ email, target, channel }) {
    const parsed = parseIdentifier(target || email, channel || null);
    if (!parsed) {
        const err = new Error(
            channel === "sms"
                ? "Please enter a valid 10-digit mobile number."
                : "Please enter a valid Gmail / email address."
        );
        err.status = 400;
        throw err;
    }

    const store = ensureAuthStore();
    const user = findUserByIdentifier(store, parsed.value);
    if (!user) {
        const err = new Error("No account found with this email or mobile number. Please register first.");
        err.status = 404;
        throw err;
    }

    const purpose = user.verified ? "login" : "verify";
    const otpInfo = createOtpEntry(store, parsed.value, parsed.channel, purpose);
    const delivery = await otpSender.sendOtp({
        channel: parsed.channel,
        destination: parsed.value,
        code: otpInfo.code,
        purpose
    });
    saveAuthStore(store);

    return buildOtpResponse(parsed.value, parsed.channel, purpose, otpInfo, delivery);
}

async function requestPasswordReset({ email, target, channel }) {
    const parsed = parseIdentifier(target || email, channel || null);
    if (!parsed) {
        const err = new Error(
            channel === "sms"
                ? "Please enter a valid 10-digit mobile number."
                : "Please enter a valid Gmail / email address."
        );
        err.status = 400;
        throw err;
    }

    const store = ensureAuthStore();
    const user = findUserByIdentifier(store, parsed.value);
    if (!user) {
        const err = new Error("No account found with this email or mobile number.");
        err.status = 404;
        throw err;
    }

    const otpInfo = createOtpEntry(store, parsed.value, parsed.channel, "reset");
    const delivery = await otpSender.sendOtp({
        channel: parsed.channel,
        destination: parsed.value,
        code: otpInfo.code,
        purpose: "reset"
    });
    saveAuthStore(store);

    return buildOtpResponse(parsed.value, parsed.channel, "reset", otpInfo, delivery);
}

function resetPassword({ email, target, channel, otp, newPassword }) {
    const parsed = parseIdentifier(target || email, channel || null);
    const cleanPassword = String(newPassword || "");

    if (!parsed) {
        const err = new Error("Please enter a valid email address or mobile number.");
        err.status = 400;
        throw err;
    }
    if (cleanPassword.length < 6) {
        const err = new Error("New password must be at least 6 characters long.");
        err.status = 400;
        throw err;
    }

    const store = ensureAuthStore();
    const user = findUserByIdentifier(store, parsed.value);
    if (!user) {
        const err = new Error("No account found for this email or mobile number.");
        err.status = 404;
        throw err;
    }

    checkOtp(store, parsed.value, "reset", otp);

    user.passwordHash = hashPassword(cleanPassword);
    user.verified = true;
    user.updatedAt = new Date().toISOString();
    store.sessions = store.sessions.filter(s => s.userId !== user.id);
    saveAuthStore(store);

    return { message: "Password reset successfully! Please sign in with your new password." };
}

function logoutSession(req) {
    const token = extractToken(req);
    if (!token) return;
    const hash = sha256(token);
    const store = ensureAuthStore();
    store.sessions = store.sessions.filter(s => s.tokenHash !== hash);
    saveAuthStore(store);
}

function updateUserProfile(userId, { name, initials }) {
    const store = ensureAuthStore();
    const user = store.users.find(u => u.id === userId);
    if (!user) return null;
    if (name) user.name = String(name).trim().slice(0, 60);
    if (initials) user.initials = String(initials).trim().toUpperCase().slice(0, 2);
    user.updatedAt = new Date().toISOString();
    saveAuthStore(store);
    return publicUser(user);
}

// Admin helpers (never expose passwordHash or tokens!)
function getAllUsers() {
    const store = ensureAuthStore();
    const now = Date.now();
    const activeSessionUsers = new Set(
        store.sessions
            .filter(s => new Date(s.expiresAt).getTime() > now)
            .map(s => s.userId)
    );

    return store.users.map(u => {
        const lastActiveMs = new Date(u.lastActiveAt || u.updatedAt || u.createdAt).getTime();
        const isActive = activeSessionUsers.has(u.id) || (now - lastActiveMs < ACTIVE_WINDOW_MS);
        return {
            ...publicUser(u),
            isActive,
            hasActiveSession: activeSessionUsers.has(u.id)
        };
    });
}

function getUserById(userId) {
    const store = ensureAuthStore();
    const u = store.users.find(x => x.id === userId);
    return u ? publicUser(u) : null;
}

function hasAnyAdmin() {
    const store = ensureAuthStore();
    return store.users.some(u => u.role === "admin");
}

function updateUserByAdmin(targetUserId, { role, verified }, actingAdminId) {
    const store = ensureAuthStore();
    const user = store.users.find(u => u.id === targetUserId);
    if (!user) {
        const err = new Error("User not found.");
        err.status = 404;
        throw err;
    }

    if (role !== undefined) {
        if (role !== "admin" && role !== "user") {
            const err = new Error("Invalid role. Must be 'admin' or 'user'.");
            err.status = 400;
            throw err;
        }
        if (user.id === actingAdminId && role !== "admin") {
            const err = new Error("You cannot remove your own admin role.");
            err.status = 400;
            throw err;
        }
        user.role = role;
    }
    if (verified !== undefined) {
        user.verified = Boolean(verified);
    }
    user.updatedAt = new Date().toISOString();
    saveAuthStore(store);
    return publicUser(user);
}

function deleteUserByAdmin(targetUserId, actingAdminId) {
    if (targetUserId === actingAdminId) {
        const err = new Error("You cannot delete your own admin account while signed in.");
        err.status = 400;
        throw err;
    }

    const store = ensureAuthStore();
    const idx = store.users.findIndex(u => u.id === targetUserId);
    if (idx === -1) {
        const err = new Error("User not found.");
        err.status = 404;
        throw err;
    }

    const removed = store.users[idx];
    store.users.splice(idx, 1);
    store.sessions = store.sessions.filter(s => s.userId !== targetUserId);
    if (removed.email) store.otps = store.otps.filter(o => o.target !== removed.email);
    if (removed.phone) store.otps = store.otps.filter(o => o.target !== removed.phone);
    saveAuthStore(store);
    return publicUser(removed);
}

module.exports = {
    requireAuth,
    requireAdmin,
    hydrateAuthFromMongo,
    getAuthenticatedUser,
    ensureAdminFromEnv,
    createAdminAccount,
    hasAnyAdmin,
    registerUser,
    verifyOtpAndSignIn,
    resendOtp,
    loginWithPassword,
    loginAsAdmin,
    requestLoginOtp,
    requestPasswordReset,
    resetPassword,
    logoutSession,
    updateUserProfile,
    getAllUsers,
    getUserById,
    updateUserByAdmin,
    deleteUserByAdmin,
    getDeliveryStatus: otpSender.getDeliveryStatus
};
