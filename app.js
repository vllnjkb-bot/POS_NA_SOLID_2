const seed = {
      categories: [],
      customers: [],
      employees: [],
    };
    const storageKey = "brew-heaven-pos-demo-v1";
    const roleViews = {
      Manager: ["dashboard", "inventory", "catalog", "sales", "customers", "team", "operations", "reports", "analytics", "settings"],
      Cashier: ["inventory", "pos", "catalog", "sales", "operations", "customers"]
    };
    let data;
    try {
      const saved = localStorage.getItem(storageKey);
      data = saved ? JSON.parse(saved) : structuredClone(seed);
      if (!data || typeof data !== "object") throw new Error("Invalid saved data");
    } catch (error) {
      console.warn("Saved local POS settings could not be loaded; using empty defaults.", error);
      data = structuredClone(seed);
    }
    data.products = [];
    data.ingredients = [];
    data.transactions = [];
    data.categories = [];
    data.customers = normalizeCustomers(Array.isArray(data.customers) ? data.customers : structuredClone(seed.customers));
    data.employees = (Array.isArray(data.employees) ? data.employees : structuredClone(seed.employees))
      .filter(employee => employee && employee.role === "Cashier" && employee.active !== false && typeof employee.name === "string" && employee.name.trim())
      .map((employee, index) => ({
        id: String(employee.id || `cashier-${index + 1}`),
        name: employee.name.trim(),
        role: "Cashier",
        active: true
      }));
    data.sales = 0;
    data.orders = 0;
    data.cashMovements = Array.isArray(data.cashMovements) ? data.cashMovements : [];
    data.shiftHistory = Array.isArray(data.shiftHistory) ? data.shiftHistory : [];
    data.activity = Array.isArray(data.activity) ? data.activity.filter(entry => !["Demo sign in", "Demo sign out"].includes(entry.action)) : [];
    data.settings = { businessName: "Brew Heaven", businessAddress: "Makati City · Branch 01", taxRate: 12, currency: "PHP", ...(data.settings || {}) };
    data.register = data.register || { cash: 1000, shift: null, shiftCashSales: 0 };
    if (typeof data.register.cash !== "number") data.register.cash = 1000;
    if (typeof data.register.shiftCashSales !== "number") data.register.shiftCashSales = 0;
    if (typeof data.register.shiftSales !== "number") data.register.shiftSales = 0;
    if (typeof data.register.shiftTransactions !== "number") data.register.shiftTransactions = 0;
    let discountRates = null;
    let firebaseApiPromise = null;
    let firebaseUnsubscribers = [];
    let productsLoaded = false;
    let inventoryLoaded = false;
    let discountsLoaded = false;
    let previousLowIngredientIds = null;
    let cart = {};
    let currentCategory = "All items";
    let currentUser = null;
    let selectedLoginRole = null;
    let editingProductId = null;
    let activeAction = null;
    const peso = value => new Intl.NumberFormat("en-PH", {
      style: "currency",
      currency: data.settings.currency || "PHP",
      minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
      maximumFractionDigits: 2
    }).format(value);
    const byId = id => document.getElementById(id);
    const installAppButtons = [...document.querySelectorAll("[data-install-app]")];
    const isAppleMobile = /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
      (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    let deferredInstallPrompt = null;
    const isInstalledApp = () => window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
    const updateInstallAppButtons = () => {
      const visible = !isInstalledApp() && (isAppleMobile || Boolean(deferredInstallPrompt));
      installAppButtons.forEach(button => { button.hidden = !visible; });
    };
    window.addEventListener("beforeinstallprompt", event => {
      event.preventDefault();
      deferredInstallPrompt = event;
      updateInstallAppButtons();
    });
    window.addEventListener("appinstalled", () => {
      deferredInstallPrompt = null;
      updateInstallAppButtons();
    });
    installAppButtons.forEach(button => button.addEventListener("click", async () => {
      if (deferredInstallPrompt) {
        const installPrompt = deferredInstallPrompt;
        deferredInstallPrompt = null;
        try {
          await installPrompt.prompt();
          await installPrompt.userChoice;
          updateInstallAppButtons();
        } catch (error) {
          console.error("Could not start the app installation prompt.", error);
          updateInstallAppButtons();
        }
        return;
      }
      if (isAppleMobile) {
        window.alert("To install on iPhone or iPad, open this page in Safari, tap Share, then choose Add to Home Screen.");
      }
    }));
    updateInstallAppButtons();
    if ("serviceWorker" in navigator && window.isSecureContext && location.protocol !== "file:") {
      window.addEventListener("load", () => {
        navigator.serviceWorker.register("./service-worker.js").catch(error => {
          console.error("Could not register the POS service worker.", error);
        });
      });
    }
    const themeStorageKey = "brew-heaven-theme";
    function applyTheme(theme) {
      const isDark = theme === "dark";
      document.documentElement.dataset.theme = isDark ? "dark" : "light";
      document.querySelectorAll(".theme-toggle").forEach(button => {
        button.setAttribute("aria-pressed", String(isDark));
        button.setAttribute("aria-label", `Switch to ${isDark ? "light" : "dark"} mode`);
        button.querySelector(".theme-toggle-label").textContent = isDark ? "Light mode" : "Dark mode";
      });
      const themeColor = document.querySelector('meta[name="theme-color"]');
      if (themeColor) themeColor.content = isDark ? "#151c17" : "#f6f4ef";
    }
    let activeTheme = "light";
    try {
      activeTheme = localStorage.getItem(themeStorageKey) === "dark" ? "dark" : "light";
    } catch (error) {
      console.warn("Could not read the saved color theme.", error);
    }
    applyTheme(activeTheme);
    document.querySelectorAll(".theme-toggle").forEach(button => button.addEventListener("click", () => {
      activeTheme = activeTheme === "dark" ? "light" : "dark";
      applyTheme(activeTheme);
      try {
        localStorage.setItem(themeStorageKey, activeTheme);
      } catch (error) {
        console.warn("Could not save the selected color theme.", error);
        toast("Theme changed, but couldn't be saved for next time.");
      }
    }));
    // Shift guard: Cashier POS ay hindi gagana kung wala pang open shift.

    const isShiftOpen = () => Boolean(data.register && data.register.shift);

    // Stock values and recipe amounts use the same units stored in Firebase.
    function getIngredientStock(item) {
      const stockCount = Math.max(0, Number(item.stock) || 0);
      const reorderLevel = Math.max(0, Number(item.reorderLevel) || 0);
      const percentage = reorderLevel > 0 ? Math.min(100, Math.round(stockCount / reorderLevel * 100)) : (stockCount > 0 ? 100 : 0);
      const status = reorderLevel <= 0
        ? (stockCount <= 0 ? "red" : "green")
        : stockCount <= reorderLevel / 2
          ? "red"
          : stockCount <= reorderLevel
            ? "orange"
            : "green";
      return { stockCount, percentage, status };
    }

    // Ito lang ang text formatter para hindi mawawala ang 10, 20, at decimal stock count.
    const formatStockCount = (count) => {
      const numeric = Number(count);
      if (!Number.isFinite(numeric)) return "0";
      return Number.isInteger(numeric)
        ? String(numeric)
        : numeric.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
    };
    
    const lowIngredients = () => data.ingredients.filter(item => getIngredientStock(item).status !== "green");
    async function getFirebaseApi() {
      if (!firebaseApiPromise) {
        firebaseApiPromise = Promise.all([
          import("./firebase.js"),
          import("https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js"),
          import("https://www.gstatic.com/firebasejs/11.10.0/firebase-database.js")
        ]).then(([firebase, authSdk, databaseSdk]) => ({ ...firebase, authSdk, databaseSdk }))
          .catch(error => {
            firebaseApiPromise = null;
            throw error;
          });
      }
      return firebaseApiPromise;
    }
    function firebaseErrorMessage(error, action) {
      const code = error && error.code ? String(error.code).toLowerCase() : "";
      if (code.includes("permission-denied") || String(error && error.message || "").toLowerCase().includes("permission denied")) {
        return `Firebase denied permission to ${action}. Check the Realtime Database Rules for your role.`;
      }
      if (code.includes("network")) return `Could not ${action}: check your internet connection.`;
      if (code.includes("unauthenticated")) return `Sign in again before trying to ${action}.`;
      return `Could not ${action}: ${error && error.message ? error.message : "unknown Firebase error"}`;
    }
    function localDateKey(date) {
      const year = date.getFullYear();
      const month = String(date.getMonth() + 1).padStart(2, "0");
      const day = String(date.getDate()).padStart(2, "0");
      return `${year}-${month}-${day}`;
    }
    function normalizeFirebaseOrder(id, record) {
      const items = Object.entries(record.items || {}).map(([productId, item]) => {
        const product = data.products.find(entry => entry.id === productId);
        const quantity = Number(item.qty) || 0;
        return {
          productId,
          name: String(item.name || (product && product.name) || "Product"),
          price: Number(item.price) || 0,
          quantity,
          recipe: { ...((product && product.recipe) || {}) }
        };
      });
      const createdAt = Number(record.createdAt) || Date.parse(record.createdAt) || Date.now();
      return {
        id,
        date: new Date(createdAt).toISOString(),
        dateKey: String(record.dateKey || ""),
        monthKey: String(record.monthKey || ""),
        items: items.map(item => `${item.name} × ${item.quantity}`).join(", "),
        cart: items,
        type: "Sale",
        total: Number(record.total) || 0,
        subtotal: Number(record.subtotal) || 0,
        discount: Number(record.discountAmount) || 0,
        discountType: String(record.discountType || "none"),
        discountPercent: Number(record.discountPercent) || 0,
        payment: "Cash",
        cashReceived: Number(record.cashReceived) || 0,
        change: Number(record.change) || 0,
        status: "Completed",
        customerId: String(record.customerId || ""),
        customerName: String(record.customerName || "Name not recorded"),
        cashierId: String(record.cashierUid || ""),
        cashierName: String(record.cashierName || record.cashierUid || ""),
        shiftCashier: String(record.shiftCashier || "")
      };
    }
    function stopFirebaseListeners(clearData) {
      firebaseUnsubscribers.forEach(unsubscribe => unsubscribe());
      firebaseUnsubscribers = [];
      productsLoaded = false;
      inventoryLoaded = false;
      discountsLoaded = false;
      previousLowIngredientIds = null;
      if (clearData) {
        data.products = [];
        data.ingredients = [];
        data.transactions = [];
        data.categories = [];
        discountRates = null;
        ["salesOverviewChartInstance", "salesReportChartInstance"].forEach(key => {
          if (window[key]) {
            window[key].destroy();
            delete window[key];
          }
        });
      }
    }
    function normalizeRegister(value) {
      const register = value && typeof value === "object" ? value : {};
      return {
        cash: Number.isFinite(Number(register.cash)) ? Number(register.cash) : 1000,
        shift: register.shift && typeof register.shift === "object" ? register.shift : null,
        shiftCashSales: Number(register.shiftCashSales) || 0,
        shiftSales: Number(register.shiftSales) || 0,
        shiftTransactions: Number(register.shiftTransactions) || 0,
        shiftHistory: register.shiftHistory && typeof register.shiftHistory === "object" ? register.shiftHistory : {},
        cashMovements: register.cashMovements && typeof register.cashMovements === "object" ? register.cashMovements : {}
      };
    }
    function applyRegister(value) {
      data.register = normalizeRegister(value);
      data.cashMovements = Object.values(data.register.cashMovements)
        .filter(movement => movement && typeof movement === "object")
        .sort((a, b) => Number(b.time) - Number(a.time));
      data.shiftHistory = Object.values(data.register.shiftHistory)
        .filter(shift => shift && typeof shift === "object")
        .sort((a, b) => Number(b.endedAt) - Number(a.endedAt));
    }
    async function migrateLocalCashiers(database, databaseSdk, localCashiers) {
      const markerRef = databaseSdk.ref(database, "CashierRosterMigrationComplete");
      const markerSnapshot = await databaseSdk.get(markerRef);
      if (markerSnapshot.exists()) return;

      const cashiersRef = databaseSdk.ref(database, "Cashiers");
      const snapshot = await databaseSdk.get(cashiersRef);
      const remoteCashiers = snapshot.val() || {};
      const knownNames = new Set(Object.values(remoteCashiers)
        .filter(cashier => cashier && typeof cashier.name === "string")
        .map(cashier => cashier.name.trim().toLowerCase()));

      for (const cashier of localCashiers) {
        const name = cashier.name.trim();
        const nameKey = name.toLowerCase();
        if (knownNames.has(nameKey)) continue;
        const cashierRef = databaseSdk.push(cashiersRef);
        await databaseSdk.set(cashierRef, {
          name,
          role: "Cashier",
          active: true,
          addedBy: currentUser.username,
          addedByUid: currentUser.firebaseUid,
          addedAt: Date.now(),
          source: "local-migration"
        });
        knownNames.add(nameKey);
      }

      if (localCashiers.length || Object.keys(remoteCashiers).length) {
        await databaseSdk.set(markerRef, true);
      }
    }
    async function migrateLocalCustomers(database, databaseSdk, customers) {
      const legacyCustomers = customers.filter(customer => customer && customer.id !== "walk-in"
        && typeof customer.name === "string" && customer.name.trim());
      if (!legacyCustomers.length) return;

      const customersRef = databaseSdk.ref(database, "Customers");
      const snapshot = await databaseSdk.get(customersRef);
      const remoteCustomers = snapshot.val() || {};
      const knownNames = new Set(Object.values(remoteCustomers)
        .filter(customer => customer && typeof customer.name === "string")
        .map(customer => normalizeCustomerName(customer.name)));

      for (const customer of legacyCustomers) {
        const name = customer.name.trim().replace(/\s+/g, " ");
        const nameKey = normalizeCustomerName(name);
        if (knownNames.has(nameKey)) continue;
        if (name.length > 60) throw new Error("An existing customer name is longer than the 60-character limit.");
        const customerId = getCustomerDatabaseKey(name);
        const result = await databaseSdk.runTransaction(
          databaseSdk.ref(database, `Customers/${customerId}`),
          currentValue => currentValue || {
            name,
            nameKey,
            favoriteProductId: String(customer.favoriteProductId || "")
          },
          { applyLocally: false }
        );
        const savedCustomer = result.snapshot.val();
        if (!result.committed || !savedCustomer || normalizeCustomerName(savedCustomer.name) !== nameKey) {
          throw new Error("Could not migrate an existing customer record.");
        }
        knownNames.add(nameKey);
      }
    }
    async function startFirebaseListeners(role) {
      const localCustomers = data.customers;
      const localCashiers = data.employees;
      stopFirebaseListeners(true);
      const { database, databaseSdk } = await getFirebaseApi();
      if (role === "Manager") {
        try {
          await migrateLocalCashiers(database, databaseSdk, localCashiers);
        } catch (error) {
          console.error("Could not import browser-saved cashiers to Firebase.", error);
          toast(firebaseErrorMessage(error, "import saved cashier names"));
        }
      }
      try {
        await migrateLocalCustomers(database, databaseSdk, localCustomers);
      } catch (error) {
        console.error("Could not migrate browser-saved customers to Firebase.", error);
        toast(firebaseErrorMessage(error, "sync existing customers"));
      }
      const listen = (path, receive, constraints = []) => {
        const reference = databaseSdk.ref(database, path);
        const target = constraints.length ? databaseSdk.query(reference, ...constraints) : reference;
        firebaseUnsubscribers.push(databaseSdk.onValue(
          target,
          snapshot => receive(snapshot.val()),
          error => toast(firebaseErrorMessage(error, `read ${path}`))
        ));
      };
      listen("Products", value => {
        data.products = Object.entries(value || {}).filter(([, product]) => product && typeof product === "object").map(([id, product]) => ({
          id,
          name: String(product.name || ""),
          category: String(product.category || ""),
          price: Number(product.price) || 0,
          emoji: String(product.emoji || "☕"),
          active: product.active !== false,
          recipe: product.recipe && typeof product.recipe === "object" ? product.recipe : {}
        }));
        data.categories = [...new Set(data.products.map(product => product.category).filter(Boolean))].sort();
        productsLoaded = true;
        data.transactions = data.transactions.map(order => ({
          ...order,
          cart: order.cart.map(line => {
            const product = data.products.find(item => item.id === line.productId);
            return { ...line, recipe: { ...((product && product.recipe) || line.recipe || {}) } };
          })
        }));
        renderAll();
      });
      listen("Customers", value => {
        data.customers = normalizeCustomers(Object.entries(value || {})
          .filter(([, customer]) => customer && typeof customer === "object")
          .map(([id, customer]) => ({ id, ...customer })));
        renderCustomers();
      });
      listen("Cashiers", value => {
        data.employees = Object.entries(value || {})
          .filter(([, cashier]) => cashier && typeof cashier === "object" && cashier.active !== false && typeof cashier.name === "string")
          .map(([id, cashier]) => ({
            id,
            name: cashier.name.trim(),
            role: "Cashier",
            active: true,
            addedBy: String(cashier.addedBy || ""),
            addedByUid: String(cashier.addedByUid || ""),
            addedAt: Number(cashier.addedAt) || 0,
            source: String(cashier.source || "")
          }));
        save();
        renderTeam();
        renderPosShiftGuard();
      });
      listen("Register", value => {
        applyRegister(value);
        save();
        renderAll();
      });
      if (role === "Manager") {
        listen("Activity", value => {
          data.activity = Object.values(value || {})
            .filter(entry => entry && typeof entry === "object")
            .sort((a, b) => Number(b.time) - Number(a.time));
          renderOperations();
        }, [databaseSdk.limitToLast(100)]);
      }
      listen("Inventory", value => {
        const previousIds = previousLowIngredientIds;
        data.ingredients = Object.entries(value || {}).filter(([, ingredient]) => ingredient && typeof ingredient === "object").map(([id, ingredient]) => ({
          id,
          name: String(ingredient.name || ""),
          unit: String(ingredient.unit || ""),
          stock: Math.max(0, Number(ingredient.stock) || 0),
          reorderLevel: Math.max(0, Number(ingredient.reorderLevel) || 0)
        }));
        inventoryLoaded = true;
        const currentLow = new Set(lowIngredients().map(item => item.id));
        const newLow = [...currentLow].filter(id => !previousIds || !previousIds.has(id));
        previousLowIngredientIds = currentLow;
        if (newLow.length) {
          const names = newLow.map(id => data.ingredients.find(item => item.id === id).name);
          toast(`Low stock alert: ${names.join(", ")}.`);
        }
        renderAll();
      });
      listen("Settings/discounts", value => {
        const rates = value && typeof value === "object" ? value : {};
        const validRate = rate => typeof rate === "number" && Number.isFinite(rate) && rate >= 0 && rate <= 1 ? rate : null;
        discountRates = {
          pwd: validRate(rates.pwd),
          senior: validRate(rates.senior)
        };
        discountsLoaded = true;
        renderCart();
        if (byId("paymentModal").classList.contains("open")) updatePaymentTotal();
      });
      const receiveOrders = value => {
        data.transactions = Object.entries(value || {})
          .filter(([, order]) => order && typeof order === "object")
          .map(([id, order]) => normalizeFirebaseOrder(id, order))
          .sort((a, b) => new Date(b.date) - new Date(a.date));
        data.sales = data.transactions.reduce((sum, order) => sum + order.total, 0);
        data.orders = data.transactions.length;
        renderAll();
      };
      if (role === "Manager" || role === "Cashier") {
        listen("Orders", receiveOrders);
      }
    }
    function canAccessView(view) {
      return Boolean(currentUser && roleViews[currentUser.role] && roleViews[currentUser.role].includes(view));
    }
    async function authenticateUser(username, password, role) {
      if (role === "Manager" || role === "Cashier") {
        try {
          const { auth, database, authSdk, databaseSdk } = await getFirebaseApi();
          const credential = await authSdk.signInWithEmailAndPassword(auth, username, password);
          const userSnapshot = await databaseSdk.get(databaseSdk.ref(database, `Users/${credential.user.uid}`));
          if (!userSnapshot.exists()) {
            await authSdk.signOut(auth);
            return { error: "This Firebase account has no Users/<uid> profile." };
          }
          const account = userSnapshot.val();
          const accountRole = String(account.role || "").trim().toLowerCase();
          if (accountRole !== role.toLowerCase()) {
            await authSdk.signOut(auth);
            return { error: `This account does not have the ${role} role.` };
          }
          if (!["manager", "cashier"].includes(accountRole)) {
            await authSdk.signOut(auth);
            return { error: "This Firebase account has an unsupported role." };
          }
          return {
            username: account.email || credential.user.email || username,
            role,
            firebaseUid: credential.user.uid
          };
        } catch (error) {
          const code = error && error.code ? String(error.code).toLowerCase() : "";
          if (code.includes("permission-denied") || code.includes("PERMISSION_DENIED")) {
            try {
              const { auth, authSdk } = await getFirebaseApi();
              await authSdk.signOut(auth);
            } catch (signOutError) {
              console.error("Could not clear Firebase auth after profile access was denied.", signOutError);
            }
          }
          if (code.includes("invalid-credential") || code.includes("wrong-password") || code.includes("user-not-found")) {
            return { error: `The Firebase ${role} email or password is incorrect.` };
          }
          if (code.includes("invalid-email")) {
            return { error: `Enter the Firebase ${role} email in the Username field.` };
          }
          if (code.includes("network")) {
            return { error: "Could not connect to Firebase. Check your internet connection." };
          }
          if (code.includes("permission-denied")) return { error: "Firebase denied access to the Users profile. Check the Users read rule." };
          return { error: error.message || `Firebase ${role} sign-in failed.` };
        }
      }
      return null;
    }
    function requireRole(role) {
      if (!currentUser || currentUser.role !== role) {
        toast(currentUser ? "You don't have permission to do that." : "Please sign in first.");
        return false;
      }
      return true;
    }
    function requireProductManager() {
      if (!currentUser || !["Manager", "Cashier"].includes(currentUser.role)) {
        toast(currentUser ? "You don't have permission to do that." : "Please sign in first.");
        return false;
      }
      return true;
    }
    function save() {
      const localData = { ...data };
      delete localData.products;
      delete localData.ingredients;
      delete localData.transactions;
      delete localData.sales;
      delete localData.orders;
      localStorage.setItem(storageKey, JSON.stringify(localData));
    }
    function logActivity(action, details, employeeName) {
      if (!currentUser) return;
      const entry = {
        time: Date.now(),
        employee: employeeName || currentUser.username,
        actor: currentUser.username,
        actorUid: currentUser.firebaseUid,
        action,
        details
      };
      data.activity.unshift(entry);
      data.activity = data.activity.slice(0, 100);
      if (!currentUser.firebaseUid) return Promise.resolve();
      return (async () => {
        try {
          const { database, databaseSdk } = await getFirebaseApi();
          await databaseSdk.set(databaseSdk.push(databaseSdk.ref(database, "Activity")), entry);
        } catch (error) {
          console.error("Could not save the activity record to Firebase.", error);
          toast(firebaseErrorMessage(error, "record activity"));
        }
      })();
    }
    const escapeHtml = value => String(value).replace(/[&<>"']/g, character => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[character]);
    function createId(name, collection) {
      const base = String(name).normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "item";
      let id = `${base}-${Date.now().toString(36)}`;
      let suffix = 1;
      while (collection.some(item => item.id === id)) id = `${base}-${Date.now().toString(36)}-${suffix++}`;
      return id;
    }
    function normalizeCustomers(customers) {
      return customers.filter(customer => customer && typeof customer.name === "string" && customer.name.trim()).map((customer, index) => {
        const favorite = data.products.find(product => product.id === customer.favoriteProductId)
          || data.products.find(product => product.name.toLowerCase() === String(customer.favoriteDrink || "").toLowerCase());
        return {
          id: String(customer.id || `customer-${index + 1}`),
          name: customer.name.trim(),
          favoriteProductId: favorite ? favorite.id : String(customer.favoriteProductId || "")
        };
      });
    }
    function normalizeCustomerName(name) {
      return String(name || "").trim().replace(/\s+/g, " ").toLowerCase();
    }
    function getCustomerDatabaseKey(name) {
      return encodeURIComponent(normalizeCustomerName(name)).replace(/\./g, "%2E");
    }
    function getCompletedTransactions() {
      if (!currentUser || currentUser.role !== "Manager") return [];
      return data.transactions.filter(order => order && order.status === "Completed"
        && Array.isArray(order.cart) && order.cart.length > 0
        && Number.isFinite(new Date(order.date).getTime())
        && Number.isFinite(Number(order.total)));
    }
    function getDateRange(period, now = new Date()) {
      const start = new Date(now);
      start.setHours(0, 0, 0, 0);
      if (period === "today" || period === "daily") {
        const end = new Date(start);
        end.setDate(end.getDate() + 1);
        return { start, end };
      }
      if (period === "week" || period === "weekly") {
        start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
        const end = new Date(start);
        end.setDate(end.getDate() + 7);
        return { start, end };
      }
      if (period === "month" || period === "monthly") {
        start.setDate(1);
        const end = new Date(start);
        end.setMonth(end.getMonth() + 1);
        return { start, end };
      }
      if (period === "year" || period === "yearly") {
        start.setMonth(0, 1);
        const end = new Date(start);
        end.setFullYear(end.getFullYear() + 1);
        return { start, end };
      }
      return null;
    }
    function transactionsInRange(transactions, range) {
      const startKey = localDateKey(range.start);
      const endKey = localDateKey(range.end);
      return transactions.filter(order => {
        const key = String(order.dateKey || localDateKey(new Date(order.date)));
        return key >= startKey && key < endKey;
      });
    }
    function aggregateProducts(transactions) {
      const totals = new Map();
      transactions.forEach(order => {
        const cartSubtotal = order.cart.reduce((sum, line) => sum + (Number(line.price) || 0) * (Number(line.quantity) || 0), 0);
        const revenueScale = cartSubtotal > 0 ? Math.max(0, Number(order.total) || 0) / cartSubtotal : 0;
        order.cart.forEach(line => {
          const quantity = Number(line.quantity);
          const price = Number(line.price);
          if (!Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(price) || price < 0) return;
          const id = String(line.productId || line.name);
          const product = data.products.find(item => item.id === id);
          const entry = totals.get(id) || {
            id,
            name: String(line.name || (product && product.name) || "Product"),
            category: product ? product.category : "—",
            quantity: 0,
            revenue: 0
          };
          entry.quantity += quantity;
          entry.revenue += price * quantity * revenueScale;
          totals.set(id, entry);
        });
      });
      return [...totals.values()].sort((a, b) => b.quantity - a.quantity || b.revenue - a.revenue || a.name.localeCompare(b.name));
    }
    function createAnalyticsBuckets(period, now = new Date()) {
      const range = getDateRange(period, now);
      const buckets = [];

      if (period === "daily") {
        for (let hour = 0; hour < 24; hour++) {
          buckets.push({
            date: new Date(range.start.getFullYear(), range.start.getMonth(), range.start.getDate(), hour),
            key: String(hour),
            label: `${String(hour).padStart(2, "0")}:00`,
            revenue: 0,
            transactions: 0
          });
        }
        getCompletedTransactions().forEach(order => {
          const date = new Date(order.date);
          if (date >= range.start && date < range.end) {
            const bucket = buckets.find(item => item.key === String(date.getHours()));
            if (bucket) {
              bucket.revenue += Number(order.total);
              bucket.transactions += 1;
            }
          }
        });
      } else if (period === "weekly") {
        for (let day = 0; day < 7; day++) {
          const date = new Date(range.start);
          date.setDate(date.getDate() + day);
          buckets.push({
            date,
            key: localDateKey(date),
            label: date.toLocaleDateString("en-PH", { weekday: "short", day: "numeric" }),
            revenue: 0,
            transactions: 0
          });
        }
        getCompletedTransactions().forEach(order => {
          const index = buckets.findIndex(bucket => bucket.key === String(order.dateKey || localDateKey(new Date(order.date))));
          if (index !== -1) {
            buckets[index].revenue += Number(order.total);
            buckets[index].transactions += 1;
          }
        });
      } else if (period === "monthly") {
        const daysInMonth = new Date(range.start.getFullYear(), range.start.getMonth() + 1, 0).getDate();
        for (let day = 1; day <= daysInMonth; day++) {
          const date = new Date(range.start.getFullYear(), range.start.getMonth(), day);
          buckets.push({
            date,
            key: localDateKey(date),
            label: String(day),
            revenue: 0,
            transactions: 0
          });
        }
        getCompletedTransactions().forEach(order => {
          const index = buckets.findIndex(bucket => bucket.key === String(order.dateKey || localDateKey(new Date(order.date))));
          if (index !== -1) {
            buckets[index].revenue += Number(order.total);
            buckets[index].transactions += 1;
          }
        });
      } else if (period === "yearly") {
        for (let month = 0; month < 12; month++) {
          const date = new Date(range.start.getFullYear(), month, 1);
          const key = `${date.getFullYear()}-${String(month + 1).padStart(2, "0")}`;
          buckets.push({
            date,
            key,
            label: date.toLocaleDateString("en-PH", { month: "short" }),
            revenue: 0,
            transactions: 0
          });
        }
        getCompletedTransactions().forEach(order => {
          const key = String(order.monthKey || String(order.dateKey || "").slice(0, 7));
          const index = buckets.findIndex(bucket => bucket.key === key);
          if (index !== -1) {
            buckets[index].revenue += Number(order.total);
            buckets[index].transactions += 1;
          }
        });
      }
      return { range, buckets };
    }
    function toast(message) {
      const el = byId("toast");
      el.textContent = message;
      el.classList.add("show");
      clearTimeout(toast.timer);
      toast.timer = setTimeout(() => el.classList.remove("show"), 2600);
    }
    function getProductAvailability(product, quantity = 1) {
      for (const [ingredientId, perItem] of Object.entries(product.recipe || {})) {
        const ingredient = data.ingredients.find(item => item.id === ingredientId);
        if (!ingredient || Number(ingredient.stock) < Number(perItem) * quantity) return false;
      }
      return true;
    }
    function renderDashboard() {
      const todayTransactions = transactionsInRange(getCompletedTransactions(), getDateRange("today"));
      const sorted = aggregateProducts(todayTransactions);
      const units = sorted.reduce((sum, product) => sum + product.quantity, 0);
      byId("bestSellerRows").innerHTML = sorted.length ? sorted.slice(0, 5).map((product, index) => {
        const item = data.products.find(entry => entry.id === product.id);
        return `<tr><td class="rank">${String(index + 1).padStart(2, "0")}</td><td><div class="product-cell"><span class="product-emoji">${escapeHtml(item ? item.emoji : "☕")}</span>${escapeHtml(product.name)}</div></td><td>${product.quantity}</td><td>${peso(product.revenue)}</td><td>${units ? Math.round(product.quantity / units * 100) : 0}%</td></tr>`;
      }).join("") : `<tr><td colspan="5" class="empty-state">Completed sales will appear here.</td></tr>`;
      byId("stockWatch").innerHTML = data.ingredients.slice().sort((a, b) => getIngredientStock(a).percentage - getIngredientStock(b).percentage).slice(0, 4).map(item => {
        const stock = getIngredientStock(item);
        return `<div class="stock-row"><div class="stock-info"><span class="stock-name">📦 &nbsp; ${escapeHtml(item.name)}</span><span class="stock-count ${stock.status === "red" ? "low" : ""}">${formatStockCount(stock.stockCount)} ${escapeHtml(item.unit)} · ${stock.percentage}% of reorder level</span></div><div class="bar"><div class="bar-fill ${stock.status}" style="width:${stock.percentage}%"></div></div><div class="stock-unit-note">${formatStockCount(stock.stockCount)} ${escapeHtml(item.unit)} available</div></div>`;
      }).join("") || `<div class="empty-state">Inventory is loading or has no ingredients yet.</div>`;
      const lows = lowIngredients().length;
      byId("lowStockValue").textContent = lows;
      byId("stockAlert").textContent = lows
        ? `${lows} ingredient${lows === 1 ? "" : "s"} ${lows === 1 ? "is" : "are"} at or below the reorder level.`
        : "All ingredients are above their reorder levels.";
      const todaySales = todayTransactions.reduce((sum, order) => sum + Number(order.total), 0);
      byId("salesValue").textContent = peso(todaySales);
      byId("ordersValue").textContent = todayTransactions.length;
      byId("averageValue").textContent = peso(todayTransactions.length ? todaySales / todayTransactions.length : 0);
      byId("recentOrders").innerHTML = data.transactions.slice(0, 4).map(order => `<tr><td><strong>${escapeHtml(order.customerName || "Name not recorded")}</strong><br><small>${escapeHtml(order.id)}</small></td><td>${new Date(order.date).toLocaleTimeString("en-PH", { hour: "numeric", minute: "2-digit" })}</td><td>${escapeHtml(order.items)}</td><td>${peso(order.discount)}</td><td>${peso(order.total)}</td><td>${escapeHtml(order.cashierId)}</td></tr>`).join("") || `<tr><td colspan="6" class="empty-state">Completed transactions will appear here.</td></tr>`;
    }
    function renderMenu() {
      const term = byId("menuSearch").value.trim().toLowerCase();
      const category = byId("menuCategory").value;
      const items = data.products.filter(product => product.active && (category === "All items" || product.category === category) && (currentCategory === "All items" || product.category === currentCategory) && product.name.toLowerCase().includes(term));
      byId("menuGrid").innerHTML = !productsLoaded || !inventoryLoaded
        ? `<div class="empty-state">Loading products and ingredient stock from Firebase…</div>`
        : items.length ? items.map(product => {
        const available = getProductAvailability(product);
        return `<button class="menu-item" data-product="${escapeHtml(product.id)}" ${available ? "" : "disabled"}><span class="menu-visual">${escapeHtml(product.emoji)}</span><span class="menu-name">${escapeHtml(product.name)}</span>${available ? "" : '<span class="stock-badge low">Out of stock</span>'}<span class="menu-meta"><span>${escapeHtml(product.category)}</span><span class="menu-price">${peso(product.price)}</span></span></button>`;
      }).join("") : `<div class="empty-state">${productsLoaded ? "No menu items match your search." : "Loading menu from Firebase…"}</div>`;
      byId("categoryPills").innerHTML = ["All items", ...data.categories].map(categoryName => `<button class="category-btn ${currentCategory === categoryName ? "active" : ""}" data-menu-category="${escapeHtml(categoryName)}">${escapeHtml(categoryName)}</button>`).join("");
    }
    function renderCart() {
      const entries = Object.entries(cart).filter(([, quantity]) => quantity > 0);
      const validEntries = entries.filter(([id]) => data.products.some(product => product.id === id));
      entries.forEach(([id]) => { if (!data.products.some(product => product.id === id)) delete cart[id]; });
      const count = validEntries.reduce((sum, [, quantity]) => sum + quantity, 0);
      const subtotal = validEntries.reduce((sum, [id, quantity]) => sum + (Number(data.products.find(product => product.id === id).price) || 0) * quantity, 0);
      const vat = Math.round(subtotal - subtotal / (1 + data.settings.taxRate / 100));
      byId("cartCount").textContent = `${count} ${count === 1 ? "item" : "items"}`;
      byId("cartItems").innerHTML = validEntries.length ? validEntries.map(([id, quantity]) => {
        const product = data.products.find(item => item.id === id);
        return `<div class="cart-row"><div><div class="cart-item-name">${escapeHtml(product.emoji)} &nbsp; ${escapeHtml(product.name)}</div><div class="cart-item-price">${peso(product.price)} each · ${peso(product.price * quantity)}</div></div><div class="cart-controls"><button class="qty-btn" data-qty="-1" data-id="${escapeHtml(id)}" aria-label="Remove one ${escapeHtml(product.name)}">−</button><span class="qty-num">${quantity}</span><button class="qty-btn" data-qty="1" data-id="${escapeHtml(id)}" aria-label="Add one ${escapeHtml(product.name)}">+</button></div></div>`;
      }).join("") : `<div class="cart-empty"><div><span>🧾</span>Your order is waiting.<br>Choose something delicious.</div></div>`;
      byId("subtotal").textContent = peso(subtotal);
      byId("taxValue").textContent = peso(vat);
      byId("totalValue").textContent = peso(subtotal);
      byId("checkoutBtn").textContent = `Charge ${peso(subtotal)}`;
      const unavailable = validEntries.some(([id, quantity]) => !getProductAvailability(data.products.find(product => product.id === id), quantity));
      byId("checkoutBtn").disabled = !count || unavailable || !productsLoaded || !inventoryLoaded || !discountsLoaded;
      byId("checkoutBtn").style.opacity = byId("checkoutBtn").disabled ? ".55" : "1";
    }

    function renderPosShiftGuard() {
      // Shift lock: closed shift disables the POS interface and provides a direct open-shift action.
      const locked = !isShiftOpen();
      byId("posShiftGuard").hidden = !locked;
      byId("posLayout").hidden = locked;
    }
    
    function renderInventory() {
      const term = byId("inventorySearch").value.trim().toLowerCase();
      const lowOnly = byId("stockFilter").value === "low";
      const items = data.ingredients.filter(item => (!lowOnly || lowIngredients().includes(item)) && item.name.toLowerCase().includes(term));
      byId("inventoryRows").innerHTML = items.length ? items.map(item => {
        const stock = getIngredientStock(item);
        const statusLabel = stock.status === "red" ? "Running out" : stock.status === "orange" ? "Restock soon" : "Good stock";
        const stockActionLabel = currentUser && currentUser.role === "Cashier" ? "Restock" : "Adjust reorder level";
        return `<tr><td><div class="ingredient-cell"><span class="ingredient-icon">📦</span>${escapeHtml(item.name)}</div></td><td><strong>${formatStockCount(stock.stockCount)} ${escapeHtml(item.unit)}</strong></td><td>${formatStockCount(item.reorderLevel)} ${escapeHtml(item.unit)}</td><td style="min-width:130px"><div class="stock-level-line"><strong>${stock.percentage}%</strong><span>${statusLabel}</span></div><div class="bar"><div class="bar-fill ${stock.status}" style="width:${stock.percentage}%"></div></div></td><td><span class="stock-badge ${stock.status === "red" ? "low" : stock.status === "orange" ? "middle" : "good"}">${statusLabel}</span></td><td><div class="action-buttons"><button class="text-link adjust-stock" data-ingredient="${escapeHtml(item.id)}">${stockActionLabel}</button><button class="text-link delete-ingredient" data-ingredient="${escapeHtml(item.id)}">Delete</button></div></td></tr>`;
      }).join("") : `<tr><td colspan="6" class="empty-state">${inventoryLoaded ? "No ingredients match this filter." : "Loading inventory from Firebase…"}</td></tr>`;
      byId("ingredientCount").textContent = data.ingredients.length;
      const lows = lowIngredients().length;
      byId("inventoryLow").textContent = lows;
      byId("inventoryStatus").textContent = lows ? "Restocking needed" : "Healthy";
      byId("inventoryStatusNote").textContent = lows
        ? `${lows} ingredient${lows === 1 ? " is" : "s are"} at or below reorder level`
        : "All ingredients are above reorder level";
      const select = byId("ingredientSelect");
      const selected = select.value;
      select.innerHTML = data.ingredients.map(item => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)} · ${formatStockCount(item.stock)} ${escapeHtml(item.unit)}</option>`).join("");
      if (data.ingredients.some(item => item.id === selected)) select.value = selected;
      byId("menuCount").textContent = data.products.filter(product => product.active).length;
    }
    function renderReports() {
      const period = byId("reportPeriod").value;
      const range = getDateRange(period);
      const periodTransactions = transactionsInRange(getCompletedTransactions(), range);
      const reportSales = periodTransactions.reduce((sum, order) => sum + Number(order.total), 0);
      const sorted = aggregateProducts(periodTransactions);
      const units = sorted.reduce((sum, product) => sum + product.quantity, 0);
      byId("reportSales").textContent = peso(reportSales);
      byId("reportOrders").textContent = periodTransactions.length;
      byId("itemsSold").textContent = units;
      byId("reportAverage").textContent = peso(periodTransactions.length ? reportSales / periodTransactions.length : 0);
      byId("reportRows").innerHTML = sorted.length ? sorted.map((product, index) => {
        const item = data.products.find(entry => entry.id === product.id);
        return `<tr><td class="rank">${String(index + 1).padStart(2, "0")}</td><td><div class="product-cell"><span class="product-emoji">${escapeHtml(item ? item.emoji : "☕")}</span>${escapeHtml(product.name)}</div></td><td>${escapeHtml(product.category)}</td><td>${product.quantity}</td><td>${peso(product.revenue)}</td><td>${units ? Math.round(product.quantity / units * 100) : 0}%</td></tr>`;
      }).join("") : `<tr><td colspan="6" class="empty-state">No completed sales in this period yet.</td></tr>`;
      byId("reportMenuCount").textContent = data.products.length;
      const topProduct = sorted[0];
      byId("reportSummary").innerHTML = [
        `<div class="report-note"><strong>${topProduct ? `${escapeHtml(topProduct.name)} leads` : "No sales in this period"}</strong>${topProduct ? `${topProduct.quantity} units sold for ${peso(topProduct.revenue)} after discounts.` : "Completed transaction insights will appear here."}</div>`,
        `<div class="report-note"><strong>Sales summary</strong>${periodTransactions.length} completed transaction${periodTransactions.length === 1 ? "" : "s"} · ${units} item${units === 1 ? "" : "s"} sold in this period.</div>`,
        `<div class="report-note"><strong>Stock check</strong>${lowIngredients().length ? `${lowIngredients().length} ingredient${lowIngredients().length === 1 ? " is" : "s are"} at or below the restock threshold.` : "All tracked ingredients are above their restock thresholds."}</div>`
      ].join("");
      renderSalesReportChart();
    }
    function renderSalesReportChart() {
      if (!currentUser || currentUser.role !== "Manager" || !window.Chart) return;
      const period = byId("reportPeriod").value;
      const range = getDateRange(period);
      const periodTransactions = transactionsInRange(getCompletedTransactions(), range);
      const soldProducts = aggregateProducts(periodTransactions)
        .sort((a, b) => b.quantity - a.quantity)
        .slice(0, 10);
      const products = soldProducts;
      const labels = products.map(product => product.name);
      const quantities = products.map(product => product.quantity);
      const totalUnits = quantities.reduce((sum, quantity) => sum + quantity, 0);
      const chartCanvas = byId("salesReportChart");
      const chartContainer = chartCanvas.parentElement;
      let emptyMessage = chartContainer.querySelector(".chart-empty-state");
      if (products.length === 0) {
        if (!emptyMessage) {
          emptyMessage = document.createElement("div");
          emptyMessage.className = "chart-empty-state";
          chartContainer.appendChild(emptyMessage);
        }
        emptyMessage.textContent = "No completed product sales in this period.";
        chartCanvas.hidden = true;
      } else {
        if (emptyMessage) emptyMessage.remove();
        chartCanvas.hidden = false;
      }
      if (window.salesReportChartInstance) window.salesReportChartInstance.destroy();
      if (products.length === 0) return;
      window.salesReportChartInstance = new Chart(chartCanvas, {
        type: "bar",
        data: {
          labels,
          datasets: [{
            label: "Units sold",
            data: quantities,
            backgroundColor: "#4b765a",
            borderRadius: 4,
            maxBarThickness: 56
          }]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          scales: {
            x: {
              ticks: { maxRotation: 45, minRotation: 45, autoSkip: false }
            },
            y: {
              beginAtZero: true,
              ticks: { precision: 0, stepSize: 1 },
              title: { display: true, text: "Units sold" }
            }
          },
          plugins: {
            legend: { display: false },
            tooltip: {
              callbacks: {
                label: context => {
                  const product = products[context.dataIndex];
                  const share = totalUnits ? Math.round(product.quantity / totalUnits * 100) : 0;
                  return [
                    `${product.quantity} unit${product.quantity === 1 ? "" : "s"} sold`,
                    `${peso(product.revenue)} revenue`,
                    `${share}% of units sold`
                  ];
                }
              }
            }
          }
        }
      });
    }
    function renderPredictiveAlerts() {
      if (!currentUser || currentUser.role !== "Manager") return;
      const start = new Date();
      start.setHours(0, 0, 0, 0);
      start.setDate(start.getDate() - 6);
      const startKey = localDateKey(start);
      const usage = new Map();
      getCompletedTransactions().filter(order => String(order.dateKey || "") >= startKey).forEach(order => {
        order.cart.forEach(line => Object.entries(line.recipe || {}).forEach(([ingredientId, perItem]) => {
          usage.set(ingredientId, (usage.get(ingredientId) || 0) + Number(perItem) * Number(line.quantity));
        }));
      });
      const predictions = data.ingredients.map(item => {
        const averageDailyUsage = (usage.get(item.id) || 0) / 7;
        return { item, days: averageDailyUsage > 0 ? Number(item.stock) / averageDailyUsage : Infinity };
      }).filter(entry => entry.days < 3)
        .sort((a, b) => a.days - b.days);
      byId("predictiveAlerts").innerHTML = predictions.length ? predictions.map(({ item, days }) =>
        `<div class="analytics-product-row"><div class="analytics-product-top"><strong>${escapeHtml(item.name)}</strong><span class="stock-badge low">Mauubos in ${Math.max(0, days).toFixed(1)} days</span></div><div class="stock-unit-note">${formatStockCount(item.stock)} ${escapeHtml(item.unit)} remaining · based on 7-day average usage</div></div>`
      ).join("") : `<div class="empty-state">No ingredients are predicted to run out within 3 days.</div>`;
    }
    function renderAnalytics() {
      if (!currentUser || currentUser.role !== "Manager") return;
      const period = byId("analyticsPeriod").value;
      const { range, buckets } = createAnalyticsBuckets(period);
      const periodTransactions = transactionsInRange(getCompletedTransactions(), range);
      const revenue = periodTransactions.reduce((sum, order) => sum + Number(order.total), 0);
      byId("analyticsSales").textContent = peso(revenue);
      byId("analyticsTransactions").textContent = periodTransactions.length;
      byId("analyticsAverage").textContent = peso(periodTransactions.length ? revenue / periodTransactions.length : 0);
      const rangeEnd = new Date(range.end);
      rangeEnd.setDate(rangeEnd.getDate() - 1);
      byId("analyticsRange").textContent = `${range.start.toLocaleDateString("en-PH")} – ${rangeEnd.toLocaleDateString("en-PH")}`;

      if (window.Chart) {
        const canvas = byId("salesOverviewChart");
        if (window.salesOverviewChartInstance) window.salesOverviewChartInstance.destroy();
        window.salesOverviewChartInstance = new Chart(canvas, {
          type: "bar",
          data: {
            labels: buckets.map(bucket => bucket.label),
            datasets: [
              { label: "Revenue", data: buckets.map(bucket => bucket.revenue), backgroundColor: "#4b765a", borderRadius: 4, yAxisID: "revenue" },
              { label: "Transactions", type: "line", data: buckets.map(bucket => bucket.transactions), borderColor: "#d18b51", backgroundColor: "#d18b51", tension: 0.3, yAxisID: "transactions" }
            ]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            interaction: { mode: "index", intersect: false },
            scales: {
              revenue: { beginAtZero: true, position: "left", ticks: { callback: value => peso(value) } },
              transactions: { beginAtZero: true, position: "right", grid: { drawOnChartArea: false }, ticks: { precision: 0 } }
            }
          }
        });
      }

      const bestPeriod = byId("bestSellerPeriod").value;
      const bestTransactions = transactionsInRange(getCompletedTransactions(), getDateRange(bestPeriod));
      const products = aggregateProducts(bestTransactions)
        .filter(product => product.category !== "Pastries")
        .slice(0, 10);
      const maxQuantity = Math.max(1, ...products.map(product => product.quantity));
      byId("bestSellerChart").innerHTML = products.length ? products.map((product, index) => {
        const widthPercent = Math.max(2, product.quantity / maxQuantity * 100);
        return `<div class="analytics-product-row"><div class="analytics-product-top"><span class="rank">${String(index + 1).padStart(2, "0")}</span><strong>${escapeHtml(product.name)}</strong><span class="analytics-product-quantity">${product.quantity} sold</span><strong class="analytics-product-revenue">${escapeHtml(peso(product.revenue))}</strong></div><div class="analytics-product-track"><span style="width:${widthPercent}%"></span></div></div>`;
      }).join("") : `<div class="empty-state">No completed sales in this period yet.</div>`;
      renderPredictiveAlerts();
    }
    function renderCatalog() {
      byId("menuCategory").innerHTML = `<option>All items</option>${data.categories.map(category => `<option>${escapeHtml(category)}</option>`).join("")}`;
      if (data.categories.includes(currentCategory)) byId("menuCategory").value = currentCategory;
      else byId("menuCategory").value = "All items";
      byId("catalogRows").innerHTML = data.products.map(product => {
        const recipe = Object.entries(product.recipe || {}).map(([id, amount]) => {
          const ingredient = data.ingredients.find(item => item.id === id);
          return ingredient ? `${escapeHtml(ingredient.name)} · ${amount} ${escapeHtml(ingredient.unit)}` : "Missing ingredient";
        }).join(", ");
        return `<tr><td><div class="product-cell"><span class="product-emoji">${escapeHtml(product.emoji)}</span>${escapeHtml(product.name)}</div></td><td>${escapeHtml(product.category)}</td><td>${peso(product.price)}</td><td>${recipe || "No recipe"}</td><td><div class="action-buttons"><button class="text-link edit-product" data-id="${escapeHtml(product.id)}">Edit</button><button class="text-link delete-product" data-id="${escapeHtml(product.id)}">Delete</button></div></td></tr>`;
      }).join("");
      byId("categoryRows").innerHTML = data.categories.map(category => {
        const count = data.products.filter(product => product.category === category).length;
        return `<tr><td>${escapeHtml(category)}</td><td>${count}</td><td>Defined by products</td><td><button class="text-link edit-category" data-category="${escapeHtml(category)}">Rename</button></td></tr>`;
      }).join("");
    }
    function renderSales() {
      const period = byId("salesPeriod").value;
      const range = getDateRange(period);
      const orders = period === "all" ? data.transactions : transactionsInRange(data.transactions, range);
      const netSales = orders.filter(order => order.status === "Completed").reduce((sum, order) => sum + Number(order.total), 0);
      byId("salesSubtitle").textContent = "Review all payments and print receipts.";
      byId("historyCount").textContent = orders.length;
      byId("historySales").textContent = peso(netSales);
      byId("salesRows").innerHTML = orders.length ? orders.map(order => {
        const discountLabel = order.discountType === "none" ? "None" : `${order.discountType} · ${order.discountPercent}%`;
        return `<tr><td><strong>${escapeHtml(order.customerName || "Name not recorded")}</strong><br><small>${escapeHtml(order.id)}</small></td><td>${new Date(order.date).toLocaleString("en-PH")}</td><td>${escapeHtml(order.items)}</td><td>${escapeHtml(discountLabel)} · ${peso(order.discount)}</td><td>${peso(order.cashReceived)}</td><td>${peso(order.change)}</td><td>${peso(order.total)}</td><td><button class="text-link print-order" data-id="${escapeHtml(order.id)}">Receipt</button></td></tr>`;
      }).join("") : `<tr><td colspan="8" class="empty-state">No transactions in this period yet.</td></tr>`;
    }
    function renderCustomers() {
      const term = byId("customerSearch").value.trim().toLowerCase();
      const visibleCustomers = data.customers.filter(customer => {
        const favorite = data.products.find(product => product.id === customer.favoriteProductId);
        return customer.name.toLowerCase().includes(term) || (favorite && favorite.name.toLowerCase().includes(term));
      });
      const manager = currentUser && currentUser.role === "Manager";
      byId("customerHead").innerHTML = manager
        ? "<tr><th>Customer name</th><th>Favorite drink</th><th></th></tr>"
        : "<tr><th>Customer name</th><th>Favorite drink</th><th></th></tr>";
      byId("customerRows").innerHTML = visibleCustomers.map(customer => {
        const favorite = data.products.find(product => product.id === customer.favoriteProductId);
        const controls = `<div class="action-buttons"><button class="text-link edit-customer" data-id="${escapeHtml(customer.id)}">Edit favorite</button>${manager ? `<button class="text-link delete-customer" data-id="${escapeHtml(customer.id)}">Delete</button>` : ""}</div>`;
        return `<tr><td><div class="product-cell">${escapeHtml(customer.name)}</div></td><td>${escapeHtml(favorite ? favorite.name : "—")}</td><td>${controls}</td></tr>`;
      }).join("") || `<tr><td colspan="3" class="empty-state">No customers match your search.</td></tr>`;
    }
    function onShift(employee) {
      const shift = data.register && data.register.shift;
      return Boolean(shift && (shift.cashierId === employee.id || (!shift.cashierId && shift.employee === employee.name)));
    }
    function renderTeam() {
      byId("employeeRows").innerHTML = data.employees.map(employee => {
        const addedBy = employee.source === "local-migration"
          ? `Imported by ${employee.addedBy || "manager"}`
          : employee.addedBy || "—";
        const addedAt = employee.addedAt ? new Date(employee.addedAt).toLocaleString("en-PH") : "—";
        return `<tr><td><div class="product-cell">${escapeHtml(employee.name)}</div></td><td>${escapeHtml(addedBy)}</td><td>${escapeHtml(addedAt)}</td><td>${onShift(employee) ? '<span class="stock-badge good">On shift</span>' : `<button class="text-link remove-cashier" data-id="${escapeHtml(employee.id)}">Remove</button>`}</td></tr>`;
      }).join("") || '<tr><td colspan="4" class="empty-state">No cashiers added yet.</td></tr>';
      renderCashierSelectors();
    }
    function renderCashierSelectors() {
      // Active Cashiers lang ang lalabas sa POS at shift cashier selector.
      const cashiers = data.employees.filter(employee => employee.role === "Cashier" && employee.active);
      ["shiftCashierSelect"].forEach(selectId => {
        const select = byId(selectId);
        if (!select) return;
        const previous = select.value;
        select.innerHTML = cashiers.length
          ? cashiers.map(employee => `<option value="${escapeHtml(employee.id)}">${escapeHtml(employee.name)}</option>`).join("")
          : '<option value="">No active cashier</option>';
        if (cashiers.some(employee => employee.id === previous)) select.value = previous;
      });
    }
    function formatDuration(ms) {
      const minutes = Math.max(0, Math.floor(ms / 60000));
      const hours = Math.floor(minutes / 60);
      return hours ? `${hours}h ${minutes % 60}m` : `${minutes}m`;
    }
    function renderOperations() {
      const manager = Boolean(currentUser && currentUser.role === "Manager");
      const shift = data.register.shift;
      const timeOnly = value => new Date(value).toLocaleTimeString("en-PH", { hour: "numeric", minute: "2-digit" });
      const dateTime = value => value ? new Date(value).toLocaleString("en-PH") : "—";
      byId("registerCash").textContent = peso(data.register.cash);
      byId("shiftStatus").textContent = shift ? "Open" : "Closed";
      byId("shiftDetails").textContent = shift
        ? `${shift.employee} · opened by ${shift.openedBy || "cashier"} at ${timeOnly(shift.startedAt)} · ${formatDuration(Date.now() - Number(shift.startedAt))} on duty`
        : "No active shift";
      byId("shiftCashSales").textContent = peso(data.register.shiftCashSales);
      byId("shiftSales").textContent = peso(data.register.shiftSales);
      byId("shiftTransactions").textContent = data.register.shiftTransactions;
      byId("movementCount").textContent = data.cashMovements.length;
      byId("shiftToggleBtn").textContent = shift ? "Close shift" : "Open shift";

      // Manager: read-only live monitor of who is on shift.
      const monitor = byId("shiftMonitor");
      if (monitor) {
        monitor.hidden = !manager;
        monitor.classList.toggle("is-open", Boolean(shift));
        monitor.innerHTML = shift
          ? `<span class="monitor-dot" aria-hidden="true"></span><div><strong>${escapeHtml(shift.employee)} is on shift</strong><span>Opened ${escapeHtml(timeOnly(shift.startedAt))} by ${escapeHtml(shift.openedBy || "cashier")} · ${escapeHtml(formatDuration(Date.now() - Number(shift.startedAt)))} on duty · ${data.register.shiftTransactions} sale(s), ${escapeHtml(peso(data.register.shiftSales))}</span></div>`
          : `<span class="monitor-dot" aria-hidden="true"></span><div><strong>No cashier on shift</strong><span>The register is closed. A cashier must open a shift before selling.</span></div>`;
      }

      byId("movementRows").innerHTML = data.cashMovements.map(movement => `<tr><td>${dateTime(movement.time)}</td><td>${escapeHtml(movement.type)}</td><td>${escapeHtml(movement.reason)}</td><td>${peso(movement.amount)}</td><td>${escapeHtml(movement.employee)}</td></tr>`).join("") || `<tr><td colspan="5" class="empty-state">No cash movements yet.</td></tr>`;
      byId("shiftRows").innerHTML = data.shiftHistory.map(entry => {
        const expected = Number.isFinite(Number(entry.expectedCash)) ? Number(entry.expectedCash) : null;
        const variance = expected === null ? null : Math.round((Number(entry.closingCash) - expected) * 100) / 100;
        const varianceText = variance === null ? "—" : variance === 0 ? "Balanced" : `${variance > 0 ? "Over" : "Short"} ${peso(Math.abs(variance))}`;
        return `<tr><td>${escapeHtml(entry.employee)}</td><td>${dateTime(entry.startedAt)}</td><td>${dateTime(entry.endedAt)}</td><td>${escapeHtml(entry.openedBy || "—")}</td><td>${escapeHtml(entry.closedBy || "—")}</td><td>${peso(entry.openingCash)}</td><td>${expected === null ? "—" : peso(expected)}</td><td>${peso(entry.closingCash)}</td><td>${escapeHtml(varianceText)}</td><td>${peso(entry.shiftSales || 0)}</td><td>${Number(entry.shiftTransactions || 0)}</td></tr>`;
      }).join("") || `<tr><td colspan="11" class="empty-state">No completed shifts yet.</td></tr>`;

      byId("activityPanel").hidden = !manager;
      byId("activityRows").innerHTML = data.activity.slice(0, 100).map(entry => `<tr><td>${dateTime(entry.time)}</td><td>${escapeHtml(entry.actor || "—")}</td><td>${escapeHtml(entry.employee || "—")}</td><td>${escapeHtml(entry.action || "")}</td><td>${escapeHtml(entry.details || "")}</td></tr>`).join("")
        || '<tr><td colspan="5" class="empty-state">No activity recorded yet.</td></tr>';
    }
    function renderSettings() {
      byId("businessName").value = data.settings.businessName;
      byId("businessAddress").value = data.settings.businessAddress;
      byId("taxRate").value = data.settings.taxRate;
      byId("currencyCode").value = data.settings.currency;
      document.querySelectorAll(".brand-name, .shop-name").forEach(element => element.textContent = data.settings.businessName);
      document.querySelectorAll(".crumb").forEach(element => {
        const strong = element.querySelector("strong");
        element.childNodes[0].textContent = `${data.settings.businessName} / `;
        if (strong) strong.textContent = byId("crumbTitle").textContent;
      });
      document.querySelector(".shop-address").textContent = data.settings.businessAddress;
    }
    function renderUser() {
      if (!currentUser) return;
      byId("currentUserName").textContent = currentUser.username;
      byId("currentUserRole").textContent = currentUser.role;
      byId("avatarInitials").textContent = currentUser.username.slice(0, 2).toUpperCase();
      byId("managerGreeting").textContent = `Good morning, ${currentUser.username} ☀️`;
      document.querySelectorAll(".nav-link[data-view]").forEach(button => {
        button.hidden = !canAccessView(button.dataset.view);
      });
      document.querySelectorAll(".view[id^='view-']").forEach(view => {
        view.hidden = !canAccessView(view.id.slice("view-".length));
      });
      document.querySelectorAll("[data-go]").forEach(button => {
        button.hidden = !canAccessView(button.dataset.go);
      });
      document.querySelectorAll(".manager-only").forEach(element => {
        element.hidden = currentUser.role !== "Manager";
      });
      document.querySelectorAll(".cashier-only").forEach(element => {
        element.hidden = currentUser.role !== "Cashier";
      });
      byId("workspaceLabel").textContent = currentUser.role === "Manager" ? "Manager workspace" : "Cashier workspace";
    }
    function openActionModal(type, record) {
      if (type === "customer" && (!currentUser || !["Manager", "Cashier"].includes(currentUser.role))) {
        toast(currentUser ? "You don't have permission to do that." : "Please sign in first.");
        return;
      }
      if (type === "customer" && !record) {
        toast("Customers are added automatically after a successful order.");
        return;
      }
      if (type === "category" && !requireProductManager()) return;
      if (["cashier", "stock"].includes(type) && !requireRole("Manager")) return;
      if (["cash", "shift-open", "shift-close"].includes(type) && !requireRole("Cashier")) return;
      activeAction = { type, id: type === "category" ? record : (record && record.id) };
      let title = "Update";
      let fields = [];
      if (type === "category") {
        title = record ? "Rename category" : "Add category";
        fields = [{ name: "name", label: "Category name", value: record ? record.name : "", required: true }];
      } else if (type === "customer") {
        title = "Update customer";
        const options = [{ value: "", label: "Choose a favorite drink" }, ...data.products.map(product => ({ value: product.id, label: product.name }))];
        fields = [
          { name: "name", label: "Customer name", value: record ? record.name : "", required: true, disabled: Boolean(record && currentUser.role === "Cashier") },
          { name: "favoriteProductId", label: "Favorite drink", value: record ? record.favoriteProductId : "", options, required: true }
        ];
      } else if (type === "cashier") {
        title = "Add cashier name";
        fields = [{ name: "name", label: "Cashier name", value: "", required: true }];
      } else if (type === "stock") {
        title = "Adjust reorder level";
        fields = [
          { name: "reorderLevel", label: `Reorder level (${record.unit})`, value: record.reorderLevel, type: "number", min: 0, step: "0.01", required: true }
        ];
      } else if (type === "cash") {
        title = "Cash movement";
        fields = [{ name: "direction", label: "Direction", value: "Paid in", options: ["Paid in", "Paid out"] }, { name: "amount", label: "Amount (₱)", value: "", type: "number", min: "0.01", step: "0.01", required: true }, { name: "reason", label: "Reason", value: "", required: true }];
      } else if (type === "shift-open") {
        title = "Open cashier shift";
        
        fields = [{ name: "amount", label: "Opening cash float (₱)", value: data.register.cash, type: "number", min: 0, step: "0.01", required: true }];
      } else if (type === "shift-close") {
        title = "Close cashier shift";
        // Close summary: ipapakita ang active shift sales bago i-reset sa bagong shift.
        fields = [{ name: "amount", label: "Counted cash in drawer (₱)", value: 0, type: "number", min: 0, step: "0.01", required: true }];
      }
      const fieldMarkup = fields.map(field => {
        const typeName = field.options ? "select" : (field.type || "text");
        const control = field.options
          ? `<select class="form-input" name="${field.name}" ${field.required ? "required" : ""}>${field.options.map(option => {
            const value = typeof option === "string" ? option : option.value;
            const label = typeof option === "string" ? option : option.label;
            return `<option value="${escapeHtml(value)}" ${value === field.value ? "selected" : ""}>${escapeHtml(label)}</option>`;
          }).join("")}</select>`
          : `<input class="form-input" name="${field.name}" type="${typeName}" value="${escapeHtml(field.value ?? "")}" ${field.min !== undefined ? `min="${field.min}"` : ""} ${field.max !== undefined ? `max="${field.max}"` : ""} ${field.minLength !== undefined ? `minlength="${field.minLength}"` : ""} ${field.maxLength !== undefined ? `maxlength="${field.maxLength}"` : ""} ${field.autoComplete ? `autocomplete="${field.autoComplete}"` : ""} ${field.required ? "required" : ""} ${field.disabled ? "disabled" : ""}>`;
        return `<label class="form-label">${escapeHtml(field.label)}</label>${control}`;
      }).join("");
      const actionNotice = type === "cashier"
        ? "Saved to Firebase and shared with every device for shift tracking. No login account is created."
        : type === "shift-close"
        ? `Closing will record ${data.register.shiftTransactions} transaction(s) worth ${peso(data.register.shiftSales)}. The next shift will start with sales counters reset to zero. Historical daily sales and reports are preserved.`
        : type === "stock" ? "The reorder level is saved to Firebase Inventory. In-stock quantity is unchanged."
          : "Changes are saved in this browser only.";
      byId("actionModalContent").innerHTML = `<form id="actionForm"><h2 id="actionModalTitle">${escapeHtml(title)}</h2><p>${escapeHtml(actionNotice)}</p>${fieldMarkup}<div class="modal-actions"><button type="button" class="secondary-btn" id="cancelAction">Cancel</button><button type="submit" class="primary-btn">Save</button></div></form>`;
      byId("actionModal").classList.add("open");
      byId("cancelAction").addEventListener("click", closeActionModal);
      byId("actionForm").addEventListener("submit", saveActionModal);
    }
    function closeActionModal() {
      byId("actionModal").classList.remove("open");
      activeAction = null;
    }
    async function saveActionModal(event) {
      event.preventDefault();
      if (!activeAction) return;
      const values = Object.fromEntries(new FormData(event.currentTarget).entries());
      const { type, id } = activeAction;
      if (type === "customer" && (!currentUser || !["Manager", "Cashier"].includes(currentUser.role))) {
        toast(currentUser ? "You don't have permission to do that." : "Please sign in first.");
        return;
      }
      if (type === "category" && !requireProductManager()) return;
      if (["cashier", "stock"].includes(type) && !requireRole("Manager")) return;
      if (["cash", "shift-open", "shift-close"].includes(type) && !requireRole("Cashier")) return;
      if (type === "category") {
        const name = values.name.trim();
        const previous = id;
        if (!name || data.categories.some(category => category.toLowerCase() === name.toLowerCase() && category !== previous)) return toast("Enter a unique category name.");
        if (previous) {
          try {
            const { database, databaseSdk } = await getFirebaseApi();
            const updates = {};
            data.products.forEach(product => {
              if (product.category === previous) updates[`Products/${product.id}/category`] = name;
            });
            if (Object.keys(updates).length) await databaseSdk.update(databaseSdk.ref(database), updates);
            data.products.forEach(product => { if (product.category === previous) product.category = name; });
            if (currentCategory === previous) currentCategory = name;
          } catch (error) {
            return toast(firebaseErrorMessage(error, "rename category"));
          }
        }
        if (previous) data.categories[data.categories.indexOf(previous)] = name;
        else data.categories.push(name);
        logActivity(previous ? "Renamed category" : "Added category", name);
      } else if (type === "customer") {
        const existing = id ? data.customers.find(item => item.id === id) : null;
        const name = currentUser.role === "Cashier" && existing
          ? existing.name
          : String(values.name || "").trim().replace(/\s+/g, " ");
        const favoriteProductId = String(values.favoriteProductId || "");
        if (!existing) return toast("Customer record was not found.");
        if (!name) return toast("Enter the customer's name.");
        if (name.length > 60) return toast("Customer name must be 60 characters or fewer.");
        if (!data.products.some(product => product.id === favoriteProductId)) return toast("Choose a favorite drink from the menu.");
        const duplicate = data.customers.some(customer => normalizeCustomerName(customer.name) === normalizeCustomerName(name) && customer.id !== id);
        if (duplicate) return toast("That customer already exists.");
        try {
          const { database, databaseSdk } = await getFirebaseApi();
          await databaseSdk.update(databaseSdk.ref(database, `Customers/${id}`), {
            name,
            nameKey: normalizeCustomerName(name),
            favoriteProductId
          });
        } catch (error) {
          return toast(firebaseErrorMessage(error, "update customer"));
        }
        Object.assign(existing, { name, favoriteProductId });
        logActivity("Updated customer favorite drink", `${name} · ${data.products.find(product => product.id === favoriteProductId).name}`);
      } else if (type === "cashier") {
        const name = String(values.name || "").trim();
        if (!name) return toast("Enter the cashier's name.");
        if (data.employees.some(employee => employee.name.toLowerCase() === name.toLowerCase())) return toast("That cashier is already on the list.");
        let cashier;
        try {
          const { database, databaseSdk } = await getFirebaseApi();
          const cashierRef = databaseSdk.push(databaseSdk.ref(database, "Cashiers"));
          cashier = {
            id: cashierRef.key,
            name,
            role: "Cashier",
            active: true,
            addedBy: currentUser.username,
            addedByUid: currentUser.firebaseUid,
            addedAt: databaseSdk.serverTimestamp()
          };
          const { id, ...record } = cashier;
          await databaseSdk.set(cashierRef, record);
          // Patunay: basahin ulit mula sa Firebase para sigurado na talagang nasave.
          const verify = await databaseSdk.get(cashierRef);
          if (!verify.exists()) throw new Error("Firebase did not confirm the saved cashier.");
          console.info("Cashier saved to", database.app.options.databaseURL, `Cashiers/${cashierRef.key}`);
        } catch (error) {
          console.error("Add cashier failed:", error);
          return toast(firebaseErrorMessage(error, "add cashier"));
        }
        // Walang local push dito: ang Firebase "Cashiers" listener na ang nag-a-update ng roster.
        logActivity("Added cashier", name);
        save();
        closeActionModal();
        renderAll();
        toast(`${name} saved to Firebase: Cashiers/${cashier.id}`);
        return;
      } else if (type === "stock") {
        const item = data.ingredients.find(ingredient => ingredient.id === id);
        const reorderLevel = Number(values.reorderLevel);
        if (!item || !Number.isFinite(reorderLevel) || reorderLevel < 0) return toast("Enter a valid non-negative reorder level.");
        try {
          const { database, databaseSdk } = await getFirebaseApi();
          await databaseSdk.update(databaseSdk.ref(database), {
            [`Inventory/${id}/reorderLevel`]: reorderLevel
          });
          item.reorderLevel = reorderLevel;
          logActivity("Adjusted reorder level", `${item.name}: reorder at ${reorderLevel} ${item.unit}`);
        } catch (error) {
          return toast(firebaseErrorMessage(error, "update inventory"));
        }
      } else if (type === "cash") {
        const amount = Number(values.amount);
        if (!Number.isFinite(amount) || amount <= 0 || !values.reason.trim()) return toast("Enter a positive amount and reason.");
        const signedAmount = values.direction === "Paid in" ? amount : -amount;
        try {
          const { database, databaseSdk } = await getFirebaseApi();
          const registerRef = databaseSdk.ref(database, "Register");
          const movementKey = databaseSdk.push(databaseSdk.ref(database, "Register/cashMovements")).key;
          const movement = {
            time: Date.now(),
            type: values.direction,
            reason: values.reason.trim(),
            amount: signedAmount,
            employee: currentUser.username,
            actorUid: currentUser.firebaseUid
          };
          const result = await databaseSdk.runTransaction(registerRef, currentValue => {
            const register = normalizeRegister(currentValue);
            if (signedAmount < 0 && amount > register.cash) return;
            const movements = { ...register.cashMovements, [movementKey]: movement };
            const recentMovements = Object.entries(movements)
              .sort((a, b) => Number(a[1].time) - Number(b[1].time))
              .slice(-100);
            return {
              ...register,
              cash: register.cash + signedAmount,
              cashMovements: Object.fromEntries(recentMovements)
            };
          }, { applyLocally: false });
          if (!result.committed) return toast("The cash movement was not saved. Check the register balance and try again.");
          applyRegister(result.snapshot.val());
        } catch (error) {
          return toast(firebaseErrorMessage(error, "save cash movement"));
        }
        logActivity(`Cash ${values.direction.toLowerCase()}`, `${peso(amount)} · ${values.reason.trim()}`);
      } else if (type === "shift-open") {
        const amount = Number(values.amount);
        if (!Number.isFinite(amount) || amount < 0) return toast("Enter a valid opening float.");
        const cashierId = byId("shiftCashierSelect").value;
        const cashier = data.employees.find(employee => employee.id === cashierId && employee.role === "Cashier" && employee.active);
        if (!cashier) return toast("Choose an active cashier before opening the shift.");
        try {
          const { database, databaseSdk } = await getFirebaseApi();
          const startedAt = Date.now();
          const result = await databaseSdk.runTransaction(databaseSdk.ref(database, "Register"), currentValue => {
            const register = normalizeRegister(currentValue);
            if (register.shift) return;
            return {
              ...register,
              cash: amount,
              shiftCashSales: 0,
              shiftSales: 0,
              shiftTransactions: 0,
              shift: {
                startedAt,
                employee: cashier.name,
                cashierId: cashier.id,
                openedBy: currentUser.username,
                openedByUid: currentUser.firebaseUid,
                openingCash: amount
              }
            };
          }, { applyLocally: false });
          if (!result.committed) return toast("A cashier shift is already open on another device.");
          applyRegister(result.snapshot.val());
        } catch (error) {
          return toast(firebaseErrorMessage(error, "open cashier shift"));
        }
        logActivity("Opened cashier shift", `${cashier.name} · Opening float ${peso(amount)}`, cashier.name);
      } else if (type === "shift-close") {
        const amount = Number(values.amount);
        if (!Number.isFinite(amount) || amount < 0) return toast("Enter the counted cash amount.");
        try {
          const { database, databaseSdk } = await getFirebaseApi();
          const registerRef = databaseSdk.ref(database, "Register");
          const historyKey = databaseSdk.push(databaseSdk.ref(database, "Register/shiftHistory")).key;
          const endedAt = Date.now();
          let closedShift = null;
          const result = await databaseSdk.runTransaction(registerRef, currentValue => {
            const register = normalizeRegister(currentValue);
            if (!register.shift) return;
            closedShift = {
              employee: register.shift.employee,
              cashierId: register.shift.cashierId || "",
              startedAt: Number(register.shift.startedAt) || Date.parse(register.shift.startedAt) || endedAt,
              endedAt,
              openingCash: Number(register.shift.openingCash) || 0,
              expectedCash: register.cash,
              closingCash: amount,
              shiftSales: register.shiftSales,
              shiftTransactions: register.shiftTransactions,
              openedBy: register.shift.openedBy || "",
              openedByUid: register.shift.openedByUid || "",
              closedBy: currentUser.username,
              closedByUid: currentUser.firebaseUid
            };
            const history = { ...register.shiftHistory, [historyKey]: closedShift };
            const recentHistory = Object.entries(history)
              .sort((a, b) => Number(a[1].endedAt) - Number(b[1].endedAt))
              .slice(-100);
            return {
              ...register,
              cash: amount,
              shift: null,
              shiftCashSales: 0,
              shiftSales: 0,
              shiftTransactions: 0,
              shiftHistory: Object.fromEntries(recentHistory)
            };
          }, { applyLocally: false });
          if (!result.committed || !closedShift) return toast("There is no open cashier shift to close.");
          applyRegister(result.snapshot.val());
          logActivity("Closed cashier shift", `Counted ${peso(amount)} · expected ${peso(closedShift.expectedCash)}`, closedShift.employee);
        } catch (error) {
          return toast(firebaseErrorMessage(error, "close cashier shift"));
        }
      }
      save();
      closeActionModal();
      renderAll();
      toast("Saved successfully.");
    }
    function updatePaymentTotal() {
      const subtotal = Math.round(Object.entries(cart).reduce((sum, [id, quantity]) => {
        const product = data.products.find(entry => entry.id === id);
        return sum + (product ? Number(product.price) * quantity : 0);
      }, 0) * 100) / 100;
      const discountType = byId("discountType").value;
      const rawCustomDiscount = byId("discountValue").value;
      const customDiscount = Number(rawCustomDiscount);
      const configuredRate = discountType === "pwd" || discountType === "senior" ? discountRates && discountRates[discountType] : null;
      const discountPercent = discountType === "custom" ? customDiscount
        : discountType === "none" ? 0
          : configuredRate === null ? 0 : configuredRate * 100;
      const validDiscount = discountType === "none"
        || (discountType === "custom" && rawCustomDiscount !== "" && Number.isFinite(customDiscount) && customDiscount >= 0 && customDiscount <= 100)
        || ((discountType === "pwd" || discountType === "senior") && Number.isFinite(configuredRate));
      const discount = Math.round(subtotal * (discountPercent / 100) * 100) / 100;
      byId("discountValue").hidden = discountType !== "custom";
      byId("discountControls").classList.toggle("has-custom", discountType === "custom");
      const pwdOption = byId("discountType").querySelector('option[value="pwd"]');
      const seniorOption = byId("discountType").querySelector('option[value="senior"]');
      pwdOption.disabled = !(discountRates && Number.isFinite(discountRates.pwd));
      seniorOption.disabled = !(discountRates && Number.isFinite(discountRates.senior));
      pwdOption.textContent = discountRates && Number.isFinite(discountRates.pwd) ? `PWD · ${discountRates.pwd * 100}%` : "PWD · rate unavailable";
      seniorOption.textContent = discountRates && Number.isFinite(discountRates.senior) ? `Senior · ${discountRates.senior * 100}%` : "Senior · rate unavailable";
      byId("paymentDue").textContent = peso(Math.max(0, subtotal - discount));
      const valid = validDiscount && discountsLoaded;
      byId("paymentForm").querySelector('[type="submit"]').disabled = !valid;
      return { subtotal, discount, total: Math.max(0, subtotal - discount), discountType, discountPercent, valid };
    }
    function openPaymentModal() {
      if (!requireRole("Cashier")) return;
      if (!isShiftOpen()) {
        toast("Open your cashier shift first before starting a sale.");
        return;
      }
      if (!Object.keys(cart).length) return;
      byId("discountType").value = "none";
      byId("discountValue").value = "0";
      byId("customerName").value = "";
      byId("cashReceived").value = "";
      updatePaymentTotal();
      byId("paymentModal").classList.add("open");
    }
    function closePaymentModal() { byId("paymentModal").classList.remove("open"); }
    function showReceipt(order) {
      const lines = order.cart && order.cart.length
        ? order.cart.map(item => `<div class="receipt-line"><span>${escapeHtml(item.name)} × ${item.quantity}</span><span>${peso(item.price * item.quantity)}</span></div>`).join("")
        : `<div class="receipt-line"><span>${escapeHtml(order.items)}</span><span>${peso(order.total)}</span></div>`;
      const cashLines = order.payment === "Cash" && order.cashReceived !== undefined
        ? `<div class="receipt-line"><span>Cash received</span><span>${peso(order.cashReceived)}</span></div><div class="receipt-line"><span>Change</span><span>${peso(order.change || 0)}</span></div>`
        : "";
      // Receipt ay nagpapakita rin ng cashier na pumili sa POS para sa clear accountability.
      const cashierLine = order.cashierName
        ? `<div class="receipt-line"><span>Cashier</span><span>${escapeHtml(order.cashierName)}</span></div>`
        : "";
      const customerLine = order.customerName
        ? `<div class="receipt-line"><span>Customer</span><span>${escapeHtml(order.customerName)}</span></div>`
        : "";
      const discountLabel = order.discountType === "pwd" ? `PWD discount (${escapeHtml(order.discountPercent || 0)}%)`
        : order.discountType === "senior" ? `Senior discount (${escapeHtml(order.discountPercent || 0)}%)`
          : order.discountType === "custom" ? `Custom discount (${escapeHtml(order.discountPercent || 0)}%)` : "Discount";
      byId("receiptContent").innerHTML = `<div class="receipt-head"><strong>${escapeHtml(data.settings.businessName)}</strong>${escapeHtml(data.settings.businessAddress)}<div>Demo receipt · ${new Date(order.date).toLocaleString("en-PH")}</div></div><div class="receipt-line"><span>Order</span><span>${escapeHtml(order.id)}</span></div>${customerLine}${cashierLine}${lines}<div class="receipt-line"><span>${discountLabel}</span><span>−${peso(order.discount || 0)}</span></div><div class="receipt-line receipt-total"><span>Total paid</span><span>${peso(order.total)}</span></div><div class="receipt-line"><span>Payment</span><span>${escapeHtml(order.payment)}</span></div>${cashLines}<div class="receipt-foot">Thank you for visiting!<br>Prototype receipt — not a tax invoice</div>`;
      byId("receiptModal").classList.add("open");
    }
    async function completeSale(event) {
      event.preventDefault();
      if (!requireRole("Cashier")) return;
      if (!isShiftOpen()) {
        toast("Open your cashier shift before completing a sale.");
        closePaymentModal();
        return;
      }
      const customerName = String(byId("customerName").value || "").trim().replace(/\s+/g, " ");
      if (!customerName) {
        toast("Enter the customer's name before completing the order.");
        byId("customerName").focus();
        return;
      }
      if (customerName.length > 60) {
        toast("Customer name must be 60 characters or fewer.");
        byId("customerName").focus();
        return;
      }
      const customerNameKey = normalizeCustomerName(customerName);
      const existingCustomer = data.customers.find(customer => normalizeCustomerName(customer.name) === customerNameKey);
      const customerId = existingCustomer ? existingCustomer.id : getCustomerDatabaseKey(customerName);
      const { subtotal, discount, total, discountType, discountPercent, valid } = updatePaymentTotal();
      if (!valid) {
        toast("Choose a valid discount. Custom discounts must be 0–100%, and preset rates must load from Firebase.");
        return;
      }
      const cartEntries = Object.entries(cart).filter(([, quantity]) => quantity > 0);
      if (!cartEntries.length) return;
      const cashReceived = Number(byId("cashReceived").value);
      if (!Number.isFinite(cashReceived) || cashReceived < total) {
        toast("Cash received must cover the amount due.");
        return;
      }
      const usage = {};
      for (const [productId, quantity] of cartEntries) {
        const product = data.products.find(item => item.id === productId);
        if (!product || !product.active) {
          toast("A product in this cart is no longer available.");
          return;
        }
        Object.entries(product.recipe || {}).forEach(([ingredientId, perItem]) => {
          usage[ingredientId] = (usage[ingredientId] || 0) + Number(perItem) * quantity;
        });
      }
      const insufficient = Object.entries(usage).find(([id, amount]) => {
        const ingredient = data.ingredients.find(item => item.id === id);
        return !ingredient || !Number.isFinite(Number(ingredient.stock)) || Number(ingredient.stock) < amount;
      });
      if (insufficient) {
        const ingredient = data.ingredients.find(item => item.id === insufficient[0]);
        toast(`Not enough ${ingredient ? ingredient.name : "recipe ingredient"} in stock.`);
        return;
      }
      const items = Object.fromEntries(cartEntries.map(([id, quantity]) => {
        const product = data.products.find(item => item.id === id);
        return [id, { name: product.name, price: Number(product.price), qty: quantity }];
      }));
      const now = new Date();
      const orderRecord = {
        createdAt: now.getTime(),
        dateKey: localDateKey(now),
        monthKey: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`,
        cashierUid: currentUser.firebaseUid,
        cashierName: currentUser.username,
        shiftCashier: data.register.shift ? String(data.register.shift.employee || "") : "",
        customerId,
        customerName,
        items,
        subtotal,
        discountType,
        discountPercent,
        discountAmount: discount,
        total,
        cashReceived,
        change: Math.round((cashReceived - total) * 100) / 100
      };
      const submitButton = byId("paymentForm").querySelector('[type="submit"]');
      submitButton.disabled = true;
      let orderRef = null;
      let orderSaved = false;
      let registerAfterCheckout = null;
      const deducted = [];
      try {
        const { database, databaseSdk } = await getFirebaseApi();
        orderRef = databaseSdk.push(databaseSdk.ref(database, "Orders"));
        await databaseSdk.set(orderRef, orderRecord);
        orderSaved = true;
        for (const [ingredientId, amount] of Object.entries(usage)) {
          const ingredient = data.ingredients.find(item => item.id === ingredientId);
          let insufficientDuringTransaction = false;
          const result = await databaseSdk.runTransaction(
            databaseSdk.ref(database, `Inventory/${ingredientId}/stock`),
            currentValue => {
              const currentStock = Number(currentValue);
              if (!Number.isFinite(currentStock) || currentStock < amount) {
                insufficientDuringTransaction = true;
                return;
              }
              return Math.max(0, Math.round((currentStock - amount) * 1000000) / 1000000);
            },
            { applyLocally: false }
          );
          if (!result.committed) {
            const error = new Error(insufficientDuringTransaction
              ? `Not enough ${ingredient ? ingredient.name : "ingredient"} in stock.`
              : "The Firebase stock transaction did not commit.");
            error.insufficientStock = insufficientDuringTransaction;
            throw error;
          }
          deducted.push({ ingredientId, amount });
        }
        const customerResult = await databaseSdk.runTransaction(
          databaseSdk.ref(database, `Customers/${customerId}`),
          currentValue => {
            const currentCustomer = currentValue && typeof currentValue === "object" ? currentValue : {};
            const savedName = typeof currentCustomer.name === "string" && currentCustomer.name.trim()
              ? currentCustomer.name
              : customerName;
            return {
              ...currentCustomer,
              name: savedName,
              nameKey: normalizeCustomerName(savedName),
              favoriteProductId: typeof currentCustomer.favoriteProductId === "string" ? currentCustomer.favoriteProductId : ""
            };
          },
          { applyLocally: false }
        );
        if (!customerResult.committed) throw new Error("Firebase did not save the customer record.");
        const registerResult = await databaseSdk.runTransaction(
          databaseSdk.ref(database, "Register"),
          currentValue => {
            const register = normalizeRegister(currentValue);
            if (!register.shift) return;
            return {
              ...register,
              cash: register.cash + total,
              shiftCashSales: register.shiftCashSales + total,
              shiftSales: register.shiftSales + total,
              shiftTransactions: register.shiftTransactions + 1
            };
          },
          { applyLocally: false }
        );
        if (!registerResult.committed) throw new Error("The shared register has no open shift. Reopen the cashier shift and retry.");
        registerAfterCheckout = registerResult.snapshot.val();
      } catch (error) {
        let database;
        let databaseSdk;
        try {
          ({ database, databaseSdk } = await getFirebaseApi());
        } catch (apiError) {
          console.error("Could not load Firebase modules for checkout compensation.", apiError);
        }
        const rollbackErrors = [];
        for (const item of deducted.reverse()) {
          try {
            const result = await databaseSdk.runTransaction(
              databaseSdk.ref(database, `Inventory/${item.ingredientId}/stock`),
              currentValue => {
                const currentStock = Number(currentValue);
                return Number.isFinite(currentStock) ? Math.round((currentStock + item.amount) * 1000000) / 1000000 : currentValue;
              },
              { applyLocally: false }
            );
            if (!result.committed) rollbackErrors.push(new Error(`Could not restore ${item.ingredientId} inventory.`));
          } catch (rollbackError) {
            rollbackErrors.push(rollbackError);
          }
        }
        if (orderSaved && orderRef && databaseSdk) {
          try {
            await databaseSdk.remove(orderRef);
          } catch (removeError) {
            rollbackErrors.push(removeError);
          }
        }
        submitButton.disabled = false;
        if (rollbackErrors.length) {
          console.error("Firebase checkout compensation was incomplete.", rollbackErrors);
          toast(`Checkout failed: ${error.message}. Firebase cleanup also failed; contact a manager before retrying.`);
        } else if (error.insufficientStock) {
          toast(error.message);
        } else {
          toast(firebaseErrorMessage(error, "complete checkout"));
        }
        return;
      }
      const cartSnapshot = cartEntries.map(([id, quantity]) => {
        const product = data.products.find(item => item.id === id);
        return { productId: id, name: product.name, quantity, price: Number(product.price), recipe: { ...(product.recipe || {}) } };
      });
      const order = {
        id: orderRef.key,
        date: new Date(orderRecord.createdAt).toISOString(),
        items: cartSnapshot.map(item => `${item.name} × ${item.quantity}`).join(", "),
        cart: cartSnapshot,
        type: "Sale",
        total,
        subtotal,
        discount,
        discountType,
        discountPercent,
        payment: "Cash",
        cashReceived,
        change: orderRecord.change,
        status: "Completed",
        customerId,
        customerName,
        cashierId: currentUser.firebaseUid,
        cashierName: currentUser.username
      };
      if (!data.customers.some(customer => customer.id === customerId)) {
        data.customers.push({ id: customerId, name: customerName, favoriteProductId: "" });
      }
      applyRegister(registerAfterCheckout);
      logActivity("Completed sale", `${customerName} · ${order.id} · ${peso(total)} · Cash`);
      save();
      cart = {};
      closePaymentModal();
      renderAll();
      showReceipt(order);
    }
    function printTransaction(orderId) {
      if (!currentUser || !["Manager", "Cashier"].includes(currentUser.role)) {
        toast(currentUser ? "You don't have permission to do that." : "Please sign in first.");
        return;
      }
      const order = data.transactions.find(item => item.id === orderId);
      if (!order) return;
      showReceipt(order);
    }
    function renderAll() {
      renderDashboard(); renderMenu(); renderCart(); renderInventory(); renderReports();
      renderCatalog(); renderSales(); renderCustomers(); renderTeam(); renderOperations(); renderSettings(); renderAnalytics(); renderUser(); renderPosShiftGuard();
    }
    let ingredientAddedFromProduct = false;
    function addRecipeRow(selectedIngredientId) {
      if (!data.ingredients.length) {
        toast("Add an inventory ingredient before creating a recipe.");
        return;
      }
      const row = document.createElement("div");
      row.className = "recipe-row";
      row.innerHTML = `<div><label class="form-label">Ingredient</label><select class="form-input recipe-ingredient" required>${data.ingredients.map(item => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)} (${escapeHtml(item.unit)})</option>`).join("")}</select></div><div><label class="form-label">Qty / serving</label><input class="form-input recipe-amount" type="number" min="0.1" step="0.1" value="1" required></div><button type="button" class="remove-recipe" aria-label="Remove recipe ingredient">×</button>`;
      const select = row.querySelector(".recipe-ingredient");
      if (selectedIngredientId) select.value = selectedIngredientId;
      row.querySelector(".remove-recipe").addEventListener("click", () => row.remove());
      byId("recipeRows").appendChild(row);
    }
    function openIngredientModal(fromProduct) {
      if (!requireRole("Manager")) return;
      ingredientAddedFromProduct = Boolean(fromProduct);
      byId("ingredientModal").classList.toggle("nested", ingredientAddedFromProduct);
      byId("ingredientModal").classList.add("open");
      byId("newIngredientName").focus();
    }
    function closeIngredientModal() {
      byId("ingredientModal").classList.remove("open", "nested");
      byId("ingredientForm").reset();
      ingredientAddedFromProduct = false;
    }
    function openProductModal(productId) {
      if (!requireProductManager()) return;
      editingProductId = productId || null;
      byId("productForm").reset();
      byId("recipeRows").replaceChildren();
      const product = editingProductId && data.products.find(item => item.id === editingProductId);
      const categorySelect = byId("newProductCategory");
      const categories = [...data.categories];
      if (product && product.category && !categories.includes(product.category)) categories.unshift(product.category);
      categorySelect.innerHTML = categories.length
        ? categories.map(category => `<option value="${escapeHtml(category)}">${escapeHtml(category)}</option>`).join("")
        : `<option value="">No categories available</option>`;
      categorySelect.disabled = categories.length === 0;
      if (product) {
        byId("newProductName").value = product.name;
        byId("newProductPrice").value = product.price;
        byId("newProductCategory").value = product.category;
        byId("newProductIcon").value = product.emoji || "☕";
        Object.entries(product.recipe || {}).forEach(([id, amount]) => {
          addRecipeRow(id);
          byId("recipeRows").lastElementChild.querySelector(".recipe-amount").value = amount;
        });
      } else if (data.ingredients.length) {
        addRecipeRow(data.ingredients[0].id);
      }
      byId("productModalTitle").textContent = product ? "Edit menu product" : "Add menu product";
      byId("productForm").querySelector('[type="submit"]').textContent = product ? "Save changes" : "Save product";
      byId("productModal").classList.add("open");
      byId("newProductName").focus();
    }
    function closeProductModal() {
      byId("productModal").classList.remove("open");
      byId("productForm").reset();
      byId("recipeRows").replaceChildren();
      editingProductId = null;
    }

    const now = new Date();
    byId("todayLabel").textContent = now.toLocaleDateString("en-PH", { weekday: "short", month: "short", day: "numeric", year: "numeric" });
    byId("dashboardEyebrow").textContent = now.toLocaleDateString("en-PH", { weekday: "long" }) + ", your shop is looking good";
    function setMobileNavigationOpen(open) {
      byId("sidebar").classList.toggle("open", open);
      byId("sidebarBackdrop").hidden = !open;
      byId("mobileMenu").setAttribute("aria-expanded", String(open));
      byId("mobileMenu").setAttribute("aria-label", open ? "Close menu" : "Open menu");
    }
    function closeMobileNavigation() {
      setMobileNavigationOpen(false);
    }
    function navigate(view) {
      if (!currentUser) {
        toast("Please sign in first.");
        return false;
      }
      if (!canAccessView(view)) {
        toast("That section isn't available for your role.");
        return false;
      }
      document.querySelectorAll(".view").forEach(el => el.classList.toggle("active", el.id === `view-${view}`));
      document.querySelectorAll(".nav-link").forEach(el => el.classList.toggle("active", el.dataset.view === view));
      byId("crumbTitle").textContent = ({dashboard:"Dashboard", pos:"Point of sale", inventory:"Inventory", catalog:"Products & categories", sales:"Sales history", customers:"Customers", team:"Team & roles", operations:"Cash & shifts", reports:"Reports", analytics:"Sales analytics", settings:"Settings & backup"})[view];
      closeMobileNavigation();
      if (view === "pos") {
        renderMenu();
        renderPosShiftGuard();
      }
      renderSettings();
      return true;
    }
    document.querySelectorAll(".nav-link").forEach(btn => btn.addEventListener("click", () => navigate(btn.dataset.view)));
    document.querySelectorAll("[data-go]").forEach(btn => btn.addEventListener("click", () => navigate(btn.dataset.go)));
    byId("mobileMenu").addEventListener("click", () => {
      setMobileNavigationOpen(!byId("sidebar").classList.contains("open"));
    });
    byId("sidebarBackdrop").addEventListener("click", closeMobileNavigation);
    window.addEventListener("keydown", event => {
      if (event.key === "Escape") closeMobileNavigation();
    });
    window.addEventListener("resize", () => {
      if (window.innerWidth > 760) closeMobileNavigation();
    });
    byId("menuSearch").addEventListener("input", renderMenu);
    byId("menuCategory").addEventListener("change", renderMenu);
    byId("inventorySearch").addEventListener("input", renderInventory);
    byId("stockFilter").addEventListener("change", renderInventory);
    byId("reportPeriod").addEventListener("change", renderReports);
    byId("salesPeriod").addEventListener("change", renderSales);
    byId("analyticsPeriod").addEventListener("change", renderAnalytics);
    byId("bestSellerPeriod").addEventListener("change", renderAnalytics);
    byId("customerSearch").addEventListener("input", renderCustomers);
    document.addEventListener("click", async event => {
      const productButton = event.target.closest("[data-product]");
      if (productButton) {
        if (!requireRole("Cashier")) return;
        if (!isShiftOpen()) return toast("Open your cashier shift before adding products.");
        const id = productButton.dataset.product;
        cart[id] = (cart[id] || 0) + 1;
        renderCart();
      }
      const categoryButton = event.target.closest("[data-menu-category]");
      if (categoryButton) {
        if (!requireRole("Cashier")) return;
        currentCategory = categoryButton.dataset.menuCategory;
        byId("menuCategory").value = "All items";
        renderMenu();
      }
      const qtyButton = event.target.closest("[data-qty]");
      if (qtyButton) {
        if (!requireRole("Cashier")) return;
        if (!isShiftOpen()) return toast("Open your cashier shift before changing the order.");
        const id = qtyButton.dataset.id;
        cart[id] = (cart[id] || 0) + Number(qtyButton.dataset.qty);
        if (cart[id] <= 0) delete cart[id];
        renderCart();
      }
      const adjustmentButton = event.target.closest(".adjust-stock");
      if (adjustmentButton) {
        const ingredient = data.ingredients.find(item => item.id === adjustmentButton.dataset.ingredient);
        if (!ingredient) return;
        if (currentUser && currentUser.role === "Cashier") {
          openRestock(ingredient.id);
        } else {
          openActionModal("stock", ingredient);
        }
      }
      const deleteIngredientButton = event.target.closest(".delete-ingredient");
      if (deleteIngredientButton) {
        const ingredient = data.ingredients.find(item => item.id === deleteIngredientButton.dataset.ingredient);
        if (!ingredient) return toast("Ingredient record was not found.");
        await deleteIngredient(ingredient);
      }
      const editProductButton = event.target.closest(".edit-product");
      if (editProductButton) {
        if (!requireProductManager()) return;
        openProductModal(editProductButton.dataset.id);
      }
      const deleteProductButton = event.target.closest(".delete-product");
      if (deleteProductButton) {
        if (!requireProductManager()) return;
        const product = data.products.find(item => item.id === deleteProductButton.dataset.id);
        if (product && window.confirm(`Remove ${product.name} from the menu?`)) {
          try {
            const { database, databaseSdk } = await getFirebaseApi();
            await databaseSdk.remove(databaseSdk.ref(database, `Products/${product.id}`));
            delete cart[product.id];
            logActivity("Deleted product", product.name);
            save();
            renderAll();
            toast(`${product.name} removed from the menu.`);
          } catch (error) {
            toast(firebaseErrorMessage(error, "delete product"));
          }
        }
      }
      const editCategoryButton = event.target.closest(".edit-category");
      if (editCategoryButton) {
        openActionModal("category", editCategoryButton.dataset.category);
      }
      const editCustomerButton = event.target.closest(".edit-customer");
      if (editCustomerButton) {
        if (!currentUser || !["Manager", "Cashier"].includes(currentUser.role)) {
          toast(currentUser ? "You don't have permission to do that." : "Please sign in first.");
          return;
        }
        const customer = data.customers.find(item => item.id === editCustomerButton.dataset.id);
        if (customer) openActionModal("customer", customer);
      }
      const deleteCustomerButton = event.target.closest(".delete-customer");
      if (deleteCustomerButton) {
        if (!requireRole("Manager")) return;
        const customer = data.customers.find(item => item.id === deleteCustomerButton.dataset.id);
        if (!customer) return toast("Customer record was not found.");
        if (window.confirm(`Remove ${customer.name}? Past sales will remain in history.`)) {
          try {
            const { database, databaseSdk } = await getFirebaseApi();
            await databaseSdk.remove(databaseSdk.ref(database, `Customers/${customer.id}`));
          } catch (error) {
            return toast(firebaseErrorMessage(error, "remove customer"));
          }
          data.customers = data.customers.filter(item => item.id !== customer.id);
          logActivity("Deleted customer", customer.name);
          save();
          renderAll();
        }
      }
      const removeCashierButton = event.target.closest(".remove-cashier");
      if (removeCashierButton) {
        if (!requireRole("Manager")) return;
        const employee = data.employees.find(item => item.id === removeCashierButton.dataset.id);
        if (employee && onShift(employee)) return toast(`${employee.name} is on shift right now. Close the shift before removing them.`);
        if (employee && window.confirm(`Remove ${employee.name} from the cashier list? Their past shifts and activity stay in the history.`)) {
          try {
            const { database, databaseSdk } = await getFirebaseApi();
            await databaseSdk.remove(databaseSdk.ref(database, `Cashiers/${employee.id}`));
          } catch (error) {
            return toast(firebaseErrorMessage(error, "remove cashier"));
          }
          data.employees = data.employees.filter(item => item.id !== employee.id);
          logActivity("Removed cashier", employee.name);
          save();
          renderAll();
        }
      }
      const receiptButton = event.target.closest(".print-order");
      if (receiptButton) printTransaction(receiptButton.dataset.id);
    });
    function openRestock(id) {
      if (!requireRole("Cashier")) return;
      if (id) byId("ingredientSelect").value = id;
      byId("restockModal").classList.add("open");
      byId("restockAmount").focus();
    }
    async function deleteIngredient(ingredient) {
      if (!currentUser || !["Manager", "Cashier"].includes(currentUser.role)) {
        toast(currentUser ? "You don't have permission to do that." : "Please sign in first.");
        return;
      }
      try {
        const { database, databaseSdk } = await getFirebaseApi();
        const productsSnapshot = await databaseSdk.get(databaseSdk.ref(database, "Products"));
        const products = Object.entries(productsSnapshot.val() || {})
          .filter(([, product]) => product && typeof product === "object")
          .map(([id, product]) => ({ id, ...product }));
        const referencingProducts = products.filter(product =>
          product.recipe &&
          typeof product.recipe === "object" &&
          Object.prototype.hasOwnProperty.call(product.recipe, ingredient.id)
        );
        const activeProducts = referencingProducts.filter(product => product.active !== false);
        if (activeProducts.length) {
          const names = activeProducts.map(product => String(product.name || "Unnamed product")).join(", ");
          toast(`Cannot delete ${ingredient.name}; active product recipes still use it: ${names}. Update or remove those products first.`);
          return;
        }
        const inactiveProducts = referencingProducts.filter(product => product.active === false);
        const inactiveNames = inactiveProducts.map(product => String(product.name || "Unnamed product")).join(", ");
        const inactiveNotice = inactiveProducts.length
          ? ` It will also be removed from these inactive product recipes: ${inactiveNames}.`
          : "";
        const confirmation = `Delete ${ingredient.name} (${formatStockCount(ingredient.stock)} ${ingredient.unit}) from inventory? This cannot be undone.${inactiveNotice}`;
        if (!window.confirm(confirmation)) return;

        const updates = { [`Inventory/${ingredient.id}`]: null };
        inactiveProducts.forEach(product => {
          updates[`Products/${product.id}/recipe/${ingredient.id}`] = null;
        });
        await databaseSdk.update(databaseSdk.ref(database), updates);

        data.ingredients = data.ingredients.filter(item => item.id !== ingredient.id);
        inactiveProducts.forEach(product => {
          const localProduct = data.products.find(item => item.id === product.id);
          if (localProduct && localProduct.recipe) {
            localProduct.recipe = { ...localProduct.recipe };
            delete localProduct.recipe[ingredient.id];
          }
        });
        logActivity("Deleted ingredient", `${ingredient.name} · ${formatStockCount(ingredient.stock)} ${ingredient.unit}`);
        save();
        renderAll();
        toast(`${ingredient.name} deleted from inventory.`);
      } catch (error) {
        toast(firebaseErrorMessage(error, "delete ingredient"));
      }
    }
    function bindBackdropDismissal(modal, dismiss) {
      let pointerStartedOnBackdrop = false;
      let pointerEndedOnBackdrop = false;
      const resetPointerState = () => {
        pointerStartedOnBackdrop = false;
        pointerEndedOnBackdrop = false;
      };
      modal.addEventListener("pointerdown", event => {
        pointerStartedOnBackdrop = event.target === modal;
        pointerEndedOnBackdrop = false;
      });
      modal.addEventListener("pointerup", event => {
        pointerEndedOnBackdrop = event.target === modal;
      });
      modal.addEventListener("pointercancel", resetPointerState);
      modal.addEventListener("click", event => {
        const shouldDismiss = event.target === modal && pointerStartedOnBackdrop && pointerEndedOnBackdrop;
        resetPointerState();
        if (shouldDismiss) dismiss();
      });
    }
    function closeRestock() { byId("restockModal").classList.remove("open"); byId("restockForm").reset(); }
    byId("cancelRestock").addEventListener("click", closeRestock);
    bindBackdropDismissal(byId("restockModal"), closeRestock);
    byId("restockForm").addEventListener("submit", async event => {
      event.preventDefault();
      if (!requireRole("Cashier")) return;
      const item = data.ingredients.find(i => i.id === byId("ingredientSelect").value);
      const addInput = byId("restockAmount").value.trim();
      const deductInput = byId("restockDeductAmount").value.trim();
      const stockToAdd = addInput === "" ? 0 : Number(addInput);
      const stockToDeduct = deductInput === "" ? 0 : Number(deductInput);
      const validAdd = addInput === "" || (Number.isFinite(stockToAdd) && stockToAdd > 0);
      const validDeduct = deductInput === "" || (Number.isFinite(stockToDeduct) && stockToDeduct > 0);
      if (!item || !validAdd || !validDeduct) return toast("Enter a positive quantity in the field you want to use.");
      if ((stockToAdd > 0) === (stockToDeduct > 0)) return toast("Enter a quantity to add or deduct, but not both.");
      try {
        const { database, databaseSdk } = await getFirebaseApi();
        let insufficientStock = false;
        let availableStock = 0;
        const result = await databaseSdk.runTransaction(
          databaseSdk.ref(database, `Inventory/${item.id}/stock`),
          currentValue => {
            const currentStock = Number(currentValue);
            if (stockToDeduct > 0) {
              availableStock = Number.isFinite(currentStock) ? currentStock : 0;
              if (!Number.isFinite(currentStock) || currentStock < stockToDeduct) {
                insufficientStock = true;
                return;
              }
              return Math.max(0, Math.round((currentStock - stockToDeduct) * 1000000) / 1000000);
            }
            return Math.round(((Number.isFinite(currentStock) ? currentStock : 0) + stockToAdd) * 1000000) / 1000000;
          },
          { applyLocally: false }
        );
        if (!result.committed) {
          if (insufficientStock) {
            return toast(`Cannot deduct that amount; only ${formatStockCount(availableStock)} ${item.unit} is available.`);
          }
          throw new Error("The stock adjustment transaction did not commit.");
        }
        const quantityChange = stockToDeduct > 0 ? `-${stockToDeduct}` : `+${stockToAdd}`;
        logActivity(stockToDeduct > 0 ? "Deducted ingredient stock" : "Restocked ingredient", `${item.name} ${quantityChange} ${item.unit}`);
        save();
        closeRestock();
        toast(stockToDeduct > 0
          ? `${item.name} stock reduced by ${formatStockCount(stockToDeduct)} ${item.unit}.`
          : `${item.name} restocked.`);
      } catch (error) {
        toast(firebaseErrorMessage(error, "adjust inventory stock"));
      }
    });
    byId("addIngredientBtn").addEventListener("click", () => openIngredientModal(false));
    byId("addIngredientFromProduct").addEventListener("click", () => openIngredientModal(true));
    byId("cancelIngredient").addEventListener("click", closeIngredientModal);
    bindBackdropDismissal(byId("ingredientModal"), closeIngredientModal);
    byId("ingredientForm").addEventListener("submit", async event => {
      event.preventDefault();
      if (!requireRole("Manager")) return;
      const name = byId("newIngredientName").value.trim();
      const unit = byId("newIngredientUnit").value.trim();
      const stock = Number(byId("newIngredientAmount").value);
      const reorderLevel = Number(byId("newIngredientPar").value);
      if (!name || !unit || !Number.isFinite(stock) || stock < 0 || !Number.isFinite(reorderLevel) || reorderLevel < 0) {
        toast("Enter a name and unit, with non-negative stock and reorder level.");
        return;
      }
      if (data.ingredients.some(item => item.name.toLowerCase() === name.toLowerCase())) {
        toast("An ingredient with that name already exists.");
        return;
      }
      const addToRecipe = ingredientAddedFromProduct;
      try {
        const { database, databaseSdk } = await getFirebaseApi();
        const ingredientRef = databaseSdk.push(databaseSdk.ref(database, "Inventory"));
        const ingredient = { name, unit, stock, reorderLevel };
        await databaseSdk.update(databaseSdk.ref(database), {
          [`Inventory/${ingredientRef.key}/name`]: ingredient.name,
          [`Inventory/${ingredientRef.key}/unit`]: ingredient.unit,
          [`Inventory/${ingredientRef.key}/stock`]: ingredient.stock,
          [`Inventory/${ingredientRef.key}/reorderLevel`]: ingredient.reorderLevel
        });
        const savedIngredient = { id: ingredientRef.key, ...ingredient };
        const existingIndex = data.ingredients.findIndex(item => item.id === ingredientRef.key);
        if (existingIndex < 0) data.ingredients.push(savedIngredient);
        else data.ingredients[existingIndex] = savedIngredient;
        logActivity("Added ingredient", `${name} · ${stock} ${unit}`);
        save();
        closeIngredientModal();
        renderAll();
        if (addToRecipe) addRecipeRow(ingredientRef.key);
        toast(`${name} added to inventory.`);
      } catch (error) {
        toast(firebaseErrorMessage(error, "add inventory ingredient"));
      }
    });
    byId("cancelProduct").addEventListener("click", closeProductModal);
    bindBackdropDismissal(byId("productModal"), closeProductModal);
    byId("addRecipeRow").addEventListener("click", () => addRecipeRow());
    byId("productForm").addEventListener("submit", async event => {
      event.preventDefault();
      if (!requireProductManager()) return;
      const name = byId("newProductName").value.trim();
      const price = Number(byId("newProductPrice").value);
      const category = byId("newProductCategory").value.trim();
      const wasEditing = Boolean(editingProductId);
      const rows = [...byId("recipeRows").querySelectorAll(".recipe-row")];
      if (!name || !category || !Number.isFinite(price) || price <= 0) {
        toast("Enter a product name, category, and selling price greater than zero.");
        return;
      }
      if (data.products.some(product => product.name.toLowerCase() === name.toLowerCase() && product.id !== editingProductId)) {
        toast("A product with that name already exists.");
        return;
      }
      if (!rows.length) {
        toast("Add at least one recipe ingredient.");
        return;
      }
      const recipe = {};
      for (const row of rows) {
        const ingredientId = row.querySelector(".recipe-ingredient").value;
        const amount = Number(row.querySelector(".recipe-amount").value);
        if (!data.ingredients.some(item => item.id === ingredientId) || !Number.isFinite(amount) || amount <= 0) {
          toast("Choose a valid ingredient and enter an amount greater than zero.");
          return;
        }
        recipe[ingredientId] = (recipe[ingredientId] || 0) + amount;
      }
      const existingProduct = wasEditing ? data.products.find(item => item.id === editingProductId) : null;
      const product = {
        name,
        category,
        price,
        emoji: byId("newProductIcon").value.trim() || "☕",
        active: existingProduct ? existingProduct.active !== false : true,
        recipe
      };
      try {
        const { database, databaseSdk } = await getFirebaseApi();
        const productRef = wasEditing
          ? databaseSdk.ref(database, `Products/${editingProductId}`)
          : databaseSdk.push(databaseSdk.ref(database, "Products"));
        await databaseSdk.set(productRef, product);
        logActivity(wasEditing ? "Edited product" : "Added product", name);
        save();
        closeProductModal();
        toast(`${name} ${wasEditing ? "updated" : "added to the menu"}.`);
      } catch (error) {
        toast(firebaseErrorMessage(error, "save product"));
      }
    });
    byId("checkoutBtn").addEventListener("click", openPaymentModal);
    byId("cancelPayment").addEventListener("click", closePaymentModal);
    bindBackdropDismissal(byId("paymentModal"), closePaymentModal);
    byId("paymentForm").addEventListener("submit", completeSale);
    ["discountType", "discountValue"].forEach(id => byId(id).addEventListener("input", updatePaymentTotal));
    byId("discountType").addEventListener("change", updatePaymentTotal);
    byId("closeReceipt").addEventListener("click", () => byId("receiptModal").classList.remove("open"));
    bindBackdropDismissal(byId("receiptModal"), () => byId("receiptModal").classList.remove("open"));
    byId("printReceipt").addEventListener("click", () => window.print());
    document.querySelectorAll("[data-login-role]").forEach(button => button.addEventListener("click", () => {
      selectedLoginRole = button.dataset.loginRole;
      const usernameLabel = byId("loginUsernameLabel");
      const usernameInput = byId("loginUsername");
      if (selectedLoginRole === "Manager" || selectedLoginRole === "Cashier") {
        usernameLabel.textContent = `Firebase ${selectedLoginRole} email`;
        usernameInput.type = "email";
        usernameInput.placeholder = `${selectedLoginRole.toLowerCase()}@example.com`;
        usernameInput.autocomplete = "email";
      } else {
        usernameLabel.textContent = "Username";
        usernameInput.type = "text";
        usernameInput.placeholder = "";
        usernameInput.autocomplete = "username";
      }
      document.querySelectorAll("[data-login-role]").forEach(option => {
        const selected = option === button;
        option.classList.toggle("selected", selected);
        option.setAttribute("aria-pressed", String(selected));
      });
      byId("loginError").textContent = "";
    }));
    byId("togglePassword").addEventListener("click", event => {
      const password = byId("loginPassword");
      const showing = password.type === "password";
      password.type = showing ? "text" : "password";
      event.currentTarget.textContent = showing ? "Hide" : "Show";
      event.currentTarget.setAttribute("aria-label", `${showing ? "Hide" : "Show"} password`);
      event.currentTarget.setAttribute("aria-pressed", String(showing));
    });
    byId("loginForm").addEventListener("submit", async event => {
      event.preventDefault();
      if (!selectedLoginRole) {
        byId("loginError").textContent = "Choose Login as Manager or Login as Cashier first.";
        return;
      }
      const username = byId("loginUsername").value.trim();
      const password = byId("loginPassword").value;
      const submitButton = event.currentTarget.querySelector('[type="submit"]');
      submitButton.disabled = true;
      submitButton.textContent = "Signing in...";
      const authenticatedUser = await authenticateUser(username, password, selectedLoginRole);
      submitButton.disabled = false;
      submitButton.innerHTML = 'Sign in <span aria-hidden="true">→</span>';
      if (!authenticatedUser) {
        byId("loginError").textContent = "The username or password is incorrect for the selected role.";
        byId("loginPassword").focus();
        return;
      }
      if (authenticatedUser.error) {
        byId("loginError").textContent = authenticatedUser.error;
        byId("loginPassword").focus();
        return;
      }
      currentUser = authenticatedUser;
      try {
        await startFirebaseListeners(currentUser.role);
      } catch (error) {
        stopFirebaseListeners(true);
        currentUser = null;
        try {
          const { auth, authSdk } = await getFirebaseApi();
          await authSdk.signOut(auth);
        } catch (signOutError) {
          console.error("Could not sign out after Firebase data initialization failed.", signOutError);
        }
        byId("loginError").textContent = firebaseErrorMessage(error, "connect to POS data");
        return;
      }
      logActivity("Signed in", currentUser.role);
      save();
      byId("loginError").textContent = "";
      byId("loginScreen").hidden = true;
      byId("posApp").hidden = false;
      renderAll();
      navigate(currentUser.role === "Manager" ? "dashboard" : "pos");
      toast(`Signed in as ${currentUser.role}.`);
    });
    byId("logoutButton").addEventListener("click", async () => {
      if (currentUser) {
        await logActivity("Signed out", currentUser.role);
        save();
        stopFirebaseListeners(true);
        if (currentUser.firebaseUid) {
          try {
            const { auth, authSdk } = await getFirebaseApi();
            await authSdk.signOut(auth);
          } catch (error) {
            console.error("Firebase sign-out failed.", error);
            toast(firebaseErrorMessage(error, "sign out"));
          }
        }
      }
      currentUser = null;
      cart = {};
      selectedLoginRole = null;
      byId("loginForm").reset();
      byId("loginUsernameLabel").textContent = "Username";
      byId("loginUsername").type = "text";
      byId("loginUsername").placeholder = "";
      byId("loginUsername").autocomplete = "username";
      byId("loginPassword").type = "password";
      byId("togglePassword").textContent = "Show";
      byId("togglePassword").setAttribute("aria-label", "Show password");
      byId("togglePassword").setAttribute("aria-pressed", "false");
      byId("loginError").textContent = "";
      document.querySelectorAll("[data-login-role]").forEach(button => {
        button.classList.remove("selected");
        button.setAttribute("aria-pressed", "false");
      });
      document.querySelectorAll(".modal-backdrop").forEach(modal => modal.classList.remove("open"));
      byId("posApp").hidden = true;
      byId("loginScreen").hidden = false;
      byId("loginUsername").focus();
    });
    byId("catalogAddProduct").addEventListener("click", () => openProductModal());
    byId("addCashierBtn").addEventListener("click", () => openActionModal("cashier"));
    bindBackdropDismissal(byId("actionModal"), closeActionModal);
    byId("cashMovementBtn").addEventListener("click", () => openActionModal("cash"));
    byId("shiftToggleBtn").addEventListener("click", () => openActionModal(data.register.shift ? "shift-close" : "shift-open"));
    byId("goOpenShift").addEventListener("click", () => navigate("operations"));
    byId("settingsForm").addEventListener("submit", event => {
      event.preventDefault();
      if (!requireRole("Manager")) return;
      const taxRate = Number(byId("taxRate").value);
      if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100) return toast("Tax rate must be between 0 and 100.");
      data.settings = {
        businessName: byId("businessName").value.trim() || "Coffee Shop",
        businessAddress: byId("businessAddress").value.trim(),
        taxRate,
        currency: byId("currencyCode").value
      };
      logActivity("Updated system settings", `${data.settings.businessName} · ${taxRate}%`);
      save();
      renderAll();
      toast("Business settings saved.");
    });
    byId("exportBackup").addEventListener("click", () => {
      if (!requireRole("Manager")) return;
      const localBackup = { ...data };
      delete localBackup.products;
      delete localBackup.ingredients;
      delete localBackup.transactions;
      delete localBackup.customers;
      delete localBackup.sales;
      delete localBackup.orders;
      const blob = new Blob([JSON.stringify(localBackup, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `brew-heaven-backup-${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      URL.revokeObjectURL(url);
      logActivity("Downloaded local backup", "JSON export");
      save();
      toast("Local backup downloaded. Firebase records are not included.");
    });
    byId("restoreBackup").addEventListener("change", event => {
      const input = event.currentTarget;
      if (!requireRole("Manager")) {
        input.value = "";
        return;
      }
      const file = input.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        if (!requireRole("Manager")) return;
        try {
          const restored = JSON.parse(reader.result);
          if (!restored || typeof restored !== "object") throw new Error("The selected file is not a valid local backup.");
          data.settings = { businessName: "Brew Heaven", businessAddress: "Makati City · Branch 01", taxRate: 12, currency: "PHP", ...(restored.settings || {}) };
          // Cashier roster, register, shifts, and activity now live in Firebase, so a local backup only restores settings.
          logActivity("Restored local backup", file.name);
          save();
          renderAll();
          toast("Business settings restored. Firebase records were not changed.");
        } catch (error) {
          toast(`Could not restore backup: ${error.message}`);
        } finally {
          input.value = "";
        }
      };
      reader.onerror = () => toast("Could not read the selected backup file.");
      reader.readAsText(file);
    });
    byId("paymentForm").addEventListener("input", updatePaymentTotal);
    // Keep the "on duty" time on the shift monitor current.
    setInterval(() => { if (currentUser) renderOperations(); }, 60000);
    window.addEventListener("storage", event => {
      if (event.key !== storageKey || !event.newValue) return;
      try {
        const latest = JSON.parse(event.newValue);
        if (!latest || typeof latest !== "object") throw new Error("The shared local POS data has an invalid shape.");
        data.settings = { businessName: "Brew Heaven", businessAddress: "Makati City · Branch 01", taxRate: 12, currency: "PHP", ...(latest.settings || {}) };
        if (currentUser) renderAll();
      } catch (error) {
        console.error("Could not sync POS data from another tab.", error);
        toast("Could not sync the latest local POS settings.");
      }
    });
    save();