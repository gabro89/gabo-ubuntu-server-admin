"use strict";
/* Shared by every part of the page: state, API requests, language switch, small helpers. */

const $ = (selector) => document.querySelector(selector);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const TOKEN_KEY = "gsa.csrf";
function storedToken() {
  try { return localStorage.getItem(TOKEN_KEY) || ""; } catch { return ""; }
}

/* everything the page shows, so a language switch can render it again */
const state = {
  csrf: storedToken(),   // from the sign-in answer; sent with every request beside the cookie
  status: null,
  services: null,
  servicesError: "",
  packages: null,        // null | "checking" | "unreadable" | [names]
  update: null,          // null | "checking" | "fail" | check result from /api/update
  job: null,
  jobPoll: null,
  hiddenJob: "",         // the id of the task whose panel was closed
  startedJob: "",        // the id of the task started here, until its outcome has been shown
  selfUpdating: false,
  filterText: "",
  filterKind: "all",
  system: null,          // /api/system answer
  systemError: "",
  systemPoll: null,
  ports: null,           // /api/ports answer
  portsError: "",
  containers: null,      // /api/containers answer
  containersError: "",
  imageUpdates: { newer: [], unknown: [] },   // /api/image-updates answer: container names
  timers: null,          // /api/timers answer
  timersError: "",
  apps: null,            // /api/apps answer: {id: {installed, running, …}}
  appsError: "",
  autoUpdates: null,     // /api/auto-updates answer
  autoUpdatesError: "",
  power: null,           // /api/power answer: network cards and the wake alarm
  powerError: "",
  backup: null,          // /api/backup answer
  backupError: "",
  diskHealth: null,      // /api/disk-health answer
  diskHealthError: "",
  security: null,        // /api/security answer, only when its overview is switched on
  securityError: "",
};
const SYSTEM_REFRESH_MS = 10000;

class ApiError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function request(path, options = {}) {
  const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
  if (state.csrf) headers["X-CSRF-Token"] = state.csrf;
  const response = await fetch(path, { ...options, headers, credentials: "same-origin" });
  let data;
  try {
    data = await response.json();
  } catch {
    throw new ApiError(t("bad_response"), response.status, "bad_response");
  }
  if (!response.ok) {
    if (response.status === 401) {
      if (data.lang && !hasStoredLang() && data.lang !== LANG) setLang(data.lang, false);
      showLogin();
    }
    const key = data.code ? `err_${data.code}` : "";
    const message = key && I18N.en[key] ? t(key) : data.error || t("request_failed", response.status);
    throw new ApiError(message, response.status, data.code || "");
  }
  return data;
}

const post = (path, payload) => request(path, { method: "POST", body: JSON.stringify(payload || {}) });

/* ------------------------------------------------------------------ language and theme */
let LANG = pickLang(null);

function setLang(lang, persist) {
  if (!I18N[lang]) return;
  LANG = lang;
  if (persist) storeLang(lang);
  for (const select of document.querySelectorAll(".lang-select")) {
    if (!select.options.length) select.append(...Object.entries(LANGS).map(([code, name]) => new Option(name, code)));
    select.value = LANG;
  }
  applyI18n();
  renderAll();
}

function setTheme(choice, persist) {
  if (persist) {
    try { localStorage.setItem("gsa.theme", choice); } catch { /* private mode: until a reload */ }
  }
  applyTheme(choice);
  for (const button of document.querySelectorAll("[data-theme]")) {
    button.classList.toggle("active", button.dataset.theme === choice);
    button.setAttribute("aria-pressed", String(button.dataset.theme === choice));
  }
}

/* ------------------------------------------------------------------ page */
function setToken(token) {
  state.csrf = token;
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch { /* private mode: signed in until a reload */ }
}

function showLogin() {
  if (state.status) {   // signed out or expired: a reload leaves no server data, open dialog or running poll behind
    window.location.reload();
    return;
  }
  $("#dashboard").classList.add("hidden");
  $("#logout").classList.add("hidden");
  $("#login-lang").classList.remove("hidden");
  $("#update-badge").classList.add("hidden");
  $("#login-view").classList.remove("hidden");
}

