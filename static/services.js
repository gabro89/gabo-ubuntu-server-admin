"use strict";
/* Services view: the systemd services, grouped and filtered, with package details and actions. */

const SERVICE_GROUPS = [
  { id: "installed", title: "svc_installed", hint: "svc_installed_hint", open: true },
  { id: "system", title: "svc_system", hint: "svc_system_hint", open: true },
];
/* installed programs are listed by category, in this order */
const CATEGORIES = ["media", "files", "network", "web", "security", "monitoring", "containers", "databases", "home", "tools", "other"];
const serviceGroupOf = (service) => service.group || "system";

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

/* the base system's services are hidden unless asked for; a failed one still raises the warning */
function systemShown() {
  try { return localStorage.getItem("gsa.showSystem") === "1"; } catch { return false; }
}

function showSystem(show) {
  try { localStorage.setItem("gsa.showSystem", show ? "1" : "0"); } catch { /* private mode */ }
  if (show) rememberGroup(SERVICE_GROUPS[1], true);
  renderServices();
  renderTimers();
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

const unitState = (active) => ({ failed: t("st_failed_unit"), active: t("st_active"), inactive: t("st_inactive") }[active] || active);
const isFiltering = () => state.filterText.trim() !== "" || state.filterKind !== "all";
const filterTest = () => (SERVICE_FILTERS.find(([id]) => id === state.filterKind) || SERVICE_FILTERS[0])[2];

function matchesSearch(service) {
  const words = state.filterText.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const text = [service.unit, service.description, service.summary, service.package, t(`cat_${service.category}`)].join(" ").toLowerCase();
  return words.every((word) => text.includes(word));
}

function renderServices() {
  renderTabs();
  const container = $("#service-list");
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
  const withSystem = systemShown();
  const searched = state.services.filter(matchesSearch);
  const visible = withSystem ? searched : searched.filter((service) => serviceGroupOf(service) !== "system");
  renderFilterChips(visible);
  const test = filterTest();
  const shown = visible.filter(test);
  const groups = SERVICE_GROUPS.filter((group) => group.id !== "system" || withSystem);
  const blocks = groups.map((group) => serviceGroup(
    group,
    shown.filter((service) => serviceGroupOf(service) === group.id),
    state.services.filter((service) => serviceGroupOf(service) === group.id),
  ));
  container.replaceChildren(...blocks, systemSwitch(withSystem, searched.filter((service) => serviceGroupOf(service) === "system" && test(service))));
}

function systemSwitch(withSystem, systemMatches) {
  const bar = document.createElement("div");
  bar.className = "system-switch";
  const all = state.services.filter((service) => serviceGroupOf(service) === "system").length;
  if (!withSystem && isFiltering() && systemMatches.length) {
    const hint = document.createElement("span");
    hint.className = "muted";
    hint.textContent = t("svc_hidden_matches", systemMatches.length);
    bar.append(hint);
  }
  const button = document.createElement("button");
  button.type = "button";
  button.className = "button tiny secondary";
  button.textContent = withSystem ? t("svc_hide_system") : t("svc_show_system", all);
  button.addEventListener("click", () => showSystem(!withSystem));
  bar.append(button);
  return bar;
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
      $("#svc-filters").children[SERVICE_FILTERS.findIndex(([filter]) => filter === id)].focus();   // the chips are new elements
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
    if (failed.some((service) => serviceGroupOf(service) === "system") && !systemShown()) showSystem(true);
    else renderServices();
  });
  alert.append(show);
}

