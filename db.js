/**
 * WishLink MongoDB Layer (Mongoose)
 *
 * Uses normalized MongoDB collections when MONGODB_URI is set:
 *   - users      (unique id, role: "user" | "admin", hashed password)
 *   - otps       (hashed 6-digit OTPs with MongoDB TTL auto-expiry)
 *   - sessions   (hashed session tokens with MongoDB TTL auto-expiry)
 *   - products   (indexed ownerId for strict user-wise wishlist isolation)
 *   - usermetas  (per-user categories and settings)
 *
 * Automatically falls back to local JSON files when MONGODB_URI is not configured.
 */

const mongoose = require("mongoose");

const userSchema = new mongoose.Schema(
    {
        id: { type: String, required: true, unique: true, index: true },
        name: { type: String, required: true },
        email: { type: String, default: "", index: true },
        phone: { type: String, default: "", index: true },
        initials: { type: String, default: "U" },
        role: { type: String, enum: ["user", "admin"], default: "user" },
        passwordHash: { type: String, required: true },
        verified: { type: Boolean, default: false },
        verifiedVia: { type: String, default: "email" },
        createdAt: { type: Date, default: Date.now },
        updatedAt: { type: Date, default: Date.now },
        lastActiveAt: { type: Date, default: Date.now }
    },
    { versionKey: false }
);

const otpSchema = new mongoose.Schema(
    {
        id: { type: String, required: true, unique: true },
        target: { type: String, required: true, index: true },
        channel: { type: String, enum: ["email", "sms"], default: "email" },
        purpose: { type: String, enum: ["verify", "login", "reset"], default: "verify" },
        codeHash: { type: String, required: true },
        attempts: { type: Number, default: 0 },
        lastSentAt: { type: Date, default: Date.now },
        expiresAt: { type: Date, required: true, index: { expires: 0 } }
    },
    { versionKey: false }
);

const sessionSchema = new mongoose.Schema(
    {
        id: { type: String, required: true, unique: true },
        userId: { type: String, required: true, index: true },
        tokenHash: { type: String, required: true, unique: true },
        createdAt: { type: Date, default: Date.now },
        expiresAt: { type: Date, required: true, index: { expires: 0 } }
    },
    { versionKey: false }
);

const priceHistorySchema = new mongoose.Schema(
    {
        price: { type: Number, required: true },
        date: { type: Date, default: Date.now }
    },
    { _id: false }
);

const productSchema = new mongoose.Schema(
    {
        id: { type: String, required: true, unique: true, index: true },
        ownerId: { type: String, required: true, index: true },
        name: { type: String, required: true },
        category: { type: String, required: true },
        price: { type: Number, required: true },
        targetPrice: { type: Number, default: null },
        url: { type: String, default: "" },
        notes: { type: String, default: "" },
        icon: { type: String, default: "🛍️" },
        image: { type: String, default: "" },
        priority: { type: String, enum: ["high", "medium", "low"], default: "medium" },
        priceHistory: { type: [priceHistorySchema], default: [] },
        createdAt: { type: Date, default: Date.now },
        updatedAt: { type: Date, default: Date.now }
    },
    { versionKey: false }
);

const userMetaSchema = new mongoose.Schema(
    {
        userId: { type: String, required: true, unique: true, index: true },
        categories: {
            type: [String],
            default: ["Electronics", "Fashion", "Accessories", "Home & Living"]
        },
        settings: {
            userName: { type: String, default: "User" },
            initials: { type: String, default: "US" },
            currency: { type: String, default: "INR" },
            defaultSort: { type: String, default: "default" }
        }
    },
    { versionKey: false }
);

const User = mongoose.models.User || mongoose.model("User", userSchema);
const Otp = mongoose.models.Otp || mongoose.model("Otp", otpSchema);
const Session = mongoose.models.Session || mongoose.model("Session", sessionSchema);
const Product = mongoose.models.Product || mongoose.model("Product", productSchema);
const UserMeta = mongoose.models.UserMeta || mongoose.model("UserMeta", userMetaSchema);

let mongoConnected = false;
let pendingAuthSync = Promise.resolve();
let pendingStoreSync = Promise.resolve();

function toIso(d) {
    if (!d) return new Date().toISOString();
    return d instanceof Date ? d.toISOString() : new Date(d).toISOString();
}

function isMongoConnected() {
    return mongoConnected && mongoose.connection.readyState === 1;
}

function getDatabaseStatus() {
    return {
        type: isMongoConnected() ? "mongodb" : "json",
        connected: isMongoConnected(),
        configured: Boolean(process.env.MONGODB_URI)
    };
}

