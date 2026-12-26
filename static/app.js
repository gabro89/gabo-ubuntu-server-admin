"use strict";
/* Starts the page: the menu, background jobs, loading the data and the event handlers. Loaded last. */

/* ------------------------------------------------------------------ menu (views) */
/* the menu's groups and their pages; the first page opens with the group. The page names must not be element ids, or the
   browser scrolls past the menu to that element */
const GROUPS = {
  overview: ["overview"],
  programs: ["apps", "containers"],
  system: ["services", "timers", "ports", "updates"],
  settings: ["settings"],
};
const VIEWS = Object.values(GROUPS).flat();
const CARDS = { "auto-updates": "updates", "backup-card": "settings", "app-card": "settings" };   // links to one card of a page

const dockerMissing = () => !state.containersError && state.containers && !state.containers.available;

function currentView() {
  const name = window.location.hash.replace("#", "");
  if (name === "containers" && dockerMissing()) return "apps";
  return CARDS[name] || (VIEWS.includes(name) ? name : "overview");   // "#server" of older versions lands here too
}

const failedServices = () => (state.services || []).filter((service) => service.active === "failed");
const failedTimers = () => (state.timers || []).filter(timerFailed);
const failedContainers = () => ((state.containers && state.containers.containers) || []).filter(containerFailed);

/* red counts on the menu, the Containers page only with Docker, and the warnings on the overview */
function renderTabs() {
  const counts = { services: failedServices().length, timers: failedTimers().length, containers: failedContainers().length };
  for (const tab of document.querySelectorAll(".tab, .subtab")) {
    const views = tab.dataset.view ? [tab.dataset.view] : GROUPS[tab.dataset.group];
    const count = views.reduce((sum, view) => sum + (counts[view] || 0), 0);
    const badge = tab.querySelector(".tab-count");
    badge.classList.toggle("hidden", !count);
    badge.textContent = count ? String(count) : "";
    badge.title = count ? t("tab_failed", count) : "";
  }
  if (state.status) showView();   // whether there is Docker may be known only now
  renderOverviewAlert(counts);
  renderSummary();
}

/* one line each on the overview, linked to their cards */
function renderSummary() {
  const backup = state.backup;
  const backupProblem = backupIssue();
  const updatesProblem = autoUpdatesIssue();
  const newer = Boolean(state.update && state.update.newer);
  const images = ((state.containers && state.containers.containers) || []).filter((item) => hasNewerImage(item.name)).length;
  const rows = [
    backup && ["backup-card", "bk_title", backupProblem || !backup.enabled ? "warn" : "good",
      backupProblem ? t(`bk_issue_${backupProblem}`) : t(backup.enabled ? "bk_on" : "sum_backup_off")],
    state.autoUpdates && state.autoUpdates.available && ["auto-updates", "pkg_title", updatesProblem ? "warn" : "good",
      t(`au_title_${updatesProblem || "on"}`)],
    images && ["containers", "ct_title", "warn", t("ct_newer_count", images)],
    state.status && ["app-card", "app_title", newer ? "warn" : "neutral", $("#app-status").textContent],
  ].filter(Boolean);
  $("#summary").innerHTML = rows.map(([target, title, level, text]) => `<a class="summary-row" href="#${target}">
    <span class="dot ${level}" aria-hidden="true"></span><span><strong>${escapeHtml(t(title))}</strong>
    <small>${escapeHtml(text)}</small></span><span class="summary-arrow" aria-hidden="true">›</span></a>`).join("");
}

const fullDisks = () => ((state.system && state.system.disks) || []).filter((disk) => disk.percent >= 90);

/* "everything is fine" is said only when every answer came and none was an error */
function everythingKnown() {
  return Boolean(state.status && !state.status.rebootRequired && state.system && state.services && state.timers && state.containers
    && state.autoUpdates && state.backup && state.diskHealth && !(state.systemError || state.servicesError || state.timersError || state.containersError));
}

/* the running programs that have a web page, one click away */
function renderProgramLinks() {
  const links = APP_CATALOG.map((app) => [app, appUrl(app, state.apps && state.apps[app.id])]).filter(([, url]) => url);
  $("#programs-card").classList.toggle("hidden", !links.length);
  $("#program-links").replaceChildren(...links.map(([app, url]) => {
    const link = openLink(url, "");
    link.className = "program-link";
    link.innerHTML = `<span class="app-icon" aria-hidden="true">${app.icon}</span><strong>${escapeHtml(appText(app).name)}</strong>`;
    return link;
  }));
}

