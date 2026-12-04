"use strict";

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

/* ------------------------------------------------------------------ views */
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

const SERVICE_GROUPS = [
  { id: "installed", title: "svc_installed", hint: "svc_installed_hint", open: true },
  { id: "system", title: "svc_system", hint: "svc_system_hint", open: true },
];
/* installed programs are listed by category, in this order */
const CATEGORIES = ["media", "files", "network", "web", "security", "monitoring", "containers", "databases", "home", "tools", "other"];
const serviceGroupOf = (service) => service.group || "system";

function groupIsOpen(group) {
  try {
    const stored = localStorage.getItem(`gsa.services.${group.id}`);
    if (stored === "open" || stored === "closed") return stored === "open";
  } catch { /* private mode */ }
  return group.open;
}

function rememberGroup(group, open) {
  try { localStorage.setItem(`gsa.services.${group.id}`, open ? "open" : "closed"); } catch { /* private mode */ }
}

/* the base system's services are hidden unless asked for; a failed one still raises the warning */
function systemShown() {
  try { return localStorage.getItem("gsa.showSystem") === "1"; } catch { return false; }
}

function showSystem(show) {
  try { localStorage.setItem("gsa.showSystem", show ? "1" : "0"); } catch { /* private mode */ }
  if (show) rememberGroup(SERVICE_GROUPS[1], true);
  renderServices();
  renderTimers();
}

/* quick filters: [id, label key, test] */
const SERVICE_FILTERS = [
  ["all", "f_all", () => true],
  ["active", "f_active", (service) => service.active === "active"],
  ["stopped", "f_stopped", (service) => service.active === "inactive"],
  ["failed", "f_failed", (service) => service.active === "failed"],
  ["updates", "f_updates", (service) => Boolean(service.newVersion)],
  ["enabled", "f_enabled", (service) => service.enabled],
];

const isFiltering = () => state.filterText.trim() !== "" || state.filterKind !== "all";
const filterTest = () => (SERVICE_FILTERS.find(([id]) => id === state.filterKind) || SERVICE_FILTERS[0])[2];

function matchesSearch(service) {
  const words = state.filterText.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const text = [service.unit, service.description, service.summary, service.package, t(`cat_${service.category}`)].join(" ").toLowerCase();
  return words.every((word) => text.includes(word));
}

function renderServices() {
  renderTabs();
  const container = $("#service-list");
  renderFailedAlert();
  if (state.servicesError) {
    $("#svc-filters").replaceChildren();
    container.innerHTML = `<p class="error">${escapeHtml(state.servicesError)}</p>`;
    return;
  }
  if (!state.services) {
    container.innerHTML = `<p class="muted">${escapeHtml(t("loading_services"))}</p>`;
    return;
  }
  if (!state.services.length) {
    container.innerHTML = `<p class="muted">${escapeHtml(t("no_services"))}</p>`;
    return;
  }
  const withSystem = systemShown();
  const searched = state.services.filter(matchesSearch);
  const visible = withSystem ? searched : searched.filter((service) => serviceGroupOf(service) !== "system");
  renderFilterChips(visible);
  const test = filterTest();
  const shown = visible.filter(test);
  const groups = SERVICE_GROUPS.filter((group) => group.id !== "system" || withSystem);
  const blocks = groups.map((group) => serviceGroup(
    group,
    shown.filter((service) => serviceGroupOf(service) === group.id),
    state.services.filter((service) => serviceGroupOf(service) === group.id),
  ));
  container.replaceChildren(...blocks, systemSwitch(withSystem, searched.filter((service) => serviceGroupOf(service) === "system" && test(service))));
}

function systemSwitch(withSystem, systemMatches) {
  const bar = document.createElement("div");
  bar.className = "system-switch";
  const all = state.services.filter((service) => serviceGroupOf(service) === "system").length;
  if (!withSystem && isFiltering() && systemMatches.length) {
    const hint = document.createElement("span");
    hint.className = "muted";
    hint.textContent = t("svc_hidden_matches", systemMatches.length);
    bar.append(hint);
  }
  const button = document.createElement("button");
  button.type = "button";
  button.className = "button tiny secondary";
  button.textContent = withSystem ? t("svc_hide_system") : t("svc_show_system", all);
  button.addEventListener("click", () => showSystem(!withSystem));
  bar.append(button);
  return bar;
}

function renderFilterChips(searched) {
  const chips = SERVICE_FILTERS.map(([id, label, test]) => {
    const count = searched.filter(test).length;
    const button = document.createElement("button");
    button.type = "button";
    button.className = `chip${state.filterKind === id ? " active" : ""}${id === "failed" && count ? " danger" : ""}`;
    button.setAttribute("aria-pressed", String(state.filterKind === id));
    button.innerHTML = `${escapeHtml(t(label))} <span>${count}</span>`;
    button.addEventListener("click", () => {
      state.filterKind = state.filterKind === id && id !== "all" ? "all" : id;
      renderServices();
    });
    return button;
  });
  $("#svc-filters").replaceChildren(...chips);
}

function renderFailedAlert() {
  const alert = $("#failed-alert");
  const failed = (state.services || []).filter((service) => service.active === "failed");
  alert.classList.toggle("hidden", failed.length === 0);
  if (!failed.length) return;
  alert.innerHTML = `<span>⚠ ${escapeHtml(t("svc_failed_alert", failed.length))}
    <strong>${failed.map((service) => escapeHtml(service.unit)).join(", ")}</strong></span>`;
  const show = document.createElement("button");
  show.type = "button";
  show.className = "button tiny secondary";
  show.textContent = t("svc_failed_show");
  show.addEventListener("click", () => {
    state.filterKind = "failed";
    state.filterText = "";
    $("#svc-search").value = "";
    if (failed.some((service) => serviceGroupOf(service) === "system") && !systemShown()) showSystem(true);
    else renderServices();
  });
  alert.append(show);
}

/* by category (installed programs only), failed services first, then the helper's order (enabled first, by name) */
function serviceOrder(services, byCategory) {
  const rank = (service) => (byCategory ? CATEGORIES.indexOf(service.category || "other") : 0);
  return services
    .map((service, index) => [service, index])
    .sort(([a, ai], [b, bi]) => rank(a) - rank(b) || (b.active === "failed") - (a.active === "failed") || ai - bi)
    .map(([service]) => service);
}

function serviceGroup(group, services, all) {
  const details = document.createElement("details");
  details.className = "svc-group";
  const filtering = isFiltering();
  // while filtering, groups with matches open by themselves; that is not remembered as the user's choice
  details.open = filtering ? services.length > 0 : groupIsOpen(group);
  details.addEventListener("toggle", () => { if (!isFiltering()) rememberGroup(group, details.open); });
  const updatable = all.filter((service) => service.newVersion).length;
  const failed = all.filter((service) => service.active === "failed").length;
  const summary = document.createElement("summary");
  summary.innerHTML = `<span class="svc-group-title">${escapeHtml(t(group.title))}</span>
    <span class="count">${filtering ? `${services.length} / ${all.length}` : all.length}</span>
    ${failed ? `<span class="badge bad">${escapeHtml(t("svc_failed_badge", failed))}</span>` : ""}
    ${updatable ? `<span class="badge good">${escapeHtml(t("svc_updatable", updatable))}</span>` : ""}
    <small>${escapeHtml(t(group.hint))}</small>`;
  details.append(summary);
  if (!services.length) {
    const empty = document.createElement("p");
    empty.className = "muted svc-empty";
    empty.textContent = t(filtering ? "svc_no_match" : "svc_empty");
    details.append(empty);
    return details;
  }
  const byCategory = group.id === "installed";
  const wrap = document.createElement("div");
  wrap.className = "table-wrap";
  const table = document.createElement("table");
  table.innerHTML = `<thead><tr>
    <th>${escapeHtml(t("col_service"))}</th><th>${escapeHtml(t("col_version"))}</th><th>${escapeHtml(t("col_boot"))}</th>
    <th>${escapeHtml(t("col_status"))}</th><th>${escapeHtml(t("col_actions"))}</th></tr></thead>`;
  const body = document.createElement("tbody");
  let current = null;
  for (const service of serviceOrder(services, byCategory)) {
    if (byCategory && service.category !== current) {
      current = service.category;
      const head = document.createElement("tr");
      head.className = "group-row";
      head.innerHTML = `<td colspan="5">${escapeHtml(t(`cat_${current || "other"}`))}</td>`;
      body.append(head);
    }
    body.append(...serviceRows(service));
  }
  table.append(body);
  wrap.append(table);
  details.append(wrap);
  return details;
}

function actionButton(label, className, onClick) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `button tiny ${className}`;
  button.textContent = label;
  button.addEventListener("click", onClick);
  return button;
}

