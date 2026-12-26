"use strict";
/* Settings: two optional things – two-step sign-in, and the overview of who tried to get in. Both are off by default. */

const SECURITY_KEY = "gsa.security";
function securityShown() {
  try { return localStorage.getItem(SECURITY_KEY) === "on"; } catch { return false; }
}

function codeField(label) {
  return `<label for="twofa-code">${escapeHtml(label)}</label>
    <input id="twofa-code" inputmode="numeric" autocomplete="one-time-code" maxlength="7" placeholder="123456">`;
}

/* asks for the 6 digits; the button works only once they are there */
async function askCode(title, body, okLabel, danger = false) {
  const input = body.querySelector("#twofa-code");
  const digits = () => input.value.replace(/\s/g, "");
  input.addEventListener("input", () => setConfirmEnabled(/^\d{6}$/.test(digits())));
  const answer = askConfirm(title, body, okLabel, danger);
  setConfirmEnabled(false);
  return (await answer) ? digits() : "";
}

function renderTwoFactor() {
  const on = Boolean(state.status && state.status.twoFactor);
  $("#twofa-state").textContent = on ? `✓ ${t("tf_on")}` : t("tf_off");
  $("#twofa-toggle").textContent = t(on ? "au_disable" : "au_enable");
  $("#twofa-toggle").className = `button ${on ? "secondary" : "primary"}`;
}

async function toggleTwoFactor() {
  const on = state.status.twoFactor;
  const body = document.createElement("div");
  try {
    if (on) {
      body.innerHTML = codeField(t("tf_code"));
      const code = await askCode(t("tf_disable_title"), body, t("au_disable"), true);
      if (!code) return;
      await post("/api/two-factor", { action: "disable", code });
    } else {
      const { secret, uri } = await post("/api/two-factor", { action: "start" });
      body.innerHTML = `<p>${escapeHtml(t("tf_step_app"))}</p>
        <pre class="cmd">${escapeHtml(secret.match(/.{1,4}/g).join(" "))}</pre>
        <p><a href="${escapeHtml(uri)}">${escapeHtml(t("tf_open_app"))}</a></p>${codeField(t("tf_step_code"))}
        <p class="muted bk-note">${escapeHtml(t("tf_lost"))} <code>sudo gabo-server-admin 2fa-off</code></p>`;
      const code = await askCode(t("tf_title"), body, t("au_enable"));
      if (!code) return;
      await post("/api/two-factor", { action: "enable", code });
    }
    state.status.twoFactor = !on;
    notify(t(on ? "tf_off" : "tf_enabled"));
  } catch (error) {
    notify(error.message, true);
  }
  renderTwoFactor();
}

function renderSecurity() {
  const target = $("#security-info");
  const shown = securityShown();
  $("#security-toggle").textContent = t(shown ? "au_disable" : "au_enable");
  $("#security-toggle").className = `button ${shown ? "secondary" : "primary"}`;
  target.classList.toggle("hidden", !shown);
  const info = state.security;
  if (!info) {
    target.innerHTML = `<p class="${state.securityError ? "error" : "muted"}">${escapeHtml(state.securityError || t("pw_loading"))}</p>`;
    return;
  }
  const firewall = { active: "sec_fw_on", inactive: "sec_fw_off", missing: "sec_fw_none" }[info.firewall];
  const parts = [auFact(t("sec_firewall"), t(firewall)),
    auFact("Fail2ban:", info.banned === null ? t("sec_f2b_off") : info.banned.length ? t("sec_banned", info.banned.join(", ")) : t("sec_f2b_none")),
    auFact(t("sec_ssh"), info.failures === null ? t("sec_ssh_unknown") : info.failures ? t("sec_ssh_count", info.failures, info.addresses.length) : t("sec_ssh_none"))];
  if (info.addresses.length) {
    const list = document.createElement("ul");
    list.className = "sec-list";
    list.innerHTML = info.addresses.slice(0, 10).map((item) =>
      `<li><code>${escapeHtml(item.address)}</code> ${escapeHtml(t("sec_times", item.count, relativeTime(item.last)))}</li>`).join("");
    parts.push(list);
  }
  target.replaceChildren(...parts);
}

async function loadSecurity() {
  if (!securityShown()) return;
  state.securityError = "";
  try {
    state.security = await request("/api/security");
  } catch (error) {
    if (error.status === 401) return;
    state.security = null;
    state.securityError = error.message;
  }
  renderSecurity();
}

async function toggleSecurity() {
  try { localStorage.setItem(SECURITY_KEY, securityShown() ? "off" : "on"); } catch { /* private mode: it stays off */ }
  renderSecurity();
  await loadSecurity();
}
