/* Gabo Ubuntu Server Admin – translations (hu, en) */
"use strict";

const LANGS = { hu: "Magyar", en: "English" };

const I18N = {
  en: {
    eyebrow_app: "SERVER CONTROL",
    sign_out: "Sign out",
    login_title: "Sign in",
    login_hint: "Use your server admin password to continue.",
    password: "Password",
    login_btn: "Continue",
    connected_host: "CONNECTED HOST",
    loading_status: "Loading system status…",
    reboot_btn: "Restart server",
    services_title: "Services",
    services_hint: "Services marked “Enabled” are configured to start at boot.",
    refresh: "Refresh",
    col_service: "Service", col_boot: "Boot", col_status: "Status", col_actions: "Actions",
    loading_services: "Loading services…",
    no_services: "No systemd services were found.",
    enabled: "Enabled", disabled: "Disabled",
    act_start: "Start", act_stop: "Stop", act_restart: "Restart", act_enable: "Enable", act_disable: "Disable",
    confirm_service: "{0} {1}?",
    pkg_eyebrow: "UBUNTU PACKAGES",
    pkg_title: "System updates",
    pkg_hint: "Check Ubuntu repositories for available updates.",
    pkg_check: "Check for updates",
    pkg_install: "Install updates",
    pkg_checking: "Refreshing package indexes and checking for updates…",
    pkg_found: (n, list) => `${n} package${n === 1 ? "" : "s"}: ${list}`,
    pkg_none: "Ubuntu reports no available package updates.",
    pkg_unreadable: "Could not read the package update list.",
    pkg_confirm: (n) => `Install ${n} Ubuntu package update${n === 1 ? "" : "s"} now?`,
    app_title: "Application update",
    app_hint: "Installed version: v{0}",
    app_check: "Check for updates",
    app_update: "Update now",
    app_checking: "Checking GitHub…",
    app_newer: "Version v{0} is available (installed: v{1}).",
    app_uptodate: "Up to date (v{0}).",
    app_checkfail: "Could not reach GitHub. Try again later.",
    app_disabled: "The update check is turned off. On the server: sudo gabo-server-admin update",
    app_noself: "Updating from the UI is not enabled. On the server run:",
    app_changes: "What's new",
    app_confirm: "Update Gabo Ubuntu Server Admin to v{0}? The page reloads by itself when it is done.",
    upd_badge: "New version: {0}",
    upd_running: "Updating to v{0}… The page reloads by itself.",
    upd_restarting: "The new version is starting…",
    upd_failed: "The update failed. Log:",
    upd_nochange: "The update finished, but the version did not change. Log:",
    upd_timeout: "The update is taking long. Check it on the server: sudo gabo-server-admin status",
    job_eyebrow: "ADMIN TASK",
    working: "Working…",
    completed: "Completed.",
    st_running: "Running", st_succeeded: "Succeeded", st_failed: "Failed",
    job_reboot: "Restart server",
    job_upgrade: "Install Ubuntu updates",
    job_check_updates: "Check Ubuntu updates",
    job_service: "{0} {1}",
    job_selfupdate: "Update application",
    task_done_reload: "Task completed. Refreshing system status.",
    task_failed: "Task failed. See the task output below.",
    reboot_confirm: "Restart the entire server now? Active work and connections will be interrupted.",
    reboot_required: "A system restart is recommended to finish updates.",
    system_ok: "System is running.",
    version: "Version {0}",
    footer_note: "Use only on a trusted network or behind HTTPS.",
    language: "Language",
    bad_response: "The server returned an invalid response.",
    request_failed: "Request failed ({0}).",
    err_auth_required: "Authentication required.",
    err_too_many_attempts: "Too many attempts. Try again in 15 minutes.",
    err_wrong_password: "Incorrect password.",
    err_bad_csrf: "Invalid request token. Reload the page.",
    err_job_running: "Another administrative task is already running.",
    err_unsupported_action: "Unsupported service action.",
    err_invalid_unit: "Invalid service unit.",
    err_selfupdate_off: "Updating from the UI is not enabled.",
    err_not_found: "Not found.",
  },
  hu: {
    eyebrow_app: "SZERVERKEZELÉS",
    sign_out: "Kijelentkezés",
    login_title: "Bejelentkezés",
    login_hint: "A folytatáshoz add meg a szerver admin jelszavát.",
    password: "Jelszó",
    login_btn: "Belépés",
    connected_host: "SZERVER",
    loading_status: "Rendszerállapot betöltése…",
    reboot_btn: "Szerver újraindítása",
    services_title: "Szolgáltatások",
    services_hint: "Az „Engedélyezve” jelölésűek a rendszer indulásakor maguktól elindulnak.",
    refresh: "Frissítés",
    col_service: "Szolgáltatás", col_boot: "Induláskor", col_status: "Állapot", col_actions: "Műveletek",
    loading_services: "Szolgáltatások betöltése…",
    no_services: "Nem található systemd szolgáltatás.",
    enabled: "Engedélyezve", disabled: "Letiltva",
    act_start: "Indítás", act_stop: "Leállítás", act_restart: "Újraindítás", act_enable: "Engedélyezés", act_disable: "Letiltás",
    confirm_service: "{0}: {1}?",
    pkg_eyebrow: "UBUNTU CSOMAGOK",
    pkg_title: "Rendszerfrissítések",
    pkg_hint: "Megnézi az Ubuntu tárolókban, van-e frissíthető csomag.",
    pkg_check: "Frissítések keresése",
    pkg_install: "Frissítések telepítése",
    pkg_checking: "Csomaglisták frissítése és a frissítések keresése…",
    pkg_found: (n, list) => `${n} csomag: ${list}`,
    pkg_none: "Az Ubuntu szerint nincs frissíthető csomag.",
    pkg_unreadable: "Nem sikerült beolvasni a frissíthető csomagok listáját.",
    pkg_confirm: (n) => `Telepíted most a(z) ${n} Ubuntu csomagfrissítést?`,
    app_title: "Alkalmazás frissítése",
    app_hint: "Telepített verzió: v{0}",
    app_check: "Frissítés keresése",
    app_update: "Frissítés most",
    app_checking: "GitHub ellenőrzése…",
    app_newer: "Elérhető a v{0} verzió (telepítve: v{1}).",
    app_uptodate: "Naprakész (v{0}).",
    app_checkfail: "A GitHub nem érhető el. Próbáld később.",
    app_disabled: "A frissítés-ellenőrzés ki van kapcsolva. A szerveren: sudo gabo-server-admin update",
    app_noself: "A felületről indított frissítés nincs bekapcsolva. A szerveren futtasd:",
    app_changes: "Újdonságok",
    app_confirm: "Frissíted a Gabo Ubuntu Server Admint a v{0} verzióra? Ha kész, az oldal magától újratölt.",
    upd_badge: "Új verzió: {0}",
    upd_running: "Frissítés a v{0} verzióra… Az oldal magától újratölt.",
    upd_restarting: "Indul az új verzió…",
    upd_failed: "A frissítés nem sikerült. Napló:",
    upd_nochange: "A frissítés lefutott, de a verzió nem változott. Napló:",
    upd_timeout: "A frissítés sokáig tart. Nézd meg a szerveren: sudo gabo-server-admin status",
    job_eyebrow: "ADMIN FELADAT",
    working: "Folyamatban…",
    completed: "Kész.",
    st_running: "Fut", st_succeeded: "Sikerült", st_failed: "Hiba",
    job_reboot: "Szerver újraindítása",
    job_upgrade: "Ubuntu frissítések telepítése",
    job_check_updates: "Ubuntu frissítések keresése",
    job_service: "{1}: {0}",
    job_selfupdate: "Alkalmazás frissítése",
    task_done_reload: "Kész. A rendszerállapot frissül.",
    task_failed: "A feladat nem sikerült. Lásd a kimenetet lent.",
    reboot_confirm: "Újraindítod most az egész szervert? A futó munkák és kapcsolatok megszakadnak.",
    reboot_required: "A frissítések befejezéséhez újraindítás ajánlott.",
    system_ok: "A rendszer fut.",
    version: "Verzió: {0}",
    footer_note: "Csak megbízható hálózaton vagy HTTPS mögött használd.",
    language: "Nyelv",
    bad_response: "A szerver érvénytelen választ adott.",
    request_failed: "A kérés nem sikerült ({0}).",
    err_auth_required: "Bejelentkezés szükséges.",
    err_too_many_attempts: "Túl sok próbálkozás. Próbáld újra 15 perc múlva.",
    err_wrong_password: "Hibás jelszó.",
    err_bad_csrf: "Érvénytelen kérés-azonosító. Töltsd újra az oldalt.",
    err_job_running: "Már fut egy másik admin feladat.",
    err_unsupported_action: "Nem támogatott művelet.",
    err_invalid_unit: "Érvénytelen szolgáltatásnév.",
    err_selfupdate_off: "A felületről indított frissítés nincs bekapcsolva.",
    err_not_found: "Nem található.",
  },
};