function renderOverviewAlert(counts) {
  const alert = $("#overview-alert");
  const issue = autoUpdatesIssue();
  const backup = backupIssue();
  const lines = [
    ...fullDisks().map((disk) => ["", t("ov_disk_full", disk.mount, Math.round(disk.percent))]),
    ...sickDisks().map((disk) => ["", t(`dh_alert_${disk.health}`, diskName(disk))]),
    ["services", counts.services && t("ov_failed_services", counts.services)],
    ["timers", counts.timers && t("ov_failed_timers", counts.timers)],
    ["containers", counts.containers && t("ov_failed_containers", counts.containers)],
    ["auto-updates", issue && t(`au_issue_${issue}`)],
    ["backup-card", backup && t("bk_alert", t(`bk_issue_${backup}`))],
  ].filter(([, text]) => text);
  alert.classList.toggle("hidden", !lines.length);
  const ok = $("#overview-ok");
  ok.classList.toggle("hidden", lines.length > 0 || !everythingKnown());
  if (!ok.textContent || ok.dataset.lang !== LANG) ok.textContent = `✓ ${t("ov_all_good")}`;
  ok.dataset.lang = LANG;
  const shown = JSON.stringify([LANG, lines]);
  if (alert.dataset.shown === shown) return;   // unchanged: do not read it out again or take the focus from its links
  alert.dataset.shown = shown;
  alert.replaceChildren(...lines.map(([target, text]) => {
    const line = document.createElement("span");
    line.textContent = `⚠ ${text} `;
    if (!target) return line;   // the disks are on this page
    const link = document.createElement("a");
    link.href = `#${target}`;
    link.textContent = t("ov_show");
    line.append(link);
    return line;
  }));
}

function markCurrent(link, active) {
  link.classList.toggle("active", active);
  if (active) link.setAttribute("aria-current", "page");
  else link.removeAttribute("aria-current");
}

function showView() {
  const view = currentView();
  const group = Object.keys(GROUPS).find((name) => GROUPS[name].includes(view));
  for (const name of VIEWS) $(`#view-${name}`).classList.toggle("hidden", name !== view);
  for (const tab of document.querySelectorAll(".tab")) markCurrent(tab, tab.dataset.group === group);
  for (const tab of document.querySelectorAll(".subtab")) markCurrent(tab, tab.dataset.view === view);
  for (const menu of document.querySelectorAll(".subtabs")) {   // without Docker, Programs is a single page
    menu.classList.toggle("hidden", menu.dataset.group !== group || (group === "programs" && Boolean(dockerMissing())));
  }
}

/* ------------------------------------------------------------------ background jobs */
function jobTitle(job) {
  if (job.action === "service") return t("job_service", t(`act_${job.args[0]}`), job.args[1]);
  if (job.action === "container") return t("job_container", t(`act_${job.args[0] === "remove" ? "delete" : job.args[0]}`), job.args[1]);
  if (job.action === "package-upgrade") return t("job_package_upgrade", job.args[0]);
  if (job.action === "timer") return t("job_timer", t(`act_${job.args[0]}`), job.args[1]);
  if (job.action.startsWith("app-")) {
    const app = appById(job.args[0]);
    return t(`job_${job.action.replace("-", "_")}`, app ? appText(app).name : job.args[0]);
  }
  if (job.action === "remove") return t("job_remove", job.args[0]);
  if (job.action === "wol") return t(job.args[0] === "enable" ? "job_wol_enable" : "job_wol_disable", job.args[1]);
  if (job.action === "backup-restore") return t("job_backup_restore", backupItemName(job.args[2]), backupTime(job.args[1]));
  if (job.action === "auto-updates") return t(job.args[0] === "enable" ? "job_au_enable" : "job_au_disable");
  return t(`job_${job.action.replaceAll("-", "_")}`);
}

/* the package check answers with data, everything else with text */
function jobOutput(job) {
  if (job.action !== "check-updates" || job.status !== "succeeded") return job.output;
  return Array.isArray(state.packages) ? state.packages.join("\n") || t("pkg_none") : "";
}

function renderJob() {
  const job = state.job;
  if (!job || state.selfUpdating) return;
  $("#job-card").classList.toggle("hidden", state.hiddenJob === job.id);
  $("#job-title").textContent = jobTitle(job);
  $("#job-badge").textContent = t(`st_${job.status}`);
  $("#job-badge").className = `badge ${job.status === "succeeded" ? "good" : job.status === "failed" ? "bad" : ""}`;
  $("#job-output").textContent = jobOutput(job) || t(job.status === "running" ? "working" : "completed");
}