/* by category (installed programs only), failed services first, then the helper's order (enabled first, by name) */
function serviceOrder(services, byCategory) {
  const rank = (service) => (byCategory ? CATEGORIES.indexOf(service.category || "other") : 0);
  return services
    .map((service, index) => [service, index])
    .sort(([a, ai], [b, bi]) => rank(a) - rank(b) || (b.active === "failed") - (a.active === "failed") || ai - bi)
    .map(([service]) => service);
}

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
  const byCategory = group.id === "installed";
  const wrap = document.createElement("div");
  wrap.className = "table-wrap";
  const table = document.createElement("table");
  table.innerHTML = `<thead><tr>
    <th>${escapeHtml(t("col_service"))}</th><th>${escapeHtml(t("col_version"))}</th><th>${escapeHtml(t("col_boot"))}</th>
    <th>${escapeHtml(t("col_status"))}</th><th>${escapeHtml(t("col_actions"))}</th></tr></thead>`;
  const body = document.createElement("tbody");
  let current = null;
  for (const service of serviceOrder(services, byCategory)) {
    if (byCategory && service.category !== current) {
      current = service.category;
      const head = document.createElement("tr");
      head.className = "group-row";
      head.innerHTML = `<td colspan="5">${escapeHtml(t(`cat_${current || "other"}`))}</td>`;
      body.append(head);
    }
    body.append(...serviceRows(service));
  }
  table.append(body);
  wrap.append(table);
  details.append(wrap);
  return details;
}

/* what the program is: shown when its row is opened */
function serviceDetails(service) {
  const panel = document.createElement("div");
  panel.className = "svc-details";
  const text = document.createElement("div");
  text.className = "svc-details-text";
  if (service.summary) {
    const summary = document.createElement("p");
    summary.className = "svc-details-summary";
    summary.textContent = service.summary;
    text.append(summary);
  }
  for (const paragraph of (service.details || "").split("\n\n").filter(Boolean)) {
    const element = document.createElement("p");
    element.textContent = paragraph;
    text.append(element);
  }
  if (!service.summary && !service.package) {
    const none = document.createElement("p");
    none.className = "muted";
    none.textContent = t("svc_no_info");
    text.append(none);
  }
  const facts = document.createElement("dl");
  facts.className = "facts";
  const fact = (label, value) => {
    if (!value) return;
    const term = document.createElement("dt");
    term.textContent = label;
    const data = document.createElement("dd");
    data.append(value);
    facts.append(term, data);
  };
  fact(t("d_unit"), service.unit);
  if (service.description && service.description !== service.unit) fact(t("d_description"), service.description);
  fact(t("svc_package"), service.package);
  if (service.version) fact(t("col_version"), service.newVersion ? t("d_version_new", service.version, service.newVersion) : service.version);
  if (service.group === "installed") fact(t("d_category"), t(`cat_${service.category || "other"}`));
  if (service.homepage) {
    const link = document.createElement("a");
    link.href = service.homepage;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = service.homepage.replace(/^https:\/\//, "").replace(/\/$/, "");
    fact(t("d_homepage"), link);
  }
  const links = webLinks(service.unit);
  if (links.length) {
    const chips = document.createElement("div");
    chips.className = "svc-links";
    chips.append(...links);
    fact(t("d_web"), chips);
  }
  panel.append(text, facts);
  const actions = document.createElement("div");
  actions.className = "svc-details-actions";
  if (service.newVersion) actions.append(actionButton(t("act_update_to", service.newVersion), "good-button", () => upgradePackage(service)));
  if (!service.protected && canSwitchBoot(service)) {   // rarely used, so not in the row
    const boot = service.enabled ? "disable" : "enable";
    actions.append(actionButton(t(`act_${boot}`), "secondary", () => runServiceAction(boot, service.unit)));
  }
  if (service.removable) actions.append(actionButton(t("act_remove"), "danger-outline", () => removePackage(service)));
  if (actions.childElementCount) panel.append(actions);
  return panel;
}

/* systemd refuses to enable or disable the others: they are started by another unit or generated */
const canSwitchBoot = (service) => ["enabled", "enabled-runtime", "disabled", "indirect"].includes(service.enablement);

const openUnits = new Set();   // rows with their details open, kept when the list is drawn again

function serviceRows(service) {
  const row = document.createElement("tr");
  row.className = "svc-row";
  const infoRow = document.createElement("tr");
  infoRow.className = "info-row hidden";
  const infoCell = document.createElement("td");
  infoCell.colSpan = 5;
  infoRow.append(infoCell);

  const name = document.createElement("td");
  const title = document.createElement("button");
  title.type = "button";
  title.className = "svc-name";
  title.setAttribute("aria-expanded", "false");
  title.innerHTML = `<span class="svc-arrow" aria-hidden="true">▸</span><strong>${escapeHtml(service.unit)}</strong>`;
  const setOpen = (open) => {
    infoRow.classList.toggle("hidden", !open);
    if (open) openUnits.add(service.unit);
    else openUnits.delete(service.unit);
    if (open && !infoCell.childElementCount) infoCell.append(serviceDetails(service));
    title.setAttribute("aria-expanded", String(open));
    row.classList.toggle("info-open", open);
  };
  title.addEventListener("click", () => setOpen(!openUnits.has(service.unit)));
  if (openUnits.has(service.unit)) setOpen(true);
  const description = document.createElement("small");
  description.textContent = service.summary || service.description;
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
    version.append(badge);
  }

  const boot = document.createElement("td");
  boot.innerHTML = `<span class="badge ${service.enabled ? "good" : "neutral"}">${
    escapeHtml(t(service.enabled ? "enabled" : service.enablement === "static" ? "boot_static" : "disabled"))}</span>`;
  const active = document.createElement("td");
  const failed = service.active === "failed";
  const stateClass = service.active === "active" ? "good" : failed ? "bad" : "neutral";
  active.innerHTML = `<span class="badge ${stateClass}">${escapeHtml(unitState(service.active))}</span>`;
  if (failed) row.classList.add("failed");
  const actionsCell = document.createElement("td");
  const actions = document.createElement("div");
  actions.className = "service-actions";
  actionsCell.append(actions);
  if (service.newVersion && service.package) {
    actions.append(actionButton(t("act_update"), "good-button", () => upgradePackage(service)));
  }
  const running = ["active", "activating", "reloading"].includes(service.active);
  for (const action of service.protected ? [] : running ? ["restart", "stop"] : ["start"]) {
    actions.append(actionButton(t(`act_${action}`), "secondary", () => runServiceAction(action, service.unit)));
  }
  actions.append(actionButton(t("act_logs"), failed ? "danger" : "secondary",
    () => openLogs(service.unit, `/api/logs?unit=${encodeURIComponent(service.unit)}`)));
  row.append(name, version, boot, active, actionsCell);
  return [row, infoRow];
}

