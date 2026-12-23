const express = require("express");
const cors = require("cors");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const auth = require("./auth");
const db = require("./db");

const app = express();
const PORT = process.env.PORT || 5001;
let rootStoreCache = null;

// Auto-detect nested (local: backend/server.js) vs flat (GitHub root: server.js) layout
const IS_FLAT_LAYOUT = fs.existsSync(path.join(__dirname, "index.html"));
const FRONTEND_DIR = IS_FLAT_LAYOUT ? __dirname : path.join(__dirname, "..");
const DATA_DIR = path.join(__dirname, "data");
const STORE_FILE = path.join(DATA_DIR, "store.json");

app.use(cors());
app.use(express.json({ limit: "2mb" }));

// Every new user starts with an EMPTY personal wishlist (no shared/fake products!)
function createEmptyUserStore(user = null) {
    return {
        products: [],
        categories: ["Electronics", "Fashion", "Accessories", "Home & Living"],
        settings: {
            userName: user?.name || "User",
            initials: user?.initials || "US",
            currency: "INR",
            defaultSort: "default"
        }
    };
}

// Multi-user store wrapper with strict per-user ownerId attachment
function readRootStore() {
    if (rootStoreCache) {
        return rootStoreCache;
    }
    if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    if (!fs.existsSync(STORE_FILE)) {
        const fresh = { legacyStore: null, usersById: {} };
        fs.writeFileSync(STORE_FILE, JSON.stringify(fresh, null, 2), "utf8");
        rootStoreCache = fresh;
        return fresh;
    }

    try {
        const parsed = JSON.parse(fs.readFileSync(STORE_FILE, "utf8"));
        if (parsed && Array.isArray(parsed.products) && !parsed.usersById) {
            const migrated = {
                legacyStore: {
                    products: parsed.products,
                    categories: Array.isArray(parsed.categories)
                        ? parsed.categories
                        : ["Electronics", "Fashion", "Accessories", "Home & Living"],
                    settings: parsed.settings || createEmptyUserStore().settings
                },
                usersById: {}
            };
            writeRootStore(migrated);
            return migrated;
        }

        const root = {
            legacyStore: parsed?.legacyStore || null,
            usersById: parsed?.usersById && typeof parsed.usersById === "object" ? parsed.usersById : {}
        };

        let changed = false;
        for (const [uid, bucket] of Object.entries(root.usersById)) {
            if (!bucket || !Array.isArray(bucket.products)) continue;
            for (const p of bucket.products) {
                if (p && p.ownerId !== uid) {
                    p.ownerId = uid;
                    changed = true;
                }
            }
        }
        rootStoreCache = root;
        if (changed) {
            writeRootStore(root);
        }
        return root;
    } catch (err) {
        console.error("Failed to read store.json, recreating:", err);
        const fresh = { legacyStore: null, usersById: {} };
        writeRootStore(fresh);
        return fresh;
    }
}

function writeRootStore(root) {
    if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    rootStoreCache = root;
    const tempFile = STORE_FILE + ".tmp";
    fs.writeFileSync(tempFile, JSON.stringify(root, null, 2), "utf8");
    fs.renameSync(tempFile, STORE_FILE);
    db.queueStoreSync(root);
}

async function hydrateStoreFromMongo() {
    if (!db.isMongoConnected()) return;
    const remote = await db.loadRootStoreFromMongo();
    const hasRemoteData = remote && Object.keys(remote.usersById || {}).length > 0;
    if (hasRemoteData) {
        rootStoreCache = remote;
        console.log(`[WishLink DB] Loaded ${Object.keys(remote.usersById).length} user wishlist(s) from MongoDB.`);
    } else {
        const local = readRootStore();
        rootStoreCache = local;
        if (Object.keys(local.usersById || {}).length > 0) {
            await db.writeRootStoreToMongo(local);
            console.log(`[WishLink DB] Migrated ${Object.keys(local.usersById).length} user wishlist(s) into MongoDB.`);
        }
    }
}

function getUserStore(user) {
    const root = readRootStore();
    if (!root.usersById[user.id]) {
        // First non-admin user claims any unmigrated legacy items; all subsequent users start EMPTY
        if (root.legacyStore && Object.keys(root.usersById).length === 0 && user.role !== "admin") {
            const migratedProducts = (Array.isArray(root.legacyStore.products) ? root.legacyStore.products : [])
                .map(p => ({ ...p, ownerId: user.id }));
            root.usersById[user.id] = {
                products: migratedProducts,
                categories: Array.isArray(root.legacyStore.categories)
                    ? root.legacyStore.categories
                    : ["Electronics", "Fashion", "Accessories", "Home & Living"],
                settings: {
                    ...createEmptyUserStore(user).settings,
                    ...(root.legacyStore.settings || {}),
                    userName: user.name,
                    initials: user.initials
                }
            };
            root.legacyStore = null;
        } else {
            root.usersById[user.id] = createEmptyUserStore(user);
        }
        writeRootStore(root);
    }
    return root.usersById[user.id];
}

function saveUserStore(userId, userStore) {
    const root = readRootStore();
    // Enforce ownerId on every saved product
    userStore.products = (Array.isArray(userStore.products) ? userStore.products : []).map(p => ({
        ...p,
        ownerId: userId
    }));
    root.usersById[userId] = userStore;
    writeRootStore(root);
}

function productBelongsToAnotherUser(root, productId, requesterId) {
    for (const [uid, bucket] of Object.entries(root.usersById)) {
        if (uid === requesterId) continue;
        if (Array.isArray(bucket?.products) && bucket.products.some(p => p.id === productId)) {
            return true;
        }
    }
    return false;
}

