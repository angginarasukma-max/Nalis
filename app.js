import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const config = window.APP_CONFIG || {};
const authScreen = document.querySelector("#auth-screen");
const appShell = document.querySelector("#app-shell");
const authForm = document.querySelector("#auth-form");
const authMessage = document.querySelector("#auth-message");
const pageContent = document.querySelector("#page-content");
const dialog = document.querySelector("#app-dialog");
const dialogContent = document.querySelector("#dialog-content");
const toast = document.querySelector("#toast");
const lastLocationKeyPrefix = "nalis:last-location:";
const legacyDataCacheKeyPrefix = "nalis:data-cache:";
const balanceVisibilityKeyPrefix = "nalis:balance-visibility:";
const externalScriptLoads = new Map();
const installButtons = [
  document.querySelector("#install-app-auth"),
  document.querySelector("#install-app"),
];
const roleLabels = { admin: "Admin", cashier: "Pencatat", viewer: "Viewer" };
const viewTitles = {
  dashboard: "Ringkasan",
  transactions: "Transaksi",
  debts: "Utang Piutang",
  cash: "Buku kas",
  "manage-cashes": "Kelola kas",
  categories: "Kategori",
  reports: "Laporan",
  users: "Pengguna",
  settings: "Pengaturan",
};

const state = {
  client: null,
  session: null,
  profile: null,
  cashes: [],
  categories: [],
  transactions: [],
  debts: [],
  debtPayments: [],
  users: [],
  view: "dashboard",
  selectedCashId: null,
  cashMonth: null,
  cashRowLimit: 30,
  pendingCashImport: null,
  charts: [],
  toastTimer: null,
  sessionLoadId: 0,
  balanceVisible: false,
  decimalsEnabled: false,
};

function clearStoredCashSnapshots() {
  try {
    for (let index = window.localStorage.length - 1; index >= 0; index -= 1) {
      const key = window.localStorage.key(index);
      if (key && key.startsWith(legacyDataCacheKeyPrefix)) window.localStorage.removeItem(key);
    }
  } catch (error) {
    console.warn("Could not remove the old NaLis data cache.", error);
  }
}

clearStoredCashSnapshots();

function loadExternalScript(src, globalPath) {
  const globalValue = globalPath?.split(".").reduce((value, key) => value?.[key], window);
  if (globalValue) return Promise.resolve(globalValue);
  if (externalScriptLoads.has(src)) return externalScriptLoads.get(src);
  const promise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src;
    script.async = true;
    script.onload = () => {
      const loadedValue = globalPath?.split(".").reduce((value, key) => value?.[key], window);
      if (globalPath && !loadedValue) {
        externalScriptLoads.delete(src);
        reject(new Error("Komponen aplikasi tidak berhasil dimuat."));
        return;
      }
      resolve(loadedValue);
    };
    script.onerror = () => {
      externalScriptLoads.delete(src);
      reject(new Error("Komponen aplikasi gagal dimuat. Periksa koneksi internet, lalu coba lagi."));
    };
    document.head.append(script);
  });
  externalScriptLoads.set(src, promise);
  return promise;
}

function ensureXlsx() {
  return loadExternalScript(
    "https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js",
    "XLSX",
  );
}

function ensureChart() {
  return loadExternalScript(
    "https://cdn.jsdelivr.net/npm/chart.js@4.4.7/dist/chart.umd.min.js",
    "Chart",
  );
}

async function ensurePdf() {
  await loadExternalScript(
    "https://cdn.jsdelivr.net/npm/jspdf@2.5.2/dist/jspdf.umd.min.js",
    "jspdf.jsPDF",
  );
  await loadExternalScript(
    "https://cdn.jsdelivr.net/npm/jspdf-autotable@3.8.4/dist/jspdf.plugin.autotable.min.js",
  );
}

let deferredInstallPrompt = null;
window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  deferredInstallPrompt = event;
  installButtons.forEach((button) => button.classList.remove("hidden"));
});

window.addEventListener("appinstalled", () => {
  deferredInstallPrompt = null;
  installButtons.forEach((button) => button.classList.add("hidden"));
  notify("NaLis berhasil dipasang.");
});

installButtons.forEach((button) => {
  button.addEventListener("click", async () => {
    if (!deferredInstallPrompt) return;
    await deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    installButtons.forEach((installButton) => installButton.classList.add("hidden"));
  });
});

if (config.supabaseUrl && config.supabaseAnonKey) {
  state.client = createClient(config.supabaseUrl, config.supabaseAnonKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
  });
  state.client.auth.onAuthStateChange((event, session) => {
    if (event === "SIGNED_OUT") {
      state.sessionLoadId += 1;
    }
    if (event === "TOKEN_REFRESHED" && state.profile?.id === session?.user?.id) {
      state.session = session;
      return;
    }
    window.setTimeout(() => handleSession(session), 0);
  });
} else {
  showAuthMessage("Isi URL project dan publishable/anon key Supabase di config.js terlebih dahulu.", true);
  document.querySelector("#auth-submit").disabled = true;
}

window.addEventListener("offline", () => {
  setDataSyncStatus("Tidak ada jaringan internet.", true);
  if (!state.session) {
    showAuthMessage(offlineMessage(), true);
  } else if (!state.profile) {
    authScreen.classList.add("hidden");
    appShell.classList.remove("hidden");
    pageContent.innerHTML = `<div class="card empty-state">${escapeHtml(offlineMessage())}</div>`;
  }
});

window.addEventListener("online", () => {
  if (state.session) handleSession(state.session);
});

if (!navigator.onLine) showAuthMessage(offlineMessage(), true);

authForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!navigator.onLine) {
    showAuthMessage(offlineMessage(), true);
    return;
  }
  const form = new FormData(authForm);
  const login = String(form.get("login") || "").trim();
  const password = String(form.get("password") || "");
  const button = document.querySelector("#auth-submit");
  button.disabled = true;
  showAuthMessage("Memeriksa akun...");
  try {
    if (!login) throw new Error("Masukkan nama pengguna atau email.");
    const normalizedLogin = login.toLowerCase();
    const email = normalizedLogin.includes("@") ? normalizedLogin : `${normalizedLogin}@users.nalis.invalid`;
    const { error } = await state.client.auth.signInWithPassword({ email, password });
    if (error) throw error;
    showAuthMessage("");
  } catch (error) {
    showAuthMessage(
      isNetworkUnavailable(error) ? offlineMessage() : error.message || "Tidak dapat memproses akun.",
      true,
    );
  } finally {
    button.disabled = false;
  }
});

document.querySelector("#sign-out").addEventListener("click", async () => {
  const { error } = await state.client.auth.signOut();
  if (error) notify(error.message, true);
});

document.querySelector("#main-nav").addEventListener("click", async (event) => {
  const cashButton = event.target.closest("[data-cash-book]");
  if (cashButton) {
    state.selectedCashId = cashButton.dataset.cashBook;
    state.cashMonth = currentMonthKey();
    state.cashRowLimit = 30;
    state.view = "cash";
    persistLastLocation();
    closeNavigation();
    renderApp();
    return;
  }
  const button = event.target.closest("[data-view]");
  if (!button) return;
  state.view = button.dataset.view;
  if (state.view === "transactions") state.selectedCashId = null;
  persistLastLocation();
  closeNavigation();
  if (state.view === "debts" && navigator.onLine) {
    pageContent.innerHTML = '<div class="card empty-state">Memuat utang piutang...</div>';
    try {
      await refreshDebtData();
    } catch (error) {
      const message = error.message || "Gagal memuat utang piutang.";
      pageContent.innerHTML = `<div class="card empty-state">${escapeHtml(message)}</div>`;
      notify(message, true);
      return;
    }
  }
  renderApp();
});

document.querySelector("#menu-toggle").addEventListener("click", () => {
  const isMobile = window.matchMedia("(max-width: 720px)").matches;
  appShell.classList.toggle(isMobile ? "menu-open" : "nav-collapsed");
  document.querySelector("#menu-toggle").setAttribute(
    "aria-expanded",
    String(appShell.classList.contains(isMobile ? "menu-open" : "nav-collapsed") ? isMobile : !isMobile),
  );
});
document.querySelector("#menu-backdrop").addEventListener("click", closeNavigation);

function readLastLocation(userId) {
  try {
    const stored = window.localStorage.getItem(`${lastLocationKeyPrefix}${userId}`);
    if (!stored) return null;
    const location = JSON.parse(stored);
    if (!location || typeof location !== "object") return null;
    return {
      view: Object.prototype.hasOwnProperty.call(viewTitles, location.view) ? location.view : "dashboard",
      selectedCashId: typeof location.selectedCashId === "string" ? location.selectedCashId : null,
      cashMonth: typeof location.cashMonth === "string" && /^\d{4}-\d{2}$/.test(location.cashMonth)
        ? location.cashMonth
        : null,
    };
  } catch (error) {
    console.warn("Could not restore the last NaLis page.", error);
    return null;
  }
}

function persistLastLocation() {
  const userId = state.session?.user?.id;
  if (!userId) return;
  try {
    window.localStorage.setItem(`${lastLocationKeyPrefix}${userId}`, JSON.stringify({
      view: state.view,
      selectedCashId: state.selectedCashId,
      cashMonth: state.cashMonth,
    }));
  } catch (error) {
    console.error("Could not save the last NaLis page.", error);
  }
}

function readBalanceVisibility(userId) {
  try {
    return window.localStorage.getItem(`${balanceVisibilityKeyPrefix}${userId}`) === "visible";
  } catch (error) {
    console.warn("Could not restore the balance visibility setting.", error);
    return false;
  }
}

function persistBalanceVisibility(userId) {
  try {
    window.localStorage.setItem(
      `${balanceVisibilityKeyPrefix}${userId}`,
      state.balanceVisible ? "visible" : "hidden",
    );
    return true;
  } catch (error) {
    console.warn("Could not save the balance visibility setting.", error);
    return false;
  }
}

function setDataSyncStatus(message, isError = false) {
  const status = document.querySelector("#data-sync-status");
  status.textContent = message;
  status.classList.toggle("hidden", !message);
  status.classList.toggle("error", isError);
}

function offlineMessage() {
  return "Tidak ada jaringan internet. Hubungkan ke internet lalu coba lagi.";
}

function isNetworkUnavailable(error) {
  return !navigator.onLine || (error instanceof TypeError && /fetch|network/i.test(error.message));
}

function requireNetwork() {
  if (navigator.onLine) return true;
  notify("Tidak ada jaringan internet. Perubahan tidak disimpan.", true);
  return false;
}

dialog.addEventListener("click", async (event) => {
  const actionButton = event.target.closest("[data-dialog-action]");
  if (actionButton) {
    const action = actionButton.dataset.dialogAction;
    const { id } = actionButton.dataset;
    dialog.close();
    try {
      if (action === "edit-transaction") openTransactionDialog("edit", id);
      if (action === "void-transaction") await voidTransaction(id);
      if (action === "delete-transaction") await deleteTransaction(id);
    } catch (error) {
      notify(error.message || "Aksi tidak dapat diselesaikan.", true);
    }
    return;
  }
  if (event.target === dialog || event.target.closest("[data-close-dialog]")) dialog.close();
});

dialog.addEventListener("close", () => {
  dialog.classList.remove("wide-dialog");
  state.pendingCashImport = null;
});

dialog.addEventListener("submit", async (event) => {
  const form = event.target.closest("form[data-form]");
  if (!form) return;
  event.preventDefault();
  await handleDialogSubmit(form);
});

dialog.addEventListener("input", (event) => {
  const input = event.target.closest("[data-currency-input]");
  if (!input) return;
  const cursor = input.selectionStart ?? input.value.length;
  const beforeCursor = input.value.slice(0, cursor);
  const digitsBeforeCursor = beforeCursor.replace(/\D/g, "").length;
  const decimalDigitsBeforeCursor = state.decimalsEnabled && beforeCursor.includes(",")
    ? beforeCursor.slice(beforeCursor.indexOf(",") + 1).replace(/\D/g, "").length
    : null;
  input.value = formatCurrencyInput(input.value);
  const nextCursor = decimalDigitsBeforeCursor === null
    ? positionAfterDigits(input.value, digitsBeforeCursor)
    : input.value.indexOf(",") + 1 + decimalDigitsBeforeCursor;
  input.setSelectionRange(nextCursor, nextCursor);
});

dialog.addEventListener("focusin", (event) => {
  const input = event.target.closest("[data-currency-input]");
  if (!input || !state.decimalsEnabled || !input.value.endsWith(",00")) return;
  input.value = input.value.slice(0, -3);
  input.setSelectionRange(input.value.length, input.value.length);
});

dialog.addEventListener("focusout", (event) => {
  const input = event.target.closest("[data-currency-input]");
  if (!input || !state.decimalsEnabled || !input.value.trim()) return;
  const text = input.value;
  if (!text.includes(",")) {
    input.value = `${formatCurrencyInput(text)},00`;
    return;
  }
  const [whole, fraction = ""] = text.split(",", 2);
  input.value = formatCurrencyInput(`${whole},${fraction.padEnd(2, "0").slice(0, 2)}`);
});

dialog.addEventListener("change", async (event) => {
  const cashLinkToggle = event.target.closest("[data-toggle-cash-link]");
  if (cashLinkToggle) {
    const form = cashLinkToggle.closest("form");
    const fields = form.querySelector("[data-cash-link-fields]");
    fields.classList.toggle("hidden", !cashLinkToggle.checked);
    fields.querySelectorAll("select").forEach((select) => {
      select.disabled = !cashLinkToggle.checked;
      select.required = cashLinkToggle.checked;
    });
    return;
  }
  const fileInput = event.target.closest("[data-cash-import-file]");
  if (fileInput) {
    try {
      await loadCashImportFile(fileInput.files?.[0]);
    } catch (error) {
      state.pendingCashImport = null;
      const status = dialogContent.querySelector("[data-cash-import-status]");
      if (status) status.textContent = error.message || "File tidak dapat dibaca.";
      notify(error.message || "File impor tidak dapat dibaca.", true);
    }
    return;
  }
  const sheetSelect = event.target.closest("[data-cash-import-sheet]");
  if (sheetSelect) renderCashImportPreview(sheetSelect.value);
  const transferCashSelect = event.target.closest("[data-cash-import-transfer]");
  if (transferCashSelect) {
    if (state.pendingCashImport) state.pendingCashImport.transferCashId = transferCashSelect.value || null;
    renderCashImportPreview(state.pendingCashImport?.selectedSheetName);
  }
});