function showDashboard() {
  $("#login-view").classList.add("hidden");
  $("#dashboard").classList.remove("hidden");
  $("#logout").classList.remove("hidden");
  $("#login-lang").classList.add("hidden");   // signed in, it is among the settings
}

let noticeTimer = 0;

function notify(text, isError = false) {
  const element = $("#notice");
  element.textContent = text;
  element.className = `message ${isError ? "error" : "success"}`;
  clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => element.classList.add("hidden"), 7000);
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

function renderAll() {
  renderStatus();
  renderSystem();
  renderDiskHealth();
  renderServices();
  renderTimers();
  renderContainers();
  renderPorts();
  renderApps();
  renderPackages();
  renderAutoUpdates();
  renderPower();
  renderBackup();
  renderTwoFactor();
  renderSecurity();
  renderApp();
  renderJob();
}

function renderStatus() {
  const status = state.status;
  if (!status) return;
  $("#version").textContent = t("version", status.version);
  $("#host-name").textContent = status.host;
  $("#system-notice").textContent = status.rebootRequired ? t("reboot_required") : t("system_ok");
}

/* ------------------------------------------------------------------ buttons and the confirm dialog */
function actionButton(label, className, onClick) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `button tiny ${className}`;
  button.textContent = label;
  button.addEventListener("click", onClick);
  return button;
}

/* disables the button while its data loads, so a press shows and cannot be repeated */
function onRefresh(selector, load) {
  $(selector).addEventListener("click", async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try { await load(); } finally { button.disabled = false; }
  });
}

/* a confirmation window with a text or any element; resolves to true when confirmed */
function askConfirm(title, body, okLabel, danger = false) {
  const dialog = $("#confirm-dialog");
  if (dialog.open) return Promise.resolve(false);   // a late answer must not take over a question about something else
  $("#confirm-title").textContent = title;
  $("#confirm-body").replaceChildren(body);
  const ok = $("#confirm-ok");
  ok.textContent = okLabel;
  ok.className = `button ${danger ? "danger" : "primary"}`;
  ok.disabled = false;
  dialog.returnValue = "";
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => {
      $("#confirm-body").replaceChildren();   // it may hold a password
      resolve(dialog.returnValue === "ok");
    }, { once: true });
  });
}

function setConfirmEnabled(enabled) {
  $("#confirm-ok").disabled = !enabled;
}

const pkgList = (names, className = "") => `<ul class="pkg-list ${className}">${names.map((name) => `<li><code>${escapeHtml(name)}</code></li>`).join("")}</ul>`;

/* ------------------------------------------------------------------ times and numbers */
/* "in 14 hours", "2 days ago" */
function relativeTime(seconds) {
  const diff = seconds - Date.now() / 1000;
  const steps = [["year", 31536000], ["month", 2592000], ["week", 604800], ["day", 86400], ["hour", 3600], ["minute", 60]];
  const format = new Intl.RelativeTimeFormat(locale(), { numeric: "auto" });
  for (const [unit, size] of steps) {
    if (Math.abs(diff) >= size) return format.format(Math.round(diff / size), unit);
  }
  return format.format(Math.round(diff / 60), "minute");
}

function clockTime(seconds) {
  const date = new Date(seconds * 1000);
  const soon = Math.abs(seconds - Date.now() / 1000) < 6 * 86400;
  return date.toLocaleString(locale(), soon
    ? { weekday: "long", hour: "2-digit", minute: "2-digit" }
    : { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

const locale = () => (LANG === "en" ? "en-US" : LANG);
const number = (value, digits = 1) => new Intl.NumberFormat(locale(), { maximumFractionDigits: digits }).format(value);

function bytes(value) {
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${number(value, value >= 100 || index === 0 ? 0 : 1)} ${units[index]}`;
}

function duration(seconds) {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days) return `${t("days", days)} ${t("hours", hours)}`;
  if (hours) return `${t("hours", hours)} ${t("minutes", minutes)}`;
  return t("minutes", minutes);
}

/* ------------------------------------------------------------------ links */
function openLink(url, label) {
  const link = document.createElement("a");
  link.href = url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.className = "link-chip";
  link.textContent = label;
  link.title = t("ports_open_title", url);
  return link;
}