function sanitizeUrl(value) {
    if (typeof value !== "string") return "";
    const trimmed = value.trim();
    if (!trimmed) return "";
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol === "http:" || parsed.protocol === "https:") {
            return parsed.href;
        }
        return "";
    } catch {
        return "";
    }
}

function sanitizePriority(value) {
    const allowed = new Set(["high", "medium", "low"]);
    return allowed.has(value) ? value : "medium";
}

function pickDefaultIcon(category = "") {
    const c = category.toLowerCase();
    if (c.includes("electr")) return "🎧";
    if (c.includes("fashion") || c.includes("cloth") || c.includes("shoe")) return "👟";
    if (c.includes("access") || c.includes("watch")) return "⌚";
    if (c.includes("home")) return "🏠";
    if (c.includes("book")) return "📚";
    if (c.includes("beauty")) return "✨";
    if (c.includes("game") || c.includes("gaming")) return "🎮";
    return "🛍️";
}

function validateProductPayload(body, isUpdate = false) {
    const errors = [];
    const name = body.name !== undefined ? String(body.name).trim() : undefined;
    const category = body.category !== undefined ? String(body.category).trim() : undefined;
    const price = body.price !== undefined ? Number(body.price) : undefined;
    const targetRaw = body.targetPrice;
    const targetPrice =
        targetRaw === "" || targetRaw === null || targetRaw === undefined
            ? null
            : Number(targetRaw);

    if (!isUpdate || name !== undefined) {
        if (!name || name.length < 1) errors.push("Product name is required.");
    }
    if (!isUpdate || category !== undefined) {
        if (!category || category.length < 1) errors.push("Category is required.");
    }
    if (!isUpdate || price !== undefined) {
        if (price === undefined || Number.isNaN(price) || price <= 0) {
            errors.push("Price must be a positive number.");
        }
    }
    if (targetPrice !== null && (Number.isNaN(targetPrice) || targetPrice <= 0)) {
        errors.push("Target price must be a positive number or blank.");
    }

    return {
        errors,
        data: {
            name,
            category,
            price,
            targetPrice,
            url: body.url !== undefined ? sanitizeUrl(body.url) : undefined,
            image: body.image !== undefined ? sanitizeUrl(body.image) : undefined,
            notes: body.notes !== undefined ? String(body.notes).trim().slice(0, 300) : undefined,
            icon: body.icon !== undefined ? String(body.icon).trim().slice(0, 8) : undefined,
            priority: body.priority !== undefined ? sanitizePriority(body.priority) : undefined
        }
    };
}

function addCategoryIfMissing(store, category) {
    if (!category) return;
    const exists = store.categories.some(c => c.toLowerCase() === category.toLowerCase());
    if (!exists) {
        store.categories.push(category);
    }
}

function handleError(res, err) {
    const status = err.status || 500;
    const body = { message: err.message || "Internal server error." };
    if (err.retryAfterSeconds) body.retryAfterSeconds = err.retryAfterSeconds;
    return res.status(status).json(body);
}

// Health check (public)
app.get("/api/health", (req, res) => {
    const delivery = auth.getDeliveryStatus();
    res.json({
        status: "ok",
        message: "WishLink Backend Running!",
        database: db.getDatabaseStatus(),
        delivery,
        demoOtp: delivery.demoOtpAllowed,
        hasAdmin: auth.hasAnyAdmin(),
        imageProviders: {
            serpApiConfigured: Boolean(process.env.SERPAPI_API_KEY),
            googleCseConfigured: Boolean(process.env.GOOGLE_CSE_KEY && process.env.GOOGLE_CSE_CX),
            pexelsConfigured: Boolean(process.env.PEXELS_API_KEY),
            dummyJson: true,
            wikipedia: true,
            openverse: true,
            wikimedia: true
        },
        timestamp: new Date().toISOString()
    });
});

// ========================
// AUTH & OTP ROUTES
// ========================
app.post("/api/auth/register", async (req, res) => {
    try {
        const result = await auth.registerUser(req.body || {});
        res.status(201).json(result);
    } catch (err) {
        handleError(res, err);
    }
});

app.post("/api/auth/verify-otp", (req, res) => {
    try {
        const result = auth.verifyOtpAndSignIn(req.body || {});
        const userStore = getUserStore(result.user);
        res.json({
            token: result.token,
            user: result.user,
            isNewAccount: result.isNewAccount,
            itemCount: userStore.products.length
        });
    } catch (err) {
        handleError(res, err);
    }
});

app.post("/api/auth/resend-otp", async (req, res) => {
    try {
        res.json(await auth.resendOtp(req.body || {}));
    } catch (err) {
        handleError(res, err);
    }
});

app.post("/api/auth/login", async (req, res) => {
    try {
        const result = await auth.loginWithPassword(req.body || {});
        if (result.needsVerification) {
            return res.status(403).json(result);
        }
        getUserStore(result.user);
        res.json(result);
    } catch (err) {
        handleError(res, err);
    }
});

// Separate role-enforced Admin Login
app.post("/api/auth/admin-login", (req, res) => {
    try {
        const result = auth.loginAsAdmin(req.body || {});
        getUserStore(result.user);
        res.json(result);
    } catch (err) {
        handleError(res, err);
    }
});

app.post("/api/auth/login-otp/request", async (req, res) => {
    try {
        res.json(await auth.requestLoginOtp(req.body || {}));
    } catch (err) {
        handleError(res, err);
    }
});

app.post("/api/auth/forgot-password", async (req, res) => {
    try {
        res.json(await auth.requestPasswordReset(req.body || {}));
    } catch (err) {
        handleError(res, err);
    }
});

