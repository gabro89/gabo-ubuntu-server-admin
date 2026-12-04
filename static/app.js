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

/* ------------------------------------------------------------------ background jobs */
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
