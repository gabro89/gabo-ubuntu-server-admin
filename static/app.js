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
  renderContainers();
  renderPorts();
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
  logs.addEventListener("click", () => openLogs(service.unit, `/api/logs?unit=${encodeURIComponent(service.unit)}`));
  actions.append(logs);
  row.append(name, version, boot, active, actionsCell);
  return [row, infoRow];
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
    .filter((port) => port.unit === unit)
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
  const container = $("#ports");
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
  const target = $("#containers");
  // without Docker on the server the card is not shown at all
  card.classList.toggle("hidden", !state.containersError && (!answer || !answer.available));
  $("#ct-summary").textContent = "";
  if (state.containersError) {
    target.innerHTML = `<p class="error">${escapeHtml(state.containersError)}</p>`;
    return;
  }
  if (!answer || !answer.available) return;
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
  for (const action of running ? ["restart", "stop"] : ["start"]) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "button tiny secondary";
    button.textContent = t(`act_${action}`);
    button.addEventListener("click", () => runContainerAction(action, item.name));
    actions.append(button);
  }
  const logs = document.createElement("button");
  logs.type = "button";
  logs.className = `button tiny ${stateClass === "bad" ? "danger" : "secondary"}`;
  logs.textContent = t("act_logs");
  logs.addEventListener("click", () => openLogs(`🐳 ${item.name}`, `/api/container-logs?name=${encodeURIComponent(item.name)}`));
  actions.append(logs);
  row.append(ports, actionsCell);
  return row;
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

/* ------------------------------------------------------------------ service log */
async function openLogs(title, path) {
  const dialog = $("#log-dialog");
  dialog.dataset.path = path;
  $("#log-title").textContent = title;
  if (!dialog.open) dialog.showModal();
  await loadLogs();
}

async function loadLogs() {
  const path = $("#log-dialog").dataset.path;
  const output = $("#log-output");
  output.classList.remove("error");
  output.textContent = t("logs_loading");
  try {
    const { log } = await request(path);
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
  if (job.action === "container") return t("job_container", t(`act_${job.args[0]}`), job.args[1]);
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
  await Promise.all([loadSystem(), loadServices(), loadContainers(), loadPorts(), loadJob(), checkAppUpdate(false)]);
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
  if (job.action === "container") await Promise.all([loadContainers(), loadPorts()]);   // also after a failed start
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
