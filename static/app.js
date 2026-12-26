"use strict";
/* Starts the page: the menu, background jobs, loading the data and the event handlers. Loaded last. */

/* ------------------------------------------------------------------ menu (views) */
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
  let changed = false;
  for (const tab of document.querySelectorAll(".tab")) {
    const count = counts[tab.dataset.view] || 0;
    const badge = tab.querySelector(".tab-count");
    changed = changed || badge.textContent !== (count ? String(count) : "");
    badge.classList.toggle("hidden", !count);
    badge.textContent = count ? String(count) : "";
    badge.title = count ? t("tab_failed", count) : "";
  }
  $('.tab[data-view="containers"]').classList.toggle("hidden", Boolean(dockerMissing()));
  if (window.location.hash === "#containers" && dockerMissing()) showView();
  else if (changed) centerTab();   // the counts make the tabs wider
  renderOverviewAlert(counts);
}

function renderOverviewAlert(counts) {
  const alert = $("#overview-alert");
  const issue = autoUpdatesIssue();
  const backup = backupIssue();
  const lines = [
    ["services", counts.services && t("ov_failed_services", counts.services)],
    ["timers", counts.timers && t("ov_failed_timers", counts.timers)],
    ["containers", counts.containers && t("ov_failed_containers", counts.containers)],
    ["auto-updates", issue && t(`au_issue_${issue}`)],   // not a view: the overview opens and scrolls to the card
    ["backup-card", backup && t("bk_alert", t(`bk_issue_${backup}`))],
  ].filter(([, text]) => text);
  alert.classList.toggle("hidden", !lines.length);
  const shown = JSON.stringify([LANG, lines]);
  if (alert.dataset.shown === shown) return;   // unchanged: do not read it out again or take the focus from its links
  alert.dataset.shown = shown;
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

/* on a phone the menu scrolls sideways: keeps the open tab in sight */
function centerTab() {
  const tab = $(".tab.active");
  tab.parentElement.scrollLeft = tab.offsetLeft - (tab.parentElement.clientWidth - tab.offsetWidth) / 2;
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
  centerTab();
  if (view === "apps" && state.status && !state.apps && !state.appsLoading) loadApps();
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
  startSystemPoll();
  showView();
  await Promise.all([loadSystem(), loadServices(), loadTimers(), loadContainers(), loadPorts(), loadAutoUpdates(), loadPower(), loadBackup(), loadJob(), checkAppUpdate(false)]);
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
  const packagesChanged = ["remove", "package-upgrade", "upgrade", "app-install", "app-remove"].includes(action);
  const loads = [];
  if (packagesChanged || ["service", "check-updates"].includes(action)) loads.push(loadServices());
  if (packagesChanged || ["service", "container", "app-rebind"].includes(action)) loads.push(loadPorts(), loadContainers());
  if (packagesChanged || ["service", "timer"].includes(action)) loads.push(loadTimers());
  if (packagesChanged) loads.push(refreshStatus());   // "restart recommended"
  if (action.startsWith("app-") || (state.apps && (packagesChanged || ["service", "container"].includes(action)))) loads.push(loadApps());
  if (action === "auto-updates" || action === "upgrade") loads.push(loadAutoUpdates());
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
    setToken((await post("/api/login", { password: $("#password").value })).csrf);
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
    setToken("");
    showLogin();
  } catch (error) {
    notify(error.message, true);
  }
});

for (const button of document.querySelectorAll("[data-lang]")) {
  button.addEventListener("click", () => setLang(button.dataset.lang, true));
}
onRefresh("#refresh-services", loadServices);
onRefresh("#refresh-ports", loadPorts);
onRefresh("#refresh-containers", loadContainers);
onRefresh("#refresh-apps", loadApps);
onRefresh("#refresh-timers", loadTimers);
onRefresh("#refresh-power", loadPower);
onRefresh("#refresh-backup", loadBackup);
onRefresh("#log-refresh", loadLogs);
$("#job-close").addEventListener("click", () => {
  if (state.job) state.hiddenJob = state.job.id;
  $("#job-card").classList.add("hidden");
});
$("#shutdown").addEventListener("click", shutdownServer);
window.addEventListener("hashchange", () => {
  showView();
  if (VIEWS.includes(window.location.hash.slice(1))) window.scrollTo(0, 0);   // the menu can be used from anywhere on the page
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
$("#check-app").addEventListener("click", () => checkAppUpdate(true));
$("#update-app").addEventListener("click", selfUpdate);
$("#update-badge").addEventListener("click", () => {
  window.location.hash = "#overview";
  showView();
  $("#app-card").scrollIntoView({ behavior: "smooth", block: "center" });
});

setLang(LANG, false);
loadStatus().catch((error) => {
  if (error.status !== 401) notify(error.message, true);
});
