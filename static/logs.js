"use strict";
/* The log window (service, timer, container and update logs). */

async function openLogs(title, path) {
  const dialog = $("#log-dialog");
  dialog.dataset.path = path;
  $("#log-title").textContent = title;
  if (!dialog.open) dialog.showModal();
  await loadLogs();
}

/* journalctl -o short-iso: "2026-12-04T03:00:01+0100 source[pid]: message"; docker logs --timestamps: "2026-…Z message" */
const JOURNAL_LINE = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)([+-]\d\d):?(\d\d)\s+([^\s:[]+)(?:\[\d+\])?:\s?(.*)$/;
const STAMPED_LINE = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z)\s(.*)$/;
const LEVEL_LINE = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d),\d+ ([A-Z]+) (.*)$/;
const LOG_ERROR = /\b(error|errors|failed|failure|fatal|panic|critical|exception|denied|traceback|segfault|killed)\b|\bexit(?:ed)?[ ,].{0,80}\b(?:code|status)[=: ]*[1-9]/i;
const LOG_WARNING = /\b(warn|warning|deprecated|timeout|timed out|retry|retrying|unable|cannot|can't|refused)\b/i;

function parseLogLine(line) {
  let match = JOURNAL_LINE.exec(line);
  if (match) return { time: new Date(`${match[1]}${match[2]}:${match[3]}`), source: match[4], text: match[5] };
  match = STAMPED_LINE.exec(line);
  if (match) return { time: new Date(match[1]), source: "", text: match[2] };
  match = LEVEL_LINE.exec(line);   // local time; the level is shown only when it is not INFO
  if (match) return { time: new Date(`${match[1]}T${match[2]}`), source: match[3] === "INFO" ? "" : match[3], text: match[4] };
  return null;
}

/* entries newest first; lines without a time stamp (stack traces, continued output) stay with their entry */
function logEntries(text) {
  const entries = [];
  for (const line of text.split("\n")) {
    const parsed = parseLogLine(line);
    if (parsed || !entries.length) entries.push({ time: parsed ? parsed.time : null, source: parsed ? parsed.source : "", lines: [parsed ? parsed.text : line] });
    else entries[entries.length - 1].lines.push(line);
  }
  return entries.reverse();
}

/* the time of day; earlier days get the date too */
function logTime(time) {
  if (!time || Number.isNaN(time.getTime())) return "";
  const pad = (value) => String(value).padStart(2, "0");
  const clock = `${pad(time.getHours())}:${pad(time.getMinutes())}:${pad(time.getSeconds())}`;
  return time.toDateString() === new Date().toDateString() ? clock : `${pad(time.getMonth() + 1)}.${pad(time.getDate())}. ${clock}`;
}

function renderLog(output, text) {
  const entries = logEntries(text);
  output.classList.toggle("no-source", !entries.some((entry) => entry.source));
  const rows = entries.map((entry) => {
    const message = entry.lines.join("\n");
    const tested = `${entry.source} ${message}`;
    const level = LOG_ERROR.test(tested) ? " log-error" : LOG_WARNING.test(tested) ? " log-warning" : "";
    return `<div class="log-entry${level}"><time>${escapeHtml(logTime(entry.time))}</time>`
      + `<span class="log-source">${escapeHtml(entry.source)}</span><span class="log-message">${escapeHtml(message)}</span></div>`;
  });
  output.innerHTML = rows.join("");
  output.scrollTop = 0;
}

async function loadLogs() {
  const path = $("#log-dialog").dataset.path;
  const output = $("#log-output");
  output.classList.remove("error");
  output.textContent = t("logs_loading");
  try {
    const { log } = await request(path);
    if ($("#log-dialog").dataset.path !== path) return;   // another log was opened meanwhile
    const text = (log || "").trim();
    if (!text || text === "-- No entries --") output.textContent = t("logs_empty");
    else renderLog(output, text);
  } catch (error) {
    if ($("#log-dialog").dataset.path !== path) return;
    output.classList.add("error");
    output.textContent = error.message;
  }
}