app.post("/api/auth/reset-password", (req, res) => {
    try {
        res.json(auth.resetPassword(req.body || {}));
    } catch (err) {
        handleError(res, err);
    }
});

app.post("/api/auth/logout", (req, res) => {
    auth.logoutSession(req);
    res.json({ message: "Signed out successfully." });
});

app.get("/api/auth/me", auth.requireAuth, (req, res) => {
    res.json({ user: req.user });
});

// ========================
// USER-SCOPED WISHLIST ROUTES (Strictly isolated by req.user.id)
// ========================
app.get("/api/state", auth.requireAuth, (req, res) => {
    const store = getUserStore(req.user);
    const ownProducts = store.products.filter(p => (p.ownerId || req.user.id) === req.user.id);
    res.json({ ...store, products: ownProducts, user: req.user });
});

app.get("/api/products", auth.requireAuth, (req, res) => {
    const store = getUserStore(req.user);
    const ownProducts = store.products.filter(p => (p.ownerId || req.user.id) === req.user.id);
    res.json(ownProducts);
});

app.get("/api/products/:id", auth.requireAuth, (req, res) => {
    const store = getUserStore(req.user);
    const product = store.products.find(p => p.id === req.params.id);
    if (!product) {
        const root = readRootStore();
        if (productBelongsToAnotherUser(root, req.params.id, req.user.id)) {
            return res.status(403).json({ message: "Access denied. You can only view your own products." });
        }
        return res.status(404).json({ message: "Product not found." });
    }
    res.json(product);
});

app.post("/api/products", auth.requireAuth, (req, res) => {
    const { errors, data } = validateProductPayload(req.body || {}, false);
    if (errors.length > 0) {
        return res.status(400).json({ message: errors.join(" ") });
    }

    const store = getUserStore(req.user);
    const now = new Date().toISOString();
    const product = {
        id: "p_" + crypto.randomUUID().slice(0, 8),
        ownerId: req.user.id,
        name: data.name,
        category: data.category,
        price: Number(data.price),
        targetPrice: data.targetPrice,
        url: data.url || "",
        notes: data.notes || "",
        icon: data.icon || pickDefaultIcon(data.category),
        image: data.image || "",
        priority: data.priority || "medium",
        priceHistory: [{ price: Number(data.price), date: now }],
        createdAt: now,
        updatedAt: now
    };

    store.products.push(product);
    addCategoryIfMissing(store, product.category);
    saveUserStore(req.user.id, store);

    res.status(201).json(product);
});

app.put("/api/products/:id", auth.requireAuth, (req, res) => {
    const store = getUserStore(req.user);
    const index = store.products.findIndex(p => p.id === req.params.id);
    if (index === -1) {
        const root = readRootStore();
        if (productBelongsToAnotherUser(root, req.params.id, req.user.id)) {
            return res.status(403).json({ message: "Access denied. You cannot edit another user's product." });
        }
        return res.status(404).json({ message: "Product not found." });
    }

    const existing = store.products[index];
    if (existing.ownerId && existing.ownerId !== req.user.id) {
        return res.status(403).json({ message: "Access denied. You cannot edit another user's product." });
    }

    const { errors, data } = validateProductPayload(req.body || {}, true);
    if (errors.length > 0) {
        return res.status(400).json({ message: errors.join(" ") });
    }

    const now = new Date().toISOString();
    const updated = { ...existing, ownerId: req.user.id };

    if (data.name !== undefined) {
        if (data.name !== existing.name && data.image === undefined && !req.body.keepImage) {
            updated.image = "";
        }
        updated.name = data.name;
    }
    if (data.category !== undefined) {
        updated.category = data.category;
        addCategoryIfMissing(store, data.category);
    }
    if (data.price !== undefined) {
        const nextPrice = Number(data.price);
        if (nextPrice !== existing.price) {
            const history = Array.isArray(existing.priceHistory) ? [...existing.priceHistory] : [];
            history.push({ price: nextPrice, date: now });
            updated.priceHistory = history.slice(-20);
        }
        updated.price = nextPrice;
    }
    if (req.body.targetPrice !== undefined) updated.targetPrice = data.targetPrice;
    if (data.url !== undefined) updated.url = data.url;
    if (data.notes !== undefined) updated.notes = data.notes;
    if (data.icon !== undefined && data.icon) updated.icon = data.icon;
    if (data.image !== undefined) updated.image = data.image;
    if (data.priority !== undefined) updated.priority = data.priority;
    updated.updatedAt = now;

    store.products[index] = updated;
    saveUserStore(req.user.id, store);

    res.json(updated);
});

app.delete("/api/products/:id", auth.requireAuth, (req, res) => {
    const store = getUserStore(req.user);
    const index = store.products.findIndex(p => p.id === req.params.id);
    if (index === -1) {
        const root = readRootStore();
        if (productBelongsToAnotherUser(root, req.params.id, req.user.id)) {
            return res.status(403).json({ message: "Access denied. You cannot delete another user's product." });
        }
        return res.status(404).json({ message: "Product not found." });
    }
    if (store.products[index].ownerId && store.products[index].ownerId !== req.user.id) {
        return res.status(403).json({ message: "Access denied. You cannot delete another user's product." });
    }

    store.products.splice(index, 1);
    saveUserStore(req.user.id, store);
    res.json({ deleted: true, id: req.params.id });
});

app.get("/api/categories", auth.requireAuth, (req, res) => {
    res.json(getUserStore(req.user).categories);
});