pageContent.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-action]");
  if (!button) return;
  const { action, id } = button.dataset;
  try {
    if (action === "view-transactions") {
      state.selectedCashId = null;
      state.view = "transactions";
      persistLastLocation();
      renderApp();
    }
    if (action === "previous-cash-month") shiftCashMonth(-1);
    if (action === "next-cash-month") shiftCashMonth(1);
    if (action === "load-more-cash-rows") {
      state.cashRowLimit += 30;
      renderCash();
    }
    if (action === "toggle-cash-balance") {
      state.balanceVisible = !state.balanceVisible;
      if (!persistBalanceVisibility(state.session.user.id)) {
        notify("Pilihan tampil/sembunyi saldo tidak dapat disimpan di perangkat.", true);
      }
      renderCash();
    }
    if (action === "add-income") openTransactionDialog("income");
    if (action === "add-expense") openTransactionDialog("expense");
    if (action === "add-transfer") openTransferDialog();
    if (action === "add-receivable") openDebtDialog("receivable");
    if (action === "add-payable") openDebtDialog("payable");
    if (action === "record-debt-payment") openDebtPaymentDialog(id);
    if (action === "import-cash-history") openCashImportDialog(id);
    if (action === "import-categories") openCategoryImportDialog();
    if (action === "transaction-row-actions") openTransactionActionsDialog(id);
    if (action === "edit-transaction") openTransactionDialog("edit", id);
    if (action === "void-transaction") await voidTransaction(id);
    if (action === "delete-transaction") await deleteTransaction(id);
    if (action === "add-cash") openCashDialog();
    if (action === "edit-cash") openCashDialog(id);
    if (action === "toggle-cash") await toggleCash(id);
    if (action === "add-category") openCategoryDialog(null, button.dataset.kind);
    if (action === "edit-category") openCategoryDialog(id);
    if (action === "toggle-category") await toggleCategory(id);
    if (action === "create-user") openCreateUserDialog();
    if (action === "export-xlsx") await exportReport("xlsx");
    if (action === "export-pdf") await exportReport("pdf");
    if (action === "export-cash-xlsx") await exportCashBook("xlsx");
    if (action === "export-cash-pdf") await exportCashBook("pdf");
    if (action === "delete-category") openDeleteCategoryDialog(id);
  } catch (error) {
    notify(error.message || "Aksi tidak dapat diselesaikan.", true);
  }
});

pageContent.addEventListener("keydown", (event) => {
  if (event.key !== "Enter" && event.key !== " ") return;
  const row = event.target.closest('tr[data-action="transaction-row-actions"]');
  if (!row) return;
  event.preventDefault();
  openTransactionActionsDialog(row.dataset.id);
});

pageContent.addEventListener("submit", (event) => {
  const form = event.target.closest("form[data-form='report-filter']");
  if (!form) return;
  event.preventDefault();
  renderReports(new FormData(form));
});

pageContent.addEventListener("change", async (event) => {
  const settingsForm = event.target.closest("form[data-form='app-settings']");
  if (settingsForm && event.target.name === "decimals_enabled") {
    if (state.profile?.role !== "admin") {
      event.target.checked = state.decimalsEnabled;
      return notify("Hanya admin yang dapat mengubah pengaturan bersama.", true);
    }
    if (!requireNetwork()) {
      event.target.checked = state.decimalsEnabled;
      return;
    }
    const enabled = event.target.checked;
    event.target.disabled = true;
    try {
      const { data: savedSetting, error } = await state.client.from("app_settings").update({
        decimals_enabled: enabled,
        updated_by: state.session.user.id,
        updated_at: new Date().toISOString(),
      }).eq("id", 1).select("decimals_enabled").single();
      if (error) throw error;
      state.decimalsEnabled = savedSetting.decimals_enabled;
      notify(state.decimalsEnabled ? "Angka desimal diaktifkan untuk semua pengguna." : "Angka desimal dinonaktifkan untuk semua pengguna.");
    } catch (error) {
      event.target.checked = state.decimalsEnabled;
      notify(error.message || "Pengaturan tidak berhasil disimpan.", true);
    } finally {
      event.target.disabled = false;
    }
    return;
  }
  const form = event.target.closest("form[data-form='report-filter']");
  if (!form || !event.target.matches('input[type="date"], select')) return;
  renderReports(new FormData(form));
});

async function handleSession(session) {
  const loadId = ++state.sessionLoadId;
  const previousUserId = state.session?.user?.id;
  if (previousUserId && previousUserId !== session?.user?.id) {
    state.profile = null;
    state.balanceVisible = false;
    state.cashes = [];
    state.categories = [];
    state.transactions = [];
    state.debts = [];
    state.debtPayments = [];
    state.users = [];
  }
  state.session = session;
  if (session && !navigator.onLine) {
    authScreen.classList.add("hidden");
    appShell.classList.remove("hidden");
    setDataSyncStatus("Tidak ada jaringan internet.", true);
    if (!state.profile) pageContent.innerHTML = `<div class="card empty-state">${escapeHtml(offlineMessage())}</div>`;
    return;
  }
  if (!session) {
    state.profile = null;
    state.balanceVisible = false;
    state.selectedCashId = null;
    state.cashMonth = null;
    state.cashes = [];
    state.categories = [];
    state.transactions = [];
    state.debts = [];
    state.debtPayments = [];
    state.users = [];
    document.querySelector("#cash-book-nav").innerHTML = "";
    authScreen.classList.remove("hidden");
    appShell.classList.add("hidden");
    setDataSyncStatus("");
    return;
  }
  authScreen.classList.add("hidden");
  appShell.classList.remove("hidden");
  pageContent.innerHTML = '<div class="card empty-state">Memuat data kas...</div>';
  setDataSyncStatus("Memeriksa akun...");
  try {
    const { data: profile, error } = await state.client
      .from("profiles")
      .select("id,email,username,full_name,role,is_active")
      .eq("id", session.user.id)
      .single();
    if (error) throw error;
    if (loadId !== state.sessionLoadId) return;
    if (!profile.is_active) {
      const { error: signOutError } = await state.client.auth.signOut();
      if (signOutError) throw signOutError;
      showAuthMessage("Akun belum diaktifkan. Minta admin mengaktifkannya.", true);
      return;
    }
    state.profile = profile;
    state.balanceVisible = readBalanceVisibility(session.user.id);
    const lastLocation = readLastLocation(session.user.id);
    state.view = lastLocation?.view || "dashboard";
    state.selectedCashId = lastLocation?.selectedCashId || null;
    state.cashMonth = lastLocation?.cashMonth || null;
    setDataSyncStatus("Memuat data terbaru...");
    const [cashResult, categoryResult, transactionRows, debtResult, debtPaymentResult, userResult, settingsResult] = await Promise.all([
      state.client.from("cash_accounts").select("*").order("created_at"),
      state.client.from("categories").select("*").order("kind").order("name"),
      fetchAllTransactions(),
      fetchAllRows("debts", "created_at"),
      fetchAllRows("debt_payments", "occurred_at"),
      profile.role === "admin"
        ? state.client.from("profiles").select("id,email,username,full_name,role,is_active,created_at").order("created_at")
        : Promise.resolve({ data: [], error: null }),
      state.client.from("app_settings").select("decimals_enabled").eq("id", 1).single(),
    ]);
    if (loadId !== state.sessionLoadId) return;
    if (cashResult.error) throw cashResult.error;
    if (categoryResult.error) throw categoryResult.error;
    if (debtResult.error) throw debtResult.error;
    if (debtPaymentResult.error) throw debtPaymentResult.error;
    if (userResult.error) throw userResult.error;
    if (settingsResult.error) throw settingsResult.error;
    state.cashes = cashResult.data || [];
    if (state.selectedCashId && !cashById(state.selectedCashId)) state.selectedCashId = null;
    if (state.view === "cash" && !state.selectedCashId) state.view = "dashboard";
    state.categories = categoryResult.data || [];
    state.transactions = transactionRows;
    state.debts = debtResult.data || [];
    state.debtPayments = debtPaymentResult.data || [];
    state.users = userResult.data || [];
    state.decimalsEnabled = settingsResult.data.decimals_enabled;
    state.view = ["users", "settings"].includes(state.view) && profile.role !== "admin" ? "dashboard" : state.view;
    persistLastLocation();
    updateUserChrome();
    renderApp();
    setDataSyncStatus("");
  } catch (error) {
    if (loadId !== state.sessionLoadId) return;
    const networkUnavailable = isNetworkUnavailable(error);
    const message = networkUnavailable ? offlineMessage() : error.message || "Gagal memuat data Supabase.";
    pageContent.innerHTML = `<div class="card empty-state">${escapeHtml(message)}</div>`;
    setDataSyncStatus(networkUnavailable ? "Tidak ada jaringan internet." : "Gagal memuat data", true);
    notify(message, true);
  }
}

async function fetchAllTransactions() {
  const rows = [];
  const pageSize = 1000;
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await state.client
      .from("cash_transactions")
      .select("*")
      .order("occurred_at", { ascending: false })
      .range(from, from + pageSize - 1);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < pageSize) break;
  }
  return rows;
}

async function fetchAllRows(table, orderColumn) {
  const rows = [];
  const pageSize = 1000;
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await state.client
      .from(table)
      .select("*")
      .order(orderColumn, { ascending: false })
      .range(from, from + pageSize - 1);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < pageSize) break;
  }
  return rows;
}

async function refreshDebtData() {
  const [debts, payments] = await Promise.all([
    fetchAllRows("debts", "created_at"),
    fetchAllRows("debt_payments", "occurred_at"),
  ]);
  state.debts = debts;
  state.debtPayments = payments;
}

function updateUserChrome() {
  const name = state.profile.full_name || state.profile.username || state.profile.email || "Pengguna";
  document.querySelector("#user-name").textContent = name;
  document.querySelector("#user-role").textContent = roleLabels[state.profile.role] || state.profile.role;
  document.querySelector("#user-avatar").textContent = name.slice(0, 1).toUpperCase();
  document.querySelector("#users-nav").classList.toggle("hidden", state.profile.role !== "admin");
  document.querySelector("#settings-nav").classList.toggle("hidden", state.profile.role !== "admin");
  renderCashBookNav();
  document.querySelector("#today-label").textContent = new Intl.DateTimeFormat("id-ID", {
    weekday: "long", day: "numeric", month: "long", year: "numeric",
  }).format(new Date());
}

function renderCashBookNav() {
  const container = document.querySelector("#cash-book-nav");
  container.innerHTML = state.cashes.length
    ? `<div class="cash-book-nav-label">BUKU KAS</div>${state.cashes.map((cash) => `
      <button class="nav-link cash-book-nav-link" data-cash-book="${cash.id}"
        aria-current="${state.view === "cash" && cash.id === state.selectedCashId ? "page" : "false"}">
        <span class="cash-book-icon" aria-hidden="true"><svg viewBox="0 0 20 16" focusable="false">
          <rect x="1.5" y="3" width="17" height="10" rx="2"></rect>
          <circle cx="10" cy="8" r="2"></circle>
          <path d="M4 5.5h1m10 0h1M4 10.5h1m10 0h1"></path>
        </svg></span> Kas ${escapeHtml(cash.name)}${cash.is_active ? "" : " (arsip)"}
      </button>`).join("")}`
    : "";
}

function closeNavigation() {
  const isMobile = window.matchMedia("(max-width: 720px)").matches;
  if (isMobile) appShell.classList.remove("menu-open");
  const isExpanded = isMobile
    ? appShell.classList.contains("menu-open")
    : !appShell.classList.contains("nav-collapsed");
  document.querySelector("#menu-toggle").setAttribute("aria-expanded", String(isExpanded));
}

function renderApp() {
  if (!state.profile) return;
  const selectedCash = cashById(state.selectedCashId);
  document.querySelector("#page-title").textContent =
    state.view === "cash" && selectedCash ? selectedCash.name : viewTitles[state.view] || "Ringkasan";
  document.querySelectorAll("#main-nav [data-view], #main-nav [data-cash-book]").forEach((item) => {
    const active = item.dataset.cashBook
      ? state.view === "cash" && item.dataset.cashBook === state.selectedCashId
      : item.dataset.view === state.view;
    item.classList.toggle("active", active);
  });
  const isMobile = window.matchMedia("(max-width: 720px)").matches;
  const isMenuExpanded = isMobile
    ? appShell.classList.contains("menu-open")
    : !appShell.classList.contains("nav-collapsed");
  document.querySelector("#menu-toggle").setAttribute("aria-expanded", String(isMenuExpanded));
  document.querySelector("#menu-toggle").setAttribute("aria-label", isMenuExpanded ? "Tutup menu" : "Buka menu");
  destroyCharts();
  if (state.view === "dashboard") renderDashboard();
  else if (state.view === "transactions") renderTransactions();
  else if (state.view === "debts") renderDebts();
  else if (state.view === "cash") renderCash();
  else if (state.view === "manage-cashes") renderCashManagement();
  else if (state.view === "categories") renderCategories();
  else if (state.view === "reports") renderReports();
  else if (state.view === "users" && state.profile.role === "admin") renderUsers();
  else if (state.view === "settings" && state.profile.role === "admin") renderSettings();
  else {
    state.view = "dashboard";
    persistLastLocation();
    renderDashboard();
  }
}