async function connectMongo() {
    const uri = (process.env.MONGODB_URI || "").trim();
    if (!uri) {
        mongoConnected = false;
        return false;
    }

    try {
        await mongoose.connect(uri, {
            dbName: (process.env.MONGODB_DB_NAME || "wishlink").trim(),
            serverSelectionTimeoutMS: 8000
        });
        mongoConnected = true;
        console.log(`[WishLink DB] Connected to MongoDB (${mongoose.connection.name})`);
        return true;
    } catch (err) {
        mongoConnected = false;
        console.error("[WishLink DB] MongoDB connection failed, falling back to JSON:", err.message || err);
        return false;
    }
}

async function loadAuthFromMongo() {
    if (!isMongoConnected()) return null;
    const [users, otps, sessions] = await Promise.all([
        User.find({}).lean(),
        Otp.find({}).lean(),
        Session.find({}).lean()
    ]);
    return {
        users: users.map(u => ({
            id: u.id,
            name: u.name,
            email: u.email || "",
            phone: u.phone || "",
            initials: u.initials || "U",
            role: u.role === "admin" ? "admin" : "user",
            passwordHash: u.passwordHash,
            verified: Boolean(u.verified),
            verifiedVia: u.verifiedVia || "email",
            createdAt: toIso(u.createdAt),
            updatedAt: toIso(u.updatedAt),
            lastActiveAt: toIso(u.lastActiveAt)
        })),
        otps: otps.map(o => ({
            id: o.id,
            target: o.target,
            channel: o.channel,
            purpose: o.purpose,
            codeHash: o.codeHash,
            attempts: o.attempts || 0,
            lastSentAt: toIso(o.lastSentAt),
            expiresAt: toIso(o.expiresAt)
        })),
        sessions: sessions.map(s => ({
            id: s.id,
            userId: s.userId,
            tokenHash: s.tokenHash,
            createdAt: toIso(s.createdAt),
            expiresAt: toIso(s.expiresAt)
        }))
    };
}

async function writeAuthToMongo(authStore) {
    if (!isMongoConnected()) return;

    const users = Array.isArray(authStore.users) ? authStore.users : [];
    const otps = Array.isArray(authStore.otps) ? authStore.otps : [];
    const sessions = Array.isArray(authStore.sessions) ? authStore.sessions : [];

    // Sync Users
    const userIds = users.map(u => u.id);
    if (users.length > 0) {
        await User.bulkWrite(
            users.map(u => ({
                updateOne: {
                    filter: { id: u.id },
                    update: {
                        $set: {
                            id: u.id,
                            name: u.name,
                            email: u.email || "",
                            phone: u.phone || "",
                            initials: u.initials || "U",
                            role: u.role === "admin" ? "admin" : "user",
                            passwordHash: u.passwordHash,
                            verified: Boolean(u.verified),
                            verifiedVia: u.verifiedVia || "email",
                            createdAt: new Date(u.createdAt || Date.now()),
                            updatedAt: new Date(u.updatedAt || Date.now()),
                            lastActiveAt: new Date(u.lastActiveAt || Date.now())
                        }
                    },
                    upsert: true
                }
            }))
        );
    }
    await User.deleteMany({ id: { $nin: userIds } });

    // Sync OTPs
    const otpIds = otps.map(o => o.id);
    if (otps.length > 0) {
        await Otp.bulkWrite(
            otps.map(o => ({
                updateOne: {
                    filter: { id: o.id },
                    update: {
                        $set: {
                            id: o.id,
                            target: o.target,
                            channel: o.channel,
                            purpose: o.purpose,
                            codeHash: o.codeHash,
                            attempts: o.attempts || 0,
                            lastSentAt: new Date(o.lastSentAt || Date.now()),
                            expiresAt: new Date(o.expiresAt)
                        }
                    },
                    upsert: true
                }
            }))
        );
    }
    await Otp.deleteMany({ id: { $nin: otpIds } });

    // Sync Sessions
    const sesIds = sessions.map(s => s.id);
    if (sessions.length > 0) {
        await Session.bulkWrite(
            sessions.map(s => ({
                updateOne: {
                    filter: { id: s.id },
                    update: {
                        $set: {
                            id: s.id,
                            userId: s.userId,
                            tokenHash: s.tokenHash,
                            createdAt: new Date(s.createdAt || Date.now()),
                            expiresAt: new Date(s.expiresAt)
                        }
                    },
                    upsert: true
                }
            }))
        );
    }
    await Session.deleteMany({ id: { $nin: sesIds } });
}

function queueAuthSync(authStore) {
    if (!isMongoConnected()) return;
    const snapshot = JSON.parse(JSON.stringify(authStore));
    pendingAuthSync = pendingAuthSync
        .then(() => writeAuthToMongo(snapshot))
        .catch(err => console.error("[WishLink DB] Auth sync failed:", err.message || err));
}

