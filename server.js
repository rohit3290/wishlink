const express = require("express");
const cors = require("cors");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const auth = require("./auth");

const app = express();
const PORT = process.env.PORT || 5001;

const FRONTEND_DIR = __dirname;
const DATA_DIR = path.join(__dirname, "data");
const STORE_FILE = path.join(DATA_DIR, "store.json");

app.use(cors());
app.use(express.json({ limit: "2mb" }));

// Default seed data per user
function createDefaultUserStore(user = null) {
    const now = new Date().toISOString();
    const daysAgo = (days) => new Date(Date.now() - days * 86400000).toISOString();

    return {
        products: [
            {
                id: "p_headphones",
                name: "Wireless Headphones",
                category: "Electronics",
                price: 1999,
                targetPrice: 1799,
                url: "",
                notes: "Look for noise-cancellation deal during sale",
                icon: "🎧",
                image: "",
                priority: "high",
                priceHistory: [
                    { price: 2499, date: daysAgo(14) },
                    { price: 2199, date: daysAgo(7) },
                    { price: 1999, date: now }
                ],
                createdAt: daysAgo(14),
                updatedAt: now
            },
            {
                id: "p_smartwatch",
                name: "Smart Watch",
                category: "Accessories",
                price: 2499,
                targetPrice: 2500,
                url: "",
                notes: "AMOLED display, water resistant",
                icon: "⌚",
                image: "",
                priority: "medium",
                priceHistory: [
                    { price: 2999, date: daysAgo(10) },
                    { price: 2499, date: now }
                ],
                createdAt: daysAgo(10),
                updatedAt: now
            },
            {
                id: "p_shoes",
                name: "Running Shoes",
                category: "Fashion",
                price: 1499,
                targetPrice: 1299,
                url: "",
                notes: "Lightweight daily trainer, size UK 9",
                icon: "👟",
                image: "",
                priority: "low",
                priceHistory: [
                    { price: 1799, date: daysAgo(5) },
                    { price: 1499, date: now }
                ],
                createdAt: daysAgo(5),
                updatedAt: now
            }
        ],
        categories: ["Electronics", "Fashion", "Accessories", "Home & Living"],
        settings: {
            userName: user?.name || "Rohit",
            initials: user?.initials || "RV",
            currency: "INR",
            defaultSort: "default"
        }
    };
}