function renderDashboard() {
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const currentMonth = activeTransactions().filter((row) => new Date(row.occurred_at) >= monthStart);
  const income = total(currentMonth.filter((row) => row.kind === "income"));
  const expense = total(currentMonth.filter((row) => row.kind === "expense"));
  const balance = state.cashes.filter((cash) => cash.is_active).reduce((sum, cash) => sum + cashBalance(cash.id), 0);
  const activeCashes = state.cashes.filter((cash) => cash.is_active);
  const recent = activeTransactions().slice(0, 6);
  pageContent.innerHTML = `
    <section class="summary-grid">
      ${summaryCard("Saldo seluruh kas", money(balance), `${activeCashes.length} kas aktif`)}
      ${summaryCard("Pemasukan bulan ini", money(income), "Tidak termasuk transfer", "positive")}
      ${summaryCard("Pengeluaran bulan ini", money(expense), "Tidak termasuk transfer", "negative")}
      ${summaryCard("Selisih bulan ini", money(income - expense), "Pemasukan dikurangi pengeluaran", income >= expense ? "positive" : "negative")}
    </section>
    <section class="dashboard-grid">
      <div class="card panel">
        <div class="panel-title"><div><h3>Arus kas 6 bulan terakhir</h3><p>Pemasukan dan pengeluaran tiap bulan</p></div></div>
        <div class="chart-wrap"><canvas id="dashboard-chart" aria-label="Grafik arus kas"></canvas></div>
      </div>
      <div class="card panel">
        <div class="panel-title"><div><h3>Saldo per kas</h3><p>Saldo berjalan dari semua transaksi</p></div></div>
        <div class="chart-wrap donut"><canvas id="cash-chart" aria-label="Grafik saldo setiap kas"></canvas></div>
      </div>
    </section>
    <section class="card panel">
      <div class="panel-title"><div><h3>Transaksi terbaru</h3><p>Aktivitas kas terbaru yang belum dibatalkan</p></div>
        <button class="button outline small" data-action="view-transactions">Semua transaksi</button>
      </div>
      ${transactionTable(recent, false)}
    </section>`;
  drawDashboardCharts();
}

function drawDashboardCharts() {
  if (!window.Chart) {
    ensureChart()
      .then(() => {
        if (state.view === "dashboard" && document.querySelector("#dashboard-chart")) drawDashboardCharts();
      })
      .catch((error) => notify(error.message, true));
    return;
  }
  const months = [];
  const now = new Date();
  for (let index = 5; index >= 0; index -= 1) {
    const date = new Date(now.getFullYear(), now.getMonth() - index, 1);
    const prefix = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
    const monthRows = activeTransactions().filter((row) => localDate(new Date(row.occurred_at)).startsWith(prefix));
    months.push({
      label: new Intl.DateTimeFormat("id-ID", { month: "short" }).format(date),
      income: total(monthRows.filter((row) => row.kind === "income")),
      expense: total(monthRows.filter((row) => row.kind === "expense")),
    });
  }
  state.charts.push(new Chart(document.querySelector("#dashboard-chart"), {
    type: "bar",
    data: {
      labels: months.map((item) => item.label),
      datasets: [
        { label: "Pemasukan", data: months.map((item) => item.income), backgroundColor: "#73c7a2", borderRadius: 5 },
        { label: "Pengeluaran", data: months.map((item) => item.expense), backgroundColor: "#ee929e", borderRadius: 5 },
      ],
    },
    options: chartOptions(),
  }));
  const cashes = state.cashes.filter((cash) => cash.is_active);
  state.charts.push(new Chart(document.querySelector("#cash-chart"), {
    type: "doughnut",
    data: {
      labels: cashes.map((cash) => cash.name),
      datasets: [{ data: cashes.map((cash) => Math.max(0, cashBalance(cash.id))), backgroundColor: ["#7168e8", "#64bc96", "#f0ac6e", "#6db3d4", "#dc8191"], borderWidth: 0 }],
    },
    options: { maintainAspectRatio: false, plugins: { legend: { position: "bottom", labels: { boxWidth: 9, usePointStyle: true, font: { size: 9 } } } } },
  }));
}

function renderTransactions() {
  const rows = activeTransactions();
  pageContent.innerHTML = `
    <div class="page-heading"><div><h2>Semua transaksi</h2><p>Riwayat gabungan dari seluruh buku kas.</p></div></div>
    <div class="card filter-card"><form id="transaction-filter" class="toolbar">
      <label>Kas<select name="cash">${cashFilterOptions()}</select></label>
      <label>Kategori<select name="category">${categoryFilterOptions()}</select></label>
      <label>Dari tanggal<input name="from" type="date" /></label>
      <label>Sampai tanggal<input name="to" type="date" /></label>
      <button class="button outline" type="submit">Terapkan filter</button>
    </form></div>
    <div class="card panel">${transactionTable(rows, false, true)}</div>`;
  const filter = document.querySelector("#transaction-filter");
  filter.addEventListener("submit", (event) => {
    event.preventDefault();
    const values = new FormData(filter);
    const from = String(values.get("from") || "");
    const to = String(values.get("to") || "");
    const cashId = String(values.get("cash") || "");
    const categoryId = String(values.get("category") || "");
    const filtered = rows.filter((row) =>
      (!cashId || row.cash_id === cashId) &&
      (!categoryId || row.category_id === categoryId) &&
      (!from || localDate(new Date(row.occurred_at)) >= from) &&
      (!to || localDate(new Date(row.occurred_at)) <= to));
    document.querySelector("#transaction-table-wrap").innerHTML = transactionTable(filtered, false, true);
  });
}

function renderDebts() {
  const canEdit = canWrite();
  const renderGroup = (direction, title, description) => {
    const debts = state.debts.filter((debt) => debt.direction === direction);
    const cards = debts.map((debt) => {
      const remaining = debtRemaining(debt);
      const payments = state.debtPayments
        .filter((payment) => payment.debt_id === debt.id)
        .sort((left, right) => new Date(left.occurred_at) - new Date(right.occurred_at));
      const isReceivable = direction === "receivable";
      const cashName = cashById(debt.cash_id)?.name || "Kas diarsipkan";
      const categoryName = categoryById(debt.category_id)?.name || "Kategori diarsipkan";
      return `<article class="card debt-card">
        <div class="debt-card-heading">
          <div><span class="kind-badge ${isReceivable ? "income" : "expense"}">${isReceivable ? "Piutang" : "Utang"}</span>
            <h3>${escapeHtml(debt.person_name)}</h3></div>
          <span class="debt-status ${remaining <= 0 ? "settled" : ""}">${remaining <= 0 ? "Lunas" : "Belum lunas"}</span>
        </div>
        <div class="debt-amounts">
          <div><small>Jumlah awal</small><strong>${money(debt.principal)}</strong></div>
          <div><small>Sisa</small><strong>${money(remaining)}</strong></div>
        </div>
          <p class="debt-meta">${debt.transaction_id
            ? `${escapeHtml(isReceivable ? "Dipinjamkan" : "Dipinjam")} dari Kas ${escapeHtml(cashName)} · ${escapeHtml(categoryName)}`
            : "Pencatatan saja · tidak memengaruhi saldo kas"}</p>
        ${debt.note ? `<p class="debt-note">${escapeHtml(debt.note)}</p>` : ""}
        <p class="debt-author">Dicatat ${escapeHtml(formatDateTime(debt.created_at))} oleh <strong>${escapeHtml(debt.created_by_name)}</strong></p>
        ${canEdit && remaining > 0
          ? `<button class="button ${isReceivable ? "primary" : "outline"} small debt-payment-button" data-action="record-debt-payment" data-id="${debt.id}">${isReceivable ? "Terima cicilan" : "Bayar cicilan"}</button>`
          : ""}
        ${payments.length ? `<details class="debt-history">
          <summary>Riwayat pembayaran (${payments.length})</summary>
          <ul>${payments.map((payment) => `<li>
            <div><strong>${money(payment.amount)}</strong><span>${escapeHtml(formatDateTime(payment.occurred_at))}</span></div>
            <small>${payment.transaction_id
              ? `${escapeHtml(cashById(payment.cash_id)?.name || "Kas diarsipkan")} · ${escapeHtml(categoryById(payment.category_id)?.name || "Kategori diarsipkan")}`
              : "Pencatatan saja · tidak memengaruhi saldo kas"} · oleh ${escapeHtml(payment.created_by_name)}</small>
            ${payment.note ? `<small>${escapeHtml(payment.note)}</small>` : ""}
          </li>`).join("")}</ul>
        </details>` : ""}
      </article>`;
    }).join("");
    return `<section class="debt-section">
      <div class="page-heading"><div><h2>${title}</h2><p>${description}</p></div></div>
      ${cards ? `<div class="debt-grid">${cards}</div>` : `<div class="card empty-state">Belum ada ${direction === "receivable" ? "piutang" : "utang"}.</div>`}
    </section>`;
  };
  pageContent.innerHTML = `
    <div class="page-heading">
      <div><h2>Utang Piutang</h2><p>Catat pinjaman dan pantau pembayaran cicilannya.</p></div>
      ${canEdit ? `<div class="debt-header-actions">
        <button class="button primary" data-action="add-receivable">＋ Piutang baru</button>
        <button class="button outline" data-action="add-payable">＋ Utang baru</button>
      </div>` : ""}
    </div>
    ${renderGroup("receivable", "Piutang", "Uang yang dipinjam orang lain dari kita.")}
    ${renderGroup("payable", "Utang", "Uang yang kita pinjam dari orang lain.")}`;
}

function balanceVisibilityButton() {
  const label = state.balanceVisible ? "Sembunyikan saldo akhir" : "Tampilkan saldo akhir";
  const icon = state.balanceVisible
    ? '<path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z"></path><circle cx="12" cy="12" r="3"></circle>'
    : '<path d="M3 7.5C5.1 5.3 8.2 4 12 4c6.5 0 10 8 10 8a17 17 0 0 1-3.1 4.1M6.2 6.2C3.5 8 2 12 2 12s3.5 8 10 8c1.7 0 3.2-.5 4.5-1.2"></path><path d="m3 3 18 18"></path>';
  return `<button class="cash-balance-visibility" type="button" data-action="toggle-cash-balance"
    aria-label="${label}" aria-pressed="${state.balanceVisible}" title="${label}">
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">${icon}</svg>
  </button>`;
}

function renderCash() {
  const selectedCash = cashById(state.selectedCashId);
  const activeCashes = state.cashes.filter((cash) => cash.is_active);
  const overallBalance = activeCashes.reduce((sum, cash) => sum + cashBalance(cash.id), 0);
  const canEdit = canWrite() && Boolean(selectedCash?.is_active);

  if (!selectedCash) {
    pageContent.innerHTML = `
      <div class="cash-total-compact">Total saldo semua kas <strong>${money(overallBalance)}</strong><span>${activeCashes.length} kas aktif</span></div>
      <div class="card empty-state">${state.cashes.length
        ? "Pilih buku kas dari menu di kiri untuk melihat saldo dan transaksi."
        : "Belum ada buku kas. Admin dapat membuat buku kas lewat menu Kelola kas."}</div>`;
    return;
  }

  const monthKey = state.cashMonth || currentMonthKey();
  const monthTransactions = activeTransactions().filter((row) =>
    row.cash_id === selectedCash.id && localDate(new Date(row.occurred_at)).startsWith(monthKey))
    .sort((left, right) => compareTransactionsChronologically(right, left));
  const visibleTransactions = monthTransactions.slice(0, state.cashRowLimit);
  const runningBalances = cashRunningBalances(selectedCash.id);
  const [year, month] = monthKey.split("-").map(Number);
  const monthDate = new Date(year, month - 1, 1);
  const isCurrentMonth = monthKey >= currentMonthKey();
  const monthLabel = new Intl.DateTimeFormat("id-ID", { month: "long", year: "numeric" }).format(monthDate);

  pageContent.innerHTML = `
    <section class="cash-overview">
      <div class="cash-total-compact">Total saldo semua kas <strong>${money(overallBalance)}</strong><span>${activeCashes.length} kas aktif</span></div>
      <div class="cash-current-bar">
        <div><span class="cash-current-label">Buku kas dibuka</span><h2>Kas ${escapeHtml(selectedCash.name)}</h2></div>
        <div class="cash-current-balance-group">
          <strong class="cash-current-balance">${state.balanceVisible ? money(cashBalance(selectedCash.id)) : "••••••"}</strong>
          ${balanceVisibilityButton()}
        </div>
      </div>
    </section>
    <section class="cash-action-row" aria-label="Aksi transaksi">
      ${canEdit ? `
        <button class="button cash-action cash-income" data-action="add-income">Masuk</button>
        <button class="button cash-action cash-expense" data-action="add-expense">Keluar</button>
        <button class="button cash-action cash-transfer" data-action="add-transfer">Transfer</button>
      ` : '<span class="muted">Buku kas ini hanya dapat dilihat.</span>'}
    </section>
    <section class="card cash-month-panel">
      <div class="cash-month-toolbar">
        <div><h2>Transaksi</h2><p>${monthTransactions.length} transaksi pada bulan ini</p></div>
        <div class="cash-month-controls">
          <button class="icon-button month-arrow" data-action="previous-cash-month" aria-label="Bulan sebelumnya">‹</button>
          <strong>${escapeHtml(monthLabel)}</strong>
          <button class="icon-button month-arrow" data-action="next-cash-month" aria-label="Bulan berikutnya" ${isCurrentMonth ? "disabled" : ""}>›</button>
        </div>
      </div>
      <div class="cash-export-actions">
        <button class="button secondary small" data-action="export-cash-xlsx">Ekspor Excel</button>
        <button class="button outline small" data-action="export-cash-pdf">Ekspor PDF</button>
      </div>
      ${transactionTable(visibleTransactions, canEdit, false, {
        hideCash: true,
        rowPopup: true,
        withWeekday: true,
        runningBalances,
      })}
      <div class="cash-load-more-row">
        <span>Menampilkan ${visibleTransactions.length} dari ${monthTransactions.length} transaksi</span>
        ${monthTransactions.length > visibleTransactions.length
          ? '<button class="button outline small" data-action="load-more-cash-rows">Muat lagi</button>'
          : ""}
      </div>
    </section>`;
}

