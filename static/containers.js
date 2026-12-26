"use strict";
/* Containers view: Docker containers. */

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

const hasNewerImage = (name) => state.imageUpdates.newer.includes(name);
/* green when the registry has a newer image; without one it still works, e.g. for a registry that did not answer */
const updateButton = (name) => actionButton(t("act_update"), hasNewerImage(name) ? "good-button" : "secondary", () => updateContainer({ name }));

/* shown instead of the containers, and above the programs that run in them */
function dockerStopped() {
  const box = document.createElement("div");
  box.className = "alert";
  box.innerHTML = `<span>⚠ ${escapeHtml(t("ct_not_running"))}</span>`;
  box.append(actionButton(t("ct_start_docker"), "primary", () => startJob("/api/service", { action: "start", unit: "docker.service" })));
  return box;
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
    target.replaceChildren(dockerStopped());
    return;
  }
  const list = answer.containers || [];
  if (!list.length) {
    target.innerHTML = `<p class="muted">${escapeHtml(t("ct_none"))}</p>`;
    return;
  }
  $("#ct-summary").textContent = t("ct_summary", list.filter((item) => item.state === "running").length, list.length);
  if (state.imageUpdates.unknown.length) $("#ct-summary").textContent += ` ${t("ct_unknown_newer", state.imageUpdates.unknown.join(", "))}`;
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
      <small title="${escapeHtml(item.image)}">${escapeHtml(item.image)}</small>
      ${hasNewerImage(item.name) ? `<span class="badge good">${escapeHtml(t("ct_newer"))}</span>` : ""}</td>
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
  if (item.project) actions.append(updateButton(item.name));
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
  if (!await askConfirm(t("job_container", t("act_update"), item.name), t("ct_update_confirm", item.name), t("act_update"))) return;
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
  renderApps();         // the address of a program in a container of its own
  renderPorts();   // docker-proxy rows show the container name
}

/* whether the registries have newer images; asked for once a day, or again after an update */
async function loadImageUpdates(force = false) {
  try {
    state.imageUpdates = await request(`/api/image-updates${force ? "?force=1" : ""}`);
  } catch { return; }   // only a hint: the update buttons work without it
  renderContainers();
  renderApps();
}

async function runContainerAction(action, name) {
  if (action !== "start" && !await askConfirm(t("confirm_container", t(`act_${action}`), name), "", t(`act_${action}`))) return;
  await startJob("/api/container", { action, name });
}
