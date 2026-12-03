"use strict";

const $ = (selector) => document.querySelector(selector);
let csrfToken = "";
let availablePackages = [];
let currentJob = null;
let pollTimer = null;

async function request(path, options = {}) {
  const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
  if (options.method && options.method !== "GET" && csrfToken) {
    headers["X-CSRF-Token"] = csrfToken;
  }
  const response = await fetch(path, { ...options, headers, credentials: "same-origin" });
  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error("The server returned an invalid response.");
  }
  if (!response.ok) {
    if (response.status === 401) showLogin();
    throw new Error(data.error || `Request failed (${response.status}).`);
  }
  return data;
}

function showLogin() {
  clearInterval(pollTimer);
  $("#dashboard").classList.add("hidden");
  $("#logout").classList.add("hidden");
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
  element.classList.remove("hidden");
  window.setTimeout(() => element.classList.add("hidden"), 7000);
}

async function loadStatus() {
  const status = await request("/api/status");
  csrfToken = status.csrf;
  $("#version").textContent = `Version ${status.version}`;
  $("#host-name").textContent = status.host;
  $("#system-notice").textContent = status.rebootRequired
    ? "A system restart is recommended to finish updates."
    : "System is running.";
  showDashboard();
  await Promise.all([loadServices(), loadJob()]);
}

async function loadServices() {
  const body = $("#services");
  body.innerHTML = '<tr><td colspan="4" class="muted">Loading services…</td></tr>';
  try {
    const services = await request("/api/services");
    body.replaceChildren();
    if (!services.length) {
      body.innerHTML = '<tr><td colspan="4" class="muted">No systemd services were found.</td></tr>';
      return;
    }
    for (const service of services) {
      const row = document.createElement("tr");
      const name = document.createElement("td");
      name.innerHTML = `<strong>${escapeHtml(service.unit)}</strong><small>${escapeHtml(service.description)}</small>`;
      const boot = document.createElement("td");
      boot.innerHTML = `<span class="badge ${service.enabled ? "good" : "neutral"}">${service.enabled ? "Enabled" : "Disabled"}</span>`;
      const state = document.createElement("td");
      state.innerHTML = `<span class="badge ${service.active === "active" ? "good" : "neutral"}">${escapeHtml(service.active)}</span>`;
      const actions = document.createElement("td");
      actions.className = "service-actions";
      const actionsForService = service.enabled
        ? [["start", "Start"], ["restart", "Restart"], ["stop", "Stop"], ["disable", "Disable"]]
        : [["enable", "Enable"], ["start", "Start"], ["restart", "Restart"], ["stop", "Stop"]];
      for (const [action, label] of actionsForService) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "button tiny secondary";
        button.textContent = label;
        button.disabled = service.protected;
        button.addEventListener("click", () => runServiceAction(action, service.unit));
        actions.append(button);
      }
      row.append(name, boot, state, actions);
      body.append(row);
    }
  } catch (error) {
    body.innerHTML = `<tr><td colspan="4" class="error">${escapeHtml(error.message)}</td></tr>`;
  }
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

async function runServiceAction(action, unit) {
  if (!window.confirm(`${action[0].toUpperCase() + action.slice(1)} ${unit}?`)) return;
  await startJob("/api/service", { action, unit }, `${action} ${unit}`);
}

async function startJob(path, payload, title) {
  try {
    const job = await request(path, { method: "POST", body: JSON.stringify(payload || {}) });
    currentJob = job.id;
    $("#job-title").textContent = title;
    $("#job-card").classList.remove("hidden");
    $("#job-badge").textContent = "Running";
    $("#job-badge").className = "badge";
    $("#job-output").textContent = "";
    clearInterval(pollTimer);
    pollTimer = window.setInterval(loadJob, 1500);
    await loadJob();
  } catch (error) {
    notify(error.message, true);
  }
}

async function loadJob() {
  const { job } = await request("/api/job");
  if (!job) return;
  currentJob = job.id;
  $("#job-card").classList.remove("hidden");
  $("#job-title").textContent = job.action.replaceAll("-", " ");
  $("#job-badge").textContent = job.status;
  $("#job-badge").className = `badge ${job.status === "succeeded" ? "good" : job.status === "failed" ? "bad" : ""}`;
  $("#job-output").textContent = job.output || (job.status === "running" ? "Working…" : "Completed.");
  if (job.status !== "running") {
    clearInterval(pollTimer);
    if (job.action === "check-updates" && job.status === "succeeded") {
      try {
        availablePackages = JSON.parse(job.output).updates;
        $("#package-status").textContent = availablePackages.length
          ? `${availablePackages.length} package(s): ${availablePackages.join(", ")}`
          : "Ubuntu reports no available package updates.";
        $("#upgrade").disabled = availablePackages.length === 0;
      } catch {
        $("#package-status").textContent = "Could not read the package update list.";
      }
    }
    if (job.action === "app-update-check" && job.status === "succeeded") {
      try {
        const result = JSON.parse(job.output);
        $("#app-status").textContent = result.available
          ? `Version ${result.latest} is available (installed: ${result.current}).`
          : `Up to date (version ${result.current}).`;
        $("#update-app").disabled = !result.available;
      } catch {
        $("#app-status").textContent = "Could not read the application version.";
      }
    }
    if (job.status === "succeeded" && job.action === "service") await loadServices();
    if (job.status === "succeeded" && ["upgrade", "app-update"].includes(job.action)) {
      notify("Task completed. Refreshing system status.");
      window.setTimeout(() => window.location.reload(), 2500);
    }
    if (job.status === "failed") notify("Task failed. See the task output below.", true);
  }
}

$("#login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("#login-error").classList.add("hidden");
  try {
    await request("/api/login", { method: "POST", body: JSON.stringify({ password: $("#password").value }) });
    $("#password").value = "";
    await loadStatus();
  } catch (error) {
    $("#login-error").textContent = error.message;
    $("#login-error").classList.remove("hidden");
  }
});

$("#logout").addEventListener("click", async () => {
  try {
    await request("/api/logout", { method: "POST", body: "{}" });
    csrfToken = "";
    showLogin();
  } catch (error) {
    notify(error.message, true);
  }
});
$("#refresh-services").addEventListener("click", loadServices);
$("#reboot").addEventListener("click", () => {
  if (window.confirm("Restart the entire server now? Active work and connections will be interrupted.")) {
    startJob("/api/reboot", {}, "Restart server");
  }
});
$("#check-updates").addEventListener("click", async () => {
  $("#package-status").textContent = "Refreshing package indexes and checking for updates…";
  await startJob("/api/check-updates", {}, "Check Ubuntu updates");
});
$("#upgrade").addEventListener("click", () => {
  if (window.confirm(`Install ${availablePackages.length} Ubuntu package update(s) now?`)) {
    startJob("/api/upgrade", {}, "Install Ubuntu updates");
  }
});
$("#check-app").addEventListener("click", async () => {
  $("#app-status").textContent = "Checking GitHub…";
  try {
    const result = await request("/api/app-update");
    $("#app-status").textContent = result.available
      ? `Version ${result.latest} is available (installed: ${result.current}).`
      : `Up to date (version ${result.current}).`;
    $("#update-app").disabled = !result.available;
  } catch (error) {
    $("#app-status").textContent = error.message;
  }
});
$("#update-app").addEventListener("click", () => {
  if (window.confirm("Update Gabo Ubuntu Server Admin from the public GitHub repository?")) {
    startJob("/api/app-update", {}, "Update application");
  }
});

loadStatus().catch((error) => {
  if (error.message !== "Authentication required.") notify(error.message, true);
});