function renderCashManagement() {
  const admin = state.profile.role === "admin";
  const canImport = canWrite();
  pageContent.innerHTML = `
    <div class="page-heading"><div><h2>Kelola buku kas</h2><p>Tambah, ubah, atau arsipkan buku kas. Impor Excel tersedia di sini untuk memindahkan riwayat lama.</p></div>
      ${admin ? '<button class="button primary" data-action="add-cash">＋ Tambah kas</button>' : ""}
    </div>
    ${state.cashes.length ? `<section class="cash-grid">${state.cashes.map((cash) => `
      <article class="card cash-card">
        <div class="cash-card-top"><div class="cash-icon">▣</div>
          ${cash.is_active ? '<span class="kind-badge income">Aktif</span>' : '<span class="kind-badge expense">Arsip</span>'}
        </div>
        <h3>${escapeHtml(cash.name)}</h3>
        <div class="cash-balance">${money(cashBalance(cash.id))}</div>
        <small>Saldo awal ${money(Number(cash.initial_balance))}</small>
        ${admin || (canImport && cash.is_active) ? `<div class="cash-card-footer">
          ${admin ? `
            <button class="button outline small" data-action="edit-cash" data-id="${cash.id}">Ubah</button>
            <button class="button ${cash.is_active ? "danger" : "secondary"} small" data-action="toggle-cash" data-id="${cash.id}">${cash.is_active ? "Arsipkan" : "Aktifkan"}</button>
          ` : ""}
          ${canImport && cash.is_active
            ? `<button class="button outline small cash-import-button" data-action="import-cash-history" data-id="${cash.id}">Impor Excel</button>`
            : ""}
        </div>` : ""}
      </article>`).join("")}</section>` : '<div class="card empty-state">Belum ada kas. Tambahkan buku kas pertama.</div>'}`;
}

function currentMonthKey() {
  return localDate(new Date()).slice(0, 7);
}

function shiftCashMonth(offset) {
  const [year, month] = (state.cashMonth || currentMonthKey()).split("-").map(Number);
  const nextMonth = new Date(year, month - 1 + offset, 1);
  const nextKey = localDate(nextMonth).slice(0, 7);
  if (nextKey > currentMonthKey()) return;
  state.cashMonth = nextKey;
  state.cashRowLimit = 30;
  persistLastLocation();
  renderCash();
}
function renderCategories() {
  const admin = state.profile.role === "admin";
  const categories = state.categories;
  const income = categories.filter((item) => item.kind === "income");
  const expense = categories.filter((item) => item.kind === "expense");
  const renderGroup = (title, items, kind) => `
    <section>
      <div class="page-heading"><div><h2>${title}</h2><p>${items.length} kategori</p></div>
        ${admin ? `<button class="button outline small" data-action="add-category" data-kind="${kind}">＋ Tambah</button>` : ""}
      </div>
      ${items.length ? `<div class="category-grid">${items.map((item) => `
        <article class="card category-card">
          <div class="category-symbol ${kind === "expense" ? "expense" : ""}">${kind === "income" ? "↙" : "↗"}</div>
          <div class="category-copy"><strong>${escapeHtml(item.name)}</strong><small>${item.is_active ? "Aktif" : "Diarsipkan"}</small></div>
          ${admin ? `<button class="icon-button" data-action="edit-category" data-id="${item.id}" aria-label="Ubah kategori">Ubah</button>
            <button class="icon-button" data-action="toggle-category" data-id="${item.id}">${item.is_active ? "Arsip" : "Aktifkan"}</button>
            <button class="icon-button danger-text" data-action="delete-category" data-id="${item.id}">Hapus</button>` : ""}
        </article>`).join("")}</div>` : '<div class="card empty-state">Belum ada kategori.</div>'}
    </section>`;
  pageContent.innerHTML = `<div class="page-heading"><div><h2>Kategori</h2><p>Kelola kategori kas masuk dan kas keluar.</p></div>
      ${admin ? '<button class="button secondary" data-action="import-categories">Impor daftar</button>' : ""}
    </div>
    ${renderGroup("Kategori masuk", income, "income")}
    <section style="margin-top:24px">${renderGroup("Kategori keluar", expense, "expense")}</section>`;
}

function renderReports(formValues) {
  const today = localDate(new Date());
  const monthStart = `${today.slice(0, 7)}-01`;
  const values = formValues instanceof FormData ? formValues : null;
  const filters = {
    from: String(values?.get("from") || monthStart),
    to: String(values?.get("to") || today),
    cash: String(values?.get("cash") || ""),
    category: String(values?.get("category") || ""),
  };
  let rows = activeTransactions().filter((row) =>
    localDate(new Date(row.occurred_at)) >= filters.from &&
    localDate(new Date(row.occurred_at)) <= filters.to);
  if (filters.cash) rows = rows.filter((row) => row.cash_id === filters.cash);
  if (filters.category) rows = rows.filter((row) => row.category_id === filters.category);
  const income = total(rows.filter((row) => row.kind === "income"));
  const expense = total(rows.filter((row) => row.kind === "expense"));
  const transferIn = total(rows.filter((row) => row.kind === "transfer_in"));
  const transferOut = total(rows.filter((row) => row.kind === "transfer_out"));
  pageContent.innerHTML = `
    <div class="page-heading"><div><h2>Laporan buku kas</h2><p>Atur rentang tanggal, kas, atau kategori untuk melihat rincian.</p></div></div>
    <div class="card filter-card"><form id="report-filter" data-form="report-filter" class="toolbar">
      <label>Dari tanggal<input name="from" type="date" value="${escapeHtml(filters.from)}" required /></label>
      <label>Sampai tanggal<input name="to" type="date" value="${escapeHtml(filters.to)}" required /></label>
      <label>Kas<select name="cash">${cashFilterOptions(filters.cash)}</select></label>
      <label>Kategori<select name="category">${categoryFilterOptions(filters.category)}</select></label>
      <button class="button secondary" type="button" data-action="export-xlsx">Ekspor Excel</button>
      <button class="button outline" type="button" data-action="export-pdf">Ekspor PDF</button>
    </form></div>
    <section class="report-summary">
      <div class="card panel"><div class="report-label">Pemasukan</div><div class="report-value" style="color:var(--green)">${money(income)}</div></div>
      <div class="card panel"><div class="report-label">Pengeluaran</div><div class="report-value" style="color:var(--red)">${money(expense)}</div></div>
      <div class="card panel"><div class="report-label">Transfer masuk</div><div class="report-value">${money(transferIn)}</div></div>
      <div class="card panel"><div class="report-label">Transfer keluar</div><div class="report-value">${money(transferOut)}</div></div>
    </section>
    <section class="report-grid">
      <div class="card panel"><div class="panel-title"><div><h3>Pergerakan dana</h3><p>Ringkasan sesuai filter laporan</p></div></div>
        <div class="chart-wrap"><canvas id="report-chart"></canvas></div>
      </div>
      <div class="card panel"><div class="panel-title"><div><h3>Per kategori</h3><p>Jumlah pemasukan dan pengeluaran</p></div></div>
        <div class="chart-wrap donut"><canvas id="category-chart"></canvas></div>
      </div>
    </section>
    <section class="card panel"><div class="panel-title"><div><h3>Rincian transaksi (${rows.length})</h3><p>${escapeHtml(filters.from)} sampai ${escapeHtml(filters.to)}</p></div></div>
      ${transactionTable(rows, canWrite(), true)}
    </section>`;
  state.reportRows = rows;
  state.reportFilters = filters;
  drawReportCharts(rows);
}

function drawReportCharts(rows) {
  if (!window.Chart) {
    ensureChart()
      .then(() => {
        if (state.view === "reports" && document.querySelector("#report-chart")) drawReportCharts(rows);
      })
      .catch((error) => notify(error.message, true));
    return;
  }
  state.charts.push(new Chart(document.querySelector("#report-chart"), {
    type: "bar",
    data: {
      labels: ["Pemasukan", "Pengeluaran", "Transfer masuk", "Transfer keluar"],
      datasets: [{
        data: [
          total(rows.filter((row) => row.kind === "income")),
          total(rows.filter((row) => row.kind === "expense")),
          total(rows.filter((row) => row.kind === "transfer_in")),
          total(rows.filter((row) => row.kind === "transfer_out")),
        ],
        backgroundColor: ["#73c7a2", "#ee929e", "#958ff0", "#b2aff5"],
        borderRadius: 6,
      }],
    },
    options: { ...chartOptions(), plugins: { legend: { display: false } } },
  }));
  const totals = new Map();
  rows.filter((row) => row.category_id).forEach((row) => {
    const category = categoryById(row.category_id);
    if (!category) return;
    totals.set(category.name, (totals.get(category.name) || 0) + Number(row.amount));
  });
  state.charts.push(new Chart(document.querySelector("#category-chart"), {
    type: "doughnut",
    data: {
      labels: [...totals.keys()],
      datasets: [{ data: [...totals.values()], backgroundColor: ["#7168e8", "#64bc96", "#f0ac6e", "#6db3d4", "#dc8191", "#9d83cb"], borderWidth: 0 }],
    },
    options: { maintainAspectRatio: false, plugins: { legend: { position: "bottom", labels: { boxWidth: 9, usePointStyle: true, font: { size: 9 } } } } },
  }));
}

function renderUsers() {
  pageContent.innerHTML = `
    <div class="page-heading"><div><h2>Kelola pengguna</h2><p>Buat akun dengan nama pengguna dan password. Sampaikan password kepada pengguna secara langsung.</p></div>
      <button class="button primary" data-action="create-user">＋ Tambah pengguna</button>
    </div>
    <div class="card panel"><div class="table-wrap"><table>
      <thead><tr><th>Nama</th><th>Nama pengguna / email</th><th>Peran / aktivasi</th><th>Status</th><th>Bergabung</th></tr></thead>
      <tbody>${state.users.map((user) => `<tr>
        <td><strong>${escapeHtml(user.full_name || "Belum mengatur nama")}</strong></td>
        <td>${escapeHtml(user.username || user.email || "-")}</td>
        <td><select class="inline-select" data-user-role="${user.id}" aria-label="Peran ${escapeHtml(user.username || user.email || "")}">
          ${!user.is_active ? '<option value="" selected disabled>Menunggu aktivasi</option>' : ""}
          ${["admin", "cashier", "viewer"].map((role) => `<option value="${role}" ${user.is_active && role === user.role ? "selected" : ""}>${roleLabels[role]}</option>`).join("")}
        </select></td>
        <td>${user.is_active ? '<span class="kind-badge income">Aktif</span>' : '<span class="kind-badge expense">Menunggu</span>'}</td>
        <td>${formatDate(user.created_at)}</td>
      </tr>`).join("")}</tbody>
    </table></div></div>`;
  pageContent.querySelectorAll("[data-user-role]").forEach((select) => {
    select.addEventListener("change", async () => {
      const { error } = await state.client.rpc("set_profile_role", {
        target_user_id: select.dataset.userRole,
        new_role: select.value,
      });
      if (error) {
        notify(error.message, true);
        await handleSession(state.session);
        return;
      }
      notify("Peran pengguna diperbarui.");
      await handleSession(state.session);
    });
  });
}

function renderSettings() {
  pageContent.innerHTML = `
    <div class="page-heading"><div><h2>Pengaturan</h2><p>Pengaturan ini berlaku bersama untuk semua pengguna.</p></div></div>
    <section class="card panel settings-panel">
      <h3>Format nominal</h3>
      <form id="app-settings-form" data-form="app-settings">
        <label class="checkbox-option">
          <input name="decimals_enabled" type="checkbox" ${state.decimalsEnabled ? "checked" : ""} />
          Gunakan dua angka desimal pada nominal dan input
        </label>
      </form>
      <p class="muted">Jika nonaktif, nominal ditampilkan dalam rupiah bulat dan input tidak menambahkan ,00 otomatis. Nilai desimal yang sudah tersimpan tetap dipertahankan.</p>
    </section>`;
}

function transactionTable(rows, editable, wrap = false, options = {}) {
  const { hideCash = false, rowPopup = false, withWeekday = false, runningBalances = null } = options;
  const columnCount = 6 - Number(hideCash) + Number(editable && !rowPopup);
  const body = rows.length ? rows.map((row) => {
    const cash = cashById(row.cash_id);
    const category = categoryById(row.category_id);
    const transfer = row.kind.startsWith("transfer_");
    const label = row.kind === "income" ? "Masuk" : row.kind === "expense" ? "Keluar" : row.kind === "transfer_in" ? "Transfer masuk" : "Transfer keluar";
    const amountClass = row.kind === "income" || row.kind === "transfer_in" ? "income" : "expense";
    const owner = state.users.find((user) => user.id === row.created_by);
    const debtLinked = state.debts.some((debt) => debt.transaction_id === row.id) ||
      state.debtPayments.some((payment) => payment.transaction_id === row.id);
    const rowActions = debtLinked
      ? '<small class="muted">Kelola di Utang Piutang</small>'
      : `${!transfer ? `<button class="icon-button" data-action="edit-transaction" data-id="${row.id}">Ubah</button>` : ""}`;
    const rowInteractive = editable && rowPopup;
    const rowKindClass = transfer ? "transfer" : row.kind;
    return `<tr class="transaction-row-${rowKindClass}${rowInteractive ? " transaction-row-clickable" : ""}"
      ${rowInteractive ? `data-action="transaction-row-actions" data-id="${row.id}" tabindex="0" aria-haspopup="dialog" aria-label="Buka aksi transaksi"` : ""}>
      <td data-label="Tanggal">${formatDate(row.occurred_at, withWeekday)}<small class="transaction-time">${formatTime(row.occurred_at)}</small></td>
      <td data-label="Jenis"><span class="kind-badge ${transfer ? "transfer" : row.kind}">${label}</span></td>
      <td data-label="Kategori">${escapeHtml(category?.name || (transfer ? "Antar kas" : "Kategori diarsipkan"))}</td>
      ${hideCash ? "" : `<td data-label="Kas"><strong>${escapeHtml(cash?.name || "Kas diarsipkan")}</strong></td>`}
      <td data-label="Catatan / pencatat">${escapeHtml(row.note || "-")}${owner ? `<small class="muted" style="display:block;margin-top:3px">${escapeHtml(owner.full_name || owner.email)}</small>` : ""}</td>
      <td data-label="${runningBalances ? "Jumlah / saldo" : "Jumlah"}" class="amount ${amountClass}">
        ${money(row.amount)}
        ${runningBalances ? `<small class="running-balance">Saldo ${money(runningBalances.get(row.id))}</small>` : ""}
      </td>
      ${editable && !rowPopup ? `<td data-label="Aksi"><div class="row-actions">${rowActions}</div></td>` : ""}
    </tr>`;
  }).join("") : `<tr><td colspan="${columnCount}" class="empty-state">Belum ada transaksi pada filter ini.</td></tr>`;
  const table = `<div class="table-wrap" ${wrap ? 'id="transaction-table-wrap"' : ""}><table class="transaction-table${hideCash ? " cash-history-table" : ""}">
    <thead><tr><th>Tanggal &amp; jam</th><th>Jenis</th><th>Kategori</th>${hideCash ? "" : "<th>Kas</th>"}<th>Catatan / pencatat</th><th>${runningBalances ? "Jumlah / saldo" : "Jumlah"}</th>${editable && !rowPopup ? "<th>Aksi</th>" : ""}</tr></thead>
    <tbody>${body}</tbody></table></div>`;
  return table;
}