app.post("/api/categories", auth.requireAuth, (req, res) => {
    const name = String(req.body?.name || "").trim();
    if (!name) {
        return res.status(400).json({ message: "Category name is required." });
    }
    const store = getUserStore(req.user);
    if (store.categories.some(c => c.toLowerCase() === name.toLowerCase())) {
        return res.status(409).json({ message: "Category already exists." });
    }
    store.categories.push(name);
    saveUserStore(req.user.id, store);
    res.status(201).json({ name, categories: store.categories });
});

app.put("/api/categories/:name", auth.requireAuth, (req, res) => {
    const oldName = decodeURIComponent(req.params.name);
    const newName = String(req.body?.name || "").trim();
    if (!newName) {
        return res.status(400).json({ message: "New category name is required." });
    }

    const store = getUserStore(req.user);
    const idx = store.categories.findIndex(c => c.toLowerCase() === oldName.toLowerCase());
    if (idx === -1) {
        return res.status(404).json({ message: "Category not found." });
    }
    if (
        newName.toLowerCase() !== oldName.toLowerCase() &&
        store.categories.some(c => c.toLowerCase() === newName.toLowerCase())
    ) {
        return res.status(409).json({ message: "Another category with that name already exists." });
    }

    store.categories[idx] = newName;
    store.products.forEach(p => {
        if (p.category.toLowerCase() === oldName.toLowerCase()) {
            p.category = newName;
        }
    });
    saveUserStore(req.user.id, store);
    res.json({ categories: store.categories, products: store.products });
});

app.delete("/api/categories/:name", auth.requireAuth, (req, res) => {
    const target = decodeURIComponent(req.params.name);
    const store = getUserStore(req.user);
    const idx = store.categories.findIndex(c => c.toLowerCase() === target.toLowerCase());
    if (idx === -1) {
        return res.status(404).json({ message: "Category not found." });
    }

    const usedCount = store.products.filter(
        p => p.category.toLowerCase() === target.toLowerCase()
    ).length;

    if (usedCount > 0 && req.query.reassign !== "true") {
        return res.status(400).json({
            message: `Category has ${usedCount} product(s). Pass ?reassign=true to move them to "General".`
        });
    }

    store.categories.splice(idx, 1);
    if (usedCount > 0) {
        addCategoryIfMissing(store, "General");
        store.products.forEach(p => {
            if (p.category.toLowerCase() === target.toLowerCase()) {
                p.category = "General";
            }
        });
    }
    saveUserStore(req.user.id, store);
    res.json({ deleted: true, categories: store.categories, products: store.products });
});

app.put("/api/settings", auth.requireAuth, (req, res) => {
    const store = getUserStore(req.user);
    const allowedCurrencies = new Set(["INR", "USD", "EUR", "GBP"]);
    const userName = String(req.body?.userName ?? store.settings.userName).trim().slice(0, 40) || "User";
    const rawInitials = String(req.body?.initials ?? store.settings.initials).trim().toUpperCase().slice(0, 2);
    const initials = rawInitials || userName.slice(0, 2).toUpperCase();
    const currency = allowedCurrencies.has(req.body?.currency) ? req.body.currency : store.settings.currency;
    const allowedSorts = new Set(["default", "newest", "low", "high", "name"]);
    const defaultSort = allowedSorts.has(req.body?.defaultSort)
        ? req.body.defaultSort
        : store.settings.defaultSort;

    store.settings = { userName, initials, currency, defaultSort };
    saveUserStore(req.user.id, store);
    auth.updateUserProfile(req.user.id, { name: userName, initials });
    res.json(store.settings);
});

app.get("/api/export", auth.requireAuth, (req, res) => {
    const store = getUserStore(req.user);
    res.setHeader("Content-Disposition", "attachment; filename=wishlink-backup.json");
    res.json({
        app: "WishLink",
        exportedAt: new Date().toISOString(),
        ...store
    });
});

app.post("/api/import", auth.requireAuth, (req, res) => {
    const payload = req.body || {};
    if (!Array.isArray(payload.products)) {
        return res.status(400).json({ message: "Invalid backup file: missing products array." });
    }

    const store = getUserStore(req.user);
    const now = new Date().toISOString();
    const cleanedProducts = [];
    const categorySet = new Set(Array.isArray(payload.categories) ? payload.categories.filter(Boolean) : store.categories);

    for (const item of payload.products) {
        const { errors, data } = validateProductPayload(item, false);
        if (errors.length > 0) continue;
        categorySet.add(data.category);
        cleanedProducts.push({
            id: typeof item.id === "string" && item.id.trim() ? item.id.trim() : "p_" + crypto.randomUUID().slice(0, 8),
            ownerId: req.user.id,
            name: data.name,
            category: data.category,
            price: Number(data.price),
            targetPrice: data.targetPrice,
            url: data.url || "",
            notes: data.notes || "",
            icon: data.icon || pickDefaultIcon(data.category),
            image: data.image || "",
            priority: data.priority || "medium",
            priceHistory: Array.isArray(item.priceHistory) && item.priceHistory.length > 0
                ? item.priceHistory.slice(-20)
                : [{ price: Number(data.price), date: now }],
            createdAt: item.createdAt || now,
            updatedAt: now
        });
    }

    store.products = cleanedProducts;
    store.categories = Array.from(categorySet).map(c => String(c).trim()).filter(Boolean);
    if (payload.settings && typeof payload.settings === "object") {
        store.settings = {
            ...store.settings,
            userName: String(payload.settings.userName || store.settings.userName).trim().slice(0, 40),
            initials: String(payload.settings.initials || store.settings.initials).trim().toUpperCase().slice(0, 2),
            currency: ["INR", "USD", "EUR", "GBP"].includes(payload.settings.currency)
                ? payload.settings.currency
                : store.settings.currency,
            defaultSort: ["default", "newest", "low", "high", "name"].includes(payload.settings.defaultSort)
                ? payload.settings.defaultSort
                : store.settings.defaultSort
        };
    }

    saveUserStore(req.user.id, store);
    res.json(store);
});

