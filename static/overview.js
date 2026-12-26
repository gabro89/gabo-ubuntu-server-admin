"use strict";
/* Overview: system status, package updates, automatic security updates, power on/off, this app's version. */

/* ------------------------------------------------------------------ system status */
/* green, then yellow above 80 %, red above 90 % */
const level = (percent) => (percent >= 90 ? "bad" : percent >= 80 ? "warn" : "good");

/* the page's security policy allows no style="…" in HTML, so fillMeters() sets the width afterwards */
function meter(label, percent) {
  const clamped = Math.max(0, Math.min(100, percent));
  return `<div class="meter ${level(percent)}" role="progressbar" aria-label="${escapeHtml(label)}" aria-valuemin="0" aria-valuemax="100"
    aria-valuenow="${Math.round(clamped)}"><span data-width="${clamped}"></span></div>`;
}

function fillMeters(root) {
  for (const bar of root.querySelectorAll("[data-width]")) bar.style.width = `${bar.dataset.width}%`;
}

function tile(label, value, hint, percent) {
  return `<div class="tile"><span class="tile-label">${escapeHtml(label)}</span>
    <strong class="tile-value">${escapeHtml(value)}</strong>
    ${percent == null ? "" : meter(label, percent)}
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
  fillMeters(tiles);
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
      ${meter(disk.mount, disk.percent)}</div>`).join("");
  fillMeters(disks);
}

/* ------------------------------------------------------------------ disk health */
const diskName = (disk) => disk.model || disk.name;
const sickDisks = () => ((state.diskHealth && state.diskHealth.disks) || []).filter((disk) => ["failing", "warning"].includes(disk.health));

function healthRow(disk) {
  const color = { good: "good", warning: "warn", failing: "bad" }[disk.health] || "neutral";
  const facts = [bytes(disk.size),
    disk.temperature == null ? "" : `${number(disk.temperature, 0)} °C`,
    disk.hours == null ? "" : t("dh_age", number(disk.hours / 8766)),
    disk.worn == null ? "" : t("dh_worn", disk.worn),
    disk.errors ? t("dh_errors", number(disk.errors, 0)) : ""].filter(Boolean);
  return `<div class="setting-row"><div><strong>${escapeHtml(diskName(disk))}</strong>
    <small>/dev/${escapeHtml(disk.name)} · ${escapeHtml(facts.join(" · "))}</small></div>
    <span class="badge ${color}">${escapeHtml(t(`dh_${disk.health}`))}</span></div>`;
}

function renderDiskHealth() {
  const target = $("#disk-health");
  const info = state.diskHealth;
  if (!info) {
    target.innerHTML = `<p class="${state.diskHealthError ? "error" : "muted"}">${escapeHtml(state.diskHealthError || t("pw_loading"))}</p>`;
    return;
  }
  if (!info.installed) {
    target.innerHTML = `<p class="muted">${escapeHtml(t("dh_install_hint"))}</p>`;
    target.append(actionButton(t("dh_install"), "secondary", () => startJob("/api/disk-health")));
    return;
  }
  target.innerHTML = info.disks.map(healthRow).join("")
    + (sickDisks().length ? `<p class="error">${escapeHtml(t("dh_advice"))}</p>` : "");
}

async function loadDiskHealth() {
  state.diskHealthError = "";
  try {
    state.diskHealth = await request("/api/disk-health");
  } catch (error) {
    if (error.status === 401) return;
    state.diskHealth = null;
    state.diskHealthError = error.message;
  }
  renderDiskHealth();
  renderTabs();
}

let systemLoading = false;

async function loadSystem() {
  if (systemLoading) return;   // a slow server: the next question waits for this answer
  systemLoading = true;
  try {
    state.system = await request("/api/system");
    state.systemError = "";
  } catch (error) {
    if (error.status === 401) return;
    state.systemError = error.message;   // the last good numbers stay on screen
  } finally {
    systemLoading = false;
  }
  renderSystem();
  renderTabs();   // a disk may have filled up
}

/* the numbers refresh while the page is visible; a hidden tab does not ask the server */
function startSystemPoll() {
  clearInterval(state.systemPoll);
  state.systemPoll = window.setInterval(() => {
    if (!document.hidden && !$("#dashboard").classList.contains("hidden")) loadSystem();
  }, SYSTEM_REFRESH_MS);
}

/* ------------------------------------------------------------------ package updates */
function renderPackages() {
  const packages = state.packages;
  let text = t("pkg_hint");
  if (packages === "checking") text = t("pkg_checking");
  else if (packages === "unreadable") text = t("pkg_unreadable");
  else if (Array.isArray(packages)) text = packages.length ? t("pkg_found", packages.length, packages.join(", ")) : t("pkg_none");
  $("#package-status").textContent = text;
  $("#upgrade").disabled = !Array.isArray(packages) || packages.length === 0;
}

/* ------------------------------------------------------------------ cleanup */
/* first the list of what would go, then a confirmation */
async function cleanupServer() {
  let found;
  try {
    found = await request("/api/cleanup");
  } catch (error) {
    notify(error.message, true);
    return;
  }
  const packages = found.blocked.length ? [] : found.packages;
  if (!found.images.length && !found.packages.length) {
    notify(t("cl_nothing"));
    return;
  }
  const size = found.images.reduce((sum, image) => sum + image.size, 0);
  const body = document.createElement("div");
  body.innerHTML = [
    found.images.length && `<p>${escapeHtml(t("cl_images", found.images.length, bytes(size)))}</p>${pkgList(found.images.map((image) => image.name))}`,
    packages.length && `<p>${escapeHtml(t("cl_packages", packages.length, bytes(found.packagesSize)))}</p>${pkgList(packages)}`,
    found.blocked.length && `<p class="error">${escapeHtml(t("cl_blocked"))}</p>${pkgList(found.blocked, "bad")}`,
  ].filter(Boolean).join("");
  const answer = askConfirm(t("cl_title"), body, t("cl_run"), true);
  if (!found.images.length && !packages.length && body.isConnected) setConfirmEnabled(false);
  if (await answer) await startJob("/api/cleanup");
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

/* ------------------------------------------------------------------ shutdown */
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
    if (await startJob("/api/shutdown")) notify(t("shutdown_started"));
    return;
  }
  const wakeAt = Math.floor(new Date(body.querySelector("#wake-at").value).getTime() / 1000);
  if (!Number.isFinite(wakeAt) || wakeAt < Date.now() / 1000 + 120) {
    notify(t("err_invalid_wake_time"), true);
    return;
  }
  if (await startJob("/api/shutdown", { wakeAt }) && !(state.job && state.job.status === "failed")) notify(t("shutdown_started_wake", clockTime(wakeAt)));
}

/* ------------------------------------------------------------------ this app's version and update */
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
  renderSummary();
  if (newer) badge.textContent = `⬆ ${t("upd_badge", `v${update.latest}`)}`;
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
  if (!update || !update.newer) return;
  if (!await askConfirm(t("job_selfupdate"), t("app_confirm", update.latest), t("app_update"))) return;
  const from = state.status.version;
  let started;
  try {
    started = await post("/api/selfupdate");
  } catch (error) {
    notify(error.message, true);
    return;
  }
  state.selfUpdating = true;
  stopJobPoll();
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