function pickLang(serverDefault) {
  let lang = null;
  try { lang = localStorage.getItem("gsa.lang"); } catch { /* private mode */ }
  if (I18N[lang]) return lang;
  if (I18N[serverDefault]) return serverDefault;
  return /^hu\b/i.test(navigator.language || "") ? "hu" : "en";
}

let LANG = pickLang(null);

/* t("key", arg0, arg1…) – {0}, {1} are replaced by the arguments; function values handle plurals */
function t(key, ...args) {
  let text = I18N[LANG] && I18N[LANG][key];
  if (text == null) text = I18N.en[key] != null ? I18N.en[key] : key;
  if (typeof text === "function") return text(...args);
  return args.length ? text.replace(/\{(\d+)\}/g, (match, index) => (args[index] != null ? args[index] : "")) : text;
}

function applyI18n(root = document) {
  document.documentElement.lang = LANG;
  for (const element of root.querySelectorAll("[data-i18n]")) element.textContent = t(element.dataset.i18n);
  for (const element of root.querySelectorAll("[data-i18n-title]")) element.title = t(element.dataset.i18nTitle);
}

function hasStoredLang() {
  try { return Boolean(I18N[localStorage.getItem("gsa.lang")]); } catch { return false; }
}

function storeLang(lang) {
  try { localStorage.setItem("gsa.lang", lang); } catch { /* private mode */ }
}