async function upgradePackage(service) {
  if (!await askConfirm(t("confirm_pkg_upgrade", service.package, service.newVersion), service.summary, t("act_update"))) return;
  await startJob("/api/package-upgrade", { package: service.package });
}

/* removal: first what apt would take with it, then a confirmation */
async function removePackage(service) {
  const body = document.createElement("div");
  body.innerHTML = `<p class="muted">${escapeHtml(t("rm_loading"))}</p>`;
  const answer = askConfirm(t("rm_title", service.package), body, t("act_remove"), true);
  setConfirmEnabled(false);
  try {
    const preview = await request(`/api/remove-preview?package=${encodeURIComponent(service.package)}`);
    const list = (names, className) => `<ul class="pkg-list ${className}">${names.map((name) => `<li><code>${escapeHtml(name)}</code></li>`).join("")}</ul>`;
    if (preview.blocked.length) {
      body.innerHTML = `<p class="error">${escapeHtml(t("rm_blocked"))}</p>${list(preview.blocked, "bad")}`;
    } else {
      body.innerHTML = `<p>${escapeHtml(t("rm_list", preview.remove.length))}</p>${list(preview.remove, "")}
        <p class="muted">${escapeHtml(t("rm_note"))}</p>`;
      if (body.isConnected) setConfirmEnabled(true);   // not when another question is open by now
    }
  } catch (error) {
    body.innerHTML = `<p class="error">${escapeHtml(error.message)}</p>`;
  }
  if (await answer) await startJob("/api/remove", { package: service.package });
}

async function loadServices() {
  state.servicesError = "";
  try {
    state.services = await request("/api/services");
  } catch (error) {
    if (error.status === 401) return;
    state.servicesError = error.message;
  }
  renderServices();
}

async function runServiceAction(action, unit) {
  const note = { enable: t("svc_enable_note"), disable: t("svc_disable_note") }[action] || "";
  if (action !== "start" && !await askConfirm(t("confirm_service", t(`act_${action}`), unit), note, t(`act_${action}`))) return;
  await startJob("/api/service", { action, unit });
}