app.post("/api/reset", auth.requireAuth, (req, res) => {
    const fresh = createEmptyUserStore(req.user);
    saveUserStore(req.user.id, fresh);
    res.json(fresh);
});

// ========================
// ADMIN PANEL ROUTES (Strictly protected: requireAuth + requireAdmin)
// ========================
app.get("/api/admin/stats", auth.requireAuth, auth.requireAdmin, (req, res) => {
    const users = auth.getAllUsers();
    const root = readRootStore();

    let totalProducts = 0;
    let totalValue = 0;
    let totalAlerts = 0;
    const categoryCounts = {};

    users.forEach(u => {
        const products = root.usersById[u.id]?.products || [];
        totalProducts += products.length;
        products.forEach(p => {
            totalValue += Number(p.price || 0);
            if (p.targetPrice !== null && p.targetPrice !== undefined && p.targetPrice !== "") {
                totalAlerts += 1;
            }
            const cat = p.category || "General";
            categoryCounts[cat] = (categoryCounts[cat] || 0) + 1;
        });
    });

    const topCategories = Object.entries(categoryCounts)
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 6);

    const recentUsers = [...users]
        .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0))
        .slice(0, 5)
        .map(u => ({
            ...u,
            productCount: (root.usersById[u.id]?.products || []).length
        }));

    res.json({
        totalUsers: users.length,
        verifiedUsers: users.filter(u => u.verified).length,
        activeUsers: users.filter(u => u.isActive).length,
        adminCount: users.filter(u => u.role === "admin").length,
        totalProducts,
        totalAlerts,
        totalValue,
        topCategories,
        recentUsers
    });
});

app.get("/api/admin/users", auth.requireAuth, auth.requireAdmin, (req, res) => {
    const search = String(req.query.search || "").trim().toLowerCase();
    const root = readRootStore();
    let users = auth.getAllUsers().map(u => {
        const products = root.usersById[u.id]?.products || [];
        const wishlistValue = products.reduce((sum, p) => sum + Number(p.price || 0), 0);
        return {
            ...u,
            productCount: products.length,
            wishlistValue
        };
    });

    if (search) {
        users = users.filter(u =>
            u.name.toLowerCase().includes(search) ||
            (u.email || "").toLowerCase().includes(search) ||
            (u.phone || "").toLowerCase().includes(search) ||
            u.id.toLowerCase().includes(search)
        );
    }

    users.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
    res.json({ users });
});

app.get("/api/admin/users/:id", auth.requireAuth, auth.requireAdmin, (req, res) => {
    const user = auth.getUserById(req.params.id);
    if (!user) {
        return res.status(404).json({ message: "User not found." });
    }
    const root = readRootStore();
    const bucket = root.usersById[user.id] || createEmptyUserStore(user);
    res.json({
        user,
        products: bucket.products || [],
        categories: bucket.categories || []
    });
});

app.patch("/api/admin/users/:id", auth.requireAuth, auth.requireAdmin, (req, res) => {
    try {
        const updated = auth.updateUserByAdmin(req.params.id, req.body || {}, req.user.id);
        res.json({ user: updated });
    } catch (err) {
        handleError(res, err);
    }
});

app.delete("/api/admin/users/:id", auth.requireAuth, auth.requireAdmin, (req, res) => {
    try {
        const removed = auth.deleteUserByAdmin(req.params.id, req.user.id);
        const root = readRootStore();
        delete root.usersById[req.params.id];
        writeRootStore(root);
        res.json({ deleted: true, user: removed });
    } catch (err) {
        handleError(res, err);
    }
});

app.get("/api/admin/products", auth.requireAuth, auth.requireAdmin, (req, res) => {
    const search = String(req.query.search || "").trim().toLowerCase();
    const category = String(req.query.category || "").trim().toLowerCase();
    const userIdFilter = String(req.query.userId || "").trim();

    const users = auth.getAllUsers();
    const userMap = new Map(users.map(u => [u.id, u]));
    const root = readRootStore();

    let allProducts = [];
    for (const [uid, bucket] of Object.entries(root.usersById)) {
        if (userIdFilter && uid !== userIdFilter) continue;
        const owner = userMap.get(uid);
        const products = Array.isArray(bucket?.products) ? bucket.products : [];
        products.forEach(p => {
            allProducts.push({
                ...p,
                ownerId: uid,
                ownerName: owner?.name || "Deleted / Unknown User",
                ownerContact: owner?.email || owner?.phone || uid,
                ownerRole: owner?.role || "user"
            });
        });
    }

    if (search) {
        allProducts = allProducts.filter(p =>
            p.name.toLowerCase().includes(search) ||
            (p.category || "").toLowerCase().includes(search) ||
            p.ownerName.toLowerCase().includes(search) ||
            p.ownerContact.toLowerCase().includes(search)
        );
    }
    if (category && category !== "all") {
        allProducts = allProducts.filter(p => (p.category || "").toLowerCase() === category);
    }

    allProducts.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
    const categories = Array.from(new Set(allProducts.map(p => p.category).filter(Boolean))).sort();
    res.json({ products: allProducts, categories });
});