function openTransactionActionsDialog(id) {
  const row = state.transactions.find((item) => item.id === id);
  if (!row) return notify("Transaksi tidak ditemukan.", true);
  const transfer = Boolean(row.transfer_id) || row.kind.startsWith("transfer_");
  const debtLinked = state.debts.some((debt) => debt.transaction_id === row.id) ||
    state.debtPayments.some((payment) => payment.transaction_id === row.id);
  const category = categoryById(row.category_id);
  const kindLabel = row.kind === "income" ? "Kas masuk"
    : row.kind === "expense" ? "Kas keluar"
      : row.kind === "transfer_in" ? "Transfer masuk" : "Transfer keluar";
  const actions = debtLinked
    ? '<p class="transaction-action-note">Transaksi ini terhubung ke utang/piutang. Kelola melalui menu Utang Piutang.</p>'
    : `<p class="transaction-action-note">Hapus permanen tidak dapat dipulihkan${transfer ? " dan menghapus kedua sisi transfer" : ""}.</p>
      <div class="transaction-action-buttons">
        ${!transfer ? `<button class="button outline" type="button" data-dialog-action="edit-transaction" data-id="${row.id}">Ubah</button>` : ""}
        <button class="button danger permanent-delete-button" type="button" data-dialog-action="delete-transaction" data-id="${row.id}">Hapus permanen</button>
      </div>`;
  dialogContent.innerHTML = `
    <div class="dialog-content">
      ${dialogHeader("Aksi transaksi", formatDateTime(row.occurred_at, true))}
      <div class="transaction-action-summary">
        <strong>${kindLabel} · ${escapeHtml(category?.name || (transfer ? "Antar kas" : "Kategori diarsipkan"))}</strong>
        <span>${money(row.amount)}</span>
        <p>${escapeHtml(row.note || "Tidak ada catatan")}</p>
      </div>
      ${actions}
      <div class="dialog-actions"><button class="button outline" type="button" data-close-dialog>Tutup</button></div>
    </div>`;
  dialog.showModal();
}

function openTransactionDialog(mode, id) {
  const editing = mode === "edit";
  const existing = editing ? state.transactions.find((row) => row.id === id) : null;
  if (editing && (!existing || existing.transfer_id)) return notify("Transaksi ini tidak dapat diubah.", true);
  const selectedCash = cashById(existing?.cash_id || state.selectedCashId);
  if (!selectedCash?.is_active) return notify("Pilih buku kas aktif dari menu sebelum mencatat transaksi.", true);
  const kind = editing ? existing.kind : mode;
  const activeCategories = state.categories.filter((item) => item.is_active && item.kind === kind);
  dialogContent.innerHTML = `
    <div class="dialog-content">
      ${dialogHeader(editing ? "Ubah transaksi" : kind === "income" ? "Catat kas masuk" : "Catat kas keluar", `Transaksi dicatat pada Kas ${escapeHtml(selectedCash.name)}. Tanggal dan jam otomatis mengikuti waktu saat ini.`)}
      <form class="dialog-form" data-form="transaction" data-id="${existing?.id || ""}">
        <input type="hidden" name="cash_id" value="${escapeHtml(selectedCash.id)}" />
        <label>Kategori<select name="category_id" required>${options(activeCategories, existing?.category_id, "Pilih kategori")}</select></label>
        <div class="dialog-grid">
          <label>Jumlah (Rp)<input name="amount" type="text" inputmode="${state.decimalsEnabled ? "decimal" : "numeric"}" autocomplete="off" data-currency-input value="${existing ? formatCurrencyInput(existing.amount) : ""}" required /></label>
          <label>Tanggal &amp; jam<input name="occurred_at" type="datetime-local" value="${existing ? localDateTime(existing.occurred_at) : localDateTime(new Date())}" required /></label>
        </div>
        <label>Catatan (opsional)<textarea name="note" maxlength="500">${escapeHtml(existing?.note || "")}</textarea></label>
        <div class="dialog-actions"><button class="button outline" type="button" data-close-dialog>Batal</button><button class="button primary" type="submit">${editing ? "Simpan perubahan" : "Simpan transaksi"}</button></div>
      </form>
    </div>`;
  dialog.showModal();
}

function openDebtDialog(direction) {
  if (!canWrite()) return notify("Akun ini tidak memiliki izin mencatat utang/piutang.", true);
  const activeCashes = state.cashes.filter((cash) => cash.is_active);
  const categoryKind = direction === "receivable" ? "expense" : "income";
  const activeCategories = state.categories.filter((category) => category.is_active && category.kind === categoryKind);
  const isReceivable = direction === "receivable";
  const title = isReceivable ? "Catat piutang baru" : "Catat utang baru";
  dialogContent.innerHTML = `
    <div class="dialog-content">
      ${dialogHeader(title, "Catat saja, atau pilih untuk menghubungkan pokok pinjaman ke mutasi kas.")}
      <form class="dialog-form" data-form="debt" data-direction="${direction}">
        <label>Nama orang<input name="person_name" maxlength="120" autocomplete="off" required /></label>
        <label>Jumlah (Rp)<input name="amount" type="text" inputmode="${state.decimalsEnabled ? "decimal" : "numeric"}" autocomplete="off" data-currency-input required /></label>
        <label class="checkbox-option"><input name="link_to_cash" type="checkbox" data-toggle-cash-link /> Hubungkan pokok ke kas</label>
        <div class="dialog-grid hidden" data-cash-link-fields>
          <label>Kas<select name="cash_id" disabled>${options(activeCashes, state.selectedCashId, "Pilih kas")}</select></label>
          <label>Kategori<select name="category_id" disabled>${options(activeCategories, "", "Pilih kategori")}</select></label>
        </div>
        <label>Tanggal &amp; jam<input name="occurred_at" type="datetime-local" value="${localDateTime(new Date())}" required /></label>
        <label>Catatan (opsional)<textarea name="note" maxlength="500"></textarea></label>
        <div class="dialog-actions"><button class="button outline" type="button" data-close-dialog>Batal</button><button class="button primary" type="submit">Simpan ${isReceivable ? "piutang" : "utang"}</button></div>
      </form>
    </div>`;
  dialog.showModal();
}

function openDebtPaymentDialog(id) {
  if (!canWrite()) return notify("Akun ini tidak memiliki izin mencatat pembayaran.", true);
  const debt = state.debts.find((item) => item.id === id);
  if (!debt) return notify("Data utang/piutang tidak ditemukan.", true);
  const remaining = debtRemaining(debt);
  if (remaining <= 0) return notify("Utang/piutang ini sudah lunas.", true);
  const activeCashes = state.cashes.filter((cash) => cash.is_active);
  const categoryKind = debt.direction === "receivable" ? "income" : "expense";
  const activeCategories = state.categories.filter((category) => category.is_active && category.kind === categoryKind);
  const action = debt.direction === "receivable" ? "Terima cicilan" : "Bayar cicilan";
  dialogContent.innerHTML = `
    <div class="dialog-content">
      ${dialogHeader(action, `Sisa ${money(remaining)}. Pembayaran dapat dicatat saja atau dihubungkan ke mutasi kas.`)}
      <form class="dialog-form" data-form="debt-payment" data-id="${debt.id}">
        <label>Jumlah cicilan (Rp)<input name="amount" type="text" inputmode="${state.decimalsEnabled ? "decimal" : "numeric"}" autocomplete="off" data-currency-input required /></label>
        <label class="checkbox-option"><input name="link_to_cash" type="checkbox" data-toggle-cash-link /> Hubungkan pembayaran ke kas</label>
        <div class="dialog-grid hidden" data-cash-link-fields>
          <label>Kas<select name="cash_id" disabled>${options(activeCashes, state.selectedCashId, "Pilih kas")}</select></label>
          <label>Kategori<select name="category_id" disabled>${options(activeCategories, "", "Pilih kategori")}</select></label>
        </div>
        <label>Tanggal &amp; jam<input name="occurred_at" type="datetime-local" value="${localDateTime(new Date())}" required /></label>
        <label>Catatan (opsional)<textarea name="note" maxlength="500"></textarea></label>
        <div class="dialog-actions"><button class="button outline" type="button" data-close-dialog>Batal</button><button class="button primary" type="submit">${action}</button></div>
      </form>
    </div>`;
  dialog.showModal();
}

function openCashImportDialog(cashId) {
  const cash = cashById(cashId);
  if (!canWrite()) return notify("Akun ini tidak memiliki izin mengimpor transaksi.", true);
  if (!cash?.is_active) return notify("Pilih buku kas aktif sebelum mengimpor.", true);
  state.pendingCashImport = null;
  dialog.classList.add("wide-dialog");
  dialogContent.innerHTML = `
    <div class="dialog-content cash-import-dialog">
      ${dialogHeader("Impor buku kas lama", `Data akan masuk ke Kas ${escapeHtml(cash.name)}. Saldo awal NaLis tetap dipakai; kolom saldo dari Excel diabaikan.`)}
      <form class="dialog-form" data-form="cash-import" data-cash-id="${cash.id}">
        <label>Pilih file Excel (.xlsx)<input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" data-cash-import-file required /></label>
        <p class="cash-import-status" data-cash-import-status>File dibaca di browser. Pilih satu sheet dengan kolom tanggal, keterangan, kategori, masuk, dan keluar.</p>
        <label class="hidden" data-cash-import-sheet-wrap>Pilih sheet<select data-cash-import-sheet></select></label>
        <label class="hidden" data-cash-import-transfer-wrap>Kas pasangan untuk kategori Transfer Saldo
          <select data-cash-import-transfer></select>
          <small class="cash-import-transfer-hint">Masuk/Keluar menentukan arah. Baris cermin di sheet kas pasangan dicocokkan dari arah, tanggal, dan jumlah agar tidak digandakan.</small>
        </label>
        <div class="cash-import-preview hidden" data-cash-import-preview></div>
        <div class="dialog-actions"><button class="button outline" type="button" data-close-dialog>Batal</button><button class="button primary" type="submit" disabled>Impor transaksi</button></div>
      </form>
    </div>`;
  dialog.showModal();
}

async function loadCashImportFile(file) {
  state.pendingCashImport = null;
  const status = dialogContent.querySelector("[data-cash-import-status]");
  const sheetWrap = dialogContent.querySelector("[data-cash-import-sheet-wrap]");
  const preview = dialogContent.querySelector("[data-cash-import-preview]");
  const submit = dialogContent.querySelector('[data-form="cash-import"] [type="submit"]');
  sheetWrap.classList.add("hidden");
  preview.classList.add("hidden");
  preview.replaceChildren();
  submit.disabled = true;
  if (!file) return;
  if (!file.name.toLowerCase().endsWith(".xlsx")) throw new Error("Pilih file Excel berformat .xlsx.");
  if (file.size > 20 * 1024 * 1024) throw new Error("Ukuran file maksimal 20 MB.");
  status.textContent = "Membaca workbook dan mencari sheet buku kas...";

  const XLSX = await ensureXlsx();
  const workbook = XLSX.read(await file.arrayBuffer(), { cellDates: false });
  const sheets = workbook.SheetNames.map((name) => {
    const values = XLSX.utils.sheet_to_json(workbook.Sheets[name], {
      header: 1,
      raw: true,
      defval: null,
      blankrows: true,
    });
    const parsed = parseCashImportSheet(XLSX, name, values);
    return parsed;
  }).filter(Boolean);
  if (!sheets.length) {
    throw new Error("Tidak ada sheet dengan kolom tanggal, keterangan, kategori, masuk, dan keluar.");
  }
  state.pendingCashImport = { fileName: file.name, sheets };
  const select = dialogContent.querySelector("[data-cash-import-sheet]");
  select.innerHTML = sheets.map((sheet) => `<option value="${escapeHtml(sheet.name)}">${escapeHtml(sheet.name)} — ${sheet.transactions.length} transaksi</option>`).join("");
  sheetWrap.classList.remove("hidden");
  status.textContent = "Pilih satu sheet untuk kas ini. Setiap sheet bisa diimpor ke buku kas yang sesuai.";
  renderCashImportPreview(select.value);
}

function parseCashImportSheet(XLSX, name, rows) {
  const headerIndex = rows.findIndex((row, index) => index < 30 && findCashImportColumns(row));
  if (headerIndex < 0) return null;
  const columns = findCashImportColumns(rows[headerIndex]);
  const transactions = [];
  const errors = [];
  let skippedRows = 0;
  for (let index = headerIndex + 1; index < rows.length; index += 1) {
    const row = rows[index] || [];
    const sourceRow = index + 1;
    const description = String(row[columns.description] ?? "").trim();
    const categoryName = String(row[columns.category] ?? "").trim();
    const income = parseImportAmount(row[columns.income]);
    const expense = parseImportAmount(row[columns.expense]);
    if (!Number.isFinite(income) || !Number.isFinite(expense)) {
      errors.push(`Baris ${sourceRow}: nilai masuk/keluar bukan angka yang valid.`);
      continue;
    }
    if (income === 0 && expense === 0) {
      if (row.some((cell) => cell !== null && String(cell).trim() !== "")) skippedRows += 1;
      continue;
    }
    if (income < 0 || expense < 0 || (income > 0 && expense > 0)) {
      errors.push(`Baris ${sourceRow}: isi hanya satu kolom, Masuk atau Keluar, dengan nilai positif.`);
      continue;
    }
    if ([income, expense].some((amount) =>
      amount >= 1e16 || Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-7)) {
      errors.push(`Baris ${sourceRow}: jumlah harus maksimal 16 digit dan dua angka desimal.`);
      continue;
    }
    const occurredAt = parseImportDate(row[columns.date], XLSX);
    if (!occurredAt) {
      errors.push(`Baris ${sourceRow}: tanggal tidak terbaca.`);
      continue;
    }
    if (!categoryName) {
      errors.push(`Baris ${sourceRow}: kategori kosong.`);
      continue;
    }
    if (categoryName.length > 80) {
      errors.push(`Baris ${sourceRow}: nama kategori melebihi 80 karakter.`);
      continue;
    }
    if (description.length > 500) {
      errors.push(`Baris ${sourceRow}: keterangan melebihi 500 karakter.`);
      continue;
    }
    transactions.push({
      source_row: sourceRow,
      occurred_at: occurredAt,
      note: description,
      category_name: categoryName,
      kind: income > 0 ? "income" : "expense",
      amount: income > 0 ? income : expense,
    });
  }
  return { name, transactions, errors, skippedRows };
}

