"use strict";
/* Timers view: systemd timers, their last and next run. */

const timerFailed = (timer) => timer.serviceState === "failed" || (timer.result && !["success", "done"].includes(timer.result));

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
  const shownSystem = withSystem ? system : system.filter(timerFailed);   // a failed one is never hidden
  const blocks = [];
  if (installed.length || shownSystem.length) {
    const wrap = document.createElement("div");
    wrap.className = "table-wrap";
    const table = document.createElement("table");
    table.className = "timers-table";
    table.innerHTML = `<thead><tr><th>${escapeHtml(t("tm_col_timer"))}</th><th>${escapeHtml(t("tm_col_next"))}</th>
      <th>${escapeHtml(t("tm_col_last"))}</th><th>${escapeHtml(t("col_status"))}</th><th>${escapeHtml(t("col_actions"))}</th></tr></thead>`;
    const body = document.createElement("tbody");
    const groups = [["tm_installed", installed], ["tm_system", shownSystem]];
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
  if (!await askConfirm(t("tm_run_confirm", timer.activates), timer.summary || timer.description, t("tm_run"))) return;
  await startJob("/api/service", { action: "start", unit: timer.activates });
}

async function toggleTimer(timer, action) {
  if (!await askConfirm(t("confirm_service", t(`act_${action}`), timer.unit), timer.summary || timer.description, t(`act_${action}`))) return;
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