async function loadRootStoreFromMongo() {
    if (!isMongoConnected()) return null;
    const [products, metas] = await Promise.all([
        Product.find({}).lean(),
        UserMeta.find({}).lean()
    ]);

    const usersById = {};
    metas.forEach(m => {
        usersById[m.userId] = {
            products: [],
            categories: Array.isArray(m.categories)
                ? m.categories
                : ["Electronics", "Fashion", "Accessories", "Home & Living"],
            settings: {
                userName: m.settings?.userName || "User",
                initials: m.settings?.initials || "US",
                currency: m.settings?.currency || "INR",
                defaultSort: m.settings?.defaultSort || "default"
            }
        };
    });

    products.forEach(p => {
        if (!usersById[p.ownerId]) {
            usersById[p.ownerId] = {
                products: [],
                categories: ["Electronics", "Fashion", "Accessories", "Home & Living"],
                settings: { userName: "User", initials: "US", currency: "INR", defaultSort: "default" }
            };
        }
        usersById[p.ownerId].products.push({
            id: p.id,
            ownerId: p.ownerId,
            name: p.name,
            category: p.category,
            price: p.price,
            targetPrice: p.targetPrice ?? null,
            url: p.url || "",
            notes: p.notes || "",
            icon: p.icon || "🛍️",
            image: p.image || "",
            priority: p.priority || "medium",
            priceHistory: Array.isArray(p.priceHistory)
                ? p.priceHistory.map(h => ({ price: h.price, date: toIso(h.date) }))
                : [],
            createdAt: toIso(p.createdAt),
            updatedAt: toIso(p.updatedAt)
        });
    });

    return { legacyStore: null, usersById };
}

async function writeRootStoreToMongo(rootStore) {
    if (!isMongoConnected()) return;

    const usersById = rootStore?.usersById || {};
    const userIds = Object.keys(usersById);
    const metaOps = [];
    const prodOps = [];
    const keepProductIds = [];

    for (const [uid, bucket] of Object.entries(usersById)) {
        metaOps.push({
            updateOne: {
                filter: { userId: uid },
                update: {
                    $set: {
                        userId: uid,
                        categories: Array.isArray(bucket?.categories)
                            ? bucket.categories
                            : ["Electronics", "Fashion", "Accessories", "Home & Living"],
                        settings: {
                            userName: bucket?.settings?.userName || "User",
                            initials: bucket?.settings?.initials || "US",
                            currency: bucket?.settings?.currency || "INR",
                            defaultSort: bucket?.settings?.defaultSort || "default"
                        }
                    }
                },
                upsert: true
            }
        });

        for (const p of Array.isArray(bucket?.products) ? bucket.products : []) {
            keepProductIds.push(p.id);
            prodOps.push({
                updateOne: {
                    filter: { id: p.id },
                    update: {
                        $set: {
                            id: p.id,
                            ownerId: uid,
                            name: p.name,
                            category: p.category,
                            price: Number(p.price),
                            targetPrice: p.targetPrice ?? null,
                            url: p.url || "",
                            notes: p.notes || "",
                            icon: p.icon || "🛍️",
                            image: p.image || "",
                            priority: p.priority || "medium",
                            priceHistory: Array.isArray(p.priceHistory)
                                ? p.priceHistory.map(h => ({
                                      price: Number(h.price),
                                      date: new Date(h.date || Date.now())
                                  }))
                                : [],
                            createdAt: new Date(p.createdAt || Date.now()),
                            updatedAt: new Date(p.updatedAt || Date.now())
                        }
                    },
                    upsert: true
                }
            });
        }
    }

    if (metaOps.length > 0) await UserMeta.bulkWrite(metaOps);
    await UserMeta.deleteMany({ userId: { $nin: userIds } });

    if (prodOps.length > 0) await Product.bulkWrite(prodOps);
    await Product.deleteMany({ id: { $nin: keepProductIds } });
}

function queueStoreSync(rootStore) {
    if (!isMongoConnected()) return;
    const snapshot = JSON.parse(JSON.stringify(rootStore));
    pendingStoreSync = pendingStoreSync
        .then(() => writeRootStoreToMongo(snapshot))
        .catch(err => console.error("[WishLink DB] Store sync failed:", err.message || err));
}

module.exports = {
    connectMongo,
    isMongoConnected,
    getDatabaseStatus,
    loadAuthFromMongo,
    writeAuthToMongo,
    queueAuthSync,
    loadRootStoreFromMongo,
    writeRootStoreToMongo,
    queueStoreSync,
    models: { User, Otp, Session, Product, UserMeta }
};
