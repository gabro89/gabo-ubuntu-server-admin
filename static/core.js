"use strict";
/* Shared by every part of the page: state, API requests, language switch, small helpers. */

const $ = (selector) => document.querySelector(selector);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* everything the page shows, so a language switch can render it again */
const state = {
  csrf: "",
  status: null,
  services: null,
  servicesError: "",
  packages: null,        // null | "checking" | "unreadable" | [names]
  update: null,          // null | "checking" | "fail" | check result from /api/update
  job: null,
  jobPoll: null,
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
  timers: null,          // /api/timers answer
  timersError: "",
  apps: null,            // /api/apps answer: {id: {installed, running, …}}
  appsError: "",
  appsLoading: false,
  autoUpdates: null,     // /api/auto-updates answer
  autoUpdatesError: "",
  power: null,           // /api/power answer: network cards and the wake alarm
  powerError: "",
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
  if (options.method && options.method !== "GET" && state.csrf) headers["X-CSRF-Token"] = state.csrf;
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

/* ------------------------------------------------------------------ language */
function setLang(lang, persist) {
  if (!I18N[lang]) return;
  LANG = lang;
  if (persist) storeLang(lang);
  for (const button of document.querySelectorAll("[data-lang]")) {
    button.classList.toggle("active", button.dataset.lang === LANG);
    button.setAttribute("aria-pressed", String(button.dataset.lang === LANG));
  }
  applyI18n();
  renderAll();
}

/* ------------------------------------------------------------------ page */
function showLogin() {
  clearInterval(state.jobPoll);
  clearInterval(state.systemPoll);
  state.systemPoll = null;
  $("#dashboard").classList.add("hidden");
  $("#logout").classList.add("hidden");
  $("#update-badge").classList.add("hidden");
  $("#login-view").classList.remove("hidden");
}

function showDashboard() {
  $("#login-view").classList.add("hidden");
  $("#dashboard").classList.remove("hidden");
  $("#logout").classList.remove("hidden");
}

function notify(text, isError = false) {
  const element = $("#notice");
  element.textContent = text;
  element.className = `message ${isError ? "error" : "success"}`;
  window.setTimeout(() => element.classList.add("hidden"), 7000);
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

function renderAll() {
  renderStatus();
  renderSystem();
  renderServices();
  renderTimers();
  renderContainers();
  renderPorts();
  renderApps();
  renderPackages();
  renderAutoUpdates();
  renderPower();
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

/* a confirmation window with any content; resolves to true when confirmed */
function askConfirm(title, body, okLabel, danger = false) {
  const dialog = $("#confirm-dialog");
  $("#confirm-title").textContent = title;
  $("#confirm-body").replaceChildren(body);
  const ok = $("#confirm-ok");
  ok.textContent = okLabel;
  ok.className = `button ${danger ? "danger" : "primary"}`;
  ok.disabled = false;
  dialog.returnValue = "";
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => resolve(dialog.returnValue === "ok"), { once: true });
  });
}

function setConfirmEnabled(enabled) {
  $("#confirm-ok").disabled = !enabled;
}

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

const locale = () => (LANG === "hu" ? "hu-HU" : "en-US");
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
