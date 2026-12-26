"use strict";
/* Recommended programs view. */

const appText = (app) => app[LANG] || app.en;
const appById = (id) => APP_CATALOG.find((app) => app.id === id);

/* the address of a program's web page, once it runs. AdGuard Home's port depends on its setup, so there the one that
   answers counts: on the host network (installed before 0.18) by the process, otherwise by its published ports. */
function appUrl(app, status) {
  if (!app.web || !status || !status.running) return "";
  if (status.external) return externalUrl(status.external);
  if (app.web.process && Array.isArray(state.ports)) {
    const port = state.ports.find((entry) => entry.web && (entry.process === app.web.process
      || (entry.process === "docker-proxy" && [app.web.port, app.web.otherPort].includes(entry.port))));
    if (port) return portUrl(port);
  }
  return `http://${window.location.hostname}:${app.web.port}/`;
}

/* installed another way: its own port is known only from the list of ports or containers */
function externalUrl({ kind, name }) {
  if (kind === "service") {
    const port = (Array.isArray(state.ports) ? state.ports : []).find((entry) => entry.unit === name && entry.web);
    return port ? portUrl(port) : "";
  }
  const container = ((state.containers && state.containers.containers) || []).find((item) => item.name === name);
  const port = container && container.ports.find((entry) => entry.web);
  return port ? portUrl(port) : "";
}

function renderApps() {
  renderProgramLinks();
  const target = $("#app-list");
  if (state.appsError) {
    target.innerHTML = `<p class="error">${escapeHtml(state.appsError)}</p>`;
    return;
  }
  if (!state.apps) {
    target.innerHTML = `<p class="muted">${escapeHtml(t("apps_loading"))}</p>`;
    return;
  }
  const apps = APP_CATEGORIES.flatMap((category) => APP_CATALOG.filter((app) => app.category === category));
  const installed = (app) => Boolean((state.apps[app.id] || {}).installed);
  const parts = [["apps_installed", apps.filter(installed)], ["apps_available", apps.filter((app) => !installed(app))]]
    .filter(([, list]) => list.length).flatMap(([title, list]) => {
      const heading = document.createElement("h3");
      heading.className = "subheading";
      heading.textContent = t(title);
      const grid = document.createElement("div");
      grid.className = "app-grid";
      grid.append(...list.map(appCard));
      return [heading, grid];
    });
  const docker = state.apps.docker || {};
  target.replaceChildren(...(docker.installed && !docker.running ? [dockerStopped()] : []), ...parts);
}

function appFacts(app, status) {
  const facts = [];
  if (!status.installed) return facts;
  if (app.id === "samba" && status.share) facts.push([t("app_share"), status.share], [t("app_user"), status.user || "—"]);
  if (app.id === "tailscale") {
    facts.push([t("app_ts_state"), t(`ts_${status.state}`) === `ts_${status.state}` ? status.state : t(`ts_${status.state}`)]);
    if (status.ips && status.ips.length) facts.push([t("app_address"), status.ips[0]]);
    if (status.dnsName) facts.push(["DNS", status.dnsName]);
    if (status.state === "Running" && status.https) {
      facts.push([t("ts_https"), status.https === "on" ? status.httpsUrl : t(status.https === "other" ? "ts_https_other" : "ts_https_off")]);
    }
  }
  if (status.external) facts.push([t(status.external.kind === "service" ? "app_ext_service" : "app_ext_container"), status.external.name]);
  if (app.kind === "docker" && status.folder) facts.push([t("app_folder"), status.folder]);
  if (status.binds) facts.push([t("app_reach"), status.binds.includes("*") ? t("app_reach_all") : status.binds.join(", ") || "127.0.0.1"]);
  return facts;
}

