"use strict";
/* Overview: nightly backups to another disk or a NAS mounted on the server, and restoring from them. */

const BACKUP_STALE_DAYS = 3;
const BACKUP_KEEP_MAX = 60;

/* "unmounted", "failed", "stale" or "" – what the overview warns about */
function backupIssue() {
  const info = state.backup;
  if (!info || !info.enabled) return "";
  if (!info.mounted) return "unmounted";
  if (!info.last.time) return "";
  if (!info.last.ok) return "failed";
  return Date.now() / 1000 - info.last.time > BACKUP_STALE_DAYS * 86400 ? "stale" : "";
}

const backupItemName = (id) => {
  if (id === "share") return t("bk_item_share");
  const app = appById(id);
  return app ? appText(app).name : id;
};

/* "20261226-023000", in the server's time */
const backupTime = (stamp) => stamp.replace(/^(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)\d\d$/, "$1-$2-$3 $4:$5");
const backupSize = (backup) => bytes(backup.items.reduce((sum, item) => sum + item.size, 0));
const restorable = (backup) => backup.items.filter((item) => item.id !== "settings");

function renderBackup() {
  const target = $("#backup-info");
  const info = state.backup;
  if (!info) {
    target.innerHTML = `<p class="${state.backupError ? "error" : "muted"}">${escapeHtml(state.backupError || t("pw_loading"))}</p>`;
    return;
  }
  const issue = backupIssue();
  const parts = [];
  const actions = document.createElement("div");
  actions.className = "actions";
  if (info.enabled) {
    const title = document.createElement("p");
    title.className = "au-title";
    title.textContent = issue ? `⚠ ${t(`bk_issue_${issue}`)}` : `✓ ${t("bk_on")}`;
    parts.push(title, auFact(t("bk_where"), `${info.mount}/gabo-backup`));
    if (info.running) parts.push(auFact("", t("bk_running")));
    parts.push(auFact(t("au_last_run"), info.last.time
      ? `${clockTime(info.last.time)} (${relativeTime(info.last.time)}) – ${t(info.last.ok ? "bk_ok" : "au_error")}` : t("au_never")));
    if (info.last.error) parts.push(auFact("", info.last.error));
    if (info.next) parts.push(auFact(t("au_next"), `${clockTime(info.next)} (${relativeTime(info.next)})`));
    const run = actionButton(t("bk_run"), "primary", () => startJob("/api/backup", { action: "run" }));
    run.disabled = info.running || !info.mounted;
    actions.append(run, actionButton(t("bk_settings"), "secondary", setUpBackup));
  } else if (info.destinations.length) {
    actions.append(actionButton(t("bk_set_up"), "primary", setUpBackup));
  } else {
    parts.push(auFact("", t("bk_no_disk")));
  }
  if (info.backups.length) {
    parts.push(auFact(t("bk_stored"), t("bk_count", info.backups.length, backupTime(info.backups[0].stamp), backupSize(info.backups[0]))));
  }
  if (info.backups.some((backup) => restorable(backup).length)) actions.append(actionButton(t("bk_restore"), "secondary", restoreBackup));
  if (info.enabled) actions.append(actionButton(t("au_disable"), "secondary", disableBackup));
  target.className = `auto-updates ${issue ? "au-bad" : "au-ok"}`;
  target.replaceChildren(...parts, actions);
}

function selectField(id, label, options) {
  return `<label for="${id}">${escapeHtml(label)}</label><select id="${id}">${options.map(([value, text]) =>
    `<option value="${escapeHtml(value)}">${escapeHtml(text)}</option>`).join("")}</select>`;
}

async function setUpBackup() {
  const info = state.backup;
  if (!info.destinations.length) {
    notify(t("bk_no_disk"), true);
    return;
  }
  const body = document.createElement("div");
  body.innerHTML = selectField("bk-mount", t("bk_where"), info.destinations.map((disk) => [disk.mount, `${disk.mount} (${disk.device})`]))
    + `<p id="bk-same-disk" class="error">${escapeHtml(t("bk_same_disk"))}</p>`
    + `<label for="bk-keep">${escapeHtml(t("bk_keep"))}</label>`
    + `<input id="bk-keep" type="number" min="1" max="${BACKUP_KEEP_MAX}" value="${escapeHtml(info.keep)}">`
    + (info.shareExists ? `<div class="wake-option"><label><input id="bk-share" type="checkbox"${info.share ? " checked" : ""}> ${escapeHtml(t("bk_share"))}</label></div>` : "")
    + `<p class="muted bk-note">${escapeHtml(t("bk_contents"))}</p>`;
  const mount = body.querySelector("#bk-mount");
  const keep = body.querySelector("#bk-keep");
  const share = body.querySelector("#bk-share");
  if (info.destinations.some((disk) => disk.mount === info.mount)) mount.value = info.mount;
  const check = () => {
    body.querySelector("#bk-same-disk").classList.toggle("hidden", !info.destinations.find((disk) => disk.mount === mount.value).sameDisk);
    setConfirmEnabled(keep.value !== "" && keep.checkValidity());
  };
  mount.addEventListener("change", check);
  keep.addEventListener("input", check);
  const answer = askConfirm(t("bk_title"), body, t("bk_save"));
  check();
  if (!await answer) return;
  await startJob("/api/backup", { action: "enable", mount: mount.value, keep: Number(keep.value), share: share ? share.checked : info.share });
}

async function disableBackup() {
  if (!await askConfirm(t("bk_disable_title"), t("bk_disable_confirm"), t("au_disable"), true)) return;
  await startJob("/api/backup", { action: "disable" });
}

async function restoreBackup() {
  const info = state.backup;
  const backups = info.backups.filter((backup) => restorable(backup).length);
  const body = document.createElement("div");
  body.innerHTML = selectField("bk-from", t("bk_from"), backups.map((backup, index) =>
    [index, backupTime(backup.stamp) + (backup.host === state.status.host ? "" : ` – ${backup.host}`)]))
    + '<div id="bk-items"></div>'
    + `<p class="muted bk-note">${escapeHtml(t("bk_restore_hint"))}</p>`;
  const from = body.querySelector("#bk-from");
  const items = body.querySelector("#bk-items");
  const fill = () => {
    items.innerHTML = selectField("bk-item", t("bk_what"), restorable(backups[from.value]).map((item) =>
      [item.id, `${backupItemName(item.id)} (${bytes(item.size)})`]));
  };
  from.addEventListener("change", fill);
  fill();
  if (!await askConfirm(t("bk_restore_title"), body, t("bk_restore_ok"), true)) return;
  const { host, stamp } = backups[from.value];
  await startJob("/api/backup", { action: "restore", host, stamp, item: items.querySelector("select").value });
}

async function loadBackup() {
  state.backupError = "";
  try {
    state.backup = await request("/api/backup");
  } catch (error) {
    if (error.status === 401) return;
    state.backup = null;
    state.backupError = error.message;
  }
  renderBackup();
  renderTabs();
}