/* ------------------------------------------------------------------ data */
async function loadStatus() {
  const status = await request("/api/status");
  state.status = status;
  if (!hasStoredLang() && status.lang && status.lang !== LANG) setLang(status.lang, false);
  showDashboard();
  renderStatus();
  renderApp();
  renderTwoFactor();
  startSystemPoll();
  showView();
  await Promise.all([loadSystem(), loadServices(), loadTimers(), loadContainers(), loadPorts(), loadAutoUpdates(), loadPower(), loadBackup(), loadApps(), loadSecurity(), loadDiskHealth(), loadImageUpdates(), loadJob(), checkAppUpdate(false)]);
}

function pollJob() {
  clearInterval(state.jobPoll);
  state.jobPoll = window.setInterval(() => loadJob().catch(() => {}), 1500);   // the server may be restarting
}

function stopJobPoll() {
  clearInterval(state.jobPoll);
  state.jobPoll = null;
}

/* starts a background task; false when the server refused it (the reason is shown) */
async function startJob(path, payload) {
  try {
    state.startedJob = (await post(path, payload)).id || "";
  } catch (error) {
    notify(error.message, true);
    return false;
  }
  pollJob();
  await loadJob().catch(() => {});
  return true;
}

async function loadJob() {
  const { job } = await request("/api/job");
  if (!job) {
    if (state.job && state.job.status === "running") jobLost();
    return;
  }
  // a quick task may have ended before it was ever seen running
  const justFinished = job.id === state.startedJob || Boolean(state.job && state.job.id === job.id && state.job.status === "running");
  // on opening the page: only a running task, or one that ended in the last ten minutes
  if (!state.job && !justFinished && job.status !== "running" && Date.now() / 1000 - job.finished > 600) state.hiddenJob = job.id;
  state.job = job;
  renderJob();
  if (job.status === "running") {
    if (!state.jobPoll) pollJob();
    return;
  }
  stopJobPoll();
  state.startedJob = "";
  if (job.action === "check-updates") {
    try {
      state.packages = job.status === "succeeded" ? JSON.parse(job.output).updates : null;
    } catch {
      state.packages = "unreadable";
    }
    renderPackages();
    renderJob();
  }
  if (justFinished) await jobFinished(job);   // not for a task that was already over when the page was opened
}

/* the server was restarted during the task and does not know it any more */
function jobLost() {
  stopJobPoll();
  if (["reboot", "shutdown"].includes(state.job.action)) {
    window.location.reload();
    return;
  }
  state.job = { ...state.job, status: "failed", output: t("job_lost") };
  renderJob();
}

/* reloads what the task may have changed, after a failure too: it may have done a part of it */
async function jobFinished(job) {
  const action = job.action;
  if (job.status === "failed") notify(t("task_failed"), true);
  if (action === "container" && job.args[0] === "update" && job.status === "succeeded") {
    notify(t(job.output.trim().endsWith("There is no newer image.") ? "ct_no_newer" : "ct_updated", job.args[1]));
  }
  if (action === "upgrade" && job.status === "succeeded") {
    notify(t("task_done_reload"));
    window.setTimeout(() => window.location.reload(), 2500);
    return;
  }
  if (action === "remove" || action === "package-upgrade") {
    if (job.status === "succeeded" && Array.isArray(state.packages)) state.packages = state.packages.filter((name) => name !== job.args[0]);
    renderPackages();
  }
  if (job.status === "failed" && state.hiddenJob === job.id) {   // closed while it ran: its output explains the failure
    state.hiddenJob = "";
    renderJob();
  }
  const packagesChanged = ["remove", "package-upgrade", "upgrade", "app-install", "app-remove", "cleanup"].includes(action);
  const loads = [];
  if (packagesChanged || ["service", "check-updates"].includes(action)) loads.push(loadServices());
  if (packagesChanged || ["service", "container", "app-rebind"].includes(action)) loads.push(loadPorts(), loadContainers());
  if (packagesChanged || ["service", "timer"].includes(action)) loads.push(loadTimers());
  if (packagesChanged) loads.push(refreshStatus());   // "restart recommended"
  if (action.startsWith("app-") || packagesChanged || ["service", "container"].includes(action)) loads.push(loadApps());
  if (action === "auto-updates" || action === "upgrade") loads.push(loadAutoUpdates());
  if (action === "disk-health-install") loads.push(loadDiskHealth(), loadServices(), loadTimers());
  if ((action === "container" && job.args[0] === "update") || action === "app-install") loads.push(loadImageUpdates(true));
  if (action === "wol") loads.push(loadPower());
  if (action.startsWith("backup-")) loads.push(loadBackup(), loadTimers());
  if (action === "backup-restore") loads.push(loadApps(), loadContainers(), loadPorts());
  await Promise.all(loads);
}

