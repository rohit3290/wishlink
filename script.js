(() => {
    const STORAGE_KEY = "wishlinkStateV2";
    const LEGACY_KEY = "wishlinkProducts";
    const TOKEN_KEY = "wishlinkAuthToken";
    const API_BASE = window.location.protocol.startsWith("http")
        ? ""
        : "http://localhost:5001";

    const CURRENCY_META = {
        INR: { symbol: "₹", locale: "en-IN" },
        USD: { symbol: "$", locale: "en-US" },
        EUR: { symbol: "€", locale: "de-DE" },
        GBP: { symbol: "£", locale: "en-GB" }
    };

    const VIEW_HEADERS = {
        dashboard: ["My Dashboard", "Manage your favorite products in one place."],
        wishlist: ["My Wishlist", "Search, filter, sort, and manage all saved items."],
        categories: ["Categories", "Organize products by category and see totals."],
        tracker: ["Price Tracker", "Monitor current prices, target alerts, and price drops."],
        settings: ["Settings", "Customize preferences, currency, and backups."]
    };

    let state = {
        products: [],
        categories: ["Electronics", "Fashion", "Accessories", "Home & Living"],
        settings: {
            userName: "Rohit",
            initials: "RV",
            currency: "INR",
            defaultSort: "default"
        }
    };

    let currentView = "dashboard";
    let trackerFilter = "all";
    let backendOnline = false;
    let confirmCallback = null;
    let authToken = localStorage.getItem(TOKEN_KEY) || "";
    let currentUser = null;
    let otpContext = { target: "", channel: "email", purpose: "verify", demoOtp: "", backTab: "login" };
    let loginOtpChannel = "email";
    let regChannel = "email";
    let forgotChannel = "email";
    let resetTarget = "";
    let resetChannel = "email";
    let otpExpiryTimer = null;
    let otpCooldownTimer = null;
    let resetDemoOtp = "";
    const imageLookupAttempted = new Set();

    // Default local seed when running completely offline on first visit
    function getDefaultState() {
        const now = new Date().toISOString();
        const daysAgo = (d) => new Date(Date.now() - d * 86400000).toISOString();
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
                userName: "Rohit",
                initials: "RV",
                currency: "INR",
                defaultSort: "default"
            }
        };
    }

    // Helpers
    function uid() {
        return "p_" + Math.random().toString(36).slice(2, 10);
    }

    function formatPrice(value) {
        const meta = CURRENCY_META[state.settings.currency] || CURRENCY_META.INR;
        return meta.symbol + Number(value || 0).toLocaleString(meta.locale);
    }

    function safeUrl(value) {
        if (!value) return "";
        try {
            const parsed = new URL(value);
            return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : "";
        } catch {
            return "";
        }
    }

    function pickIcon(category = "") {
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

    function saveLocal() {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
        } catch (err) {
            console.warn("Local storage save failed:", err);
        }
    }

    function loadLocal() {
        try {
            const saved = localStorage.getItem(STORAGE_KEY);
            if (saved) {
                const parsed = JSON.parse(saved);
                if (Array.isArray(parsed.products)) {
                    return {
                        products: parsed.products,
                        categories: Array.isArray(parsed.categories) ? parsed.categories : getDefaultState().categories,
                        settings: { ...getDefaultState().settings, ...(parsed.settings || {}) }
                    };
                }
            }
            // Migrate legacy v1 localStorage if present
            const legacy = localStorage.getItem(LEGACY_KEY);
            if (legacy) {
                const items = JSON.parse(legacy);
                if (Array.isArray(items) && items.length > 0) {
                    const base = getDefaultState();
                    base.products = items.map(p => ({
                        id: uid(),
                        name: p.name || "Untitled Product",
                        category: p.category || "General",
                        price: Number(p.price) || 0,
                        targetPrice: null,
                        url: "",
                        notes: "",
                        icon: p.icon || pickIcon(p.category),
                        image: p.image || "",
                        priority: "medium",
                        priceHistory: [{ price: Number(p.price) || 0, date: new Date().toISOString() }],
                        createdAt: new Date().toISOString(),
                        updatedAt: new Date().toISOString()
                    }));
                    return base;
                }
            }
        } catch (err) {
            console.warn("Failed reading local storage:", err);
        }
        return getDefaultState();
    }

    function showToast(message, type = "") {
        const container = document.getElementById("toastContainer");
        const toast = document.createElement("div");
        toast.className = "toast" + (type ? ` ${type}` : "");
        toast.textContent = message;
        container.appendChild(toast);
        setTimeout(() => toast.remove(), 3200);
    }

    function updateBackendIndicator(online) {
        backendOnline = online;
        const pill = document.getElementById("backendStatus");
        const text = document.getElementById("backendStatusText");
        const info = document.getElementById("storageInfoBox");

        pill.classList.remove("online", "offline");
        if (online) {
            pill.classList.add("online");
            text.textContent = "Backend Connected";
            info.textContent =
                "Connected to the WishLink Express server. Changes are saved permanently to backend/data/store.json and cached locally.";
        } else {
            pill.classList.add("offline");
            text.textContent = "Offline (Local Mode)";
            info.textContent =
                "Backend server is not reachable. WishLink is running in local browser mode (localStorage). Start the backend with `npm start` inside backend/ to enable server sync and auto image search.";
        }
    }

    async function apiRequest(path, options = {}) {
        const headers = {
            "Content-Type": "application/json",
            ...(options.headers || {})
        };
        if (authToken && !options.skipAuth) {
            headers.Authorization = `Bearer ${authToken}`;
        }

        const response = await fetch(API_BASE + path, {
            ...options,
            headers
        });

        let body = null;
        try {
            body = await response.json();
        } catch {
            body = null;
        }

        if (!response.ok) {
            if (response.status === 401 && !options.skipAuth && !path.startsWith("/api/auth/")) {
                handleSessionExpired();
            }
            const err = new Error(body?.message || `Request failed (${response.status})`);
            err.status = response.status;
            err.data = body;
            throw err;
        }
        return body;
    }

    function setAuthAlert(message = "", type = "error") {
        const box = document.getElementById("authAlert");
        if (!message) {
            box.hidden = true;
            box.textContent = "";
            box.className = "auth-alert";
            return;
        }
        box.hidden = false;
        box.textContent = message;
        box.className = `auth-alert ${type}`;
    }

    function showAuthPanel(panelId, showTabs = true) {
        setAuthAlert("");
        document.getElementById("authTabs").hidden = !showTabs;
        document.querySelectorAll(".auth-panel").forEach(p => {
            p.classList.toggle("active", p.id === panelId);
        });
        document.querySelectorAll(".auth-tab").forEach(tab => {
            tab.classList.toggle(
                "active",
                (panelId === "authPanelLogin" && tab.dataset.authTab === "login") ||
                    (panelId === "authPanelRegister" && tab.dataset.authTab === "register")
            );
        });
    }

    function showAuthScreen(panelId = "authPanelLogin", alertMsg = "", alertType = "error") {
        document.getElementById("appShell").hidden = true;
        document.getElementById("authScreen").hidden = false;
        showAuthPanel(panelId, panelId === "authPanelLogin" || panelId === "authPanelRegister");
        if (alertMsg) setAuthAlert(alertMsg, alertType);
    }

    function showAppShell() {
        clearOtpTimers();
        document.getElementById("authScreen").hidden = true;
        document.getElementById("appShell").hidden = false;
    }

    function clearOtpTimers() {
        if (otpExpiryTimer) clearInterval(otpExpiryTimer);
        if (otpCooldownTimer) clearInterval(otpCooldownTimer);
        otpExpiryTimer = null;
        otpCooldownTimer = null;
    }

    function formatCountdown(seconds) {
        const m = String(Math.floor(seconds / 60)).padStart(2, "0");
        const s = String(seconds % 60).padStart(2, "0");
        return `${m}:${s}`;
    }

    function startOtpTimers(expirySeconds = 300, cooldownSeconds = 30) {
        clearOtpTimers();
        let remaining = expirySeconds;
        let cooldown = cooldownSeconds;

        const expEl = document.getElementById("otpExpiryText");
        const resendBtn = document.getElementById("resendOtpBtn");

        expEl.textContent = `Expires in ${formatCountdown(remaining)}`;
        otpExpiryTimer = setInterval(() => {
            remaining -= 1;
            if (remaining <= 0) {
                clearInterval(otpExpiryTimer);
                expEl.textContent = "OTP expired — resend a new code";
            } else {
                expEl.textContent = `Expires in ${formatCountdown(remaining)}`;
            }
        }, 1000);

        const updateResend = () => {
            if (cooldown <= 0) {
                resendBtn.disabled = false;
                resendBtn.textContent = "Resend OTP";
                clearInterval(otpCooldownTimer);
            } else {
                resendBtn.disabled = true;
                resendBtn.textContent = `Resend OTP (${cooldown}s)`;
            }
        };
        updateResend();
        otpCooldownTimer = setInterval(() => {
            cooldown -= 1;
            updateResend();
        }, 1000);
    }

    function getOtpCode() {
        return Array.from(document.querySelectorAll("#otpInputs input"))
            .map(i => i.value.trim())
            .join("");
    }

    function clearOtpInputs() {
        document.querySelectorAll("#otpInputs input").forEach(i => (i.value = ""));
    }

    function openOtpStep({ target, email, channel = "email", purpose, deliveredVia, demoOtp, expiresInSeconds, cooldownSeconds, backTab, message }) {
        const dest = target || email;
        otpContext = { target: dest, channel, purpose, demoOtp: demoOtp || "", backTab: backTab || "login" };
        clearOtpInputs();

        const viaLabel =
            deliveredVia === "gmail"
                ? "Gmail inbox"
                : deliveredVia === "twilio" || deliveredVia === "fast2sms"
                    ? "mobile SMS"
                    : channel === "sms"
                        ? "mobile number (Demo Mode)"
                        : "Gmail (Demo Mode)";

        document.getElementById("otpHeading").textContent =
            purpose === "login"
                ? "Enter Login OTP"
                : channel === "sms"
                    ? "Verify Mobile Number"
                    : "Verify Gmail / Email";
        document.getElementById("otpSubtitle").textContent =
            `Enter the 6-digit code sent to ${dest} via ${viaLabel}.`;

        const demoBox = document.getElementById("demoOtpBox");
        if (demoOtp) {
            demoBox.hidden = false;
            document.getElementById("demoOtpValue").textContent = demoOtp;
        } else {
            demoBox.hidden = true;
        }

        showAuthPanel("authPanelOtp", false);
        if (message) setAuthAlert(message, "success");
        startOtpTimers(expiresInSeconds || 300, cooldownSeconds || 30);

        const firstBox = document.querySelector("#otpInputs input");
        if (firstBox) firstBox.focus();
    }

    function updateDeliveryBadges(delivery) {
        const gmailBadge = document.getElementById("gmailStatusBadge");
        const smsBadge = document.getElementById("smsStatusBadge");
        if (!gmailBadge || !smsBadge) return;

        gmailBadge.className = "delivery-pill " + (delivery?.gmailConfigured ? "live" : "demo");
        gmailBadge.textContent = delivery?.gmailConfigured
            ? "📧 Gmail OTP: Live"
            : "📧 Gmail OTP: Demo";

        smsBadge.className = "delivery-pill " + (delivery?.smsConfigured ? "live" : "demo");
        smsBadge.textContent = delivery?.smsConfigured
            ? `📱 SMS OTP: Live (${delivery.smsProvider})`
            : "📱 SMS OTP: Demo";
    }

    function setLoginOtpChannel(channel) {
        loginOtpChannel = channel === "sms" ? "sms" : "email";
        document.querySelectorAll("[data-login-channel]").forEach(b => {
            b.classList.toggle("active", b.dataset.loginChannel === loginOtpChannel);
        });
        document.getElementById("loginOtpEmailGroup").hidden = loginOtpChannel !== "email";
        document.getElementById("loginOtpPhoneGroup").hidden = loginOtpChannel !== "sms";
        document.getElementById("loginOtpHint").textContent =
            loginOtpChannel === "sms"
                ? "We'll send a 6-digit OTP to your registered mobile number."
                : "We'll send a 6-digit one-time passcode to your Gmail inbox.";
    }

    function setRegChannel(channel) {
        regChannel = channel === "sms" ? "sms" : "email";
        document.querySelectorAll("[data-reg-channel]").forEach(b => {
            b.classList.toggle("active", b.dataset.regChannel === regChannel);
        });
        document.getElementById("regEmailGroup").hidden = regChannel !== "email";
        document.getElementById("regPhoneGroup").hidden = regChannel !== "sms";
        document.getElementById("regEmail").required = regChannel === "email";
        document.getElementById("regPhone").required = regChannel === "sms";
    }

    function setForgotChannel(channel) {
        forgotChannel = channel === "sms" ? "sms" : "email";
        document.querySelectorAll("[data-forgot-channel]").forEach(b => {
            b.classList.toggle("active", b.dataset.forgotChannel === forgotChannel);
        });
        document.getElementById("forgotEmailGroup").hidden = forgotChannel !== "email";
        document.getElementById("forgotPhoneGroup").hidden = forgotChannel !== "sms";
    }

    function handleSessionExpired() {
        authToken = "";
        currentUser = null;
        localStorage.removeItem(TOKEN_KEY);
        showAuthScreen("authPanelLogin", "Your session expired. Please sign in again.", "error");
    }

    function updateUserDisplays() {
        if (currentUser) {
            const contact = currentUser.email || currentUser.phone || "";
            document.getElementById("sidebarUserName").textContent = currentUser.name;
            document.getElementById("sidebarUserEmail").textContent = contact;
            document.getElementById("settingsAccountEmail").textContent =
                [currentUser.email, currentUser.phone].filter(Boolean).join(" • ") || "Verified User";
        }
    }

    async function completeSignIn(token, user) {
        authToken = token;
        currentUser = user;
        localStorage.setItem(TOKEN_KEY, token);
        imageLookupAttempted.clear();
        updateUserDisplays();

        const serverState = await apiRequest("/api/state");
        state = {
            products: serverState.products || [],
            categories: serverState.categories || getDefaultState().categories,
            settings: serverState.settings || getDefaultState().settings
        };
        if (serverState.user) {
            currentUser = serverState.user;
            updateUserDisplays();
        }
        saveLocal();
        updateBackendIndicator(true);
        showAppShell();

        const sortEl = document.getElementById("sortPrice");
        sortEl.value = state.settings.defaultSort || "default";

        const hashView = window.location.hash.replace("#", "");
        currentView = VIEW_HEADERS[hashView] ? hashView : "dashboard";
        renderAll();
        switchView(currentView, false);
    }

    async function initializeState() {
        // Check if backend is reachable
        try {
            const health = await apiRequest("/api/health", { skipAuth: true });
            updateBackendIndicator(true);
            updateDeliveryBadges(health.delivery);
        } catch {
            updateBackendIndicator(false);
            state = loadLocal();
            showAppShell();
            renderAll();
            switchView("dashboard", false);
            showToast("Backend offline — running in local demo mode.", "error");
            return;
        }

        if (!authToken) {
            showAuthScreen("authPanelLogin");
            return;
        }

        try {
            const me = await apiRequest("/api/auth/me");
            await completeSignIn(authToken, me.user);
        } catch {
            authToken = "";
            currentUser = null;
            localStorage.removeItem(TOKEN_KEY);
            showAuthScreen("authPanelLogin");
        }
    }

    // Image Search
    async function fetchImagesForQuery(query) {
        if (!query || !backendOnline) return [];
        try {
            const results = await apiRequest(
                `/api/images?search=${encodeURIComponent(query)}`
            );
            return Array.isArray(results) ? results : [];
        } catch {
            return [];
        }
    }

    async function autoFetchProductImage(product, imgContainer) {
        if (!backendOnline || product.image || imageLookupAttempted.has(product.id)) {
            return;
        }
        imageLookupAttempted.add(product.id);

        const results = await fetchImagesForQuery(product.name);
        if (results.length === 0 || !results[0].image) return;

        const url = safeUrl(results[0].image);
        if (!url) return;

        // Verify product still exists
        const target = state.products.find(p => p.id === product.id);
        if (!target || target.image) return;

        target.image = url;
        saveLocal();

        if (backendOnline) {
            apiRequest(`/api/products/${encodeURIComponent(target.id)}`, {
                method: "PUT",
                body: JSON.stringify({ image: url, keepImage: true })
            }).catch(() => {});
        }

        if (imgContainer && imgContainer.isConnected) {
            renderImageInside(imgContainer, target);
        }
    }

    function renderImageInside(container, product) {
        const badge = container.querySelector(".priority-badge");
        container.textContent = "";
        if (product.image) {
            const img = document.createElement("img");
            img.src = safeUrl(product.image);
            img.alt = product.name;
            img.onerror = () => {
                container.textContent = product.icon || pickIcon(product.category);
                if (badge) container.appendChild(badge);
            };
            container.appendChild(img);
        } else {
            container.textContent = product.icon || pickIcon(product.category);
        }
        if (badge) container.appendChild(badge);
    }

    // View Navigation
    function switchView(viewName, updateHash = true) {
        if (!VIEW_HEADERS[viewName]) viewName = "dashboard";
        currentView = viewName;

        document.querySelectorAll(".nav-link").forEach(link => {
            link.classList.toggle("active", link.dataset.view === viewName);
        });
        document.querySelectorAll(".view").forEach(sec => {
            sec.classList.toggle("active", sec.id === `view-${viewName}`);
        });

        const [title, subtitle] = VIEW_HEADERS[viewName];
        document.getElementById("pageTitle").textContent = title;
        document.getElementById("pageSubtitle").textContent = subtitle;

        if (updateHash) {
            history.replaceState(null, "", `#${viewName}`);
        }
        closeMobileSidebar();
    }

    function openMobileSidebar() {
        document.getElementById("sidebar").classList.add("open");
        document.getElementById("mobileBackdrop").classList.add("open");
    }

    function closeMobileSidebar() {
        document.getElementById("sidebar").classList.remove("open");
        document.getElementById("mobileBackdrop").classList.remove("open");
    }

    // Rendering
    function renderHeaderAndSettings() {
        document.getElementById("profileAvatar").textContent = state.settings.initials || "RV";
        document.getElementById("welcomeHeading").textContent = `Welcome, ${state.settings.userName || "Friend"}! 👋`;

        document.getElementById("settingUserName").value = state.settings.userName || "";
        document.getElementById("settingInitials").value = state.settings.initials || "";
        document.getElementById("settingCurrency").value = state.settings.currency || "INR";
        document.getElementById("settingDefaultSort").value = state.settings.defaultSort || "default";
    }

    function syncCategoryDropdowns() {
        const allCats = new Set(state.categories);
        state.products.forEach(p => {
            if (p.category) allCats.add(p.category);
        });
        const sorted = Array.from(allCats).sort((a, b) => a.localeCompare(b));

        const filter = document.getElementById("categoryFilter");
        const currentVal = filter.value || "all";
        filter.textContent = "";

        const allOpt = document.createElement("option");
        allOpt.value = "all";
        allOpt.textContent = "All Categories";
        filter.appendChild(allOpt);

        sorted.forEach(cat => {
            const opt = document.createElement("option");
            opt.value = cat;
            opt.textContent = cat;
            filter.appendChild(opt);
        });
        filter.value = sorted.includes(currentVal) ? currentVal : "all";

        const datalist = document.getElementById("categoryDatalist");
        datalist.textContent = "";
        sorted.forEach(cat => {
            const opt = document.createElement("option");
            opt.value = cat;
            datalist.appendChild(opt);
        });
    }

    function createProductCard(product) {
        const card = document.createElement("article");
        card.className = "product-card";

        const imgBox = document.createElement("div");
        imgBox.className = "product-image";

        const priority = product.priority || "medium";
        const pBadge = document.createElement("span");
        pBadge.className = `priority-badge priority-${priority}`;
        pBadge.textContent = priority;
        imgBox.appendChild(pBadge);

        renderImageInside(imgBox, product);
        if (!product.image) {
            autoFetchProductImage(product, imgBox);
        }

        const title = document.createElement("h3");
        title.className = "product-title";
        title.textContent = product.name;

        const meta = document.createElement("div");
        meta.className = "product-meta";

        const catTag = document.createElement("span");
        catTag.className = "category-tag";
        catTag.textContent = product.category;
        meta.appendChild(catTag);

        if (product.targetPrice !== null && product.targetPrice !== undefined && product.targetPrice !== "") {
            const badge = document.createElement("span");
            const met = Number(product.price) <= Number(product.targetPrice);
            badge.className = "alert-badge " + (met ? "met" : "watching");
            badge.textContent = met ? "Target Met!" : "Alert Set";
            meta.appendChild(badge);
        }

        card.append(imgBox, title, meta);

        if (product.notes) {
            const notes = document.createElement("p");
            notes.className = "product-notes";
            notes.textContent = product.notes;
            card.appendChild(notes);
        }

        const priceRow = document.createElement("div");
        priceRow.className = "product-price-row";
        const priceEl = document.createElement("div");
        priceEl.className = "product-price";
        priceEl.textContent = formatPrice(product.price);
        priceRow.appendChild(priceEl);

        if (product.targetPrice) {
            const hint = document.createElement("span");
            hint.className = "target-hint";
            hint.textContent = `Target: ${formatPrice(product.targetPrice)}`;
            priceRow.appendChild(hint);
        }

        const actions = document.createElement("div");
        actions.className = "product-actions";

        const editBtn = document.createElement("button");
        editBtn.type = "button";
        editBtn.className = "edit";
        editBtn.textContent = "Edit";
        editBtn.onclick = () => openProductModal(product);

        const removeBtn = document.createElement("button");
        removeBtn.type = "button";
        removeBtn.className = "remove";
        removeBtn.textContent = "Remove";
        removeBtn.onclick = () =>
            openConfirmModal(
                "Remove Product",
                `Remove "${product.name}" from your wishlist?`,
                () => deleteProduct(product.id)
            );

        actions.append(editBtn, removeBtn);

        const cleanLink = safeUrl(product.url);
        if (cleanLink) {
            const link = document.createElement("a");
            link.href = cleanLink;
            link.target = "_blank";
            link.rel = "noopener noreferrer";
            link.className = "buy-link";
            link.textContent = "Open ↗";
            actions.appendChild(link);
        }

        card.append(priceRow, actions);
        return card;
    }

    function createEmptyState(icon, heading, description, actionLabel, onAction) {
        const box = document.createElement("div");
        box.className = "empty-state";

        const ico = document.createElement("div");
        ico.className = "empty-icon";
        ico.textContent = icon;

        const h3 = document.createElement("h3");
        h3.textContent = heading;

        const p = document.createElement("p");
        p.textContent = description;

        box.append(ico, h3, p);

        if (actionLabel && onAction) {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "btn btn-primary";
            btn.textContent = actionLabel;
            btn.onclick = onAction;
            box.appendChild(btn);
        }
        return box;
    }

    function renderDashboard() {
        const products = state.products;
        const totalValue = products.reduce((sum, p) => sum + Number(p.price || 0), 0);
        const highPriority = products.filter(p => p.priority === "high").length;

        const categoryCounts = new Map();
        products.forEach(p => {
            categoryCounts.set(p.category, (categoryCounts.get(p.category) || 0) + 1);
        });
        let topCategory = "None yet";
        let topCount = 0;
        categoryCounts.forEach((cnt, cat) => {
            if (cnt > topCount) {
                topCount = cnt;
                topCategory = `${cat} (${cnt})`;
            }
        });

        const withAlerts = products.filter(p => p.targetPrice !== null && p.targetPrice !== undefined && p.targetPrice !== "");
        const targetsMet = withAlerts.filter(p => Number(p.price) <= Number(p.targetPrice));

        const potentialSavings = withAlerts.reduce((sum, p) => {
            const diff = Number(p.price) - Number(p.targetPrice);
            return diff > 0 ? sum + diff : sum;
        }, 0);

        const uniqueCategories = new Set([...state.categories, ...products.map(p => p.category)]);

        document.getElementById("statTotalProducts").textContent = String(products.length);
        document.getElementById("statHighPriority").textContent = `${highPriority} high priority`;
        document.getElementById("statCategories").textContent = String(uniqueCategories.size);
        document.getElementById("statTopCategory").textContent = `Top: ${topCategory}`;
        document.getElementById("statPriceAlerts").textContent = String(withAlerts.length);
        document.getElementById("statTargetsMet").textContent = `${targetsMet.length} target met`;
        document.getElementById("statTotalValue").textContent = formatPrice(totalValue);
        document.getElementById("statPotentialSavings").textContent =
            potentialSavings > 0
                ? `${formatPrice(potentialSavings)} above target`
                : "All targets looking good";

        // Deals banner
        const dealsBanner = document.getElementById("dealsBanner");
        const dealsList = document.getElementById("dealsList");
        dealsList.textContent = "";
        if (targetsMet.length > 0) {
            dealsBanner.hidden = false;
            targetsMet.forEach(p => {
                const chip = document.createElement("button");
                chip.type = "button";
                chip.className = "deal-chip";
                chip.textContent = `${p.name} `;
                const span = document.createElement("span");
                span.textContent = formatPrice(p.price);
                chip.appendChild(span);
                chip.onclick = () => switchView("tracker");
                dealsList.appendChild(chip);
            });
        } else {
            dealsBanner.hidden = true;
        }

        // Recent products
        const container = document.getElementById("dashboardProducts");
        container.textContent = "";
        const recent = [...products]
            .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0))
            .slice(0, 6);

        if (recent.length === 0) {
            container.appendChild(
                createEmptyState(
                    "🛍️",
                    "Your wishlist is empty",
                    "Add your first product to start organizing deals and tracking prices.",
                    "+ Add First Product",
                    () => openProductModal()
                )
            );
        } else {
            recent.forEach(p => container.appendChild(createProductCard(p)));
        }
    }

    function getFilteredSortedProducts() {
        const searchValue = document.getElementById("search").value.trim().toLowerCase();
        const catFilter = document.getElementById("categoryFilter").value;
        const priFilter = document.getElementById("priorityFilter").value;
        const sortValue = document.getElementById("sortPrice").value;

        let list = state.products.filter(p => {
            const catMatch = catFilter === "all" || p.category.toLowerCase() === catFilter.toLowerCase();
            const priMatch = priFilter === "all" || (p.priority || "medium") === priFilter;
            const textMatch =
                !searchValue ||
                p.name.toLowerCase().includes(searchValue) ||
                p.category.toLowerCase().includes(searchValue) ||
                (p.notes || "").toLowerCase().includes(searchValue);
            return catMatch && priMatch && textMatch;
        });

        // Non-destructive sort
        list = [...list];
        if (sortValue === "low") {
            list.sort((a, b) => Number(a.price) - Number(b.price));
        } else if (sortValue === "high") {
            list.sort((a, b) => Number(b.price) - Number(a.price));
        } else if (sortValue === "newest") {
            list.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
        } else if (sortValue === "name") {
            list.sort((a, b) => a.name.localeCompare(b.name));
        }
        return list;
    }

    function renderWishlist() {
        const list = getFilteredSortedProducts();
        const container = document.getElementById("products");
        container.textContent = "";

        const hasFilters =
            document.getElementById("search").value.trim() !== "" ||
            document.getElementById("categoryFilter").value !== "all" ||
            document.getElementById("priorityFilter").value !== "all" ||
            document.getElementById("sortPrice").value !== (state.settings.defaultSort || "default");

        document.getElementById("clearFiltersBtn").hidden = !hasFilters;
        document.getElementById("wishlistResultCount").textContent =
            `Showing ${list.length} of ${state.products.length} product${state.products.length === 1 ? "" : "s"}`;

        if (list.length === 0) {
            if (state.products.length === 0) {
                container.appendChild(
                    createEmptyState(
                        "💜",
                        "No products saved yet",
                        "Start building your wishlist by adding a product you want.",
                        "+ Add Product",
                        () => openProductModal()
                    )
                );
            } else {
                container.appendChild(
                    createEmptyState(
                        "🔍",
                        "No matching products",
                        "Try adjusting your search term or clearing active filters.",
                        "Clear Filters",
                        clearFilters
                    )
                );
            }
            return;
        }

        list.forEach(p => container.appendChild(createProductCard(p)));
    }

    function renderCategories() {
        const grid = document.getElementById("categoriesGrid");
        grid.textContent = "";

        const names = Array.from(
            new Set([...state.categories, ...state.products.map(p => p.category)])
        ).sort((a, b) => a.localeCompare(b));

        if (names.length === 0) {
            grid.appendChild(
                createEmptyState("🗂️", "No categories yet", "Add a category above to organize your wishlist.")
            );
            return;
        }

        names.forEach(name => {
            const matching = state.products.filter(p => p.category.toLowerCase() === name.toLowerCase());
            const total = matching.reduce((sum, p) => sum + Number(p.price || 0), 0);

            const card = document.createElement("div");
            card.className = "category-card";

            const top = document.createElement("div");
            top.className = "category-card-top";

            const title = document.createElement("h3");
            title.textContent = `${pickIcon(name)} ${name}`;

            const viewBtn = document.createElement("button");
            viewBtn.type = "button";
            viewBtn.className = "btn-link";
            viewBtn.textContent = "View →";
            viewBtn.onclick = () => {
                document.getElementById("categoryFilter").value = name;
                document.getElementById("search").value = "";
                switchView("wishlist");
                renderWishlist();
            };

            top.append(title, viewBtn);

            const stats = document.createElement("div");
            stats.className = "category-stats";
            const countSpan = document.createElement("span");
            countSpan.textContent = `${matching.length} item${matching.length === 1 ? "" : "s"}`;
            const valSpan = document.createElement("strong");
            valSpan.textContent = formatPrice(total);
            stats.append(countSpan, valSpan);

            const actions = document.createElement("div");
            actions.className = "category-actions";

            const renameBtn = document.createElement("button");
            renameBtn.type = "button";
            renameBtn.className = "btn btn-secondary";
            renameBtn.textContent = "Rename";
            renameBtn.style.padding = "7px 12px";
            renameBtn.style.fontSize = "12px";
            renameBtn.onclick = () => renameCategoryPrompt(name);

            const deleteBtn = document.createElement("button");
            deleteBtn.type = "button";
            deleteBtn.className = "btn btn-danger-outline";
            deleteBtn.textContent = "Delete";
            deleteBtn.style.padding = "7px 12px";
            deleteBtn.style.fontSize = "12px";
            deleteBtn.onclick = () => {
                const msg = matching.length > 0
                    ? `Delete "${name}"? Its ${matching.length} item(s) will be moved to "General".`
                    : `Delete empty category "${name}"?`;
                openConfirmModal("Delete Category", msg, () => deleteCategory(name, matching.length > 0));
            };

            actions.append(renameBtn, deleteBtn);
            card.append(top, stats, actions);
            grid.appendChild(card);
        });
    }

    function renderTracker() {
        const listEl = document.getElementById("trackerList");
        listEl.textContent = "";

        document.querySelectorAll(".tab-btn").forEach(btn => {
            btn.classList.toggle("active", btn.dataset.trackerFilter === trackerFilter);
        });

        let items = [...state.products];
        if (trackerFilter === "alerts") {
            items = items.filter(p => p.targetPrice !== null && p.targetPrice !== undefined && p.targetPrice !== "");
        } else if (trackerFilter === "met") {
            items = items.filter(
                p => p.targetPrice !== null && p.targetPrice !== undefined && p.targetPrice !== "" &&
                    Number(p.price) <= Number(p.targetPrice)
            );
        }

        if (items.length === 0) {
            listEl.appendChild(
                createEmptyState(
                    "📉",
                    trackerFilter === "met"
                        ? "No targets met yet"
                        : trackerFilter === "alerts"
                            ? "No price alerts set"
                            : "Nothing to track yet",
                    "Set target prices on your wishlist items to get highlighted when prices drop.",
                    "Show All Items",
                    trackerFilter !== "all"
                        ? () => {
                              trackerFilter = "all";
                              renderTracker();
                          }
                        : null
                )
            );
            return;
        }

        items.forEach(p => {
            const row = document.createElement("div");
            row.className = "tracker-row";

            const thumb = document.createElement("div");
            thumb.className = "tracker-thumb";
            if (p.image) {
                const img = document.createElement("img");
                img.src = safeUrl(p.image);
                img.alt = p.name;
                img.onerror = () => (thumb.textContent = p.icon || pickIcon(p.category));
                thumb.appendChild(img);
            } else {
                thumb.textContent = p.icon || pickIcon(p.category);
            }

            const info = document.createElement("div");
            info.className = "tracker-info";
            const h3 = document.createElement("h3");
            h3.textContent = p.name;
            const cat = document.createElement("span");
            cat.className = "category-tag";
            cat.textContent = p.category;
            info.append(h3, cat);

            const history = Array.isArray(p.priceHistory) ? p.priceHistory : [];
            if (history.length > 0) {
                const trail = history
                    .slice(-4)
                    .map(h => formatPrice(h.price))
                    .join(" → ");
                const histEl = document.createElement("p");
                histEl.className = "tracker-history";
                histEl.textContent = `History: ${trail}`;
                info.appendChild(histEl);
            }

            const curCol = document.createElement("div");
            curCol.className = "tracker-price-block";
            const curLabel = document.createElement("p");
            curLabel.textContent = "Current Price";
            const curVal = document.createElement("strong");
            curVal.textContent = formatPrice(p.price);
            curCol.append(curLabel, curVal);

            if (history.length >= 2) {
                const prev = Number(history[history.length - 2].price);
                const delta = Number(p.price) - prev;
                if (delta !== 0) {
                    const deltaEl = document.createElement("span");
                    deltaEl.className = "tracker-delta " + (delta < 0 ? "down" : "up");
                    deltaEl.textContent = (delta < 0 ? "↓ " : "↑ ") + formatPrice(Math.abs(delta));
                    curCol.appendChild(deltaEl);
                }
            }

            const tgtCol = document.createElement("div");
            tgtCol.className = "tracker-price-block tracker-target-col";
            const tgtLabel = document.createElement("p");
            tgtLabel.textContent = "Target Alert";
            tgtCol.appendChild(tgtLabel);

            if (p.targetPrice) {
                const tgtVal = document.createElement("strong");
                tgtVal.textContent = formatPrice(p.targetPrice);
                const met = Number(p.price) <= Number(p.targetPrice);
                const status = document.createElement("div");
                status.className = "alert-badge " + (met ? "met" : "watching");
                status.style.display = "inline-block";
                status.style.marginLeft = "8px";
                status.textContent = met
                    ? "Target Met!"
                    : `${formatPrice(Number(p.price) - Number(p.targetPrice))} above`;
                tgtCol.append(tgtVal, status);
            } else {
                const none = document.createElement("span");
                none.className = "muted-text";
                none.textContent = "Not set";
                tgtCol.appendChild(none);
            }

            const actions = document.createElement("div");
            actions.className = "tracker-actions";

            const updateBtn = document.createElement("button");
            updateBtn.type = "button";
            updateBtn.className = "btn btn-primary";
            updateBtn.style.padding = "8px 13px";
            updateBtn.style.fontSize = "13px";
            updateBtn.textContent = "Update Price";
            updateBtn.onclick = () => openPriceModal(p);
            actions.appendChild(updateBtn);

            const link = safeUrl(p.url);
            if (link) {
                const a = document.createElement("a");
                a.href = link;
                a.target = "_blank";
                a.rel = "noopener noreferrer";
                a.className = "btn btn-secondary";
                a.style.padding = "8px 13px";
                a.style.fontSize = "13px";
                a.textContent = "Store ↗";
                actions.appendChild(a);
            }

            row.append(thumb, info, curCol, tgtCol, actions);
            listEl.appendChild(row);
        });
    }

    function renderAll() {
        renderHeaderAndSettings();
        syncCategoryDropdowns();
        renderDashboard();
        renderWishlist();
        renderCategories();
        renderTracker();
    }

    // CRUD Actions
    async function saveProductFromModal(e) {
        e.preventDefault();
        const id = document.getElementById("productId").value;
        const name = document.getElementById("productName").value.trim();
        const price = Number(document.getElementById("productPrice").value);
        const targetRaw = document.getElementById("productTargetPrice").value.trim();
        const targetPrice = targetRaw === "" ? null : Number(targetRaw);
        const category = document.getElementById("productCategory").value.trim();
        const priority = document.getElementById("productPriority").value;
        const url = safeUrl(document.getElementById("productUrl").value.trim());
        const image = safeUrl(document.getElementById("productImage").value.trim());
        const notes = document.getElementById("productNotes").value.trim();

        if (!name || !category || Number.isNaN(price) || price <= 0) {
            showToast("Please enter a valid name, category, and price.", "error");
            return;
        }
        if (targetPrice !== null && (Number.isNaN(targetPrice) || targetPrice <= 0)) {
            showToast("Target price must be a positive number.", "error");
            return;
        }

        const payload = { name, category, price, targetPrice, priority, url, image, notes };

        try {
            if (id) {
                if (backendOnline) {
                    const updated = await apiRequest(`/api/products/${encodeURIComponent(id)}`, {
                        method: "PUT",
                        body: JSON.stringify({ ...payload, keepImage: image !== "" })
                    });
                    const idx = state.products.findIndex(p => p.id === id);
                    if (idx !== -1) state.products[idx] = updated;
                } else {
                    const idx = state.products.findIndex(p => p.id === id);
                    if (idx !== -1) {
                        const prev = state.products[idx];
                        const history = Array.isArray(prev.priceHistory) ? [...prev.priceHistory] : [];
                        if (prev.price !== price) {
                            history.push({ price, date: new Date().toISOString() });
                        }
                        state.products[idx] = {
                            ...prev,
                            ...payload,
                            priceHistory: history.slice(-20),
                            updatedAt: new Date().toISOString()
                        };
                    }
                }
                if (!image) imageLookupAttempted.delete(id);
                showToast("Product updated!", "success");
            } else {
                if (backendOnline) {
                    const created = await apiRequest("/api/products", {
                        method: "POST",
                        body: JSON.stringify(payload)
                    });
                    state.products.push(created);
                } else {
                    const now = new Date().toISOString();
                    state.products.push({
                        id: uid(),
                        ...payload,
                        icon: pickIcon(category),
                        priceHistory: [{ price, date: now }],
                        createdAt: now,
                        updatedAt: now
                    });
                }
                showToast("Product added to wishlist!", "success");
            }

            if (!state.categories.some(c => c.toLowerCase() === category.toLowerCase())) {
                state.categories.push(category);
            }
            saveLocal();
            closeModal("productModal");
            renderAll();
        } catch (err) {
            showToast(err.message || "Could not save product.", "error");
        }
    }

    async function deleteProduct(id) {
        try {
            if (backendOnline) {
                await apiRequest(`/api/products/${encodeURIComponent(id)}`, { method: "DELETE" });
            }
            state.products = state.products.filter(p => p.id !== id);
            saveLocal();
            renderAll();
            showToast("Product removed.", "success");
        } catch (err) {
            showToast(err.message || "Failed to remove product.", "error");
        }
    }

    async function saveQuickPrice(e) {
        e.preventDefault();
        const id = document.getElementById("priceProductId").value;
        const price = Number(document.getElementById("quickCurrentPrice").value);
        const targetRaw = document.getElementById("quickTargetPrice").value.trim();
        const targetPrice = targetRaw === "" ? null : Number(targetRaw);

        if (Number.isNaN(price) || price <= 0) {
            showToast("Enter a valid positive price.", "error");
            return;
        }
        if (targetPrice !== null && (Number.isNaN(targetPrice) || targetPrice <= 0)) {
            showToast("Target price must be positive or blank.", "error");
            return;
        }

        try {
            if (backendOnline) {
                const updated = await apiRequest(`/api/products/${encodeURIComponent(id)}`, {
                    method: "PUT",
                    body: JSON.stringify({ price, targetPrice, keepImage: true })
                });
                const idx = state.products.findIndex(p => p.id === id);
                if (idx !== -1) state.products[idx] = updated;
            } else {
                const idx = state.products.findIndex(p => p.id === id);
                if (idx !== -1) {
                    const prev = state.products[idx];
                    const history = Array.isArray(prev.priceHistory) ? [...prev.priceHistory] : [];
                    if (prev.price !== price) {
                        history.push({ price, date: new Date().toISOString() });
                    }
                    state.products[idx] = {
                        ...prev,
                        price,
                        targetPrice,
                        priceHistory: history.slice(-20),
                        updatedAt: new Date().toISOString()
                    };
                }
            }
            saveLocal();
            closeModal("priceModal");
            renderAll();

            const met = targetPrice !== null && price <= targetPrice;
            showToast(
                met ? "🎯 Price updated — target price met!" : "Price alert updated!",
                "success"
            );
        } catch (err) {
            showToast(err.message || "Could not update price.", "error");
        }
    }

    async function addCategory(e) {
        e.preventDefault();
        const input = document.getElementById("newCategoryInput");
        const name = input.value.trim();
        if (!name) return;

        if (state.categories.some(c => c.toLowerCase() === name.toLowerCase())) {
            showToast("That category already exists.", "error");
            return;
        }

        try {
            if (backendOnline) {
                const res = await apiRequest("/api/categories", {
                    method: "POST",
                    body: JSON.stringify({ name })
                });
                state.categories = res.categories;
            } else {
                state.categories.push(name);
            }
            input.value = "";
            saveLocal();
            renderAll();
            showToast(`Category "${name}" added!`, "success");
        } catch (err) {
            showToast(err.message || "Could not add category.", "error");
        }
    }

    async function renameCategoryPrompt(oldName) {
        const nextName = window.prompt(`Rename category "${oldName}" to:`, oldName);
        if (!nextName || !nextName.trim() || nextName.trim() === oldName) return;
        const clean = nextName.trim();

        try {
            if (backendOnline) {
                const res = await apiRequest(`/api/categories/${encodeURIComponent(oldName)}`, {
                    method: "PUT",
                    body: JSON.stringify({ name: clean })
                });
                state.categories = res.categories;
                state.products = res.products;
            } else {
                const idx = state.categories.findIndex(c => c.toLowerCase() === oldName.toLowerCase());
                if (idx !== -1) state.categories[idx] = clean;
                state.products.forEach(p => {
                    if (p.category.toLowerCase() === oldName.toLowerCase()) p.category = clean;
                });
            }
            saveLocal();
            renderAll();
            showToast(`Renamed to "${clean}".`, "success");
        } catch (err) {
            showToast(err.message || "Could not rename category.", "error");
        }
    }

    async function deleteCategory(name, reassign) {
        try {
            if (backendOnline) {
                const res = await apiRequest(
                    `/api/categories/${encodeURIComponent(name)}${reassign ? "?reassign=true" : ""}`,
                    { method: "DELETE" }
                );
                state.categories = res.categories;
                state.products = res.products;
            } else {
                state.categories = state.categories.filter(c => c.toLowerCase() !== name.toLowerCase());
                if (reassign) {
                    if (!state.categories.includes("General")) state.categories.push("General");
                    state.products.forEach(p => {
                        if (p.category.toLowerCase() === name.toLowerCase()) p.category = "General";
                    });
                }
            }
            saveLocal();
            renderAll();
            showToast(`Category "${name}" deleted.`, "success");
        } catch (err) {
            showToast(err.message || "Could not delete category.", "error");
        }
    }

    async function saveSettings(e) {
        e.preventDefault();
        const userName = document.getElementById("settingUserName").value.trim() || "User";
        const initials = (
            document.getElementById("settingInitials").value.trim() || userName.slice(0, 2)
        ).toUpperCase().slice(0, 2);
        const currency = document.getElementById("settingCurrency").value;
        const defaultSort = document.getElementById("settingDefaultSort").value;

        const payload = { userName, initials, currency, defaultSort };
        try {
            if (backendOnline) {
                state.settings = await apiRequest("/api/settings", {
                    method: "PUT",
                    body: JSON.stringify(payload)
                });
                if (currentUser) {
                    currentUser = { ...currentUser, name: userName, initials };
                    updateUserDisplays();
                }
            } else {
                state.settings = payload;
            }
            document.getElementById("sortPrice").value = state.settings.defaultSort;
            saveLocal();
            renderAll();
            showToast("Preferences saved!", "success");
        } catch (err) {
            showToast(err.message || "Could not save settings.", "error");
        }
    }

    async function handleLogout() {
        try {
            if (backendOnline && authToken) {
                await apiRequest("/api/auth/logout", { method: "POST" });
            }
        } catch {
            // ignore logout errors
        }
        authToken = "";
        currentUser = null;
        localStorage.removeItem(TOKEN_KEY);
        imageLookupAttempted.clear();
        closeMobileSidebar();
        showAuthScreen("authPanelLogin", "You have been signed out.", "success");
    }

    // Auth form handlers
    async function handleLoginPassword(e) {
        e.preventDefault();
        setAuthAlert("");
        const email = document.getElementById("loginEmail").value.trim();
        const password = document.getElementById("loginPassword").value;
        const btn = document.getElementById("loginSubmitBtn");
        btn.disabled = true;
        btn.textContent = "Signing in...";

        try {
            const res = await apiRequest("/api/auth/login", {
                method: "POST",
                skipAuth: true,
                body: JSON.stringify({ identifier: email, password })
            });
            await completeSignIn(res.token, res.user);
            showToast(`Welcome back, ${res.user.name}!`, "success");
        } catch (err) {
            if (err.status === 403 && err.data?.needsVerification) {
                openOtpStep({
                    target: err.data.target || err.data.email || email,
                    channel: err.data.channel || "email",
                    purpose: "verify",
                    deliveredVia: err.data.deliveredVia,
                    demoOtp: err.data.demoOtp,
                    expiresInSeconds: err.data.expiresInSeconds,
                    cooldownSeconds: err.data.cooldownSeconds,
                    backTab: "login",
                    message: err.data.message
                });
            } else {
                setAuthAlert(err.message || "Sign in failed.", "error");
            }
        } finally {
            btn.disabled = false;
            btn.textContent = "Sign In";
        }
    }

    async function handleLoginOtpRequest(e) {
        e.preventDefault();
        setAuthAlert("");
        const target =
            loginOtpChannel === "sms"
                ? document.getElementById("loginOtpPhone").value.trim()
                : document.getElementById("loginOtpEmail").value.trim();

        if (!target) {
            setAuthAlert(
                loginOtpChannel === "sms"
                    ? "Enter your registered mobile number."
                    : "Enter your registered Gmail / email address.",
                "error"
            );
            return;
        }

        const btn = document.getElementById("sendLoginOtpBtn");
        btn.disabled = true;
        btn.textContent = "Sending OTP...";

        try {
            const res = await apiRequest("/api/auth/login-otp/request", {
                method: "POST",
                skipAuth: true,
                body: JSON.stringify({ target, channel: loginOtpChannel })
            });
            openOtpStep({
                target: res.target || res.email,
                channel: res.channel,
                purpose: res.purpose,
                deliveredVia: res.deliveredVia,
                demoOtp: res.demoOtp,
                expiresInSeconds: res.expiresInSeconds,
                cooldownSeconds: res.cooldownSeconds,
                backTab: "login",
                message: res.message
            });
        } catch (err) {
            setAuthAlert(err.message || "Could not send login OTP.", "error");
        } finally {
            btn.disabled = false;
            btn.textContent = "Send Login OTP";
        }
    }

    async function handleRegister(e) {
        e.preventDefault();
        setAuthAlert("");
        const name = document.getElementById("regName").value.trim();
        const email = regChannel === "email" ? document.getElementById("regEmail").value.trim() : "";
        const phone = regChannel === "sms" ? document.getElementById("regPhone").value.trim() : "";
        const password = document.getElementById("regPassword").value;
        const confirm = document.getElementById("regConfirmPassword").value;

        if (password !== confirm) {
            setAuthAlert("Passwords do not match.", "error");
            return;
        }

        const btn = document.getElementById("registerSubmitBtn");
        btn.disabled = true;
        btn.textContent = "Sending OTP...";

        try {
            const res = await apiRequest("/api/auth/register", {
                method: "POST",
                skipAuth: true,
                body: JSON.stringify({ name, email, phone, password, channel: regChannel })
            });
            openOtpStep({
                target: res.target || res.email,
                channel: res.channel,
                purpose: "verify",
                deliveredVia: res.deliveredVia,
                demoOtp: res.demoOtp,
                expiresInSeconds: res.expiresInSeconds,
                cooldownSeconds: res.cooldownSeconds,
                backTab: "register",
                message: res.message
            });
        } catch (err) {
            setAuthAlert(err.message || "Registration failed.", "error");
        } finally {
            btn.disabled = false;
            btn.textContent = "Create Account & Send OTP";
        }
    }

    async function handleVerifyOtp(e) {
        e.preventDefault();
        setAuthAlert("");
        const otp = getOtpCode();
        if (otp.length !== 6) {
            setAuthAlert("Please enter all 6 digits of the OTP.", "error");
            return;
        }

        const btn = document.getElementById("verifyOtpBtn");
        btn.disabled = true;
        btn.textContent = "Verifying...";

        try {
            const res = await apiRequest("/api/auth/verify-otp", {
                method: "POST",
                skipAuth: true,
                body: JSON.stringify({
                    target: otpContext.target,
                    channel: otpContext.channel,
                    otp,
                    purpose: otpContext.purpose
                })
            });
            await completeSignIn(res.token, res.user);
            showToast(
                res.isNewAccount
                    ? `Account verified! Welcome to WishLink, ${res.user.name}.`
                    : `Welcome back, ${res.user.name}!`,
                "success"
            );
        } catch (err) {
            setAuthAlert(err.message || "OTP verification failed.", "error");
        } finally {
            btn.disabled = false;
            btn.textContent = "Verify & Continue";
        }
    }

    async function handleResendOtp() {
        setAuthAlert("");
        const btn = document.getElementById("resendOtpBtn");
        btn.disabled = true;

        try {
            const res = await apiRequest("/api/auth/resend-otp", {
                method: "POST",
                skipAuth: true,
                body: JSON.stringify({
                    target: otpContext.target,
                    channel: otpContext.channel,
                    purpose: otpContext.purpose
                })
            });
            otpContext.demoOtp = res.demoOtp || "";
            if (res.demoOtp) {
                document.getElementById("demoOtpBox").hidden = false;
                document.getElementById("demoOtpValue").textContent = res.demoOtp;
            } else {
                document.getElementById("demoOtpBox").hidden = true;
            }
            clearOtpInputs();
            startOtpTimers(res.expiresInSeconds || 300, res.cooldownSeconds || 30);
            setAuthAlert(res.message, "success");
        } catch (err) {
            setAuthAlert(err.message || "Could not resend OTP.", "error");
            btn.disabled = false;
        }
    }

    async function handleForgotRequest(e) {
        e.preventDefault();
        setAuthAlert("");
        const target =
            forgotChannel === "sms"
                ? document.getElementById("forgotPhone").value.trim()
                : document.getElementById("forgotEmail").value.trim();

        if (!target) {
            setAuthAlert(
                forgotChannel === "sms"
                    ? "Enter your account mobile number."
                    : "Enter your account Gmail / email address.",
                "error"
            );
            return;
        }

        const btn = document.getElementById("forgotSendOtpBtn");
        btn.disabled = true;
        btn.textContent = "Sending OTP...";

        try {
            const res = await apiRequest("/api/auth/forgot-password", {
                method: "POST",
                skipAuth: true,
                body: JSON.stringify({ target, channel: forgotChannel })
            });
            resetTarget = res.target || target;
            resetChannel = res.channel || forgotChannel;
            resetDemoOtp = res.demoOtp || "";
            document.getElementById("forgotRequestForm").hidden = true;
            document.getElementById("resetPasswordForm").hidden = false;
            document.getElementById("forgotSubtitle").textContent =
                `Enter the OTP sent to ${resetTarget} and choose a new password.`;
            const box = document.getElementById("resetDemoOtpBox");
            if (res.demoOtp) {
                box.hidden = false;
                document.getElementById("resetDemoOtpValue").textContent = res.demoOtp;
            } else {
                box.hidden = true;
            }
            setAuthAlert(res.message, "success");
        } catch (err) {
            setAuthAlert(err.message || "Could not send reset OTP.", "error");
        } finally {
            btn.disabled = false;
            btn.textContent = "Send Reset OTP";
        }
    }

    async function handleResetPassword(e) {
        e.preventDefault();
        setAuthAlert("");
        const otp = document.getElementById("resetOtpInput").value.trim();
        const newPassword = document.getElementById("resetNewPassword").value;
        const confirm = document.getElementById("resetConfirmPassword").value;

        if (newPassword !== confirm) {
            setAuthAlert("Passwords do not match.", "error");
            return;
        }

        const btn = document.getElementById("resetSaveBtn");
        btn.disabled = true;
        btn.textContent = "Resetting...";

        try {
            const res = await apiRequest("/api/auth/reset-password", {
                method: "POST",
                skipAuth: true,
                body: JSON.stringify({ target: resetTarget, channel: resetChannel, otp, newPassword })
            });
            document.getElementById("resetPasswordForm").reset();
            document.getElementById("resetPasswordForm").hidden = true;
            document.getElementById("forgotRequestForm").hidden = false;
            document.getElementById("loginEmail").value = resetTarget;
            showAuthPanel("authPanelLogin", true);
            setAuthAlert(res.message, "success");
        } catch (err) {
            setAuthAlert(err.message || "Could not reset password.", "error");
        } finally {
            btn.disabled = false;
            btn.textContent = "Reset Password";
        }
    }

    function wireOtpInputs() {
        const inputs = Array.from(document.querySelectorAll("#otpInputs input"));
        inputs.forEach((input, idx) => {
            input.addEventListener("input", () => {
                input.value = input.value.replace(/\D/g, "").slice(0, 1);
                if (input.value && idx < inputs.length - 1) {
                    inputs[idx + 1].focus();
                }
            });
            input.addEventListener("keydown", e => {
                if (e.key === "Backspace" && !input.value && idx > 0) {
                    inputs[idx - 1].focus();
                }
            });
            input.addEventListener("paste", e => {
                const pasted = (e.clipboardData || window.clipboardData)
                    .getData("text")
                    .replace(/\D/g, "")
                    .slice(0, 6);
                if (pasted.length === 6) {
                    e.preventDefault();
                    inputs.forEach((el, i) => (el.value = pasted[i] || ""));
                    inputs[5].focus();
                }
            });
        });
    }

    function exportBackup() {
        const blob = new Blob(
            [JSON.stringify({ app: "WishLink", exportedAt: new Date().toISOString(), ...state }, null, 2)],
            { type: "application/json" }
        );
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = "wishlink-backup.json";
        a.click();
        URL.revokeObjectURL(url);
        showToast("Backup downloaded!", "success");
    }

    async function handleImportFile(event) {
        const file = event.target.files?.[0];
        if (!file) return;
        try {
            const text = await file.text();
            const parsed = JSON.parse(text);
            if (!Array.isArray(parsed.products)) {
                throw new Error("Backup file does not contain a products list.");
            }
            if (backendOnline) {
                state = await apiRequest("/api/import", {
                    method: "POST",
                    body: JSON.stringify(parsed)
                });
            } else {
                state = {
                    products: parsed.products,
                    categories: Array.isArray(parsed.categories) ? parsed.categories : state.categories,
                    settings: { ...state.settings, ...(parsed.settings || {}) }
                };
            }
            imageLookupAttempted.clear();
            saveLocal();
            renderAll();
            showToast(`Imported ${state.products.length} product(s)!`, "success");
        } catch (err) {
            showToast(err.message || "Invalid JSON backup file.", "error");
        } finally {
            event.target.value = "";
        }
    }

    async function resetSampleData() {
        try {
            if (backendOnline) {
                state = await apiRequest("/api/reset", { method: "POST" });
            } else {
                state = getDefaultState();
            }
            imageLookupAttempted.clear();
            saveLocal();
            renderAll();
            showToast("Sample data restored.", "success");
        } catch (err) {
            showToast(err.message || "Failed to reset data.", "error");
        }
    }

    // Modals
    function openProductModal(product = null) {
        const suggestions = document.getElementById("imageSuggestions");
        suggestions.hidden = true;
        suggestions.textContent = "";

        if (product) {
            document.getElementById("productModalTitle").textContent = "Edit Product";
            document.getElementById("saveProductBtn").textContent = "Save Changes";
            document.getElementById("productId").value = product.id;
            document.getElementById("productName").value = product.name || "";
            document.getElementById("productPrice").value = product.price ?? "";
            document.getElementById("productTargetPrice").value = product.targetPrice ?? "";
            document.getElementById("productCategory").value = product.category || "";
            document.getElementById("productPriority").value = product.priority || "medium";
            document.getElementById("productUrl").value = product.url || "";
            document.getElementById("productImage").value = product.image || "";
            document.getElementById("productNotes").value = product.notes || "";
        } else {
            document.getElementById("productModalTitle").textContent = "Add Product";
            document.getElementById("saveProductBtn").textContent = "Add Product";
            document.getElementById("productForm").reset();
            document.getElementById("productId").value = "";
            document.getElementById("productPriority").value = "medium";
        }
        document.getElementById("productModal").hidden = false;
        document.getElementById("productName").focus();
    }

    function openPriceModal(product) {
        document.getElementById("priceProductId").value = product.id;
        document.getElementById("priceProductLabel").textContent = product.name;
        document.getElementById("quickCurrentPrice").value = product.price ?? "";
        document.getElementById("quickTargetPrice").value = product.targetPrice ?? "";
        document.getElementById("priceModal").hidden = false;
        document.getElementById("quickCurrentPrice").focus();
    }

    function openConfirmModal(title, message, onConfirm) {
        document.getElementById("confirmTitle").textContent = title;
        document.getElementById("confirmMessage").textContent = message;
        confirmCallback = onConfirm;
        document.getElementById("confirmModal").hidden = false;
    }

    function closeModal(id) {
        document.getElementById(id).hidden = true;
    }

    async function handleFindImages() {
        const query = document.getElementById("productName").value.trim();
        if (!query) {
            showToast("Enter a product name first.", "error");
            return;
        }
        if (!backendOnline) {
            showToast("Start the backend server to search product images.", "error");
            return;
        }

        const btn = document.getElementById("fetchImageBtn");
        btn.disabled = true;
        btn.textContent = "Searching...";

        const box = document.getElementById("imageSuggestions");
        box.textContent = "";
        const results = await fetchImagesForQuery(query);
        btn.disabled = false;
        btn.textContent = "Find Image";

        if (results.length === 0) {
            box.hidden = true;
            showToast("No images found. You can paste an image URL instead.", "error");
            return;
        }

        box.hidden = false;
        results.slice(0, 6).forEach(item => {
            const url = safeUrl(item.image);
            if (!url) return;
            const opt = document.createElement("button");
            opt.type = "button";
            opt.className = "img-option";
            opt.title = item.name || "Select image";

            const img = document.createElement("img");
            img.src = url;
            img.alt = item.name || query;
            opt.appendChild(img);

            opt.onclick = () => {
                document.getElementById("productImage").value = url;
                box.querySelectorAll(".img-option").forEach(o => o.classList.remove("selected"));
                opt.classList.add("selected");
            };
            box.appendChild(opt);
        });
    }

    function clearFilters() {
        document.getElementById("search").value = "";
        document.getElementById("categoryFilter").value = "all";
        document.getElementById("priorityFilter").value = "all";
        document.getElementById("sortPrice").value = state.settings.defaultSort || "default";
        renderWishlist();
    }

    // Event Wiring
    document.querySelectorAll(".nav-link").forEach(link => {
        link.addEventListener("click", e => {
            e.preventDefault();
            switchView(link.dataset.view);
        });
    });

    document.querySelectorAll("[data-go-view]").forEach(btn => {
        btn.addEventListener("click", () => switchView(btn.dataset.goView));
    });

    document.getElementById("profileAvatar").addEventListener("click", () => switchView("settings"));
    document.getElementById("menuToggle").addEventListener("click", openMobileSidebar);
    document.getElementById("sidebarClose").addEventListener("click", closeMobileSidebar);
    document.getElementById("mobileBackdrop").addEventListener("click", closeMobileSidebar);

    document.getElementById("topAddBtn").addEventListener("click", () => openProductModal());
    document.getElementById("welcomeAddBtn").addEventListener("click", () => openProductModal());
    document.getElementById("wishlistAddBtn").addEventListener("click", () => openProductModal());
    document.getElementById("trackerAddBtn").addEventListener("click", () => openProductModal());

    document.getElementById("search").addEventListener("input", renderWishlist);
    document.getElementById("categoryFilter").addEventListener("change", renderWishlist);
    document.getElementById("priorityFilter").addEventListener("change", renderWishlist);
    document.getElementById("sortPrice").addEventListener("change", renderWishlist);
    document.getElementById("clearFiltersBtn").addEventListener("click", clearFilters);

    document.querySelectorAll(".tab-btn").forEach(btn => {
        btn.addEventListener("click", () => {
            trackerFilter = btn.dataset.trackerFilter;
            renderTracker();
        });
    });

    document.getElementById("productForm").addEventListener("submit", saveProductFromModal);
    document.getElementById("priceForm").addEventListener("submit", saveQuickPrice);
    document.getElementById("addCategoryForm").addEventListener("submit", addCategory);
    document.getElementById("settingsForm").addEventListener("submit", saveSettings);
    document.getElementById("fetchImageBtn").addEventListener("click", handleFindImages);

    document.getElementById("exportDataBtn").addEventListener("click", exportBackup);
    document.getElementById("importDataBtn").addEventListener("click", () =>
        document.getElementById("importFileInput").click()
    );
    document.getElementById("importFileInput").addEventListener("change", handleImportFile);
    document.getElementById("resetDataBtn").addEventListener("click", () =>
        openConfirmModal(
            "Reset Sample Data",
            "This replaces your current wishlist with the 3 default sample products. Continue?",
            resetSampleData
        )
    );

    document.getElementById("confirmOkBtn").addEventListener("click", () => {
        const fn = confirmCallback;
        confirmCallback = null;
        closeModal("confirmModal");
        if (fn) fn();
    });

    document.querySelectorAll("[data-close-modal]").forEach(btn => {
        btn.addEventListener("click", () => closeModal(btn.dataset.closeModal));
    });

    document.querySelectorAll(".modal-overlay").forEach(overlay => {
        overlay.addEventListener("click", e => {
            if (e.target === overlay) overlay.hidden = true;
        });
    });

    document.addEventListener("keydown", e => {
        if (e.key === "Escape") {
            document.querySelectorAll(".modal-overlay").forEach(o => (o.hidden = true));
            closeMobileSidebar();
        }
    });

    // Auth event wiring
    document.querySelectorAll(".auth-tab").forEach(tab => {
        tab.addEventListener("click", () => {
            showAuthPanel(
                tab.dataset.authTab === "register" ? "authPanelRegister" : "authPanelLogin",
                true
            );
        });
    });

    document.getElementById("loginModePasswordBtn").addEventListener("click", () => {
        setAuthAlert("");
        document.getElementById("loginModePasswordBtn").classList.add("active");
        document.getElementById("loginModeOtpBtn").classList.remove("active");
        document.getElementById("loginPasswordForm").hidden = false;
        document.getElementById("loginOtpRequestForm").hidden = true;
    });

    document.getElementById("loginModeOtpBtn").addEventListener("click", () => {
        setAuthAlert("");
        document.getElementById("loginModeOtpBtn").classList.add("active");
        document.getElementById("loginModePasswordBtn").classList.remove("active");
        document.getElementById("loginPasswordForm").hidden = true;
        document.getElementById("loginOtpRequestForm").hidden = false;
    });

    document.querySelectorAll("[data-login-channel]").forEach(btn => {
        btn.addEventListener("click", () => setLoginOtpChannel(btn.dataset.loginChannel));
    });
    document.querySelectorAll("[data-reg-channel]").forEach(btn => {
        btn.addEventListener("click", () => setRegChannel(btn.dataset.regChannel));
    });
    document.querySelectorAll("[data-forgot-channel]").forEach(btn => {
        btn.addEventListener("click", () => setForgotChannel(btn.dataset.forgotChannel));
    });

    document.getElementById("openForgotBtn").addEventListener("click", () => {
        const currentId = document.getElementById("loginEmail").value.trim();
        if (currentId && !currentId.includes("@")) {
            setForgotChannel("sms");
            document.getElementById("forgotPhone").value = currentId;
        } else {
            setForgotChannel("email");
            document.getElementById("forgotEmail").value = currentId;
        }
        document.getElementById("forgotRequestForm").hidden = false;
        document.getElementById("resetPasswordForm").hidden = true;
        document.getElementById("forgotSubtitle").textContent =
            "Choose Gmail or Mobile Number to receive a 6-digit reset OTP.";
        showAuthPanel("authPanelForgot", false);
    });

    document.getElementById("forgotBackBtn").addEventListener("click", () => showAuthPanel("authPanelLogin", true));
    document.getElementById("resetCancelBtn").addEventListener("click", () => showAuthPanel("authPanelLogin", true));
    document.getElementById("otpBackBtn").addEventListener("click", () => {
        clearOtpTimers();
        showAuthPanel(otpContext.backTab === "register" ? "authPanelRegister" : "authPanelLogin", true);
    });

    document.getElementById("autoFillOtpBtn").addEventListener("click", () => {
        if (!otpContext.demoOtp) return;
        const inputs = Array.from(document.querySelectorAll("#otpInputs input"));
        otpContext.demoOtp.split("").forEach((digit, i) => {
            if (inputs[i]) inputs[i].value = digit;
        });
        if (inputs[5]) inputs[5].focus();
    });

    document.getElementById("autoFillResetOtpBtn").addEventListener("click", () => {
        if (resetDemoOtp) {
            document.getElementById("resetOtpInput").value = resetDemoOtp;
        }
    });

    document.getElementById("loginPasswordForm").addEventListener("submit", handleLoginPassword);
    document.getElementById("loginOtpRequestForm").addEventListener("submit", handleLoginOtpRequest);
    document.getElementById("registerForm").addEventListener("submit", handleRegister);
    document.getElementById("verifyOtpForm").addEventListener("submit", handleVerifyOtp);
    document.getElementById("resendOtpBtn").addEventListener("click", handleResendOtp);
    document.getElementById("forgotRequestForm").addEventListener("submit", handleForgotRequest);
    document.getElementById("resetPasswordForm").addEventListener("submit", handleResetPassword);

    document.getElementById("sidebarLogoutBtn").addEventListener("click", () =>
        openConfirmModal("Sign Out", "Are you sure you want to sign out of WishLink?", handleLogout)
    );
    document.getElementById("settingsLogoutBtn").addEventListener("click", () =>
        openConfirmModal("Sign Out", "Are you sure you want to sign out of WishLink?", handleLogout)
    );

    wireOtpInputs();

    // Boot
    initializeState();
})();
