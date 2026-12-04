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
};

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
  renderServices();
  renderPackages();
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
  { id: "system", title: "svc_system", hint: "svc_system_hint", open: false },
];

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

function matchesSearch(service) {
  const words = state.filterText.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const text = [service.unit, service.description, service.summary, service.package].join(" ").toLowerCase();
  return words.every((word) => text.includes(word));
}

function renderServices() {
  const container = $("#services");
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
  const searched = state.services.filter(matchesSearch);
  renderFilterChips(searched);
  const test = (SERVICE_FILTERS.find(([id]) => id === state.filterKind) || SERVICE_FILTERS[0])[2];
  const shown = searched.filter(test);
  container.replaceChildren(...SERVICE_GROUPS.map((group) => serviceGroup(
    group,
    shown.filter((service) => (service.group || "system") === group.id),
    state.services.filter((service) => (service.group || "system") === group.id),
  )));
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
    renderServices();
  });
  alert.append(show);
}

/* failed services first, then the helper's order (enabled ones first, by name) */
const failedFirst = (services) => [...services].sort((a, b) => (b.active === "failed") - (a.active === "failed"));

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
  services = failedFirst(services);
  const wrap = document.createElement("div");
  wrap.className = "table-wrap";
  const table = document.createElement("table");
  table.innerHTML = `<thead><tr>
    <th>${escapeHtml(t("col_service"))}</th><th>${escapeHtml(t("col_version"))}</th><th>${escapeHtml(t("col_boot"))}</th>
    <th>${escapeHtml(t("col_status"))}</th><th>${escapeHtml(t("col_actions"))}</th></tr></thead>`;
  const body = document.createElement("tbody");
  for (const service of services) body.append(...serviceRows(service));
  table.append(body);
  wrap.append(table);
  details.append(wrap);
  return details;
}

/* the tooltip has the short description too; the opened row leaves it out, it is already under the name */
function serviceInfoText(service, withSummary = true) {
  if (!service.summary && !service.package) return t("svc_no_info");
  const lines = [];
  if (service.summary && withSummary) lines.push(service.summary);
  if (service.details) lines.push(...(lines.length ? [""] : []), service.details);
  if (service.package) lines.push(...(lines.length ? [""] : []), `${t("svc_package")}: ${service.package}${service.version ? ` ${service.version}` : ""}`);
  if (service.newVersion) lines.push(t("svc_update_to", service.newVersion));
  return lines.join("\n");
}

function serviceRows(service) {
  const row = document.createElement("tr");
  const infoRow = document.createElement("tr");
  infoRow.className = "info-row hidden";
  const infoCell = document.createElement("td");
  infoCell.colSpan = 5;
  infoCell.textContent = serviceInfoText(service, false);
  infoRow.append(infoCell);

  const name = document.createElement("td");
  const title = document.createElement("div");
  title.className = "svc-name";
  title.innerHTML = `<strong title="${escapeHtml(service.unit)}">${escapeHtml(service.unit)}</strong>`;
  const infoButton = document.createElement("button");
  infoButton.type = "button";
  infoButton.className = "info-button";
  infoButton.textContent = "ⓘ";
  infoButton.title = serviceInfoText(service);
  infoButton.setAttribute("aria-label", t("svc_info"));
  infoButton.setAttribute("aria-expanded", "false");
  infoButton.addEventListener("click", () => {
    const open = infoRow.classList.toggle("hidden") === false;
    infoButton.setAttribute("aria-expanded", String(open));
    row.classList.toggle("info-open", open);
  });
  title.append(infoButton);
  const description = document.createElement("small");
  description.textContent = service.summary || service.description;
  description.title = service.description;
  name.append(title, description);

  const version = document.createElement("td");
  version.className = "svc-version";
  version.innerHTML = service.version ? `<code>${escapeHtml(service.version)}</code>` : '<span class="muted">—</span>';
  if (service.newVersion) {
    const badge = document.createElement("span");
    badge.className = "badge good";
    badge.textContent = `↑ ${service.newVersion}`;
    badge.title = `${t("svc_update_to", service.newVersion)}\n${t("svc_update_hint")}`;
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
  const list = service.enabled ? ["start", "restart", "stop", "disable"] : ["enable", "start", "restart", "stop"];
  for (const action of list) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "button tiny secondary";
    button.textContent = t(`act_${action}`);
    button.disabled = service.protected;
    button.addEventListener("click", () => runServiceAction(action, service.unit));
    actions.append(button);
  }
  const logs = document.createElement("button");
  logs.type = "button";
  logs.className = `button tiny ${failed ? "danger" : "secondary"}`;
  logs.textContent = t("act_logs");
  logs.addEventListener("click", () => openLogs(service.unit));
  actions.append(logs);
  row.append(name, version, boot, active, actionsCell);
  return [row, infoRow];
}

/* ------------------------------------------------------------------ service log */
async function openLogs(unit) {
  const dialog = $("#log-dialog");
  dialog.dataset.unit = unit;
  $("#log-title").textContent = unit;
  if (!dialog.open) dialog.showModal();
  await loadLogs();
}

async function loadLogs() {
  const unit = $("#log-dialog").dataset.unit;
  const output = $("#log-output");
  output.classList.remove("error");
  output.textContent = t("logs_loading");
  try {
    const { log } = await request(`/api/logs?unit=${encodeURIComponent(unit)}`);
    const text = (log || "").trim();
    output.textContent = !text || text === "-- No entries --" ? t("logs_empty") : text;
    output.scrollTop = output.scrollHeight;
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
  await Promise.all([loadServices(), loadJob(), checkAppUpdate(false)]);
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
  if (job.status === "succeeded" && job.action === "service") await loadServices();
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