function findCashImportColumns(row) {
  const headers = row.map((value) => String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, ""));
  const find = (names) => headers.findIndex((header) => names.includes(header));
  const columns = {
    date: find(["haritanggal", "tanggal", "date"]),
    description: find(["keterangan", "catatan", "description"]),
    category: find(["kategori", "category"]),
    income: find(["masuk", "pemasukan", "income"]),
    expense: find(["keluar", "pengeluaran", "expense"]),
  };
  return Object.values(columns).every((index) => index >= 0) ? columns : null;
}

function parseImportAmount(value) {
  if (value === null || value === undefined || String(value).trim() === "") return 0;
  if (typeof value === "number") return value;
  let text = String(value).trim().replace(/rp/gi, "").replace(/\s/g, "");
  const negative = text.startsWith("-") || (text.startsWith("(") && text.endsWith(")"));
  text = text.replace(/[^\d.,]/g, "");
  if (!text) return Number.NaN;
  const comma = text.lastIndexOf(",");
  const dot = text.lastIndexOf(".");
  if (comma >= 0 && dot >= 0) {
    text = comma > dot ? text.replace(/\./g, "").replace(",", ".") : text.replace(/,/g, "");
  } else if (comma >= 0) {
    const decimalDigits = text.length - comma - 1;
    text = decimalDigits > 0 && decimalDigits <= 2 ? text.replace(",", ".") : text.replace(/,/g, "");
  } else if (dot >= 0 && /^-?\d{1,3}(\.\d{3})+$/.test(text)) {
    text = text.replace(/\./g, "");
  }
  const amount = Number(text);
  return negative ? -amount : amount;
}