function appCard(app) {
  const text = appText(app);
  const status = (state.apps && state.apps[app.id]) || { installed: false, running: false };
  const card = document.createElement("article");
  card.className = "app-card";
  const stateBadge = status.installed
    ? `<span class="badge ${status.running ? "good" : "warn"}">${escapeHtml(t(status.running ? "app_running" : "app_stopped"))}</span>`
    : status.unknown ? `<span class="badge neutral">${escapeHtml(t("app_unknown"))}</span>` : "";
  const facts = appFacts(app, status);
  card.innerHTML = `<div class="app-head"><span class="app-icon" aria-hidden="true">${app.icon}</span>
      <div><h4>${escapeHtml(text.name)}</h4>
        <small>${escapeHtml(t(`cat_${app.category}`))}${status.external ? "" : ` · ${escapeHtml(t(app.kind === "docker" ? "app_kind_docker" : "app_kind_apt"))}`}</small></div>${stateBadge}</div>
    <p class="app-summary">${escapeHtml(text.summary)}</p>
    <p class="app-details">${escapeHtml(text.details)}</p>
    ${status.external ? `<p class="app-note">ℹ ${escapeHtml(t("app_external"))}</p>` : ""}
    ${text.note && !status.external ? `<p class="app-note">ℹ ${escapeHtml(text.note)}</p>` : ""}
    ${status.rebind ? `<p class="app-note warn">⚠ ${escapeHtml(t(status.binds && status.binds.includes("*") ? "app_rebind_all" : "app_rebind_moved"))}</p>` : ""}
    ${facts.length ? `<dl class="facts">${facts.map(([label, value]) => `<dt>${escapeHtml(label)}</dt><dd><code>${escapeHtml(value)}</code></dd>`).join("")}</dl>` : ""}`;
  const actions = document.createElement("div");
  actions.className = "app-actions";
  if (status.unknown) {
    // Docker is stopped: whether the program is installed shows once it runs
  } else if (!status.installed) {
    actions.append(actionButton(t("app_install"), "primary", () => installApp(app)));
  } else {
    const url = appUrl(app, status);
    if (url) {
      const open = openLink(url, `↗ ${t("app_open")}`);
      open.className = "button tiny primary";
      actions.append(open);
    }
    if (app.id === "tailscale" && status.state !== "Running") actions.append(actionButton(t("app_login"), "primary", tailscaleLogin));
    if (app.id === "tailscale" && status.state === "Running") {
      if (status.https === "on" && status.httpsUrl) {
        const open = openLink(status.httpsUrl, `↗ ${t("ts_https_open")}`);
        open.className = "button tiny primary";
        actions.append(open, actionButton(t("ts_https_disable"), "secondary", () => tailscaleHttps(false)));
      } else if (status.https === "off") {
        actions.append(actionButton(t("ts_https_enable"), "primary", () => tailscaleHttps(true)));
      }
    }
    if (!status.running) {
      actions.append(actionButton(t("act_start"), "primary",
        () => (status.external && status.external.kind === "service" ? runServiceAction("start", status.external.name)
          : app.kind === "docker" ? runContainerAction("start", status.external ? status.external.name : app.id)
            : runServiceAction("start", status.service))));
    }
    // a package shows the button when there is a newer one; for an image that turns out only when it is asked for
    const service = app.kind === "apt" && (state.services || []).find((item) => item.package === app.id && item.newVersion);
    if (service) actions.append(actionButton(t("act_update_to", service.newVersion), "good-button", () => upgradePackage(service)));
    if (status.managed) actions.append(actionButton(t("act_update"), "secondary", () => updateContainer({ name: app.id })));
    if (status.rebind) actions.append(actionButton(t("app_rebind"), "primary", () => rebindApp(app)));
    if (!status.external) actions.append(actionButton(t("app_remove"), "danger-outline", () => removeApp(app)));
  }
  const site = document.createElement("a");
  site.href = app.homepage;
  site.target = "_blank";
  site.rel = "noopener noreferrer";
  site.className = "app-site";
  site.textContent = t("app_website");
  actions.append(site);
  card.append(actions);
  return card;
}

function passwordFields() {
  const wrap = document.createElement("div");
  wrap.innerHTML = `<label for="share-pw">${escapeHtml(t("share_password"))}</label>
    <input id="share-pw" type="password" autocomplete="new-password" minlength="8" maxlength="128">
    <label for="share-pw2">${escapeHtml(t("share_password_again"))}</label>
    <input id="share-pw2" type="password" autocomplete="new-password" minlength="8" maxlength="128">
    <p class="muted small-note" id="share-pw-note">${escapeHtml(t("share_password_hint"))}</p>`;
  const check = () => {
    const first = wrap.querySelector("#share-pw").value;
    const second = wrap.querySelector("#share-pw2").value;
    const note = wrap.querySelector("#share-pw-note");
    const mismatch = second && first !== second;
    note.textContent = mismatch ? t("share_mismatch") : t("share_password_hint");
    note.classList.toggle("error", mismatch);
    setConfirmEnabled(first.length >= 8 && first === second);
  };
  wrap.addEventListener("input", check);
  return wrap;
}