app.delete("/api/admin/products/:id", auth.requireAuth, auth.requireAdmin, (req, res) => {
    const productId = req.params.id;
    const ownerIdParam = String(req.query.ownerId || "").trim();
    const root = readRootStore();

    const candidateUserIds = ownerIdParam ? [ownerIdParam] : Object.keys(root.usersById);
    for (const uid of candidateUserIds) {
        const bucket = root.usersById[uid];
        if (!bucket || !Array.isArray(bucket.products)) continue;
        const idx = bucket.products.findIndex(p => p.id === productId);
        if (idx !== -1) {
            const [removed] = bucket.products.splice(idx, 1);
            writeRootStore(root);
            return res.json({ deleted: true, id: productId, ownerId: uid, name: removed.name });
        }
    }

    res.status(404).json({ message: "Product not found." });
});

// ========================
// AUTOMATIC PRODUCT IMAGE SEARCH
// Providers: Pexels (optional key) + DummyJSON + Wikipedia PageImages + Openverse + Wikimedia Commons
// Includes 6h in-memory caching & automatic 429 cooldown circuit breaker.
// ========================
const IMAGE_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const imageCache = new Map();
const providerBlockedUntil = {
    openverse: 0,
    wikipedia: 0,
    wikimedia: 0
};

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 5500, providerKey = null) {
    if (providerKey && Date.now() < (providerBlockedUntil[providerKey] || 0)) {
        return null;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const res = await fetch(url, { ...options, signal: controller.signal });
        if (res.status === 429 && providerKey) {
            // Respect rate limit with a cooldown so we stop hammering a throttled API
            const body = await res.text().catch(() => "");
            const match = body.match(/(\d+)\s*seconds?/i);
            const waitMs = match
                ? Math.min(Number(match[1]) * 1000, 6 * 60 * 60 * 1000)
                : 10 * 60 * 1000;
            providerBlockedUntil[providerKey] = Date.now() + waitMs;
            console.warn(`[WishLink Images] ${providerKey} rate-limited (429). Cooling down for ${Math.round(waitMs / 60000)}m.`);
            return null;
        }
        if (!res.ok) return null;
        const json = await res.json();
        if (json?.error?.code === "cirrussearch-too-busy-error" && providerKey) {
            providerBlockedUntil[providerKey] = Date.now() + 2 * 60 * 1000;
            return null;
        }
        return json;
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
    }
}

function cleanProductQuery(raw) {
    return raw
        .toLowerCase()
        .replace(/\bkingstone\b/g, "kingston")
        .replace(/\bsmartwatch\b/g, "smart watch")
        .replace(/\bairpod(s)?\b/g, "airpods")
        .replace(/\bt-?shirt(s)?\b/g, "tshirt")
        .replace(/\bpendrive\b/g, "usb flash drive")
        .replace(/\bearphone(s)?\b/g, "headphones")
        .replace(/\s+/g, " ")
        .trim();
}

function normalizeImageKeyword(cleanedSearch) {
    if (cleanedSearch.includes("headphone") || cleanedSearch.includes("earbud") || cleanedSearch.includes("airpod")) return "headphones";
    if (cleanedSearch.includes("watch")) return "watch";
    if (cleanedSearch.includes("shoe") || cleanedSearch.includes("sneaker")) return "shoes";
    if (cleanedSearch.includes("laptop") || cleanedSearch.includes("macbook")) return "laptop";
    if (cleanedSearch.includes("iphone") || cleanedSearch.includes("smartphone") || cleanedSearch.includes("phone")) return "iphone";
    if (cleanedSearch.includes("bag") || cleanedSearch.includes("backpack")) return "bag";
    if (cleanedSearch.includes("usb flash drive")) return "usb flash drive";
    if (cleanedSearch.includes("tshirt")) return "tshirt";
    return cleanedSearch;
}

const BAD_TITLE_RE = /\b(map|location|flag|coat of arms|logo|diagram|chart|plaque|municipality|vector|screenshot|poster|flyer|portrait|minister|election|newspaper|cryptocurrency|bitcoin|apple wallet|google wallet|campus|headquarters|morocco leather|history of|company|corporation|inc\.)\b/i;
const ACCESSORY_RE = /\b(charger|cable|adapter|case|cover|protector|stand|holder|mount|monopod|selfie)\b/i;
const WIKI_HEADERS = { "User-Agent": "WishLinkApp/1.0 (https://github.com/rohit3290/wishlink)" };