async function refreshStatus() {
  try {
    state.status = await request("/api/status");
    renderStatus();
  } catch { /* the old one stays */ }
}

/* ------------------------------------------------------------------ events */
$("#login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("#login-error").classList.add("hidden");
  try {
    setToken((await post("/api/login", { password: $("#password").value, code: $("#code").value.replace(/\s/g, "") })).csrf);
    $("#password").value = "";
    await loadStatus();
  } catch (error) {
    if (error.code === "code_required") {   // the password is right, two-step sign-in is on
      $("#login-code").classList.remove("hidden");
      $("#code").focus();
      return;
    }
    $("#login-error").textContent = error.message;
    $("#login-error").classList.remove("hidden");
  }
});

$("#logout").addEventListener("click", async () => {
  try {
    await post("/api/logout");
    setToken("");
    showLogin();
  } catch (error) {
    notify(error.message, true);
  }
});

for (const select of document.querySelectorAll(".lang-select")) {
  select.addEventListener("change", () => setLang(select.value, true));
}
for (const button of document.querySelectorAll("[data-theme]")) {
  button.addEventListener("click", () => setTheme(button.dataset.theme, true));
}
onRefresh("#refresh-services", loadServices);
onRefresh("#refresh-ports", loadPorts);
onRefresh("#refresh-containers", loadContainers);
onRefresh("#refresh-apps", loadApps);
onRefresh("#refresh-timers", loadTimers);
onRefresh("#refresh-power", loadPower);
onRefresh("#refresh-backup", loadBackup);
onRefresh("#twofa-toggle", toggleTwoFactor);
onRefresh("#security-toggle", toggleSecurity);
onRefresh("#log-refresh", loadLogs);
$("#job-close").addEventListener("click", () => {
  if (state.job) state.hiddenJob = state.job.id;
  $("#job-card").classList.add("hidden");
});
$("#shutdown").addEventListener("click", shutdownServer);
window.addEventListener("hashchange", () => {
  showView();
  const name = window.location.hash.slice(1);
  if (VIEWS.includes(name)) window.scrollTo(0, 0);   // the menu can be used from anywhere on the page
  else if (CARDS[name]) $(`#${name}`).scrollIntoView();   // the browser could not: the page was still hidden
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && state.systemPoll) loadSystem();   // fresh numbers when the tab comes back
});
$("#svc-search").addEventListener("input", (event) => {
  state.filterText = event.target.value;
  renderServices();
});
$("#log-close").addEventListener("click", () => $("#log-dialog").close());
$("#log-dialog").addEventListener("click", (event) => {
  if (event.target === event.currentTarget) event.currentTarget.close();   // a click on the backdrop
});
$("#confirm-cancel").addEventListener("click", () => $("#confirm-dialog").close());
$("#reboot").addEventListener("click", async () => {
  if (await askConfirm(t("job_reboot"), t("reboot_confirm"), t("act_restart"), true)) await startJob("/api/reboot");
});
$("#check-updates").addEventListener("click", async () => {
  state.packages = "checking";
  renderPackages();
  if (await startJob("/api/check-updates")) return;
  state.packages = null;
  renderPackages();
});
$("#upgrade").addEventListener("click", async () => {
  if (!Array.isArray(state.packages)) return;
  if (await askConfirm(t("job_upgrade"), t("pkg_confirm", state.packages.length), t("pkg_install"))) await startJob("/api/upgrade");
});
onRefresh("#cleanup", cleanupServer);
$("#check-app").addEventListener("click", () => checkAppUpdate(true));
$("#update-app").addEventListener("click", selfUpdate);
$("#update-badge").addEventListener("click", () => { window.location.hash = "#app-card"; });

setLang(LANG, false);
setTheme(themeChoice(), false);
loadStatus().catch((error) => {
  if (error.status !== 401) notify(error.message, true);
});