function parseImportDate(value, XLSX) {
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    return new Date(
      value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate(),
      value.getUTCHours(), value.getUTCMinutes(), value.getUTCSeconds(),
    ).toISOString();
  }
  if (typeof value === "number") {
    const dateCode = XLSX.SSF.parse_date_code(value);
    if (!dateCode) return null;
    return new Date(
      dateCode.y, dateCode.m - 1, dateCode.d,
      dateCode.H, dateCode.M, Math.floor(dateCode.S),
    ).toISOString();
  }
  if (typeof value !== "string" || !value.trim()) return null;
  let text = value.trim().replace(/^[A-Za-zÀ-ÿ.]{2,12},\s*/, "");
  const isoMatch = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (isoMatch) {
    return buildImportDate(
      Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3]),
      Number(isoMatch[4] || 0), Number(isoMatch[5] || 0), Number(isoMatch[6] || 0),
    );
  }
  const match = text.match(/^(\d{1,2})[\s./-]+([A-Za-zÀ-ÿ]+|\d{1,2})[\s./-]+(\d{2,4})(?:[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (!match) return null;
  const monthNames = {
    jan: 1, januari: 1, feb: 2, februari: 2, mar: 3, maret: 3, apr: 4, april: 4,
    mei: 5, jun: 6, juni: 6, jul: 7, juli: 7, agu: 8, agustus: 8, sep: 9,
    september: 9, okt: 10, oktober: 10, nov: 11, november: 11, des: 12, desember: 12,
  };
  const monthText = match[2].toLocaleLowerCase("id-ID");
  const month = /^\d+$/.test(monthText) ? Number(monthText) : monthNames[monthText];
  let year = Number(match[3]);
  if (year < 100) year += year < 50 ? 2000 : 1900;
  if (!month || month > 12) return null;
  return buildImportDate(year, month, Number(match[1]), Number(match[4] || 0), Number(match[5] || 0), Number(match[6] || 0));
}

function buildImportDate(year, month, day, hour, minute, second) {
  const date = new Date(year, month - 1, day, hour, minute, second);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return date.toISOString();
}

function renderCashImportPreview(sheetName) {
  const pending = state.pendingCashImport;
  const sheet = pending?.sheets.find((item) => item.name === sheetName);
  const preview = dialogContent.querySelector("[data-cash-import-preview]");
  const submit = dialogContent.querySelector('[data-form="cash-import"] [type="submit"]');
  if (!sheet || !preview || !submit) return;
  pending.selectedSheetName = sheetName;
  const categoryStatus = summarizeImportCategories(sheet.transactions);
  const errors = [...sheet.errors, ...categoryStatus.errors];
  const sampleRows = sheet.transactions.slice(0, 8).map((transaction) => `
    <tr><td>${transaction.source_row}</td><td>${escapeHtml(formatDateTime(transaction.occurred_at))}</td>
      <td>${escapeHtml(transaction.note || "-")}</td><td>${escapeHtml(transaction.category_name)}</td>
      <td>${isTransferImportRow(transaction)
        ? transaction.kind === "income" ? "Transfer masuk" : "Transfer keluar"
        : transaction.kind === "income" ? "Masuk" : "Keluar"}</td>
      <td>${moneyWithCents(transaction.amount)}</td></tr>`).join("");
  const transferTransactions = sheet.transactions.filter(isTransferImportRow);
  const transferWrap = dialogContent.querySelector("[data-cash-import-transfer-wrap]");
  const transferSelect = dialogContent.querySelector("[data-cash-import-transfer]");
  const cashId = dialogContent.querySelector('[data-form="cash-import"]')?.dataset.cashId;
  const transferCashes = state.cashes.filter((cash) => cash.is_active && cash.id !== cashId);
  if (transferTransactions.length) {
    transferWrap.classList.remove("hidden");
    transferSelect.innerHTML = `<option value="">Pilih kas pasangan</option>${transferCashes.map((cash) =>
      `<option value="${cash.id}">${escapeHtml(cash.name)}</option>`).join("")}`;
    if (!transferCashes.some((cash) => cash.id === pending.transferCashId)) pending.transferCashId = null;
    transferSelect.value = pending.transferCashId || "";
    if (!transferCashes.length) errors.push("Kategori Transfer Saldo membutuhkan minimal satu kas pasangan lain yang aktif.");
    else if (!pending.transferCashId) errors.push("Pilih kas pasangan untuk baris kategori Transfer Saldo.");
  } else {
    transferWrap.classList.add("hidden");
    transferSelect.value = "";
  }
  const transferCashName = transferCashes.find((cash) => cash.id === pending.transferCashId)?.name;
  preview.innerHTML = `
    <div class="cash-import-summary">
      <strong>${sheet.transactions.length.toLocaleString("id-ID")} transaksi siap</strong>
      <span>${sheet.skippedRows.toLocaleString("id-ID")} baris saldo/kosong dilewati</span>
      <span>${categoryStatus.missing.length.toLocaleString("id-ID")} kategori baru</span>
    </div>
    ${categoryStatus.missing.length ? `<p class="cash-import-new-categories">Kategori yang akan dibuat: ${categoryStatus.missing.map(escapeHtml).join(", ")}</p>` : ""}
    ${errors.length ? `<div class="cash-import-errors"><strong>${errors.length.toLocaleString("id-ID")} masalah harus diperbaiki sebelum impor:</strong><ul>
      ${errors.slice(0, 10).map((error) => `<li>${escapeHtml(error)}</li>`).join("")}
      ${errors.length > 10 ? `<li>dan ${errors.length - 10} masalah lainnya</li>` : ""}
    </ul></div>` : ""}
    ${transferTransactions.length ? `<p class="cash-import-new-categories">Transfer Saldo akan dipasangkan dengan Kas ${escapeHtml(transferCashName || "(pilih kas pasangan)")}; arah mengikuti kolom Masuk/Keluar.</p>` : ""}
    ${sampleRows ? `<div class="table-wrap cash-import-table"><table><thead><tr><th>Baris</th><th>Tanggal</th><th>Keterangan</th><th>Kategori</th><th>Jenis</th><th>Jumlah</th></tr></thead><tbody>${sampleRows}</tbody></table></div>` : ""}
    <p class="cash-import-hint">Kolom Saldo dan baris SALDO AWAL tidak diimpor. Saldo awal NaLis tetap dipakai.</p>`;
  preview.classList.remove("hidden");
  submit.disabled = !sheet.transactions.length || errors.length > 0 || sheet.transactions.length > 2000;
}

function summarizeImportCategories(transactions) {
  const missing = new Map();
  const errors = [];
  transactions.forEach((transaction) => {
    if (isTransferImportRow(transaction)) return;
    const normalized = transaction.category_name.toLocaleLowerCase("id-ID");
    const matches = state.categories.filter((category) =>
      category.kind === transaction.kind && category.name.trim().toLocaleLowerCase("id-ID") === normalized);
    if (matches.some((category) => category.is_active)) return;
    if (matches.length) {
      errors.push(`Baris ${transaction.source_row}: kategori "${transaction.category_name}" diarsipkan; aktifkan dulu.`);
      return;
    }
    missing.set(`${transaction.kind}:${normalized}`, { name: transaction.category_name, kind: transaction.kind, row: transaction.source_row });
  });
  const missingCategories = [...missing.values()];
  if (missingCategories.length && state.profile.role !== "admin") {
    errors.push("Kategori baru hanya dapat dibuat oleh admin. Minta admin mengimpor data ini.");
  }
  return {
    missing: missingCategories.map((category) =>
      `${category.name} (${category.kind === "income" ? "Masuk" : "Keluar"})`),
    errors,
  };
}

function isTransferImportRow(transaction) {
  return transaction.category_name.trim().toLocaleLowerCase("id-ID") === "transfer saldo";
}

async function fingerprintImportRows(rows) {
  if (!window.crypto?.subtle) throw new Error("Browser ini tidak mendukung pemeriksaan duplikasi impor.");
  const content = new TextEncoder().encode(JSON.stringify(rows));
  const digest = await window.crypto.subtle.digest("SHA-256", content);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function openTransferDialog() {
  const cashes = state.cashes.filter((cash) => cash.is_active);
  if (cashes.length < 2) return notify("Transfer memerlukan setidaknya dua kas aktif.", true);
  dialogContent.innerHTML = `
    <div class="dialog-content">
      ${dialogHeader("Transfer antar kas", "Transfer dicatat berpasangan agar saldo kedua kas tetap sinkron.")}
      <form class="dialog-form" data-form="transfer">
        <div class="dialog-grid">
          <label>Dari kas<select name="source_cash_id" required>${options(cashes, state.selectedCashId, "Pilih kas asal")}</select></label>
          <label>Ke kas<select name="destination_cash_id" required>${options(cashes, "", "Pilih kas tujuan")}</select></label>
        </div>
        <div class="dialog-grid">
          <label>Jumlah (Rp)<input name="amount" type="text" inputmode="${state.decimalsEnabled ? "decimal" : "numeric"}" autocomplete="off" data-currency-input required /></label>
          <label>Tanggal &amp; jam<input name="occurred_at" type="datetime-local" value="${localDateTime(new Date())}" required /></label>
        </div>
        <label>Catatan (opsional)<textarea name="note" maxlength="500"></textarea></label>
        <div class="dialog-actions"><button class="button outline" type="button" data-close-dialog>Batal</button><button class="button primary" type="submit">Simpan transfer</button></div>
      </form>
    </div>`;
  dialog.showModal();
}

function openCashDialog(id) {
  const existing = id ? cashById(id) : null;
  dialogContent.innerHTML = `
    <div class="dialog-content">
      ${dialogHeader(existing ? "Ubah kas" : "Tambah kas", "Saldo awal menjadi titik awal perhitungan saldo kas.")}
      <form class="dialog-form" data-form="cash" data-id="${existing?.id || ""}">
        <label>Nama kas<input name="name" maxlength="80" value="${escapeHtml(existing?.name || "")}" required /></label>
        <label>Saldo awal (Rp)<input name="initial_balance" type="text" inputmode="${state.decimalsEnabled ? "decimal" : "numeric"}" autocomplete="off" data-currency-input value="${formatCurrencyInput(existing ? existing.initial_balance : 0)}" required /></label>
        <div class="dialog-actions"><button class="button outline" type="button" data-close-dialog>Batal</button><button class="button primary" type="submit">Simpan kas</button></div>
      </form>
    </div>`;
  dialog.showModal();
}

function openCategoryDialog(id, requestedKind = "income") {
  const existing = id ? categoryById(id) : null;
  const kind = existing?.kind || requestedKind;
  dialogContent.innerHTML = `
    <div class="dialog-content">
      ${dialogHeader(existing ? "Ubah kategori" : "Tambah kategori", "Kategori masuk dan keluar dikelola terpisah.")}
      <form class="dialog-form" data-form="category" data-id="${existing?.id || ""}">
        ${existing ? `<label>Jenis<input value="${kind === "income" ? "Kas masuk" : "Kas keluar"}" disabled /></label>` : `<label>Jenis kategori<select name="kind"><option value="income" ${kind === "income" ? "selected" : ""}>Kas masuk</option><option value="expense">Kas keluar</option></select></label>`}
        <label>Nama kategori<input name="name" maxlength="80" value="${escapeHtml(existing?.name || "")}" required /></label>
        <div class="dialog-actions"><button class="button outline" type="button" data-close-dialog>Batal</button><button class="button primary" type="submit">Simpan kategori</button></div>
      </form>
    </div>`;
  dialog.showModal();
}

function openDeleteCategoryDialog(id) {
  if (state.profile.role !== "admin") return notify("Hanya admin yang dapat menghapus kategori.", true);
  const category = categoryById(id);
  if (!category) return notify("Kategori tidak ditemukan.", true);
  const transactionCount = state.transactions.filter((row) => row.category_id === id).length;
  const debtCount = state.debts.filter((debt) => debt.category_id === id).length;
  const paymentCount = state.debtPayments.filter((payment) => payment.category_id === id).length;
  const linkedCount = transactionCount + debtCount + paymentCount;
  const replacements = state.categories.filter((item) =>
    item.id !== id && item.kind === category.kind && item.is_active);
  const replacementRequired = linkedCount > 0;
  const canDelete = !replacementRequired || replacements.length > 0;
  dialogContent.innerHTML = `
    <div class="dialog-content">
      ${dialogHeader("Hapus kategori", `Kategori ${escapeHtml(category.name)} akan dihapus.`)}
      ${replacementRequired
        ? `<p class="transaction-action-note">Kategori ini dipakai oleh ${transactionCount} transaksi, ${debtCount} utang/piutang, dan ${paymentCount} cicilan. Data tetap tersimpan; pilih kategori aktif pengganti dengan jenis yang sama.</p>
          <form class="dialog-form" data-form="delete-category" data-id="${category.id}">
            <label>Pindahkan ke kategori<select name="replacement_category_id" required ${canDelete ? "" : "disabled"}>
              ${options(replacements, null, "Pilih kategori pengganti")}
            </select></label>
            ${canDelete ? "" : '<p class="message error">Buat kategori aktif sejenis terlebih dahulu agar transaksi terkait tetap tersimpan.</p>'}
            <div class="dialog-actions"><button class="button outline" type="button" data-close-dialog>Batal</button>
              <button class="button danger" type="submit" ${canDelete ? "" : "disabled"}>Pindahkan &amp; hapus</button></div>
          </form>`
        : `<p class="transaction-action-note">Kategori ini belum dipakai transaksi, utang, atau cicilan. Penghapusan tidak bisa dibatalkan.</p>
          <form class="dialog-form" data-form="delete-category" data-id="${category.id}">
            <div class="dialog-actions"><button class="button outline" type="button" data-close-dialog>Batal</button>
              <button class="button danger" type="submit">Hapus kategori</button></div>
          </form>`}
    </div>`;
  dialog.showModal();
}

function openCategoryImportDialog() {
  if (state.profile.role !== "admin") return notify("Hanya admin yang dapat mengimpor kategori.", true);
  dialogContent.innerHTML = `
    <div class="dialog-content">
      ${dialogHeader("Impor kategori", "Tempel satu nama kategori per baris. Baris kosong dan nama duplikat akan dilewati.")}
      <form class="dialog-form" data-form="category-import">
        <label>Jenis kategori<select name="kind" required><option value="income">Kas masuk</option><option value="expense">Kas keluar</option></select></label>
        <label>Daftar kategori<textarea class="category-import-textarea" name="names" rows="10" placeholder="Gaji\nBonus\nPenjualan" required></textarea></label>
        <div class="dialog-actions"><button class="button outline" type="button" data-close-dialog>Batal</button><button class="button primary" type="submit">Impor kategori</button></div>
      </form>
    </div>`;
  dialog.showModal();
}

function openCreateUserDialog() {
  dialogContent.innerHTML = `
    <div class="dialog-content">
      ${dialogHeader("Tambah pengguna", "Akun langsung aktif. Buat password sementara dan sampaikan secara pribadi kepada pengguna.")}
      <form class="dialog-form" data-form="create-user">
        <label>Nama lengkap<input name="full_name" maxlength="120" autocomplete="name" required /></label>
        <label>Nama pengguna<input name="username" minlength="3" maxlength="32" pattern="[a-zA-Z0-9._-]+" autocomplete="username" required /><small class="muted">3–32 karakter: huruf, angka, titik, garis bawah, atau tanda hubung.</small></label>
        <label>Password sementara<input name="password" type="password" minlength="8" maxlength="128" autocomplete="new-password" required /><small class="muted">Minimal 8 karakter. Password dikelola aman oleh Supabase Auth.</small></label>
        <label>Peran awal<select name="role"><option value="viewer">Viewer — melihat laporan</option><option value="cashier">Pencatat — input dan koreksi transaksi</option><option value="admin">Admin — pengaturan dan pengguna</option></select></label>
        <div class="dialog-actions"><button class="button outline" type="button" data-close-dialog>Batal</button><button class="button primary" type="submit">Buat akun</button></div>
      </form>
    </div>`;
  dialog.showModal();
}

async function handleDialogSubmit(form) {
  if (!requireNetwork()) return;
  const submit = form.querySelector('[type="submit"]');
  submit.disabled = true;
  const values = new FormData(form);
  const data = Object.fromEntries(values.entries());
  try {
    if (form.dataset.form === "transaction") {
      const amount = parseCurrencyInput(data.amount);
      const occurredAt = new Date(data.occurred_at);
      if (!Number.isFinite(amount) || amount <= 0 || Number.isNaN(occurredAt.getTime())) throw new Error("Jumlah dan tanggal harus valid.");
      if (form.dataset.id) {
        const { error } = await state.client.rpc("update_transaction", {
          target_transaction_id: form.dataset.id,
          new_cash_id: data.cash_id,
          new_category_id: data.category_id,
          new_amount: amount,
          new_occurred_at: occurredAt.toISOString(),
          new_note: data.note.trim() || null,
        });
        if (error) throw error;
      } else {
        const kind = form.querySelector('[name="category_id"]').selectedOptions[0]?.dataset.kind;
        const { error } = await state.client.from("cash_transactions").insert({
          cash_id: data.cash_id,
          category_id: data.category_id,
          kind,
          amount,
          occurred_at: occurredAt.toISOString(),
          note: data.note.trim() || null,
          created_by: state.session.user.id,
        });
        if (error) throw error;
      }
      notify("Transaksi berhasil disimpan.");
    }
    if (form.dataset.form === "transfer") {
      if (data.source_cash_id === data.destination_cash_id) throw new Error("Kas asal dan tujuan harus berbeda.");
      const { error } = await state.client.rpc("create_transfer", {
        source_cash_id: data.source_cash_id,
        destination_cash_id: data.destination_cash_id,
        transfer_amount: parseCurrencyInput(data.amount),
        transfer_occurred_at: new Date(data.occurred_at).toISOString(),
        transfer_note: data.note.trim() || null,
      });
      if (error) throw error;
      notify("Transfer berhasil dicatat pada kedua kas.");
    }
    if (form.dataset.form === "debt") {
      const amount = parseCurrencyInput(data.amount);
      const occurredAt = new Date(data.occurred_at);
      const linkToCash = data.link_to_cash === "on";
      if (!data.person_name.trim() || !Number.isFinite(amount) || amount <= 0 || Number.isNaN(occurredAt.getTime())) {
        throw new Error("Nama orang, jumlah, dan tanggal harus valid.");
      }
      if (linkToCash && (!data.cash_id || !data.category_id)) {
        throw new Error("Pilih kas dan kategori jika pokok ingin dihubungkan ke kas.");
      }
      const { error } = await state.client.rpc("create_debt", {
        p_direction: form.dataset.direction,
        p_person_name: data.person_name.trim(),
        p_amount: amount,
        p_cash_id: linkToCash ? data.cash_id : null,
        p_category_id: linkToCash ? data.category_id : null,
        p_occurred_at: occurredAt.toISOString(),
        p_note: data.note.trim() || null,
      });
      if (error) throw error;
      notify(`${form.dataset.direction === "receivable" ? "Piutang" : "Utang"} berhasil dicatat${linkToCash ? " dan dihubungkan ke kas" : " tanpa memengaruhi kas"}.`);
    }
    if (form.dataset.form === "debt-payment") {
      const amount = parseCurrencyInput(data.amount);
      const occurredAt = new Date(data.occurred_at);
      const linkToCash = data.link_to_cash === "on";
      if (!Number.isFinite(amount) || amount <= 0 || Number.isNaN(occurredAt.getTime())) {
        throw new Error("Jumlah cicilan dan tanggal harus valid.");
      }
      if (linkToCash && (!data.cash_id || !data.category_id)) {
        throw new Error("Pilih kas dan kategori jika pembayaran ingin dihubungkan ke kas.");
      }
      const { error } = await state.client.rpc("record_debt_payment", {
        p_debt_id: form.dataset.id,
        p_amount: amount,
        p_cash_id: linkToCash ? data.cash_id : null,
        p_category_id: linkToCash ? data.category_id : null,
        p_occurred_at: occurredAt.toISOString(),
        p_note: data.note.trim() || null,
      });
      if (error) throw error;
      notify(`Pembayaran cicilan berhasil dicatat${linkToCash ? " dan dihubungkan ke kas" : " tanpa memengaruhi kas"}.`);
    }
    if (form.dataset.form === "cash-import") {
      const pending = state.pendingCashImport;
      const sheet = pending?.sheets.find((item) => item.name === pending.selectedSheetName);
      if (!pending || !sheet || !sheet.transactions.length || sheet.errors.length) {
        throw new Error("Pilih file dan sheet yang valid sebelum mengimpor.");
      }
      const categoryStatus = summarizeImportCategories(sheet.transactions);
      if (categoryStatus.errors.length) throw new Error(categoryStatus.errors[0]);
      if (sheet.transactions.length > 2000) throw new Error("Maksimal 2.000 transaksi per impor.");
      const transferRows = sheet.transactions.filter(isTransferImportRow).length;
      const transferCashId = transferRows ? pending.transferCashId : null;
      if (transferRows && (!transferCashId || transferCashId === form.dataset.cashId)) {
        throw new Error("Pilih kas pasangan yang berbeda dari kas yang sedang diimpor.");
      }
      const sourceHash = await fingerprintImportRows(sheet.transactions);
      const { data: result, error } = await state.client.rpc("import_cash_transactions", {
        p_cash_id: form.dataset.cashId,
        p_source_hash: sourceHash,
        p_source_name: pending.fileName,
        p_sheet_name: sheet.name,
        p_transfer_cash_id: transferCashId,
        p_rows: sheet.transactions,
      });
      if (error) throw error;
      state.pendingCashImport = null;
      const transferSummary = result.transfer_rows
        ? `; Transfer Saldo: ${Number(result.created_transfer_rows).toLocaleString("id-ID")} pasangan dibuat, ${Number(result.matched_transfer_rows).toLocaleString("id-ID")} cocok dengan impor kas lain dan tidak digandakan`
        : "";
      notify(`${Number(result.imported_rows).toLocaleString("id-ID")} baris diimpor${transferSummary}${result.created_categories
        ? `; ${Number(result.created_categories).toLocaleString("id-ID")} kategori baru dibuat`
        : ""}.`);
    }
    if (form.dataset.form === "cash") {
      const payload = {
        name: data.name.trim(),
        initial_balance: parseCurrencyInput(data.initial_balance),
      };
      const request = form.dataset.id
        ? state.client.from("cash_accounts").update(payload).eq("id", form.dataset.id)
        : state.client.from("cash_accounts").insert({ ...payload, created_by: state.session.user.id });
      const { error } = await request;
      if (error) throw error;
      notify("Kas berhasil disimpan.");
    }
    if (form.dataset.form === "category") {
      const payload = { name: data.name.trim() };
      const request = form.dataset.id
        ? state.client.from("categories").update(payload).eq("id", form.dataset.id)
        : state.client.from("categories").insert({ ...payload, kind: data.kind, created_by: state.session.user.id });
      const { error } = await request;
      if (error) throw error;
      notify("Kategori berhasil disimpan.");
    }
    if (form.dataset.form === "delete-category") {
      if (state.profile.role !== "admin") throw new Error("Hanya admin yang dapat menghapus kategori.");
      const { data: result, error } = await state.client.rpc("delete_category_with_reassignment", {
        p_category_id: form.dataset.id,
        p_replacement_category_id: data.replacement_category_id || null,
      });
      if (error) throw error;
      notify(`Kategori dihapus; ${Number(result.moved_transactions || 0)} transaksi dan ${Number(result.moved_debts || 0) + Number(result.moved_payments || 0)} catatan utang/cicilan dipindahkan.`);
    }
    if (form.dataset.form === "category-import") {
      if (state.profile.role !== "admin") throw new Error("Hanya admin yang dapat mengimpor kategori.");
      if (!["income", "expense"].includes(data.kind)) throw new Error("Jenis kategori tidak valid.");
      const pastedNames = String(data.names || "").split(/\r?\n/)
        .map((name, index) => ({ name: name.trim(), line: index + 1 }))
        .filter((entry) => entry.name);
      if (!pastedNames.length) throw new Error("Tempel minimal satu nama kategori.");
      const existingNames = new Set(state.categories
        .filter((category) => category.kind === data.kind)
        .map((category) => category.name.trim().toLocaleLowerCase("id-ID")));
      const seenNames = new Set();
      const names = [];
      let skipped = 0;
      pastedNames.forEach(({ name, line }) => {
        if (name.length > 80) throw new Error(`Nama kategori pada baris ${line} melebihi 80 karakter.`);
        const normalized = name.toLocaleLowerCase("id-ID");
        if (seenNames.has(normalized) || existingNames.has(normalized)) {
          skipped += 1;
          return;
        }
        seenNames.add(normalized);
        names.push(name);
      });
      if (names.length) {
        const rows = names.map((name) => ({ name, kind: data.kind, created_by: state.session.user.id }));
        const { error } = await state.client.from("categories").insert(rows);
        if (error) throw error;
      }
      notify(`${names.length} kategori diimpor${skipped ? `, ${skipped} duplikat dilewati` : ""}.`);
    }
    if (form.dataset.form === "create-user") {
      if (state.profile.role !== "admin") throw new Error("Hanya admin yang dapat membuat pengguna.");
      const username = data.username.trim().toLowerCase();
      if (!/^[a-z0-9._-]{3,32}$/.test(username)) throw new Error("Nama pengguna harus 3–32 karakter dan hanya memakai huruf, angka, titik, garis bawah, atau tanda hubung.");
      if (data.password.length < 8 || data.password.length > 128) throw new Error("Password harus 8–128 karakter.");
      const { error } = await state.client.functions.invoke("create-user", {
        body: {
          username,
          full_name: data.full_name.trim(),
          password: data.password,
          role: data.role,
        },
      });
      if (error) throw error;
      notify(`Akun ${username} berhasil dibuat. Sampaikan username dan password sementara kepada pengguna secara pribadi.`);
    }
    dialog.close();
    await handleSession(state.session);
  } catch (error) {
    notify(error.message || "Data tidak berhasil disimpan.", true);
    submit.disabled = false;
  }
}

async function voidTransaction(id) {
  if (!requireNetwork()) return;
  const row = state.transactions.find((item) => item.id === id);
  if (!row) return;
  const description = row.transfer_id ? "Kedua sisi transfer akan dibatalkan." : "Transaksi dibatalkan dan tidak lagi dihitung dalam saldo/laporan.";
  if (!window.confirm(`${description}\nCatatan transaksi tetap tersimpan sebagai jejak audit. Lanjutkan?`)) return;
  const { error } = await state.client.rpc("void_transaction", { target_transaction_id: id });
  if (error) throw error;
  notify("Transaksi dibatalkan.");
  await handleSession(state.session);
}

async function deleteTransaction(id) {
  if (!requireNetwork()) return;
  const row = state.transactions.find((item) => item.id === id);
  if (!row) throw new Error("Transaksi tidak ditemukan.");
  if (state.debts.some((debt) => debt.transaction_id === id) ||
      state.debtPayments.some((payment) => payment.transaction_id === id)) {
    throw new Error("Transaksi utang/piutang hanya dapat dikelola dari menu Utang Piutang.");
  }
  const isTransfer = Boolean(row.transfer_id);
  const warning = isTransfer
    ? "Kedua sisi transfer akan dihapus permanen dari buku kas."
    : "Transaksi ini akan dihapus permanen dan tidak dapat dipulihkan.";
  if (!window.confirm(`${warning}\nLanjutkan?`)) return;
  const { error } = await state.client.rpc("delete_cash_transaction", {
    target_transaction_id: id,
  });
  if (error) throw error;
  notify(isTransfer ? "Kedua sisi transfer berhasil dihapus." : "Transaksi berhasil dihapus.");
  await handleSession(state.session);
}

async function toggleCash(id) {
  if (!requireNetwork()) return;
  const cash = cashById(id);
  const next = !cash.is_active;
  if (!window.confirm(`${next ? "Aktifkan" : "Arsipkan"} kas "${cash.name}"?`)) return;
  const { error } = await state.client.from("cash_accounts").update({ is_active: next }).eq("id", id);
  if (error) throw error;
  notify(next ? "Kas diaktifkan." : "Kas diarsipkan.");
  await handleSession(state.session);
}

async function toggleCategory(id) {
  if (!requireNetwork()) return;
  const category = categoryById(id);
  const next = !category.is_active;
  if (!window.confirm(`${next ? "Aktifkan" : "Arsipkan"} kategori "${category.name}"?`)) return;
  const { error } = await state.client.from("categories").update({ is_active: next }).eq("id", id);
  if (error) throw error;
  notify(next ? "Kategori diaktifkan." : "Kategori diarsipkan.");
  await handleSession(state.session);
}

async function exportCashBook(format) {
  const cash = cashById(state.selectedCashId);
  if (!cash) return notify("Pilih buku kas yang ingin diekspor.", true);
  const monthKey = state.cashMonth || currentMonthKey();
  const rows = activeTransactions().filter((row) =>
    row.cash_id === cash.id && localDate(new Date(row.occurred_at)).startsWith(monthKey));
  const monthDate = new Date(Number(monthKey.slice(0, 4)), Number(monthKey.slice(5, 7)) - 1, 1);
  const monthLabel = new Intl.DateTimeFormat("id-ID", { month: "long", year: "numeric" }).format(monthDate);
  const safeCashName = cash.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  await exportRows(format, rows, `Buku kas ${cash.name} — ${monthLabel}`, `buku-kas-${safeCashName}-${monthKey}`);
}

async function exportReport(format) {
  const rows = state.reportRows || [];
  const filters = state.reportFilters || {};
  const title = `Laporan NaLis ${filters.from || ""} - ${filters.to || ""}`;
  const filename = `laporan-nalis-${filters.from || "semua"}-${filters.to || "semua"}`;
  await exportRows(format, rows, title, filename);
}

async function exportRows(format, rows, title, filename) {
  if (!rows.length) return notify("Tidak ada transaksi untuk diekspor.", true);
  const data = rows.map((row) => ({
    Tanggal: formatDateTime(row.occurred_at),
    Jenis: row.kind === "income" ? "Kas masuk" : row.kind === "expense" ? "Kas keluar" : row.kind === "transfer_in" ? "Transfer masuk" : "Transfer keluar",
    Kas: cashById(row.cash_id)?.name || "Kas diarsipkan",
    Kategori: categoryById(row.category_id)?.name || (row.transfer_id ? "Antar kas" : "-"),
    Catatan: row.note || "",
    Jumlah: Number(row.amount),
  }));
  if (format === "xlsx") {
    await ensureXlsx();
    const workbook = window.XLSX.utils.book_new();
    const worksheet = window.XLSX.utils.json_to_sheet(data);
    window.XLSX.utils.book_append_sheet(workbook, worksheet, "NaLis");
    window.XLSX.writeFile(workbook, `${filename}.xlsx`);
  } else {
    await ensurePdf();
    const pdf = new window.jspdf.jsPDF({ orientation: "landscape" });
    pdf.setFontSize(15);
    pdf.text(title, 14, 16);
    pdf.autoTable({
      startY: 23,
      head: [["Tanggal & jam", "Jenis", "Kas", "Kategori", "Catatan", "Jumlah (Rp)"]],
      body: data.map((item) => [item.Tanggal, item.Jenis, item.Kas, item.Kategori, item.Catatan, money(item.Jumlah)]),
      styles: { fontSize: 8, cellPadding: 2.5 },
      headStyles: { fillColor: [98, 88, 232] },
    });
    pdf.save(`${filename}.pdf`);
  }
  notify(`Ekspor ${format.toUpperCase()} berhasil dibuat.`);
}

function cashFilterOptions(selected = "") {
  return `<option value="">Semua kas</option>${state.cashes.map((cash) => `<option value="${cash.id}" ${selected === cash.id ? "selected" : ""}>${escapeHtml(cash.name)}${cash.is_active ? "" : " (arsip)"}</option>`).join("")}`;
}

function categoryFilterOptions(selected = "") {
  return `<option value="">Semua kategori</option>${state.categories.map((category) => `<option value="${category.id}" ${selected === category.id ? "selected" : ""}>${escapeHtml(category.name)} — ${category.kind === "income" ? "Masuk" : "Keluar"}${category.is_active ? "" : " (arsip)"}</option>`).join("")}`;
}

function options(items, selected, placeholder) {
  return `<option value="">${placeholder}</option>${items.map((item) => `<option value="${item.id}" ${selected === item.id ? "selected" : ""} ${item.kind ? `data-kind="${item.kind}"` : ""}>${escapeHtml(item.name)}</option>`).join("")}`;
}

function dialogHeader(title, subtitle) {
  return `<div class="dialog-header"><div><h2>${title}</h2><p>${subtitle}</p></div><button class="close-dialog" type="button" data-close-dialog aria-label="Tutup">×</button></div>`;
}

function summaryCard(label, value, hint, className = "") {
  return `<article class="card summary-card"><div class="label">${label}</div><div class="value ${className}">${value}</div><div class="hint">${hint}</div></article>`;
}

function activeTransactions() {
  return state.transactions.filter((row) => !row.voided_at);
}

function cashBalance(cashId) {
  const cash = cashById(cashId);
  if (!cash) return 0;
  return Number(cash.initial_balance) + activeTransactions()
    .filter((row) => row.cash_id === cashId)
    .reduce((sum, row) => sum + transactionBalanceDelta(row), 0);
}

function debtRemaining(debt) {
  const principalCents = Math.round(Number(debt.principal) * 100);
  const paidCents = state.debtPayments
    .filter((payment) => payment.debt_id === debt.id)
    .reduce((sum, payment) => sum + Math.round(Number(payment.amount) * 100), 0);
  return Math.max(0, principalCents - paidCents) / 100;
}

function total(rows) {
  return rows.reduce((sum, row) => sum + Number(row.amount), 0);
}

function cashRunningBalances(cashId) {
  const cash = cashById(cashId);
  if (!cash) return new Map();
  const rows = activeTransactions()
    .filter((row) => row.cash_id === cashId)
    .sort(compareTransactionsChronologically);
  const balances = new Map();
  let balance = Number(cash.initial_balance);
  rows.forEach((row) => {
    balance += transactionBalanceDelta(row);
    balances.set(row.id, balance);
  });
  return balances;
}

function compareTransactionsChronologically(left, right) {
  return new Date(left.occurred_at) - new Date(right.occurred_at) ||
    new Date(left.created_at || 0) - new Date(right.created_at || 0) ||
    left.id.localeCompare(right.id);
}

function transactionBalanceDelta(row) {
  return (row.kind === "income" || row.kind === "transfer_in" ? 1 : -1) * Number(row.amount);
}

function cashById(id) {
  return state.cashes.find((cash) => cash.id === id);
}

function categoryById(id) {
  return state.categories.find((category) => category.id === id);
}

function canWrite() {
  return state.profile?.role === "admin" || state.profile?.role === "cashier";
}

function chartOptions() {
  return {
    maintainAspectRatio: false,
    plugins: { legend: { position: "bottom", labels: { boxWidth: 9, usePointStyle: true, font: { size: 9 } } } },
    scales: {
      x: { grid: { display: false }, ticks: { font: { size: 9 } } },
      y: { border: { display: false }, grid: { color: "#f0f1f5" }, ticks: { font: { size: 9 }, callback: (value) => compactMoney(value) } },
    },
  };
}

function destroyCharts() {
  state.charts.forEach((chart) => chart.destroy());
  state.charts = [];
}

function money(value) {
  const amount = Number(value) || 0;
  const hasFraction = !Number.isInteger(amount);
  return new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    minimumFractionDigits: state.decimalsEnabled ? 2 : 0,
    maximumFractionDigits: state.decimalsEnabled || hasFraction ? 2 : 0,
  }).format(amount);
}

function moneyWithCents(value) {
  return money(value);
}

function formatCurrencyInput(value) {
  let text = typeof value === "number"
    ? (state.decimalsEnabled ? value.toFixed(2) : String(Math.trunc(value)))
    : String(value ?? "").trim();
  if (!text) return "";

  let whole = text;
  let fraction = "";
  let hasDecimalSeparator = false;
  if (state.decimalsEnabled) {
    const commaIndex = text.indexOf(",");
    const dotDecimal = commaIndex < 0 && /^\d+\.\d{1,2}$/.test(text);
    if (commaIndex >= 0 || dotDecimal) {
      hasDecimalSeparator = true;
      const parts = commaIndex >= 0 ? text.split(",", 2) : text.split(".", 2);
      whole = parts[0];
      fraction = (parts[1] || "").replace(/\D/g, "").slice(0, 2);
    }
  } else {
    whole = text.split(",")[0];
  }
  const digits = whole.replace(/\D/g, "");
  const groupedWhole = digits
    ? new Intl.NumberFormat("id-ID", { maximumFractionDigits: 0 }).format(Number(digits))
    : "";
  return hasDecimalSeparator ? `${groupedWhole},${fraction}` : groupedWhole;
}

function parseCurrencyInput(value) {
  const text = String(value ?? "").trim();
  if (!state.decimalsEnabled) return Number(text.split(",")[0].replace(/\D/g, ""));
  const commaIndex = text.indexOf(",");
  const dotDecimal = commaIndex < 0 && /^\d+\.\d{1,2}$/.test(text);
  if (commaIndex < 0 && !dotDecimal) return Number(text.replace(/\D/g, ""));
  const [whole, fraction = ""] = commaIndex >= 0 ? text.split(",", 2) : text.split(".", 2);
  const integerDigits = whole.replace(/\D/g, "") || "0";
  const decimalDigits = fraction.replace(/\D/g, "").slice(0, 2);
  return Number(decimalDigits ? `${integerDigits}.${decimalDigits}` : integerDigits);
}

function currencyIntegerEnd(value) {
  const decimalPosition = value.indexOf(",");
  return decimalPosition < 0 ? value.length : decimalPosition;
}

function positionAfterDigits(value, digitCount) {
  if (digitCount <= 0) return 0;
  let count = 0;
  for (let index = 0; index < value.length; index += 1) {
    if (/\d/.test(value[index])) count += 1;
    if (count === digitCount) return index + 1;
  }
  return currencyIntegerEnd(value);
}

function compactMoney(value) {
  const amount = Number(value) || 0;
  if (Math.abs(amount) >= 1_000_000) return `${(amount / 1_000_000).toLocaleString("id-ID", { maximumFractionDigits: 1 })} jt`;
  if (Math.abs(amount) >= 1_000) return `${(amount / 1_000).toLocaleString("id-ID", { maximumFractionDigits: 0 })} rb`;
  return String(amount);
}

function localDate(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function localDateTime(value) {
  const date = value instanceof Date ? value : new Date(value);
  return `${localDate(date)}T${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function formatTime(value) {
  if (!value) return "-";
  return new Intl.DateTimeFormat("id-ID", { hour: "2-digit", minute: "2-digit" }).format(new Date(value));
}

function formatDate(value, withWeekday = false) {
  if (!value) return "-";
  return new Intl.DateTimeFormat("id-ID", {
    ...(withWeekday ? { weekday: "short" } : {}),
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(new Date(value));
}

function formatDateTime(value, withWeekday = false) {
  if (!value) return "-";
  return new Intl.DateTimeFormat("id-ID", {
    ...(withWeekday ? { weekday: "short" } : {}),
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

function showAuthMessage(message, isError = false, isSuccess = false) {
  authMessage.textContent = message;
  authMessage.className = `message${isError ? " error" : ""}${isSuccess ? " success" : ""}`;
}

function notify(message, isError = false) {
  const networkError = !navigator.onLine || /failed to fetch|networkerror|load failed/i.test(message);
  toast.textContent = isError && networkError ? offlineMessage() : message;
  toast.classList.toggle("error", isError);
  toast.classList.add("visible");
  window.clearTimeout(state.toastTimer);
  state.toastTimer = window.setTimeout(() => toast.classList.remove("visible"), 3500);
}