// Multi-user store wrapper (auto-migrates legacy flat store.json safely)
function readRootStore() {
    if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    if (!fs.existsSync(STORE_FILE)) {
        const fresh = { legacyStore: null, usersById: {} };
        fs.writeFileSync(STORE_FILE, JSON.stringify(fresh, null, 2), "utf8");
        return fresh;
    }

    try {
        const parsed = JSON.parse(fs.readFileSync(STORE_FILE, "utf8"));
        // If existing file is legacy flat format ({ products, categories, settings }), preserve it as legacyStore
        if (parsed && Array.isArray(parsed.products) && !parsed.usersById) {
            const migrated = {
                legacyStore: {
                    products: parsed.products,
                    categories: Array.isArray(parsed.categories)
                        ? parsed.categories
                        : ["Electronics", "Fashion", "Accessories", "Home & Living"],
                    settings: parsed.settings || createDefaultUserStore().settings
                },
                usersById: {}
            };
            writeRootStore(migrated);
            return migrated;
        }
        return {
            legacyStore: parsed?.legacyStore || null,
            usersById: parsed?.usersById && typeof parsed.usersById === "object" ? parsed.usersById : {}
        };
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
    const tempFile = STORE_FILE + ".tmp";
    fs.writeFileSync(tempFile, JSON.stringify(root, null, 2), "utf8");
    fs.renameSync(tempFile, STORE_FILE);
}

function getUserStore(user) {
    const root = readRootStore();
    if (!root.usersById[user.id]) {
        // First user to register inherits existing wishlist data (preserving previously added items!)
        if (root.legacyStore && Object.keys(root.usersById).length === 0) {
            root.usersById[user.id] = {
                products: Array.isArray(root.legacyStore.products) ? root.legacyStore.products : [],
                categories: Array.isArray(root.legacyStore.categories)
                    ? root.legacyStore.categories
                    : ["Electronics", "Fashion", "Accessories", "Home & Living"],
                settings: {
                    ...createDefaultUserStore(user).settings,
                    ...(root.legacyStore.settings || {}),
                    userName: user.name,
                    initials: user.initials
                }
            };
            root.legacyStore = null;
        } else {
            root.usersById[user.id] = createDefaultUserStore(user);
        }
        writeRootStore(root);
    }
    return root.usersById[user.id];
}

function saveUserStore(userId, userStore) {
    const root = readRootStore();
    root.usersById[userId] = userStore;
    writeRootStore(root);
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
        delivery,
        demoOtp: delivery.demoOtpAllowed,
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
// PROTECTED WISHLIST ROUTES
// ========================
app.get("/api/state", auth.requireAuth, (req, res) => {
    const store = getUserStore(req.user);
    res.json({ ...store, user: req.user });
});

app.get("/api/products", auth.requireAuth, (req, res) => {
    res.json(getUserStore(req.user).products);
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
        return res.status(404).json({ message: "Product not found." });
    }

    const { errors, data } = validateProductPayload(req.body || {}, true);
    if (errors.length > 0) {
        return res.status(400).json({ message: errors.join(" ") });
    }

    const existing = store.products[index];
    const now = new Date().toISOString();
    const updated = { ...existing };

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
    const before = store.products.length;
    store.products = store.products.filter(p => p.id !== req.params.id);
    if (store.products.length === before) {
        return res.status(404).json({ message: "Product not found." });
    }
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
    const fresh = createDefaultUserStore(req.user);
    saveUserStore(req.user.id, fresh);
    res.json(fresh);
});

// Product image search via DummyJSON (public helper)
app.get("/api/images", async (req, res) => {
    try {
        const search = String(req.query.search || "").trim().toLowerCase();
        if (!search) {
            return res.json([]);
        }

        let keyword = search;
        if (search.includes("headphone") || search.includes("earbud") || search.includes("airpod")) {
            keyword = "headphones";
        } else if (search.includes("watch")) {
            keyword = "watch";
        } else if (search.includes("shoe") || search.includes("sneaker")) {
            keyword = "shoes";
        } else if (search.includes("laptop") || search.includes("macbook")) {
            keyword = "laptop";
        } else if (search.includes("phone") || search.includes("iphone")) {
            keyword = "phone";
        } else if (search.includes("bag") || search.includes("backpack")) {
            keyword = "bag";
        }

        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 6000);

        const response = await fetch(
            `https://dummyjson.com/products/search?q=${encodeURIComponent(keyword)}&limit=10`,
            { signal: controller.signal }
        );
        clearTimeout(timeout);

        if (!response.ok) {
            return res.status(502).json({ message: "Upstream image search failed" });
        }

        const data = await response.json();
        const list = Array.isArray(data.products) ? data.products : [];
        const singular = keyword.replace(/s$/, "");
        const exactMatches = list.filter(product => {
            const title = String(product.title || "").toLowerCase();
            return title.includes(keyword) || (singular.length >= 3 && title.includes(singular));
        });

        const finalProducts = exactMatches.length > 0 ? exactMatches : list.slice(0, 6);
        const results = finalProducts
            .filter(p => p.thumbnail)
            .map(product => ({
                name: product.title,
                image: product.thumbnail,
                price: product.price
            }));

        res.json(results);
    } catch (error) {
        console.error("Image loading error:", error.message || error);
        res.status(500).json({ message: "Image loading failed" });
    }
});

// Serve ONLY public frontend files (never expose backend/ or data/)
app.get("/script.js", (req, res) => { res.sendFile(path.join(FRONTEND_DIR, "script.js")); });
app.get("/style.css", (req, res) => {
    res.sendFile(path.join(FRONTEND_DIR, "style.css"));
});
app.get("/", (req, res) => {
    res.sendFile(path.join(FRONTEND_DIR, "index.html"));
});

// 404 handler for unknown API routes
app.use("/api", (req, res) => {
    res.status(404).json({ message: "API route not found." });
});

// Initialize store structure on boot
readRootStore();

app.listen(PORT, () => {
    const delivery = auth.getDeliveryStatus();
    console.log(`WishLink app running at http://localhost:${PORT}`);
    console.log(
        `[WishLink OTP] Gmail: ${delivery.gmailConfigured ? "LIVE" : "DEMO"} | SMS: ${delivery.smsConfigured ? delivery.smsProvider.toUpperCase() : "DEMO"}`
    );
});