function isUsableImageUrl(url) {
    if (!url || typeof url !== "string") return false;
    if (!/^https?:\/\//i.test(url)) return false;
    if (/\.(svg|pdf|tiff?)(\?|$)/i.test(url)) return false;
    return true;
}

app.get("/api/images", async (req, res) => {
    try {
        const rawSearch = String(req.query.search || "").trim();
        if (!rawSearch || rawSearch.length < 2) {
            return res.json([]);
        }

        const lower = rawSearch.toLowerCase();
        const cleaned = cleanProductQuery(lower);
        const cacheKey = cleaned;

        // Serve from 6h cache for instant response & zero rate-limit waste
        const cached = imageCache.get(cacheKey);
        if (cached && Date.now() - cached.savedAt < IMAGE_CACHE_TTL_MS) {
            return res.json(cached.results);
        }

        const keyword = normalizeImageKeyword(cleaned);
        const userWantsAccessory = ACCESSORY_RE.test(lower);
        const words = cleaned.split(" ").filter(w => w.length >= 2);

        const requests = [
            fetchJsonWithTimeout(
                `https://dummyjson.com/products/search?q=${encodeURIComponent(keyword)}&limit=8`
            ),
            fetchJsonWithTimeout(
                `https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(cleaned)}&gsrlimit=6&prop=pageimages&piprop=thumbnail&pithumbsize=500&format=json`,
                { headers: WIKI_HEADERS },
                5500,
                "wikipedia"
            ),
            fetchJsonWithTimeout(
                `https://api.openverse.org/v1/images/?q=${encodeURIComponent(cleaned)}&page_size=10&mature=false`,
                { headers: WIKI_HEADERS },
                5000,
                "openverse"
            ),
            process.env.SERPAPI_API_KEY
                ? fetchJsonWithTimeout(
                      `https://serpapi.com/search.json?engine=google_shopping&q=${encodeURIComponent(rawSearch)}&gl=in&hl=en&api_key=${encodeURIComponent(process.env.SERPAPI_API_KEY.trim())}`,
                      {},
                      7000
                  )
                : Promise.resolve(null),
            process.env.GOOGLE_CSE_KEY && process.env.GOOGLE_CSE_CX
                ? fetchJsonWithTimeout(
                      `https://www.googleapis.com/customsearch/v1?key=${encodeURIComponent(process.env.GOOGLE_CSE_KEY.trim())}&cx=${encodeURIComponent(process.env.GOOGLE_CSE_CX.trim())}&q=${encodeURIComponent(rawSearch + " product")}&searchType=image&imgType=photo&num=8`,
                      {},
                      6000
                  )
                : Promise.resolve(null),
            process.env.PEXELS_API_KEY
                ? fetchJsonWithTimeout(
                      `https://api.pexels.com/v1/search?query=${encodeURIComponent(rawSearch)}&per_page=8`,
                      { headers: { Authorization: process.env.PEXELS_API_KEY.trim() } }
                  )
                : Promise.resolve(null)
        ];

        const [dummyData, wikiPageData, openverseData, serpData, googleCseData, pexelsData] = await Promise.all(requests);

        const results = [];
        const seenUrls = new Set();
        const pushUnique = (item) => {
            if (!item || !isUsableImageUrl(item.image) || seenUrls.has(item.image)) return;
            seenUrls.add(item.image);
            results.push(item);
        };

        // 0A. SerpApi Google Shopping (TRUE Amazon/Flipkart-style white-background product photos!)
        if (Array.isArray(serpData?.shopping_results)) {
            serpData.shopping_results.slice(0, 8).forEach(item => {
                const imgUrl = item.thumbnail || item.serpapi_thumbnail;
                if (imgUrl) {
                    pushUnique({
                        name: item.title || rawSearch,
                        image: imgUrl,
                        source: "google_shopping"
                    });
                }
            });
        }

        // 0B. Google Custom Search Images (exact real product photos from Google Images)
        if (Array.isArray(googleCseData?.items)) {
            googleCseData.items.slice(0, 8).forEach(item => {
                const imgUrl = item.image?.thumbnailLink || item.link;
                if (imgUrl) {
                    pushUnique({
                        name: item.title || rawSearch,
                        image: imgUrl,
                        source: "google_images"
                    });
                }
            });
        }

        // 1. Pexels (HD photography when PEXELS_API_KEY is set)
        if (Array.isArray(pexelsData?.photos)) {
            pexelsData.photos.forEach(photo => {
                const imgUrl = photo.src?.medium || photo.src?.small;
                if (imgUrl) {
                    pushUnique({ name: photo.alt || rawSearch, image: imgUrl, source: "pexels" });
                }
            });
        }

        // 2. DummyJSON strong matches (clean studio shots, skipping unrelated accessories)
        const dummyList = Array.isArray(dummyData?.products) ? dummyData.products : [];
        const singular = keyword.replace(/s$/, "");
        const dummyStrong = dummyList.filter(p => {
            const title = String(p.title || "").toLowerCase();
            if (!userWantsAccessory && ACCESSORY_RE.test(title)) return false;
            return title.includes(cleaned) || (words.length > 0 && words.every(w => title.includes(w)));
        });
        const dummyGeneric = dummyList.filter(p => {
            const title = String(p.title || "").toLowerCase();
            if (!userWantsAccessory && ACCESSORY_RE.test(title)) return false;
            if (dummyStrong.includes(p)) return false;
            return title.includes(keyword) || (singular.length >= 3 && title.includes(singular));
        });
        dummyStrong.slice(0, 4).forEach(p => {
            if (p.thumbnail) pushUnique({ name: p.title, image: p.thumbnail, source: "dummyjson" });
        });

        // 3. Openverse real photos (when not rate-limited), scored by query relevance
        const ovList = Array.isArray(openverseData?.results) ? openverseData.results : [];
        ovList
            .filter(item => {
                const title = String(item.title || "");
                return !BAD_TITLE_RE.test(title) && isUsableImageUrl(item.thumbnail || item.url);
            })
            .map(item => {
                const t = String(item.title || "").toLowerCase();
                let score = 0;
                if (t.includes(cleaned)) score += 10;
                words.forEach(w => { if (t.includes(w)) score += 3; });
                return { item, score };
            })
            .sort((a, b) => b.score - a.score)
            .forEach(({ item }) => {
                pushUnique({ name: item.title || rawSearch, image: item.thumbnail || item.url, source: "openverse" });
            });

        // 4. Wikipedia PageImages (fast, reliable, covers "wallet", "iPhone 17", "kurta", "smartwatch", etc.)
        const wikiPages = Object.values(wikiPageData?.query?.pages || {})
            .sort((a, b) => (a.index || 99) - (b.index || 99));
        wikiPages.forEach(page => {
            const title = String(page.title || "");
            if (BAD_TITLE_RE.test(title)) return;
            const thumb = page?.thumbnail?.source;
            if (isUsableImageUrl(thumb)) {
                pushUnique({ name: title, image: thumb, source: "wikipedia" });
            }
        });

        // 5. Generic DummyJSON keyword matches (only after stronger exact matches)
        dummyGeneric.slice(0, 4).forEach(p => {
            if (p.thumbnail) pushUnique({ name: p.title, image: p.thumbnail, source: "dummyjson" });
        });

        // 6. Progressive word-by-word fallback (right-to-left: "red leather mens wallet" -> "wallet", "black running shoes" -> "shoes")
        if (results.length === 0) {
            const fallbackWords = [...words].reverse().filter(w => w.length >= 3 && w !== cleaned).slice(0, 3);
            for (const fw of fallbackWords) {
                if (results.length >= 4) break;
                const [djWord, wikiWord] = await Promise.all([
                    fetchJsonWithTimeout(
                        `https://dummyjson.com/products/search?q=${encodeURIComponent(fw)}&limit=4`
                    ),
                    fetchJsonWithTimeout(
                        `https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(fw)}&gsrlimit=5&prop=pageimages&piprop=thumbnail&pithumbsize=500&format=json`,
                        { headers: WIKI_HEADERS },
                        5000,
                        "wikipedia"
                    )
                ]);
                (Array.isArray(djWord?.products) ? djWord.products : []).forEach(p => {
                    const title = String(p.title || "").toLowerCase();
                    if (!userWantsAccessory && ACCESSORY_RE.test(title)) return;
                    if (p.thumbnail) pushUnique({ name: p.title, image: p.thumbnail, source: "dummyjson" });
                });
                Object.values(wikiWord?.query?.pages || {})
                    .sort((a, b) => (a.index || 99) - (b.index || 99))
                    .forEach(page => {
                        const title = String(page.title || "");
                        if (BAD_TITLE_RE.test(title)) return;
                        if (isUsableImageUrl(page?.thumbnail?.source)) {
                            pushUnique({ name: title, image: page.thumbnail.source, source: "wikipedia" });
                        }
                    });
            }
        }

        // 7. Wikimedia Commons allimages prefix (bypasses cirrussearch busy error!)
        if (results.length === 0) {
            const lastWord = words[words.length - 1] || keyword;
            const capPrefix = lastWord.charAt(0).toUpperCase() + lastWord.slice(1);
            const prefixData = await fetchJsonWithTimeout(
                `https://commons.wikimedia.org/w/api.php?action=query&list=allimages&aiprefix=${encodeURIComponent(capPrefix)}&ailimit=8&aiprop=url|mime&format=json`,
                { headers: WIKI_HEADERS },
                5000,
                "wikimedia"
            );
            (Array.isArray(prefixData?.query?.allimages) ? prefixData.query.allimages : []).forEach(img => {
                if (!/^image\/(jpeg|png|webp)/i.test(img.mime || "")) return;
                if (BAD_TITLE_RE.test(img.name || "")) return;
                if (isUsableImageUrl(img.url)) {
                    pushUnique({ name: String(img.name || rawSearch).replace(/[_-]+/g, " "), image: img.url, source: "wikimedia" });
                }
            });
        }

        // 8. OpenLibrary cover fallback for books/novels/guides
        if (results.length === 0) {
            const bookData = await fetchJsonWithTimeout(
                `https://openlibrary.org/search.json?q=${encodeURIComponent(cleaned)}&limit=4`,
                { headers: WIKI_HEADERS },
                5000
            );
            (Array.isArray(bookData?.docs) ? bookData.docs : []).forEach(doc => {
                if (doc.cover_i) {
                    pushUnique({
                        name: doc.title || rawSearch,
                        image: `https://covers.openlibrary.org/b/id/${doc.cover_i}-M.jpg`,
                        source: "openlibrary"
                    });
                }
            });
        }

        const finalResults = results.slice(0, 8);
        if (finalResults.length > 0) {
            imageCache.set(cacheKey, { savedAt: Date.now(), results: finalResults });
        }

        res.json(finalResults);
    } catch (error) {
        console.error("Image loading error:", error.message || error);
        res.status(500).json({ message: "Image loading failed" });
    }
});

// Serve ONLY public frontend files (never expose backend/ or data/)
if (IS_FLAT_LAYOUT) {
    app.get("/script.js", (req, res) => {
        res.sendFile(path.join(FRONTEND_DIR, "script.js"));
    });
} else {
    app.use("/js", express.static(path.join(FRONTEND_DIR, "js")));
}
app.get("/style.css", (req, res) => {
    res.sendFile(path.join(FRONTEND_DIR, "style.css"));
});
app.get("/og-image.jpg", (req, res) => {
    res.sendFile(path.join(FRONTEND_DIR, "og-image.jpg"));
});
app.get("/", (req, res) => {
    res.sendFile(path.join(FRONTEND_DIR, "index.html"));
});

// 404 handler for unknown API routes
app.use("/api", (req, res) => {
    res.status(404).json({ message: "API route not found." });
});

// Initialize database (MongoDB Atlas if MONGODB_URI is set, otherwise local JSON), hydrate stores, and boot server
async function startServer() {
    readRootStore();
    await db.connectMongo();
    await auth.hydrateAuthFromMongo();
    await hydrateStoreFromMongo();
    auth.ensureAdminFromEnv();

    app.listen(PORT, () => {
        const delivery = auth.getDeliveryStatus();
        const dbStatus = db.getDatabaseStatus();
        console.log(`WishLink app running at http://localhost:${PORT} (${IS_FLAT_LAYOUT ? "flat" : "nested"} layout)`);
        console.log(
            `[WishLink DB] Active: ${dbStatus.type.toUpperCase()} | OTP Gmail: ${delivery.gmailConfigured ? "LIVE" : "DEMO"} | SMS: ${delivery.smsConfigured ? delivery.smsProvider.toUpperCase() : "DEMO"} | Admin exists: ${auth.hasAnyAdmin() ? "YES" : "NO"}`
        );
    });
}

startServer();
