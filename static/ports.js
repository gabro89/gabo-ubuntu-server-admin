"use strict";
/* Ports view: listening ports and the program behind each. */

/* the address a browser on the home network uses for a port */
function portUrl(port) {
  if (!port.web || port.scope === "local") return "";
  let host = window.location.hostname;
  if (port.scope === "specific" && !port.addresses.includes(host)) {
    /* the address the panel itself was opened on: through Tailscale (a 100.x address or a ….ts.net name) its
       Tailscale address, otherwise the first one that other machines can reach */
    const reachable = port.addresses.filter((address) => !address.startsWith("127.") && address !== "::1");
    const tailscale = /^100\.|\.ts\.net$/.test(host);
    host = reachable.find((address) => address.startsWith("100.") === tailscale) || reachable[0];
    if (!host) return "";
  }
  if (host.includes(":") && !host.startsWith("[")) host = `[${host}]`;
  return `${port.web}://${host}:${port.port}/`;
}

/* ↗ :port chips for the web pages a service serves */
function webLinks(unit) {
  if (!Array.isArray(state.ports)) return [];
  return state.ports
    .filter((port) => port.unit === unit && port.process !== "docker-proxy")   // those belong to the containers
    .map((port) => [port, portUrl(port)])
    .filter(([, url]) => url)
    .map(([port, url]) => openLink(url, `↗ :${port.port}`));
}

/* the service behind a port; for Docker's port forwarder, the container that published it */
function programDetail(port) {
  const container = port.process === "docker-proxy" ? containerOfPort(port.port) : null;
  if (container) return `<small>🐳 ${escapeHtml(container.name)}</small>`;
  return port.unit ? `<small>${escapeHtml(port.unit)}</small>` : "";
}

function containerOfPort(number) {
  const list = state.containers && state.containers.containers;
  return (list || []).find((container) => container.ports.some((port) => port.port === number && port.proto === "tcp")) || null;
}

function reachText(port) {
  if (port.scope === "all") return t("ports_all");
  if (port.scope === "local") return t("ports_local");
  return port.addresses.join(", ");
}

function renderPorts() {
  const container = $("#port-list");
  if (state.portsError) {
    container.innerHTML = `<p class="error">${escapeHtml(state.portsError)}</p>`;
    return;
  }
  if (!state.ports) {
    container.innerHTML = `<p class="muted">${escapeHtml(t("loading_ports"))}</p>`;
    return;
  }
  if (!state.ports.length) {
    container.innerHTML = `<p class="muted">${escapeHtml(t("ports_empty"))}</p>`;
    return;
  }
  const wrap = document.createElement("div");
  wrap.className = "table-wrap";
  const table = document.createElement("table");
  table.className = "ports-table";
  table.innerHTML = `<thead><tr><th>${escapeHtml(t("col_port"))}</th><th>${escapeHtml(t("col_reach"))}</th>
    <th>${escapeHtml(t("col_program"))}</th><th></th></tr></thead>`;
  const body = document.createElement("tbody");
  for (const port of state.ports) {
    const row = document.createElement("tr");
    const scopeClass = port.scope === "all" ? "good" : port.scope === "local" ? "neutral" : "";
    row.innerHTML = `<td><code>${port.port}</code></td>
      <td><span class="badge ${scopeClass}" title="${escapeHtml(port.addresses.join(", "))}">${escapeHtml(reachText(port))}</span></td>
      <td><strong>${escapeHtml(port.process || "—")}</strong>${programDetail(port)}</td>`;
    const action = document.createElement("td");
    const url = portUrl(port);
    if (url) action.append(openLink(url, `↗ ${t("ports_open")}`));
    row.append(action);
    body.append(row);
  }
  table.append(body);
  wrap.append(table);
  container.replaceChildren(wrap);
}

async function loadPorts() {
  state.portsError = "";
  try {
    state.ports = await request("/api/ports");
  } catch (error) {
    if (error.status === 401) return;
    state.portsError = error.message;
  }
  renderPorts();
  renderServices();   // the ↗ links in the service rows
  renderApps();       // and the programs' own addresses
}