async function installApp(app) {
  const text = appText(app);
  const body = document.createElement("div");
  const lines = [];
  if (app.kind === "docker") {
    if (!state.apps.docker || !state.apps.docker.installed) lines.push(t("app_install_docker_first"));
    lines.push(t("app_install_docker", `/srv/gabo-apps/${app.id}`));
  } else {
    lines.push(t(app.id === "tailscale" ? "app_install_tailscale" : "app_install_apt"));
  }
  lines.push(t("app_install_time"));
  body.innerHTML = lines.map((line) => `<p>${escapeHtml(line)}</p>`).join("");
  let fields = null;
  if (app.password) {
    fields = passwordFields();
    body.append(fields);
  }
  const answer = askConfirm(t("app_install_title", text.name), body, t("app_install"));
  if (fields) {
    setConfirmEnabled(false);
    fields.querySelector("#share-pw").focus();
  }
  if (!(await answer)) return;
  const payload = { action: "install", id: app.id };
  if (fields) payload.password = fields.querySelector("#share-pw").value;
  await startJob("/api/app", payload);
}

async function removeApp(app) {
  const text = appText(app);
  const body = document.createElement("div");
  const lines = [t(app.kind === "docker" ? "app_remove_docker" : "app_remove_apt", `/srv/gabo-apps/${app.id}`)];
  if (app.id === "adguardhome") lines.push(t("app_remove_dns"));
  body.innerHTML = lines.map((line) => `<p>${escapeHtml(line)}</p>`).join("");
  if (!(await askConfirm(t("app_remove_title", text.name), body, t("app_remove"), true))) return;
  await startJob("/api/app", { action: "remove", id: app.id });
}

async function rebindApp(app) {
  const body = document.createElement("p");
  body.textContent = t("app_rebind_body");
  if (!(await askConfirm(t("app_rebind_title", appText(app).name), body, t("app_rebind")))) return;
  await startJob("/api/app", { action: "rebind", id: app.id });
}

async function tailscaleLogin() {
  let answer;
  try {
    answer = await post("/api/tailscale-login");
  } catch (error) {
    notify(error.message, true);
    return;
  }
  if (answer.state === "Running") {
    notify(t("ts_connected"));
    await loadApps();
    return;
  }
  const body = document.createElement("div");
  if (answer.authUrl) {
    body.innerHTML = `<p>${escapeHtml(t("ts_login_body"))}</p>`;
    const link = openLink(answer.authUrl, `↗ ${t("ts_login_open")}`);
    link.className = "button primary";
    body.append(link);
  } else {
    body.innerHTML = `<p class="error">${escapeHtml(t("ts_no_link"))}</p>`;
  }
  await askConfirm(t("ts_login_title"), body, t("close"));
  await loadApps();
}

/* HTTPS for this panel at https://<name>.<tailnet>.ts.net (tailscale serve) */
async function tailscaleHttps(enable) {
  if (!enable) {
    const body = document.createElement("p");
    body.textContent = t("ts_https_off_body");
    if (!(await askConfirm(t("ts_https_disable"), body, t("ts_https_disable"), true))) return;
  }
  let answer;
  try {
    answer = await post("/api/tailscale-https", { action: enable ? "enable" : "disable" });
  } catch (error) {
    notify(error.message, true);
    return;
  }
  if (answer.ok) {
    notify(enable ? t("ts_https_done", answer.url || "") : t("ts_https_stopped"));
    await loadApps();
    return;
  }
  const body = document.createElement("div");
  const link = answer.adminUrl || answer.consentUrl;
  const text = {
    "not-connected": t("ts_https_not_connected"),
    "https-off": t("ts_https_need_certs"),
    consent: t("ts_https_consent"),
    busy: t("ts_https_busy", answer.detail || "?"),
  }[answer.problem] || t("ts_https_failed", answer.detail || "");
  body.innerHTML = `<p>${escapeHtml(text)}</p>`;
  if (link) {
    const open = openLink(link, `↗ ${t(answer.adminUrl ? "ts_https_admin_open" : "ts_https_consent_open")}`);
    open.className = "button primary";
    body.append(open);
  }
  await askConfirm(t("ts_https_title"), body, t("close"));
  await loadApps();
}

async function loadApps() {
  state.appsError = "";
  try {
    state.apps = await request("/api/apps");
  } catch (error) {
    if (error.status !== 401) state.appsError = error.message;
  }
  renderApps();
}