/* what the program is: shown when its row is opened */
function serviceDetails(service) {
  const panel = document.createElement("div");
  panel.className = "svc-details";
  const text = document.createElement("div");
  text.className = "svc-details-text";
  if (service.summary) {
    const summary = document.createElement("p");
    summary.className = "svc-details-summary";
    summary.textContent = service.summary;
    text.append(summary);
  }
  for (const paragraph of (service.details || "").split("\n\n").filter(Boolean)) {
    const element = document.createElement("p");
    element.textContent = paragraph;
    text.append(element);
  }
  if (!service.summary && !service.package) {
    const none = document.createElement("p");
    none.className = "muted";
    none.textContent = t("svc_no_info");
    text.append(none);
  }
  const facts = document.createElement("dl");
  facts.className = "facts";
  const fact = (label, value) => {
    if (!value) return;
    const term = document.createElement("dt");
    term.textContent = label;
    const data = document.createElement("dd");
    data.append(value);
    facts.append(term, data);
  };
  fact(t("d_unit"), service.unit);
  if (service.description && service.description !== service.unit) fact(t("d_description"), service.description);
  fact(t("svc_package"), service.package);
  if (service.version) fact(t("col_version"), service.newVersion ? t("d_version_new", service.version, service.newVersion) : service.version);
  if (service.group === "installed") fact(t("d_category"), t(`cat_${service.category || "other"}`));
  if (service.homepage) {
    const link = document.createElement("a");
    link.href = service.homepage;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = service.homepage.replace(/^https:\/\//, "").replace(/\/$/, "");
    fact(t("d_homepage"), link);
  }
  const links = webLinks(service.unit);
  if (links.length) {
    const chips = document.createElement("div");
    chips.className = "svc-links";
    chips.append(...links);
    fact(t("d_web"), chips);
  }
  panel.append(text, facts);
  const actions = document.createElement("div");
  actions.className = "svc-details-actions";
  if (service.newVersion) actions.append(actionButton(t("act_update_to", service.newVersion), "good-button", () => upgradePackage(service)));
  if (service.removable) actions.append(actionButton(t("act_remove"), "danger-outline", () => removePackage(service)));
  if (actions.childElementCount) panel.append(actions);
  return panel;
}

function serviceRows(service) {
  const row = document.createElement("tr");
  row.className = "svc-row";
  const infoRow = document.createElement("tr");
  infoRow.className = "info-row hidden";
  const infoCell = document.createElement("td");
  infoCell.colSpan = 5;
  infoRow.append(infoCell);

  const name = document.createElement("td");
  const title = document.createElement("button");
  title.type = "button";
  title.className = "svc-name";
  title.setAttribute("aria-expanded", "false");
  title.innerHTML = `<span class="svc-arrow" aria-hidden="true">▸</span><strong>${escapeHtml(service.unit)}</strong>`;
  const toggle = () => {
    const open = infoRow.classList.toggle("hidden") === false;
    if (open && !infoCell.childElementCount) infoCell.append(serviceDetails(service));
    title.setAttribute("aria-expanded", String(open));
    row.classList.toggle("info-open", open);
  };
  title.addEventListener("click", toggle);
  const description = document.createElement("small");
  description.textContent = service.summary || service.description;
  name.append(title, description);
  const links = webLinks(service.unit);
  if (links.length) {
    const chips = document.createElement("div");
    chips.className = "svc-links";
    chips.append(...links);
    name.append(chips);
  }

  const version = document.createElement("td");
  version.className = "svc-version";
  version.innerHTML = service.version ? `<code>${escapeHtml(service.version)}</code>` : '<span class="muted">—</span>';
  if (service.newVersion) {
    const badge = document.createElement("span");
    badge.className = "badge good";
    badge.textContent = `↑ ${service.newVersion}`;
    version.append(badge);
  }

  const boot = document.createElement("td");
  boot.innerHTML = `<span class="badge ${service.enabled ? "good" : "neutral"}">${escapeHtml(t(service.enabled ? "enabled" : "disabled"))}</span>`;
  const active = document.createElement("td");
  const failed = service.active === "failed";
  const stateClass = service.active === "active" ? "good" : failed ? "bad" : "neutral";
  active.innerHTML = `<span class="badge ${stateClass}">${escapeHtml(failed ? t("st_failed_unit") : service.active)}</span>`;
  if (failed) row.classList.add("failed");
  const actionsCell = document.createElement("td");
  const actions = document.createElement("div");
  actions.className = "service-actions";
  actionsCell.append(actions);
  if (service.newVersion && service.package) {
    actions.append(actionButton(t("act_update"), "good-button", () => upgradePackage(service)));
  }
  const list = service.enabled ? ["start", "restart", "stop", "disable"] : ["enable", "start", "restart", "stop"];
  for (const action of list) {
    const button = actionButton(t(`act_${action}`), "secondary", () => runServiceAction(action, service.unit));
    button.disabled = service.protected;
    actions.append(button);
  }
  actions.append(actionButton(t("act_logs"), failed ? "danger" : "secondary",
    () => openLogs(service.unit, `/api/logs?unit=${encodeURIComponent(service.unit)}`)));
  row.append(name, version, boot, active, actionsCell);
  return [row, infoRow];
}

async function upgradePackage(service) {
  if (!window.confirm(t("confirm_pkg_upgrade", service.package, service.newVersion))) return;
  await startJob("/api/package-upgrade", { package: service.package });
}

/* removal: first what apt would take with it, then a confirmation */
async function removePackage(service) {
  const body = document.createElement("div");
  body.innerHTML = `<p class="muted">${escapeHtml(t("rm_loading"))}</p>`;
  const answer = askConfirm(t("rm_title", service.package), body, t("act_remove"), true);
  setConfirmEnabled(false);
  try {
    const preview = await request(`/api/remove-preview?package=${encodeURIComponent(service.package)}`);
    const list = (names, className) => `<ul class="pkg-list ${className}">${names.map((name) => `<li><code>${escapeHtml(name)}</code></li>`).join("")}</ul>`;
    if (preview.blocked.length) {
      body.innerHTML = `<p class="error">${escapeHtml(t("rm_blocked"))}</p>${list(preview.blocked, "bad")}`;
    } else {
      body.innerHTML = `<p>${escapeHtml(t("rm_list", preview.remove.length))}</p>${list(preview.remove, "")}
        <p class="muted">${escapeHtml(t("rm_note"))}</p>`;
      setConfirmEnabled(true);
    }
  } catch (error) {
    body.innerHTML = `<p class="error">${escapeHtml(error.message)}</p>`;
  }
  if (await answer) await startJob("/api/remove", { package: service.package });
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

/* ------------------------------------------------------------------ systemd timers */
const timerFailed = (timer) => timer.serviceState === "failed" || (timer.result && !["success", "done"].includes(timer.result));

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

function timeCell(seconds, emptyKey) {
  if (!seconds) return `<span class="muted">${escapeHtml(t(emptyKey))}</span>`;
  return `<span>${escapeHtml(clockTime(seconds))}</span><small>${escapeHtml(relativeTime(seconds))}</small>`;
}

/* the soonest first; failed ones on top */
const timerOrder = (timers) => [...timers].sort((a, b) => (timerFailed(b) - timerFailed(a)) || ((a.next || Infinity) - (b.next || Infinity)));

function renderTimers() {
  renderTabs();
  const target = $("#timer-list");
  if (state.timersError) {
    target.innerHTML = `<p class="error">${escapeHtml(state.timersError)}</p>`;
    return;
  }
  if (!state.timers) {
    target.innerHTML = `<p class="muted">${escapeHtml(t("tm_loading"))}</p>`;
    return;
  }
  const withSystem = systemShown();
  const installed = state.timers.filter((timer) => (timer.group || "system") === "installed");
  const system = state.timers.filter((timer) => (timer.group || "system") !== "installed");
  const blocks = [];
  if (installed.length || (withSystem && system.length)) {
    const wrap = document.createElement("div");
    wrap.className = "table-wrap";
    const table = document.createElement("table");
    table.className = "timers-table";
    table.innerHTML = `<thead><tr><th>${escapeHtml(t("tm_col_timer"))}</th><th>${escapeHtml(t("tm_col_next"))}</th>
      <th>${escapeHtml(t("tm_col_last"))}</th><th>${escapeHtml(t("col_status"))}</th><th>${escapeHtml(t("col_actions"))}</th></tr></thead>`;
    const body = document.createElement("tbody");
    const groups = [["tm_installed", installed], ...(withSystem ? [["tm_system", system]] : [])];
    for (const [title, timers] of groups) {
      if (!timers.length) continue;
      const head = document.createElement("tr");
      head.className = "group-row";
      head.innerHTML = `<td colspan="5">${escapeHtml(t(title))} <span class="count">${timers.length}</span></td>`;
      body.append(head, ...timerOrder(timers).map(timerRow));
    }
    table.append(body);
    wrap.append(table);
    blocks.push(wrap);
  } else {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = t("tm_none_installed");
    blocks.push(empty);
  }
  const bar = document.createElement("div");
  bar.className = "system-switch";
  bar.append(actionButton(withSystem ? t("tm_hide_system") : t("tm_show_system", system.length), "secondary",
    () => showSystem(!withSystem)));
  blocks.push(bar);
  target.replaceChildren(...blocks);
}

function timerRow(timer) {
  const row = document.createElement("tr");
  const failed = timerFailed(timer);
  if (failed) row.classList.add("failed");
  const schedule = timer.schedule.length ? `<code class="schedule">${escapeHtml(timer.schedule.join(" · "))}</code>` : "";
  const lastBadge = !timer.last ? ""
    : failed ? `<span class="badge bad">${escapeHtml(t("tm_failed"))}</span>`
      : timer.serviceState === "active" || timer.serviceState === "activating" ? `<span class="badge">${escapeHtml(t("tm_running"))}</span>`
        : `<span class="badge good">${escapeHtml(t("tm_ok"))}</span>`;
  const stateBadge = timer.fileState === "static" ? `<span class="badge neutral">${escapeHtml(t("tm_static"))}</span>`
    : `<span class="badge ${timer.enabled ? "good" : "neutral"}">${escapeHtml(t(timer.enabled ? "enabled" : "disabled"))}</span>`;
  row.innerHTML = `<td><div class="svc-name"><strong title="${escapeHtml(timer.unit)}">${escapeHtml(timer.unit.replace(/\.timer$/, ""))}</strong></div>
      <small>${escapeHtml(timer.summary || timer.description)}</small>${schedule}</td>
    <td class="time-cell">${timeCell(timer.next, timer.enabled ? "tm_no_next" : "tm_off")}</td>
    <td class="time-cell">${timeCell(timer.last, "tm_never")}${lastBadge}</td>
    <td>${stateBadge}</td>`;
  const actionsCell = document.createElement("td");
  const actions = document.createElement("div");
  actions.className = "service-actions";
  actionsCell.append(actions);
  if (!timer.protected && timer.activates) actions.append(actionButton(t("tm_run"), "secondary", () => runTimerNow(timer)));
  if (!timer.protected && timer.fileState !== "static") {
    const action = timer.enabled ? "disable" : "enable";
    actions.append(actionButton(t(`act_${action}`), "secondary", () => toggleTimer(timer, action)));
  }
  if (timer.activates) {
    actions.append(actionButton(t("act_logs"), failed ? "danger" : "secondary",
      () => openLogs(timer.activates, `/api/logs?unit=${encodeURIComponent(timer.activates)}`)));
  }
  row.append(actionsCell);
  return row;
}

async function runTimerNow(timer) {
  if (!window.confirm(t("tm_run_confirm", timer.activates))) return;
  await startJob("/api/service", { action: "start", unit: timer.activates });
}

async function toggleTimer(timer, action) {
  if (!window.confirm(t("confirm_service", t(`act_${action}`), timer.unit))) return;
  await startJob("/api/timer", { action, unit: timer.unit });
}

async function loadTimers() {
  state.timersError = "";
  try {
    state.timers = await request("/api/timers");
  } catch (error) {
    if (error.status === 401) return;
    state.timersError = error.message;
  }
  renderTimers();
}

/* ------------------------------------------------------------------ system status */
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

/* green, then yellow above 80 %, red above 90 % */
const level = (percent) => (percent >= 90 ? "bad" : percent >= 80 ? "warn" : "good");

function meter(percent) {
  const clamped = Math.max(0, Math.min(100, percent));
  return `<div class="meter ${level(percent)}" role="progressbar" aria-valuemin="0" aria-valuemax="100"
    aria-valuenow="${Math.round(clamped)}"><span style="width:${clamped}%"></span></div>`;
}

function tile(label, value, hint, percent) {
  return `<div class="tile"><span class="tile-label">${escapeHtml(label)}</span>
    <strong class="tile-value">${escapeHtml(value)}</strong>
    ${percent == null ? "" : meter(percent)}
    <small>${escapeHtml(hint)}</small></div>`;
}

function renderSystem() {
  const tiles = $("#sys-tiles");
  const disks = $("#sys-disks");
  const system = state.system;
  if (!system) {
    tiles.innerHTML = `<p class="${state.systemError ? "error" : "muted"}">${escapeHtml(state.systemError || t("loading_status"))}</p>`;
    disks.replaceChildren();
    return;
  }
  const { cpu, memory, swap } = system;
  const memoryPercent = memory.total ? (100 * memory.used) / memory.total : 0;
  const parts = [
    tile(t("sys_cpu"), `${number(cpu.percent)} %`, t("sys_load", ...cpu.load.map((value) => number(value, 2)), cpu.cores), cpu.percent),
    tile(t("sys_memory"), `${number(memoryPercent, 0)} %`, t("sys_used_of", bytes(memory.used), bytes(memory.total)), memoryPercent),
  ];
  if (swap.total > 0) {
    const swapPercent = (100 * swap.used) / swap.total;
    parts.push(tile(t("sys_swap"), `${number(swapPercent, 0)} %`, t("sys_used_of", bytes(swap.used), bytes(swap.total)), swapPercent));
  }
  const started = new Date(Date.now() - system.uptime * 1000);
  const startedText = started.toLocaleString(locale(), { dateStyle: "medium", timeStyle: "short" });
  parts.push(tile(t("sys_uptime"), duration(system.uptime), t("sys_since", startedText)));
  if (system.temperature != null) parts.push(tile(t("sys_temp"), `${number(system.temperature)} °C`, t("sys_temp_hint")));
  tiles.innerHTML = parts.join("");
  if (state.systemError) tiles.insertAdjacentHTML("beforeend", `<p class="error tiles-error">${escapeHtml(state.systemError)}</p>`);

  if (!system.disks.length) {
    disks.innerHTML = `<p class="muted">${escapeHtml(t("sys_no_disks"))}</p>`;
    return;
  }
  disks.innerHTML = system.disks.map((disk) => `<div class="disk">
      <div class="disk-head"><strong title="${escapeHtml(disk.device)}">${escapeHtml(disk.mount)}</strong>
        <small>${escapeHtml(disk.device)} · ${escapeHtml(disk.type)}</small>
        <span class="disk-numbers">${escapeHtml(t("sys_used_of", bytes(disk.used), bytes(disk.total)))}
          · ${escapeHtml(t("sys_free", bytes(disk.free)))} · <b class="${level(disk.percent)}">${number(disk.percent, 0)} %</b></span></div>
      ${meter(disk.percent)}</div>`).join("");
}

async function loadSystem() {
  try {
    state.system = await request("/api/system");
    state.systemError = "";
  } catch (error) {
    if (error.status === 401) return;
    state.systemError = error.message;   // the last good numbers stay on screen
  }
  renderSystem();
}

/* the numbers refresh while the page is visible; a hidden tab does not ask the server */
function startSystemPoll() {
  clearInterval(state.systemPoll);
  state.systemPoll = window.setInterval(() => {
    if (!document.hidden && !$("#dashboard").classList.contains("hidden")) loadSystem();
  }, SYSTEM_REFRESH_MS);
}

/* ------------------------------------------------------------------ ports */
/* the address a browser on the home network uses for a port */
function portUrl(port) {
  if (!port.web || port.scope === "local") return "";
  let host = window.location.hostname;
  if (port.scope === "specific") {
    const reachable = port.addresses.find((address) => !address.startsWith("127.") && address !== "::1");
    if (!reachable) return "";
    host = reachable;
  }
  if (host.includes(":") && !host.startsWith("[")) host = `[${host}]`;
  return `${port.web}://${host}:${port.port}/`;
}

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

/* ↗ :port chips for the web pages a service serves */
function webLinks(unit) {
  if (!Array.isArray(state.ports)) return [];
  return state.ports
    .filter((port) => port.unit === unit && port.process !== "docker-proxy")   // those belong to the containers
    .map((port) => [port, portUrl(port)])
    .filter(([, url]) => url)
    .map(([port, url]) => openLink(url, `↗ :${port.port}`));
}

/* the service behind a port; for Docker's port forwarder, the container that published it */
function programDetail(port) {
  const container = port.process === "docker-proxy" ? containerOfPort(port.port) : null;
  if (container) return `<small>🐳 ${escapeHtml(container.name)}</small>`;
  return port.unit ? `<small>${escapeHtml(port.unit)}</small>` : "";
}

function containerOfPort(number) {
  const list = state.containers && state.containers.containers;
  return (list || []).find((container) => container.ports.some((port) => port.port === number && port.proto === "tcp")) || null;
}

function reachText(port) {
  if (port.scope === "all") return t("ports_all");
  if (port.scope === "local") return t("ports_local");
  return port.addresses.join(", ");
}

function renderPorts() {
  const container = $("#port-list");
  if (state.portsError) {
    container.innerHTML = `<p class="error">${escapeHtml(state.portsError)}</p>`;
    return;
  }
  if (!state.ports) {
    container.innerHTML = `<p class="muted">${escapeHtml(t("loading_ports"))}</p>`;
    return;
  }
  if (!state.ports.length) {
    container.innerHTML = `<p class="muted">${escapeHtml(t("ports_empty"))}</p>`;
    return;
  }
  const wrap = document.createElement("div");
  wrap.className = "table-wrap";
  const table = document.createElement("table");
  table.className = "ports-table";
  table.innerHTML = `<thead><tr><th>${escapeHtml(t("col_port"))}</th><th>${escapeHtml(t("col_reach"))}</th>
    <th>${escapeHtml(t("col_program"))}</th><th></th></tr></thead>`;
  const body = document.createElement("tbody");
  for (const port of state.ports) {
    const row = document.createElement("tr");
    const scopeClass = port.scope === "all" ? "good" : port.scope === "local" ? "neutral" : "";
    row.innerHTML = `<td><code>${port.port}</code></td>
      <td><span class="badge ${scopeClass}" title="${escapeHtml(port.addresses.join(", "))}">${escapeHtml(reachText(port))}</span></td>
      <td><strong>${escapeHtml(port.process || "—")}</strong>${programDetail(port)}</td>`;
    const action = document.createElement("td");
    const url = portUrl(port);
    if (url) action.append(openLink(url, `↗ ${t("ports_open")}`));
    row.append(action);
    body.append(row);
  }
  table.append(body);
  wrap.append(table);
  container.replaceChildren(wrap);
}

async function loadPorts() {
  state.ports = null;
  state.portsError = "";
  renderPorts();
  try {
    state.ports = await request("/api/ports");
  } catch (error) {
    state.portsError = error.message;
  }
  renderPorts();
  renderServices();   // the ↗ links in the service rows
}

/* ------------------------------------------------------------------ Docker containers */
/* `docker stop` ends a container with 0, 137 or 143 (signals); other exit codes mean the program failed */
const NORMAL_EXIT = new Set([0, 130, 137, 143]);
const containerFailed = (item) => item.state === "exited" && item.exitCode != null && !NORMAL_EXIT.has(item.exitCode);

function containerState(item) {
  if (containerFailed(item)) return ["bad", t("ct_failed", item.exitCode)];
  if (item.state === "running" && item.health === "unhealthy") return ["bad", t("ct_unhealthy")];
  if (item.state === "running") return ["good", t("ct_running")];
  if (item.state === "restarting") return ["warn", t("ct_restarting")];
  if (["paused", "created"].includes(item.state)) return ["neutral", t(`ct_${item.state}`)];
  return ["neutral", t("ct_stopped")];
}

function renderContainers() {
  const card = $("#containers-card");
  const answer = state.containers;
  const target = $("#container-list");
  renderTabs();
  $("#ct-summary").textContent = "";
  if (state.containersError) {
    target.innerHTML = `<p class="error">${escapeHtml(state.containersError)}</p>`;
    return;
  }
  if (!answer) {
    target.innerHTML = `<p class="muted">${escapeHtml(t("ct_loading"))}</p>`;
    return;
  }
  // without Docker on the server its tab is hidden; this shows only when the address is typed in
  if (!answer.available) {
    target.innerHTML = `<p class="muted">${escapeHtml(t("ct_unavailable"))}</p>`;
    return;
  }
  if (!answer.running) {
    target.innerHTML = `<p class="error">${escapeHtml(t("ct_not_running"))}</p>`;
    return;
  }
  const list = answer.containers || [];
  if (!list.length) {
    target.innerHTML = `<p class="muted">${escapeHtml(t("ct_none"))}</p>`;
    return;
  }
  $("#ct-summary").textContent = t("ct_summary", list.filter((item) => item.state === "running").length, list.length);
  const wrap = document.createElement("div");
  wrap.className = "table-wrap";
  const table = document.createElement("table");
  table.className = "containers-table";
  table.innerHTML = `<thead><tr><th>${escapeHtml(t("ct_col_container"))}</th><th>${escapeHtml(t("ct_col_state"))}</th>
    <th>${escapeHtml(t("ct_col_usage"))}</th><th>${escapeHtml(t("ct_col_ports"))}</th><th>${escapeHtml(t("col_actions"))}</th></tr></thead>`;
  const body = document.createElement("tbody");
  const grouped = list.some((item) => item.project);
  let project = null;
  for (const item of list) {
    if (grouped && item.project !== project) {
      project = item.project;
      const head = document.createElement("tr");
      head.className = "group-row";
      head.innerHTML = `<td colspan="5">${escapeHtml(project ? t("ct_project", project) : t("ct_standalone"))}</td>`;
      body.append(head);
    }
    body.append(containerRow(item));
  }
  table.append(body);
  wrap.append(table);
  target.replaceChildren(wrap);
}

function portChip(port) {
  const url = portUrl(port);
  const label = `${url ? "↗ " : ""}:${port.port}${port.proto === "tcp" ? "" : `/${port.proto}`}`;
  const chip = url ? openLink(url, label) : document.createElement("span");
  if (!url) {
    chip.className = "port-chip";
    chip.textContent = label;
  }
  chip.title = `${t("ct_port_title", port.port, port.target)}${url ? `\n${url}` : ""}`;
  return chip;
}

function containerRow(item) {
  const row = document.createElement("tr");
  const [stateClass, stateText] = containerState(item);
  if (stateClass === "bad") row.classList.add("failed");
  const restart = item.restart ? t(`ct_restart_${item.restart.replaceAll("-", "_")}`) : "";
  const stats = item.stats;
  const usage = stats && item.state === "running"
    ? `<span class="usage">${stats.cpu == null ? "—" : `${number(stats.cpu)} %`}</span><small>${stats.memory ? bytes(stats.memory) : "—"}</small>`
    : '<span class="muted">—</span>';
  row.innerHTML = `<td><div class="svc-name"><strong title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</strong></div>
      <small title="${escapeHtml(item.image)}">${escapeHtml(item.image)}</small></td>
    <td><span class="badge ${stateClass}">${escapeHtml(stateText)}</span>
      <small title="${escapeHtml(restart)}">${escapeHtml(item.status)}${item.restart && item.restart !== "no" ? " · ↻" : ""}</small></td>
    <td>${usage}</td>`;
  const ports = document.createElement("td");
  if (item.ports.length) {
    const chips = document.createElement("div");
    chips.className = "svc-links";
    chips.append(...item.ports.map(portChip));
    ports.append(chips);
  } else {
    ports.innerHTML = '<span class="muted">—</span>';
  }

  const actionsCell = document.createElement("td");
  const actions = document.createElement("div");
  actions.className = "service-actions";
  actionsCell.append(actions);
  const running = ["running", "restarting", "paused"].includes(item.state);
  if (item.project) actions.append(actionButton(t("act_update"), "secondary", () => updateContainer(item)));
  for (const action of running ? ["restart", "stop"] : ["start"]) {
    actions.append(actionButton(t(`act_${action}`), "secondary", () => runContainerAction(action, item.name)));
  }
  const logs = document.createElement("button");
  logs.type = "button";
  logs.className = `button tiny ${stateClass === "bad" ? "danger" : "secondary"}`;
  logs.textContent = t("act_logs");
  logs.addEventListener("click", () => openLogs(`🐳 ${item.name}`, `/api/container-logs?name=${encodeURIComponent(item.name)}`));
  actions.append(logs);
  actions.append(actionButton(t("act_delete"), "danger-outline", () => removeContainer(item)));
  row.append(ports, actionsCell);
  return row;
}

async function updateContainer(item) {
  if (!window.confirm(t("ct_update_confirm", item.name))) return;
  await startJob("/api/container", { action: "update", name: item.name });
}

async function removeContainer(item) {
  const body = document.createElement("div");
  body.innerHTML = `<p>${escapeHtml(t("ct_remove_body"))}</p>${item.project ? `<p class="muted">${escapeHtml(t("ct_remove_compose", item.project))}</p>` : ""}`;
  if (await askConfirm(t("ct_remove_title", item.name), body, t("act_delete"), true)) {
    await startJob("/api/container", { action: "remove", name: item.name });
  }
}

async function loadContainers() {
  state.containersError = "";
  try {
    state.containers = await request("/api/containers");
  } catch (error) {
    if (error.status === 401) return;
    state.containersError = error.message;
  }
  renderContainers();
  renderPorts();   // docker-proxy rows show the container name
}

async function runContainerAction(action, name) {
  if (!window.confirm(t("confirm_container", t(`act_${action}`), name))) return;
  await startJob("/api/container", { action, name });
}

/* ------------------------------------------------------------------ views (menu) */
/* the hash names must not be element ids, or the browser scrolls past the menu to that element */
const VIEWS = ["overview", "services", "timers", "containers", "ports", "apps"];

const dockerMissing = () => !state.containersError && state.containers && !state.containers.available;

function currentView() {
  const name = window.location.hash.replace("#", "");
  if (name === "containers" && dockerMissing()) return "overview";
  return VIEWS.includes(name) ? name : "overview";   // "#server" of older versions lands here too
}

const failedServices = () => (state.services || []).filter((service) => service.active === "failed");
const failedTimers = () => (state.timers || []).filter(timerFailed);
const failedContainers = () => ((state.containers && state.containers.containers) || []).filter(containerFailed);

/* red counts on the tabs, the Containers tab only with Docker, and the warning on the overview */
function renderTabs() {
  const counts = { services: failedServices().length, timers: failedTimers().length, containers: failedContainers().length };
  for (const tab of document.querySelectorAll(".tab")) {
    const count = counts[tab.dataset.view] || 0;
    const badge = tab.querySelector(".tab-count");
    badge.classList.toggle("hidden", !count);
    badge.textContent = count ? String(count) : "";
    badge.title = count ? t("tab_failed", count) : "";
  }
  $('.tab[data-view="containers"]').classList.toggle("hidden", Boolean(dockerMissing()));
  if (window.location.hash === "#containers" && dockerMissing()) showView();
  renderOverviewAlert(counts);
}

function renderOverviewAlert(counts) {
  const alert = $("#overview-alert");
  const issue = autoUpdatesIssue();
  const lines = [
    ["services", counts.services && t("ov_failed_services", counts.services)],
    ["timers", counts.timers && t("ov_failed_timers", counts.timers)],
    ["containers", counts.containers && t("ov_failed_containers", counts.containers)],
    ["auto-updates", issue && t(`au_issue_${issue}`)],   // not a view: the overview opens and scrolls to the card
  ].filter(([, text]) => text);
  alert.classList.toggle("hidden", !lines.length);
  alert.replaceChildren(...lines.map(([target, text]) => {
    const line = document.createElement("span");
    line.textContent = `⚠ ${text} `;
    const link = document.createElement("a");
    link.href = `#${target}`;
    link.textContent = t("ov_show");
    line.append(link);
    return line;
  }));
}

function showView() {
  const view = currentView();
  for (const name of VIEWS) $(`#view-${name}`).classList.toggle("hidden", name !== view);
  for (const tab of document.querySelectorAll(".tab")) {
    const active = tab.dataset.view === view;
    tab.classList.toggle("active", active);
    if (active) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
  }
  if (view === "apps" && state.status && !state.apps && !state.appsLoading) loadApps();
}

/* ------------------------------------------------------------------ recommended programs */
const appText = (app) => app[LANG] || app.en;
const appById = (id) => APP_CATALOG.find((app) => app.id === id);

/* the address of a program's web page, once it runs */
function appUrl(app, status) {
  if (!app.web || !status || !status.running) return "";
  if (app.web.process && Array.isArray(state.ports)) {
    const port = state.ports.find((entry) => entry.process === app.web.process && entry.web);
    if (port) return portUrl(port);
  }
  return `http://${window.location.hostname}:${app.web.port}/`;
}

function renderApps() {
  const target = $("#app-list");
  if (state.appsError) {
    target.innerHTML = `<p class="error">${escapeHtml(state.appsError)}</p>`;
    return;
  }
  if (!state.apps) {
    target.innerHTML = `<p class="muted">${escapeHtml(t("apps_loading"))}</p>`;
    return;
  }
  const sections = APP_CATEGORIES.map((category) => {
    const section = document.createElement("section");
    section.className = "app-section";
    const heading = document.createElement("h3");
    heading.className = "subheading";
    heading.textContent = t(`cat_${category}`);
    const grid = document.createElement("div");
    grid.className = "app-grid";
    grid.append(...APP_CATALOG.filter((app) => app.category === category).map(appCard));
    section.append(heading, grid);
    return section;
  });
  target.replaceChildren(...sections);
}

function appFacts(app, status) {
  const facts = [];
  if (!status.installed) return facts;
  if (app.id === "samba" && status.share) facts.push([t("app_share"), status.share], [t("app_user"), status.user || "—"]);
  if (app.id === "tailscale") {
    facts.push([t("app_ts_state"), t(`ts_${status.state}`) === `ts_${status.state}` ? status.state : t(`ts_${status.state}`)]);
    if (status.ips && status.ips.length) facts.push([t("app_address"), status.ips[0]]);
    if (status.dnsName) facts.push(["DNS", status.dnsName]);
  }
  if (app.kind === "docker" && status.folder) facts.push([t("app_folder"), status.folder]);
  return facts;
}

function appCard(app) {
  const text = appText(app);
  const status = (state.apps && state.apps[app.id]) || { installed: false, running: false };
  const card = document.createElement("article");
  card.className = `app-card${status.installed ? " installed" : ""}`;
  const stateBadge = status.installed
    ? `<span class="badge ${status.running ? "good" : "warn"}">${escapeHtml(t(status.running ? "app_running" : "app_stopped"))}</span>`
    : `<span class="badge neutral">${escapeHtml(t("app_not_installed"))}</span>`;
  const facts = appFacts(app, status);
  card.innerHTML = `<div class="app-head"><span class="app-icon" aria-hidden="true">${app.icon}</span>
      <div><h4>${escapeHtml(text.name)}</h4><div class="app-badges">${stateBadge}
        <span class="badge">${escapeHtml(t(app.kind === "docker" ? "app_kind_docker" : "app_kind_apt"))}</span></div></div></div>
    <p class="app-summary">${escapeHtml(text.summary)}</p>
    <p class="app-details">${escapeHtml(text.details)}</p>
    ${text.note ? `<p class="app-note">ℹ ${escapeHtml(text.note)}</p>` : ""}
    ${facts.length ? `<dl class="facts">${facts.map(([label, value]) => `<dt>${escapeHtml(label)}</dt><dd><code>${escapeHtml(value)}</code></dd>`).join("")}</dl>` : ""}`;
  const actions = document.createElement("div");
  actions.className = "app-actions";
  if (!status.installed) {
    actions.append(actionButton(t("app_install"), "primary", () => installApp(app)));
  } else {
    const url = appUrl(app, status);
    if (url) {
      const open = openLink(url, `↗ ${t("app_open")}`);
      open.className = "button tiny primary";
      actions.append(open);
    }
    if (app.id === "tailscale" && status.state !== "Running") actions.append(actionButton(t("app_login"), "primary", tailscaleLogin));
    actions.append(actionButton(t("app_remove"), "danger-outline", () => removeApp(app)));
  }
  const site = document.createElement("a");
  site.href = app.homepage;
  site.target = "_blank";
  site.rel = "noopener noreferrer";
  site.className = "app-site";
  site.textContent = t("app_website");
  actions.append(site);
  card.append(actions);
  return card;
}

function passwordFields() {
  const wrap = document.createElement("div");
  wrap.innerHTML = `<label for="share-pw">${escapeHtml(t("share_password"))}</label>
    <input id="share-pw" type="password" autocomplete="new-password" minlength="8">
    <label for="share-pw2">${escapeHtml(t("share_password_again"))}</label>
    <input id="share-pw2" type="password" autocomplete="new-password" minlength="8">
    <p class="muted small-note" id="share-pw-note">${escapeHtml(t("share_password_hint"))}</p>`;
  const check = () => {
    const first = wrap.querySelector("#share-pw").value;
    const second = wrap.querySelector("#share-pw2").value;
    const note = wrap.querySelector("#share-pw-note");
    const mismatch = second && first !== second;
    note.textContent = mismatch ? t("share_mismatch") : t("share_password_hint");
    note.classList.toggle("error", mismatch);
    setConfirmEnabled(first.length >= 8 && first === second);
  };
  wrap.addEventListener("input", check);
  return wrap;
}

async function installApp(app) {
  const text = appText(app);
  const body = document.createElement("div");
  const lines = [];
  if (app.kind === "docker") {
    if (!state.apps.docker || !state.apps.docker.installed) lines.push(t("app_install_docker_first"));
    lines.push(t("app_install_docker", `/srv/gabo-apps/${app.id}`));
  } else {
    lines.push(t(app.id === "tailscale" ? "app_install_tailscale" : "app_install_apt"));
  }
  lines.push(t("app_install_time"));
  body.innerHTML = lines.map((line) => `<p>${escapeHtml(line)}</p>`).join("");
  let fields = null;
  if (app.password) {
    fields = passwordFields();
    body.append(fields);
  }
  const answer = askConfirm(t("app_install_title", text.name), body, t("app_install"));
  if (fields) {
    setConfirmEnabled(false);
    fields.querySelector("#share-pw").focus();
  }
  if (!(await answer)) return;
  const payload = { action: "install", id: app.id };
  if (fields) payload.password = fields.querySelector("#share-pw").value;
  await startJob("/api/app", payload);
  $("#job-card").scrollIntoView({ behavior: "smooth", block: "center" });
}

async function removeApp(app) {
  const text = appText(app);
  const body = document.createElement("div");
  const lines = [t(app.kind === "docker" ? "app_remove_docker" : "app_remove_apt", `/srv/gabo-apps/${app.id}`)];
  if (app.id === "adguardhome") lines.push(t("app_remove_dns"));
  body.innerHTML = lines.map((line) => `<p>${escapeHtml(line)}</p>`).join("");
  if (!(await askConfirm(t("app_remove_title", text.name), body, t("app_remove"), true))) return;
  await startJob("/api/app", { action: "remove", id: app.id });
  $("#job-card").scrollIntoView({ behavior: "smooth", block: "center" });
}

async function tailscaleLogin() {
  let answer;
  try {
    answer = await post("/api/tailscale-login");
  } catch (error) {
    notify(error.message, true);
    return;
  }
  if (answer.state === "Running") {
    notify(t("ts_connected"));
    await loadApps();
    return;
  }
  const body = document.createElement("div");
  if (answer.authUrl) {
    body.innerHTML = `<p>${escapeHtml(t("ts_login_body"))}</p>`;
    const link = openLink(answer.authUrl, `↗ ${t("ts_login_open")}`);
    link.className = "button primary";
    body.append(link);
  } else {
    body.innerHTML = `<p class="error">${escapeHtml(t("ts_no_link"))}</p>`;
  }
  await askConfirm(t("ts_login_title"), body, t("close"));
  await loadApps();
}

async function loadApps() {
  state.appsLoading = true;
  state.appsError = "";
  renderApps();
  try {
    state.apps = await request("/api/apps");
  } catch (error) {
    if (error.status !== 401) state.appsError = error.message;
  }
  state.appsLoading = false;
  renderApps();
}

/* ------------------------------------------------------------------ service log */
async function openLogs(title, path) {
  const dialog = $("#log-dialog");
  dialog.dataset.path = path;
  $("#log-title").textContent = title;
  if (!dialog.open) dialog.showModal();
  await loadLogs();
}

/* journalctl -o short-iso: "2026-12-04T03:00:01+0100 source[pid]: message"; docker logs --timestamps: "2026-…Z message" */
const JOURNAL_LINE = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)([+-]\d\d):?(\d\d)\s+([^\s:[]+)(?:\[\d+\])?:\s?(.*)$/;
const STAMPED_LINE = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z)\s(.*)$/;
const LEVEL_LINE = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d),\d+ ([A-Z]+) (.*)$/;
const LOG_ERROR = /\b(error|errors|failed|failure|fatal|panic|critical|exception|denied|traceback|segfault|killed)\b|\bexit(?:ed)?[ ,].*\b(?:code|status)[=: ]*[1-9]/i;
const LOG_WARNING = /\b(warn|warning|deprecated|timeout|timed out|retry|retrying|unable|cannot|can't|refused)\b/i;

function parseLogLine(line) {
  let match = JOURNAL_LINE.exec(line);
  if (match) return { time: new Date(`${match[1]}${match[2]}:${match[3]}`), source: match[4], text: match[5] };
  match = STAMPED_LINE.exec(line);
  if (match) return { time: new Date(match[1]), source: "", text: match[2] };
  match = LEVEL_LINE.exec(line);   // local time; the level is shown only when it is not INFO
  if (match) return { time: new Date(`${match[1]}T${match[2]}`), source: match[3] === "INFO" ? "" : match[3], text: match[4] };
  return null;
}

/* entries newest first; lines without a time stamp (stack traces, continued output) stay with their entry */
function logEntries(text) {
  const entries = [];
  for (const line of text.split("\n")) {
    const parsed = parseLogLine(line);
    if (parsed || !entries.length) entries.push({ time: parsed ? parsed.time : null, source: parsed ? parsed.source : "", lines: [parsed ? parsed.text : line] });
    else entries[entries.length - 1].lines.push(line);
  }
  return entries.reverse();
}

/* the time of day; earlier days get the date too */
function logTime(time) {
  if (!time || Number.isNaN(time.getTime())) return "";
  const pad = (value) => String(value).padStart(2, "0");
  const clock = `${pad(time.getHours())}:${pad(time.getMinutes())}:${pad(time.getSeconds())}`;
  return time.toDateString() === new Date().toDateString() ? clock : `${pad(time.getMonth() + 1)}.${pad(time.getDate())}. ${clock}`;
}

function renderLog(output, text) {
  const entries = logEntries(text);
  output.classList.toggle("no-source", !entries.some((entry) => entry.source));
  const rows = entries.map((entry) => {
    const message = entry.lines.join("\n");
    const tested = `${entry.source} ${message}`;
    const level = LOG_ERROR.test(tested) ? " log-error" : LOG_WARNING.test(tested) ? " log-warning" : "";
    return `<div class="log-entry${level}"><time>${escapeHtml(logTime(entry.time))}</time>`
      + `<span class="log-source">${escapeHtml(entry.source)}</span><span class="log-message">${escapeHtml(message)}</span></div>`;
  });
  output.innerHTML = rows.join("");
  output.scrollTop = 0;
}

async function loadLogs() {
  const path = $("#log-dialog").dataset.path;
  const output = $("#log-output");
  output.classList.remove("error");
  output.textContent = t("logs_loading");
  try {
    const { log } = await request(path);
    const text = (log || "").trim();
    if (!text || text === "-- No entries --") output.textContent = t("logs_empty");
    else renderLog(output, text);
  } catch (error) {
    output.classList.add("error");
    output.textContent = error.message;
  }
}

function renderPackages() {
  const packages = state.packages;
  let text = t("pkg_hint");
  if (packages === "checking") text = t("pkg_checking");
  else if (packages === "unreadable") text = t("pkg_unreadable");
  else if (Array.isArray(packages)) text = packages.length ? t("pkg_found", packages.length, packages.join(", ")) : t("pkg_none");
  $("#package-status").textContent = text;
  $("#upgrade").disabled = !Array.isArray(packages) || packages.length === 0;
}

/* ------------------------------------------------------------------ automatic security updates */
const AU_STALE_DAYS = 7;

/* "off", "failed", "stale" or "" – what the overview warns about */
function autoUpdatesIssue() {
  const info = state.autoUpdates;
  if (!info || !info.available) return "";
  if (!info.enabled) return "off";
  const last = info.lastRun;
  if (last && last.result === "error") return "failed";
  if (last && last.time && Date.now() / 1000 - last.time > AU_STALE_DAYS * 86400) return "stale";
  return "";
}

function auFact(label, value) {
  const row = document.createElement("p");
  row.className = "au-fact";
  row.innerHTML = `<span class="muted">${escapeHtml(label)}</span> ${escapeHtml(value)}`;
  return row;
}

function auLastRun(run) {
  if (!run || !run.time) return t("au_never");
  const when = `${clockTime(run.time)} (${relativeTime(run.time)})`;
  if (run.result === "upgraded") return `${when} – ${t("au_installed", run.packages.length)}`;
  if (run.result === "none") return `${when} – ${t("au_nothing")}`;
  if (run.result === "error") return `${when} – ${t("au_error")}`;
  return `${when} – ${t("au_running")}`;
}

function renderAutoUpdates() {
  const box = $("#auto-updates");
  const info = state.autoUpdates;
  if (state.autoUpdatesError) {
    box.className = "auto-updates";
    box.innerHTML = `<p class="error">${escapeHtml(state.autoUpdatesError)}</p>`;
    return;
  }
  if (!info || !info.available) {
    box.className = "auto-updates hidden";
    return;
  }
  const issue = autoUpdatesIssue();
  box.className = `auto-updates ${issue ? "au-bad" : "au-ok"}`;
  const title = document.createElement("p");
  title.className = "au-title";
  title.textContent = issue ? `⚠ ${t(`au_title_${issue}`)}` : `✓ ${t("au_title_on")}`;
  const parts = [title];
  if (issue === "off") {
    parts.push(auFact("", t("au_off_hint")));
    if (info.problems.includes("not-installed")) parts.push(auFact("", t("au_not_installed")));
    else if (info.problems.includes("timers-off") || info.problems.includes("periodic-off")) parts.push(auFact("", t("au_timers_off")));
  } else {
    parts.push(auFact(t("au_last_run"), auLastRun(info.lastRun)));
    if (issue === "failed" && info.lastRun.errors.length) parts.push(auFact("", info.lastRun.errors[info.lastRun.errors.length - 1]));
    if (info.lastUpgrade && info.lastUpgrade !== info.lastRun && info.lastUpgrade.time !== (info.lastRun || {}).time) {
      parts.push(auFact(t("au_last_upgrade"), `${clockTime(info.lastUpgrade.time)} – ${info.lastUpgrade.packages.join(", ")}`));
    } else if (info.lastRun && info.lastRun.result === "upgraded") {
      parts.push(auFact(t("au_packages"), info.lastRun.packages.join(", ")));
    }
    if (info.next) parts.push(auFact(t("au_next"), `${clockTime(info.next)} (${relativeTime(info.next)})`));
    parts.push(auFact(t("au_reboot"), t(info.automaticReboot ? "au_reboot_yes" : "au_reboot_no")));
  }
  const actions = document.createElement("div");
  actions.className = "actions";
  if (issue === "off") actions.append(actionButton(t("au_enable"), "primary", enableAutoUpdates));
  if (info.installed) actions.append(actionButton(t("act_logs"), issue === "failed" ? "danger" : "secondary",
    () => openLogs(t("au_log_title"), "/api/auto-updates-log")));
  if (issue !== "off") actions.append(actionButton(t("au_disable"), "secondary", disableAutoUpdates));
  parts.push(actions);
  box.replaceChildren(...parts);
}

async function enableAutoUpdates() {
  await startJob("/api/auto-updates", { action: "enable" });
}

async function disableAutoUpdates() {
  const body = document.createElement("p");
  body.textContent = t("au_disable_confirm");
  if (!await askConfirm(t("au_disable_title"), body, t("au_disable"), true)) return;
  await startJob("/api/auto-updates", { action: "disable" });
}

async function loadAutoUpdates() {
  state.autoUpdatesError = "";
  try {
    state.autoUpdates = await request("/api/auto-updates");
  } catch (error) {
    if (error.status === 401) return;
    state.autoUpdates = null;
    state.autoUpdatesError = error.message;
  }
  renderAutoUpdates();
  renderTabs();
}

/* ------------------------------------------------------------------ power on: Wake-on-LAN, wake alarm */
const wiredCards = () => ((state.power && state.power.cards) || []).filter((card) => !card.wireless);
const wolCard = () => wiredCards().find((card) => card.enabled);

function cardState(card) {
  if (card.wireless) return ["neutral", t("pw_wireless")];
  if (card.enabled && card.persistent) return ["good", t("pw_on")];
  if (card.enabled) return ["warn", t("pw_on_until_reboot")];
  if (!card.supported && state.power.ethtool) return ["neutral", t("pw_unsupported")];
  return ["neutral", t("pw_off")];
}

function cardRow(card) {
  const row = document.createElement("div");
  row.className = "nic";
  const [stateClass, stateText] = cardState(card);
  const address = card.addresses.map((item) => item.address).join(", ");
  const details = [address, card.speed ? t("pw_speed", card.speed) : "", card.state === "up" ? "" : t("pw_link_down")].filter(Boolean);
  row.innerHTML = `<div class="nic-main"><strong>${escapeHtml(card.name)}</strong>`
    + `${card.default ? ` <span class="badge neutral">${escapeHtml(t("pw_default"))}</span>` : ""}`
    + `<code>${escapeHtml(card.mac.toUpperCase())}</code><small class="muted">${escapeHtml(details.join(" · "))}</small></div>`
    + `<span class="badge ${stateClass}">${escapeHtml(stateText)}</span>`;
  const actions = document.createElement("div");
  actions.className = "actions";
  if (card.enabled) {
    if (!card.persistent) actions.append(actionButton(t("pw_keep"), "primary", () => setWol(card, true)));
    actions.append(actionButton(t("pw_disable"), "secondary", () => setWol(card, false)));
  } else if (!card.wireless && (card.supported || !state.power.ethtool)) {
    actions.append(actionButton(t("pw_enable"), "primary", () => setWol(card, true)));
  }
  row.append(actions);
  return row;
}

function renderPower() {
  const target = $("#power-info");
  if (state.powerError) {
    target.innerHTML = `<p class="error">${escapeHtml(state.powerError)}</p>`;
    return;
  }
  const power = state.power;
  if (!power) {
    target.innerHTML = `<p class="muted">${escapeHtml(t("pw_loading"))}</p>`;
    return;
  }
  const parts = [];
  const heading = (key) => {
    const title = document.createElement("h3");
    title.className = "subheading";
    title.textContent = t(key);
    return title;
  };
  const note = (text, className = "muted") => {
    const p = document.createElement("p");
    p.className = className;
    p.textContent = text;
    return p;
  };
  parts.push(heading("pw_wol"));
  if (!power.cards.length) parts.push(note(t("pw_no_cards")));
  parts.push(...power.cards.map(cardRow));
  if (!power.ethtool && wiredCards().length) parts.push(note(t("pw_no_ethtool")));
  if (!wiredCards().length && power.cards.length) parts.push(note(t("pw_only_wireless"), "error"));
  const card = wolCard();
  if (card) {
    const broadcast = (card.addresses.find((item) => item.broadcast) || {}).broadcast || "";
    const how = document.createElement("div");
    how.className = "pw-how";
    how.innerHTML = `<p>${escapeHtml(t("pw_how", card.mac.toUpperCase()))}</p><ul>`
      + `<li>${escapeHtml(t("pw_how_phone", broadcast))}</li><li>${escapeHtml(t("pw_how_router"))}</li>`
      + `<li>${escapeHtml(t("pw_how_linux"))}<pre class="cmd">wakeonlan ${escapeHtml(card.mac.toUpperCase())}</pre></li></ul>`;
    parts.push(how);
  }
  if (wiredCards().length) parts.push(note(t("pw_bios")));
  parts.push(heading("pw_alarm"));
  if (!power.rtc.supported) parts.push(note(t("pw_alarm_none")));
  else {
    parts.push(note(t("pw_alarm_hint")));
    if (power.rtc.alarm && power.rtc.alarm * 1000 > Date.now() && !power.rtc.localRtc) {
      parts.push(note(t("pw_alarm_set", `${clockTime(power.rtc.alarm)} (${relativeTime(power.rtc.alarm)})`), ""));
    }
  }
  target.replaceChildren(...parts);
}

async function setWol(card, enable) {
  await startJob("/api/wol", { action: enable ? "enable" : "disable", iface: card.name });
}

async function loadPower() {
  state.powerError = "";
  try {
    state.power = await request("/api/power");
  } catch (error) {
    if (error.status === 401) return;
    state.power = null;
    state.powerError = error.message;
  }
  renderPower();
}

/* "2026-12-05T07:00" for <input type="datetime-local">, in the browser's time zone */
function localInputValue(date) {
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function shutdownBody() {
  const body = document.createElement("div");
  body.className = "shutdown-body";
  const text = document.createElement("p");
  text.textContent = t("shutdown_confirm");
  body.append(text);
  const card = wolCard();
  if (card) {
    const wol = document.createElement("p");
    wol.className = "muted";
    wol.textContent = t("shutdown_wol", card.mac.toUpperCase());
    body.append(wol);
  }
  if (state.power && !state.power.rtc.supported) return body;
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(7, 0, 0, 0);
  const wake = document.createElement("div");
  wake.className = "wake-option";
  wake.innerHTML = `<label><input id="wake-on" type="checkbox"> ${escapeHtml(t("shutdown_wake"))}</label>`
    + `<input id="wake-at" type="datetime-local" value="${localInputValue(tomorrow)}" disabled>`
    + `<p class="muted">${escapeHtml(t("shutdown_wake_hint"))}</p>`;
  const checkbox = wake.querySelector("#wake-on");
  checkbox.addEventListener("change", () => { wake.querySelector("#wake-at").disabled = !checkbox.checked; });
  body.append(wake);
  return body;
}

async function shutdownServer() {
  const body = shutdownBody();
  if (!await askConfirm(t("shutdown_title"), body, t("shutdown_btn"), true)) return;
  const checkbox = body.querySelector("#wake-on");
  if (!checkbox || !checkbox.checked) {
    await startJob("/api/shutdown");
    notify(t("shutdown_started"));
    return;
  }
  const wakeAt = Math.floor(new Date(body.querySelector("#wake-at").value).getTime() / 1000);
  if (!Number.isFinite(wakeAt) || wakeAt < Date.now() / 1000 + 120) {
    notify(t("err_invalid_wake_time"), true);
    return;
  }
  await startJob("/api/shutdown", { wakeAt });
  if (state.job && state.job.status !== "failed") notify(t("shutdown_started_wake", clockTime(wakeAt)));
}

function renderApp() {
  const status = state.status;
  if (!status) return;
  const update = state.update;
  const newer = update && typeof update === "object" && update.newer;
  let text = t("app_hint", status.version);
  if (!status.updateCheck) text = t("app_disabled");
  else if (update === "checking") text = t("app_checking");
  else if (update === "fail" || (update && update.enabled && !update.latest)) text = t("app_checkfail");
  else if (newer) text = t("app_newer", update.latest, update.current);
  else if (update && update.latest) text = t("app_uptodate", update.current);
  $("#app-status").textContent = text;
  $("#check-app").disabled = !status.updateCheck || update === "checking";
  $("#update-app").disabled = !newer || !status.selfupdate || state.selfUpdating;
  $("#update-app").classList.toggle("hidden", !status.selfupdate);
  $("#app-manual").classList.toggle("hidden", Boolean(status.selfupdate) || !newer);
  const changes = $("#app-changes");
  changes.classList.toggle("hidden", !newer || !update.repo);
  if (newer && update.repo) changes.href = `https://github.com/${update.repo}/blob/main/CHANGELOG.md`;
  const badge = $("#update-badge");
  badge.classList.toggle("hidden", !newer);
  if (newer) badge.textContent = `⬆ ${t("upd_badge", `v${update.latest}`)}`;
}

function jobTitle(job) {
  if (job.action === "service") return t("job_service", t(`act_${job.args[0]}`), job.args[1]);
  if (job.action === "container") return t("job_container", t(`act_${job.args[0] === "remove" ? "delete" : job.args[0]}`), job.args[1]);
  if (job.action === "package-upgrade") return t("job_package_upgrade", job.args[0]);
  if (job.action === "timer") return t("job_timer", t(`act_${job.args[0]}`), job.args[1]);
  if (job.action === "app-install" || job.action === "app-remove") {
    const app = appById(job.args[0]);
    return t(job.action === "app-install" ? "job_app_install" : "job_app_remove", app ? appText(app).name : job.args[0]);
  }
  if (job.action === "remove") return t("job_remove", job.args[0]);
  if (job.action === "wol") return t(job.args[0] === "enable" ? "job_wol_enable" : "job_wol_disable", job.args[1]);
  if (job.action === "auto-updates") return t(job.args[0] === "enable" ? "job_au_enable" : "job_au_disable");
  return t(`job_${job.action.replaceAll("-", "_")}`);
}

function renderJob() {
  const job = state.job;
  if (!job || state.selfUpdating) return;
  $("#job-card").classList.remove("hidden");
  $("#job-title").textContent = jobTitle(job);
  $("#job-badge").textContent = t(`st_${job.status}`);
  $("#job-badge").className = `badge ${job.status === "succeeded" ? "good" : job.status === "failed" ? "bad" : ""}`;
  $("#job-output").textContent = job.output || t(job.status === "running" ? "working" : "completed");
}

/* ------------------------------------------------------------------ data */
async function loadStatus() {
  const status = await request("/api/status");
  state.csrf = status.csrf;
  state.status = status;
  if (!hasStoredLang() && status.lang && status.lang !== LANG) setLang(status.lang, false);
  showDashboard();
  renderStatus();
  renderApp();
  startSystemPoll();
  showView();
  await Promise.all([loadSystem(), loadServices(), loadTimers(), loadContainers(), loadPorts(), loadAutoUpdates(), loadPower(), loadJob(), checkAppUpdate(false)]);
}

async function loadServices() {
  state.services = null;
  state.servicesError = "";
  renderServices();
  try {
    state.services = await request("/api/services");
  } catch (error) {
    state.servicesError = error.message;
  }
  renderServices();
}

async function runServiceAction(action, unit) {
  if (!window.confirm(t("confirm_service", t(`act_${action}`), unit))) return;
  await startJob("/api/service", { action, unit });
}

async function startJob(path, payload) {
  try {
    await post(path, payload);
    clearInterval(state.jobPoll);
    state.jobPoll = window.setInterval(loadJob, 1500);
    await loadJob();
  } catch (error) {
    notify(error.message, true);
  }
}

async function loadJob() {
  const { job } = await request("/api/job");
  if (!job) return;
  const wasRunning = state.job && state.job.id === job.id && state.job.status === "running";
  state.job = job;
  renderJob();
  if (job.status === "running") {
    if (!state.jobPoll) state.jobPoll = window.setInterval(loadJob, 1500);
    return;
  }
  clearInterval(state.jobPoll);
  state.jobPoll = null;
  if (job.action === "check-updates" && job.status === "succeeded") {
    try {
      state.packages = JSON.parse(job.output).updates;
    } catch {
      state.packages = "unreadable";
    }
    renderPackages();
  }
  if (!wasRunning) return;   // the outcome below belongs to a task that just finished, not one found on page load
  if (job.status === "succeeded" && job.action === "check-updates") await loadServices();   // fresh "can be updated" marks
  if (job.status === "succeeded" && job.action === "service") await Promise.all([loadServices(), loadPorts(), loadContainers()]);
  if (job.action === "service" || job.action === "timer") await loadTimers();   // last run, result, enabled
  if (job.action === "container") await Promise.all([loadContainers(), loadPorts()]);   // also after a failed start
  if (job.action === "auto-updates" || job.action === "upgrade") await loadAutoUpdates();
  if (job.action === "wol") await loadPower();
  if (job.action === "app-install" || job.action === "app-remove") {
    await Promise.all([loadApps(), loadServices(), loadContainers(), loadPorts()]);
  }
  if (["package-upgrade", "remove"].includes(job.action)) {
    if (job.status === "succeeded" && Array.isArray(state.packages)) state.packages = state.packages.filter((name) => name !== job.args[0]);
    renderPackages();
    await Promise.all([loadServices(), loadPorts()]);
  }
  if (job.status === "succeeded" && job.action === "upgrade") {
    notify(t("task_done_reload"));
    window.setTimeout(() => window.location.reload(), 2500);
  }
  if (job.status === "failed") notify(t("task_failed"), true);
}

async function checkAppUpdate(force) {
  if (!state.status || !state.status.updateCheck) return;
  if (force) {
    state.update = "checking";
    renderApp();
  }
  try {
    state.update = await request(force ? "/api/update?force=1" : "/api/update");
    if (typeof state.update.selfupdate === "boolean") state.status.selfupdate = state.update.selfupdate;
  } catch {
    state.update = force ? "fail" : null;
  }
  renderApp();
}

/* update from the UI: the server starts the root updater unit; we watch until the new version answers */
async function selfUpdate() {
  const update = state.update;
  if (!update || !update.newer || !window.confirm(t("app_confirm", update.latest))) return;
  const from = state.status.version;
  let started;
  try {
    started = await post("/api/selfupdate");
  } catch (error) {
    notify(error.message, true);
    return;
  }
  state.selfUpdating = true;
  clearInterval(state.jobPoll);
  renderApp();
  const badge = $("#job-badge");
  const output = $("#job-output");
  $("#job-card").classList.remove("hidden");
  $("#job-title").textContent = t("job_selfupdate");
  badge.textContent = t("st_running");
  badge.className = "badge";
  output.textContent = t("upd_running", update.latest);
  const finish = (ok, text, log) => {
    state.selfUpdating = false;
    badge.textContent = t(ok ? "st_succeeded" : "st_failed");
    badge.className = `badge ${ok ? "good" : "bad"}`;
    output.textContent = log ? `${text}\n\n${log}` : text;
    renderApp();
  };
  for (let attempt = 0; attempt < 180; attempt += 1) {   // about 6 minutes
    await sleep(2000);
    let progress;
    try {
      progress = await request("/api/selfupdate");
    } catch (error) {
      if (error.status === 401) return;
      output.textContent = `${t("upd_running", update.latest)}\n${t("upd_restarting")}`;
      continue;
    }
    if (progress.version !== from) {
      window.location.reload();
      return;
    }
    if (progress.log) output.textContent = `${t("upd_running", update.latest)}\n\n${progress.log}`;
    output.scrollTop = output.scrollHeight;
    if (progress.done && !progress.pending && progress.logAt >= started.now - 1) {
      if (progress.code !== 0) finish(false, t("upd_failed"), progress.log);
      else finish(false, t("upd_nochange"), progress.log);
      return;
    }
  }
  finish(false, t("upd_timeout"), "");
}

/* ------------------------------------------------------------------ events */
$("#login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("#login-error").classList.add("hidden");
  try {
    await post("/api/login", { password: $("#password").value });
    $("#password").value = "";
    await loadStatus();
  } catch (error) {
    $("#login-error").textContent = error.message;
    $("#login-error").classList.remove("hidden");
  }
});

$("#logout").addEventListener("click", async () => {
  try {
    await post("/api/logout");
    state.csrf = "";
    showLogin();
  } catch (error) {
    notify(error.message, true);
  }
});

for (const button of document.querySelectorAll("[data-lang]")) {
  button.addEventListener("click", () => setLang(button.dataset.lang, true));
}
$("#refresh-services").addEventListener("click", loadServices);
$("#refresh-ports").addEventListener("click", loadPorts);
$("#refresh-containers").addEventListener("click", loadContainers);
$("#refresh-apps").addEventListener("click", loadApps);
$("#refresh-timers").addEventListener("click", loadTimers);
$("#shutdown").addEventListener("click", shutdownServer);
$("#refresh-power").addEventListener("click", loadPower);
window.addEventListener("hashchange", showView);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && state.systemPoll) loadSystem();   // fresh numbers when the tab comes back
});
$("#svc-search").addEventListener("input", (event) => {
  state.filterText = event.target.value;
  renderServices();
});
$("#log-refresh").addEventListener("click", loadLogs);
$("#log-close").addEventListener("click", () => $("#log-dialog").close());
$("#log-dialog").addEventListener("click", (event) => {
  if (event.target === event.currentTarget) event.currentTarget.close();   // a click on the backdrop
});
$("#reboot").addEventListener("click", () => {
  if (window.confirm(t("reboot_confirm"))) startJob("/api/reboot");
});
$("#check-updates").addEventListener("click", async () => {
  state.packages = "checking";
  renderPackages();
  await startJob("/api/check-updates");
});
$("#upgrade").addEventListener("click", () => {
  if (Array.isArray(state.packages) && window.confirm(t("pkg_confirm", state.packages.length))) startJob("/api/upgrade");
});
$("#check-app").addEventListener("click", () => checkAppUpdate(true));
$("#update-app").addEventListener("click", selfUpdate);
$("#update-badge").addEventListener("click", () => {
  $("#app-card").scrollIntoView({ behavior: "smooth", block: "center" });
});

setLang(LANG, false);
loadStatus().catch((error) => {
  if (error.status !== 401) notify(error.message, true);
});
