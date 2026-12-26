/* Sample data for looking at the page without a server: dev/preview.py serves static/ with this script loaded first,
   and it answers every fetch() itself. Nothing is changed by the buttons (POST requests get an empty answer).

   Address parameters (http://127.0.0.1:8000/?lang=en#services):
     lang=en|hu|de|es|fr|it  language                 sys=open        system services group open
     theme=light|dark  theme (otherwise the browser's)
     au=on|off|failed  automatic security updates     pw=off|temp|on  Wake-on-LAN of the wired card
     ts=login|off|on   Tailscale: sign-in needed, connected (HTTPS off or on)
     dh=good|bad|off   disk health: fine, failing disks, smartmontools not installed
     sec=on            security overview
     ok=1              nothing has failed
     bk=on|off|none|failed  backups: on, not set up, no other disk, the last one failed
     after 1.5 s:  q=<text> search services · chip=<n> click a filter chip · open=<unit> open its details ·
                   rm=1 uninstall dialog · sysshow=1 show system services · install=<name> install a program ·
                   log=1 first log · aulog=1 automatic-update log · shutdown=1 (&wake=1) shutdown dialog ·
                   twofa=1 switch on two-step sign-in · clean=1 what a cleanup would remove ·
                   bkbtn=<n> press a button of the backup card ·
                   scroll=<px>
   A script error shows up as the page title "ERR …" (dev/smoke.py looks for it). */
(() => {
  "use strict";
  window.addEventListener("error", (event) => { document.title = `ERR ${event.message}`; });
  window.addEventListener("unhandledrejection", (event) => { document.title = `ERR ${event.reason}`; });
  const svc = (unit, active, group, extra = {}) => ({
    unit, enabled: true, active, description: extra.description || unit, protected: false, group,
    enablement: extra.enabled === false ? "disabled" : "enabled", package: "", version: "", newVersion: "", summary: "", details: "", homepage: "", category: "other",
    removable: group === "installed" && Boolean(extra.package), ...extra,
  });
  const MOCK_SERVICES = [
    svc("backup-nas.service", "failed", "installed", { description: "Nightly NAS backup" }),
    svc("systemd-networkd-wait-online.service", "failed", "system", { description: "Wait for Network to be Configured", package: "systemd", version: "249.11-0ubuntu3.12", summary: "system and service manager" }),
    svc("gabo-commander.service", "active", "installed", { description: "Gabo Commander (web file manager)", category: "files" }),
    svc("smbd.service", "active", "installed", { description: "Samba SMB Daemon", package: "samba", version: "2:4.15.13+dfsg-0ubuntu1.6", summary: "SMB/CIFS file, print, and login server for Unix", details: "Samba is an implementation of the SMB/CIFS protocol for Unix systems, providing support for cross-platform file and printer sharing with Microsoft Windows, OS X, and other Unix systems.", homepage: "https://www.samba.org", category: "files" }),
    svc("fail2ban.service", "active", "installed", { description: "Fail2Ban Service", package: "fail2ban", version: "0.11.2-6", summary: "ban hosts that cause multiple authentication errors", homepage: "https://www.fail2ban.org", category: "security" }),
    svc("gabo-server-admin.service", "active", "installed", { description: "Gabo Ubuntu Server Admin", protected: true, category: "monitoring" }),
    svc("nginx.service", "active", "installed", { description: "A high performance web server", package: "nginx", version: "1.18.0-6ubuntu14.4", newVersion: "1.18.0-6ubuntu14.5", summary: "small, powerful, scalable web/proxy server", details: "Nginx (\"engine X\") is a high-performance web and reverse proxy server. It has a strong focus on high concurrency, performance and low memory usage.", homepage: "https://nginx.org", category: "web" }),
    svc("docker.service", "active", "installed", { description: "Docker Application Container Engine", package: "docker.io", version: "24.0.7-0ubuntu2~22.04.1", summary: "Linux container runtime", category: "containers" }),
    svc("jellyfin.service", "inactive", "installed", { enabled: false, description: "Jellyfin Media Server", package: "jellyfin-server", version: "10.8.13-1", summary: "Jellyfin is the Free Software Media System.", category: "media" }),
    svc("ssh.service", "active", "system", { description: "OpenBSD Secure Shell server", package: "openssh-server", version: "1:8.9p1-3ubuntu0.10", newVersion: "1:8.9p1-3ubuntu0.11", summary: "secure shell (SSH) server" }),
    svc("cron.service", "active", "system", { description: "Regular background program processing daemon", package: "cron", version: "3.0pl1-137ubuntu3", summary: "process scheduling daemon" }),
  ];
  const MOCK_LOG = [
    "2026-12-04T03:00:01+0100 systemd[1]: Starting Nightly NAS backup...",
    "2026-12-04T03:00:02+0100 backup.sh[4121]: rsync: [sender] change_dir \"/mnt/nas/photos\" failed: No such file or directory (2)",
    "2026-12-04T03:00:02+0100 backup.sh[4121]: rsync error: some files/attrs were not transferred (code 23)",
    "2026-12-04T03:00:02+0100 systemd[1]: backup-nas.service: Main process exited, code=exited, status=23/n/a",
    "2026-12-04T03:00:02+0100 systemd[1]: backup-nas.service: Failed with result 'exit-code'.",
    "2026-12-04T03:00:02+0100 systemd[1]: Failed to start Nightly NAS backup.",
  ].join("\n");
  const GB = 1024 ** 3;
  const MOCK_SYSTEM = {
    cpu: { percent: 12.4, cores: 4, load: [0.42, 0.37, 0.31] },
    memory: { total: 15.5 * GB, used: 6.2 * GB, available: 9.3 * GB },
    swap: { total: 4 * GB, used: 0.3 * GB },
    uptime: 3 * 86400 + 4 * 3600 + 17 * 60,
    temperature: 47.5,
    disks: [
      { mount: "/", device: "/dev/nvme0n1p2", type: "ext4", total: 234 * GB, used: 96 * GB, free: 126 * GB, percent: 43.2 },
      { mount: "/boot/efi", device: "/dev/nvme0n1p1", type: "vfat", total: 0.5 * GB, used: 0.006 * GB, free: 0.494 * GB, percent: 1.2 },
      { mount: "/mnt/media", device: "/dev/sda1", type: "ext4", total: 3600 * GB, used: 3080 * GB, free: 330 * GB, percent: 90.3 },
      { mount: "/mnt/backup", device: "/dev/sdb1", type: "ext4", total: 1800 * GB, used: 1490 * GB, free: 220 * GB, percent: 87.1 },
    ],
  };
  const MOCK_PORTS = [
    { port: 22, process: "sshd", pid: 812, unit: "ssh.service", addresses: ["0.0.0.0", "::"], scope: "all", web: "" },
    { port: 53, process: "systemd-resolve", pid: 601, unit: "systemd-resolved.service", addresses: ["127.0.0.53"], scope: "local", web: "" },
    { port: 80, process: "nginx", pid: 1001, unit: "nginx.service", addresses: ["0.0.0.0", "::"], scope: "all", web: "http" },
    { port: 443, process: "nginx", pid: 1001, unit: "nginx.service", addresses: ["0.0.0.0", "::"], scope: "all", web: "https" },
    { port: 631, process: "cupsd", pid: 700, unit: "cups.service", addresses: ["127.0.0.1", "::1"], scope: "local", web: "http" },
    { port: 8080, process: "python3", pid: 1300, unit: "gabo-commander.service", addresses: ["*"], scope: "all", web: "http" },
    { port: 8090, process: "python3", pid: 1310, unit: "gabo-server-admin.service", addresses: ["0.0.0.0"], scope: "all", web: "http" },
    { port: 9000, process: "", pid: null, unit: "", addresses: ["192.168.1.10"], scope: "specific", web: "" },
  ];
  const MB = 1024 ** 2;
  const ct = (name, image, state, status, extra = {}) => ({ id: name.slice(0, 12), name, image, state, status, exitCode: null, health: "", project: "", ports: [], restart: "unless-stopped", stats: null, ...extra });
  const MOCK_CONTAINERS = { available: true, running: true, containers: [
    ct("jellyfin", "jellyfin/jellyfin:10.9.11", "running", "Up 3 days (healthy)", { project: "media", health: "healthy", stats: { cpu: 2.15, memory: 612 * MB, memPercent: 3.9 },
      ports: [{ port: 8096, target: 8096, proto: "tcp", addresses: ["*"], scope: "all", web: "http" }, { port: 1900, target: 1900, proto: "udp", addresses: ["*"] }] }),
    ct("qbittorrent", "lscr.io/linuxserver/qbittorrent:latest", "running", "Up 3 days", { project: "media", stats: { cpu: 0.4, memory: 180 * MB, memPercent: 1.1 },
      ports: [{ port: 8081, target: 8080, proto: "tcp", addresses: ["*"], scope: "all", web: "http" }, { port: 6881, target: 6881, proto: "tcp", addresses: ["*"], scope: "all", web: "" }] }),
    ct("sonarr", "lscr.io/linuxserver/sonarr:latest", "exited", "Exited (1) 2 hours ago", { project: "media", exitCode: 1 }),
    ct("pihole", "pihole/pihole:2024.07.0", "running", "Up 12 days (unhealthy)", { health: "unhealthy", restart: "always", stats: { cpu: 0.1, memory: 95 * MB, memPercent: 0.6 },
      ports: [{ port: 53, target: 53, proto: "tcp", addresses: ["*"], scope: "all", web: "" }, { port: 8053, target: 80, proto: "tcp", addresses: ["*"], scope: "all", web: "http" }] }),
    ct("old-test", "nginx:alpine", "exited", "Exited (0) 3 weeks ago", { exitCode: 0, restart: "no" }),
  ] };
  MOCK_PORTS.push({ port: 8096, process: "docker-proxy", pid: 2200, unit: "docker.service", addresses: ["0.0.0.0"], scope: "all", web: "http" });
  const NOW = Math.floor(Date.now() / 1000);
  const tm = (unit, extra) => ({ unit, description: unit, active: "active", enabled: true, fileState: "enabled", next: null, last: null,
    activates: unit.replace(".timer", ".service"), schedule: [], result: "success", serviceState: "inactive", exitStatus: "0",
    protected: false, group: "system", summary: "", ...extra });
  const MOCK_TIMERS = [
    tm("backup-nas.timer", { description: "Nightly NAS backup", group: "installed", next: NOW + 15 * 3600, last: NOW - 9 * 3600, schedule: ["*-*-* 03:00:00"], result: "exit-code", serviceState: "failed", exitStatus: "23" }),
    tm("certbot.timer", { description: "Run certbot twice daily", group: "installed", summary: "automatically configure HTTPS using Let's Encrypt", next: NOW + 5 * 3600, last: NOW - 7 * 3600, schedule: ["*-*-* 00,12:00:00"] }),
    tm("gabo-server-admin-autoupdate.timer", { description: "Gabo Ubuntu Server Admin – nightly update", group: "installed", protected: true, enabled: false, fileState: "disabled", schedule: ["*-*-* 04:00:00"], activates: "gabo-server-admin-update.service" }),
    tm("apt-daily.timer", { description: "Daily apt download activities", next: NOW + 2 * 3600, last: NOW - 20 * 3600, schedule: ["*-*-* 6,18:00"] }),
    tm("logrotate.timer", { description: "Daily rotation of log files", next: NOW + 8 * 3600, last: NOW - 16 * 3600, schedule: ["daily"] }),
    tm("fstrim.timer", { description: "Discard unused filesystem blocks once a week", next: NOW + 3 * 86400, last: NOW - 4 * 86400, schedule: ["weekly"] }),
    tm("systemd-tmpfiles-clean.timer", { description: "Daily Cleanup of Temporary Directories", fileState: "static", next: NOW + 10 * 3600, last: NOW - 14 * 3600, schedule: ["OnBootSec=15min", "OnUnitActiveSec=1d"] }),
  ];
  const AU_MODE = new URLSearchParams(location.search).get("au") || "on";
  const MOCK_AU = {
    available: true, enabled: AU_MODE !== "off", problems: AU_MODE === "off" ? ["upgrade-off", "timers-off"] : [], installed: true,
    next: AU_MODE === "off" ? null : NOW + 7 * 3600, automaticReboot: false,
    lastRun: AU_MODE === "failed"
      ? { time: NOW - 5 * 3600, result: "error", packages: ["curl"], errors: ["Installing the upgrades failed!", "E:Could not get lock /var/lib/dpkg/lock-frontend"] }
      : { time: NOW - 5 * 3600, result: "none", packages: [], errors: [] },
    lastUpgrade: { time: NOW - 29 * 3600, result: "upgraded", packages: ["libssl3t64", "openssl"], errors: [] },
  };
  const MOCK_AU_LOG = `2026-12-03 06:21:03,101 INFO Starting unattended upgrades script
  2026-12-03 06:21:09,355 INFO Packages that will be upgraded: libssl3t64 openssl
  2026-12-03 06:21:31,870 INFO All upgrades installed
  2026-12-04 06:12:40,300 INFO Starting unattended upgrades script
  2026-12-04 06:12:50,010 ERROR Installing the upgrades failed!
  2026-12-04 06:12:50,011 WARNING error message: 'E:Could not get lock'`;
  const PW_MODE = new URLSearchParams(location.search).get("pw") || "off";
  const TS_MODE = new URLSearchParams(location.search).get("ts") || "login";
  const MOCK_POWER = {
    ethtool: true,
    rtc: { supported: true, alarm: null, localRtc: false },
    cards: [
      { name: "enp3s0", mac: "a8:a1:59:3c:7e:12", state: "up", speed: 1000, wireless: false, default: true,
        addresses: [{ address: "192.168.1.20", broadcast: "192.168.1.255", prefix: 24 }],
        supported: true, enabled: PW_MODE !== "off", persistent: PW_MODE === "on" },
      { name: "wlp4s0", mac: "3c:6a:a7:11:22:33", state: "down", speed: null, wireless: true, default: false, addresses: [],
        supported: false, enabled: false, persistent: false },
    ],
  };
  if (new URLSearchParams(location.search).get("ok")) {   // a server without problems
    for (const service of MOCK_SERVICES) if (service.active === "failed") service.active = "active";
    for (const timer of MOCK_TIMERS) if (timer.result !== "success") Object.assign(timer, { result: "success", serviceState: "inactive", exitStatus: "0" });
    MOCK_CONTAINERS.containers = MOCK_CONTAINERS.containers.filter((item) => !item.exitCode && item.health !== "unhealthy");
    for (const disk of MOCK_SYSTEM.disks) disk.percent = Math.min(disk.percent, 72);
  }
  const BK_MODE = new URLSearchParams(location.search).get("bk") || "on";
  const BK_ITEMS = [{ id: "jellyfin", size: 310 * MB }, { id: "settings", size: 4096 }, { id: "share", size: 42 * GB }, { id: "uptime-kuma", size: 18 * MB }];
  const MOCK_BACKUP = {
    enabled: !["off", "none"].includes(BK_MODE), mount: "/mnt/backup", keep: 7, share: true, shareExists: true, running: false,
    mounted: !["off", "none"].includes(BK_MODE), next: BK_MODE === "off" ? null : NOW + 9 * 3600,
    destinations: BK_MODE === "none" ? [] : [{ mount: "/mnt/backup", device: "/dev/sdb1", sameDisk: false }, { mount: "/data", device: "/dev/nvme0n1p3", sameDisk: true }],
    last: BK_MODE === "failed" ? { time: NOW - 9 * 3600, ok: false, error: "tar: Cannot write: No space left on device" }
      : { time: NOW - 9 * 3600, ok: true, error: "", stamp: "20261226-023000" },
    backups: ["off", "none"].includes(BK_MODE) ? [] : [{ host: "homeserver", stamp: "20261226-023000", items: BK_ITEMS },
      { host: "old-server", stamp: "20261225-023000", items: BK_ITEMS.slice(0, 2) }],
  };
  const DH_MODE = new URLSearchParams(location.search).get("dh") || "good";
  const dh = (name, model, size, extra) => ({ name, model, size, health: "good", errors: 0, worn: null, temperature: 34, hours: 21000, ...extra });
  const MOCK_HEALTH = DH_MODE === "off" ? { installed: false, disks: [] } : { installed: true, disks: [
    dh("nvme0n1", "Samsung SSD 970 EVO 250GB", 250e9, { worn: 11, temperature: 41 }),
    dh("sda", "WDC WD40EFRX-68N32N0", 4e12, DH_MODE === "bad" ? { health: "warning", errors: 16, hours: 52000 } : {}),
    dh("sdb", "ST2000DM008-2FR102", 2e12, DH_MODE === "bad" ? { health: "failing", errors: 1240 } : { health: "asleep", temperature: null, hours: null }),
  ] };
  window.fetch = async (path, options = {}) => {
    const data = path === "/api/two-factor" ? { secret: "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP", uri: "otpauth://totp/homeserver" }
      : (options.method || "GET") !== "GET" ? {}
      : path.startsWith("/api/status") ? { authenticated: true, version: "dev", lang: "hu", host: "homeserver", rebootRequired: false, updateCheck: true, selfupdate: true }
      : path.startsWith("/api/services") ? MOCK_SERVICES
      : path.startsWith("/api/timers") ? MOCK_TIMERS
      : path.startsWith("/api/disk-health") ? MOCK_HEALTH
      : path.startsWith("/api/security") ? { failures: 214, firewall: "active", banned: ["203.0.113.7"],
          addresses: [{ address: "203.0.113.7", count: 180, last: NOW - 3600 }, { address: "198.51.100.23", count: 34, last: NOW - 2 * 86400 }] }
      : path.startsWith("/api/backup") ? MOCK_BACKUP
      : path.startsWith("/api/power") ? MOCK_POWER
      : path.startsWith("/api/auto-updates-log") ? { log: MOCK_AU_LOG }
      : path.startsWith("/api/auto-updates") ? MOCK_AU
      : path.startsWith("/api/apps") ? {
          jellyfin: { installed: true, running: true, managed: true, folder: "/srv/gabo-apps/jellyfin", binds: ["*"], rebind: true },
          syncthing: { installed: false, running: false, folder: "/srv/gabo-apps/syncthing" },
          "uptime-kuma": { installed: true, running: Boolean(new URLSearchParams(location.search).get("ok")), managed: true, folder: "/srv/gabo-apps/uptime-kuma", binds: ["192.168.1.20", "100.101.102.103"], rebind: false },
          vaultwarden: { installed: true, running: false, external: { kind: "service", name: "vaultwarden.service" } },
          adguardhome: { installed: false, running: false },
          samba: { installed: true, running: true, service: "smbd.service", share: "\\\\homeserver\\share", user: "alex" },
          fail2ban: { installed: true, running: false, service: "fail2ban.service" },
          tailscale: TS_MODE === "login" ? { installed: true, running: true, state: "NeedsLogin", authUrl: "", ips: [], dnsName: "" }
            : { installed: true, running: true, state: "Running", authUrl: "", ips: ["100.101.102.103"],
                dnsName: "homeserver.tail1234.ts.net", certDomains: true, https: TS_MODE === "on" ? "on" : "off",
                httpsUrl: TS_MODE === "on" ? "https://homeserver.tail1234.ts.net" : "" },
          docker: { installed: true, running: true } }
      : path.startsWith("/api/image-updates") ? { newer: new URLSearchParams(location.search).get("ok") ? [] : ["jellyfin"], unknown: [] }
      : path.startsWith("/api/cleanup") ? { images: [{ name: "jellyfin/jellyfin", size: 1.2e9 }, { name: "louislam/uptime-kuma", size: 4.4e8 }],
          packages: ["linux-image-6.8.0-45-generic", "linux-modules-6.8.0-45-generic", "libflashrom1"], packagesSize: 1.9e8, blocked: [] }
      : path.startsWith("/api/remove-preview") ? { package: "samba", remove: ["samba", "samba-vfs-modules", "samba-dsdb-modules"], blocked: [] }
      : path.startsWith("/api/logs") ? { unit: "backup-nas.service", log: MOCK_LOG }
      : path.startsWith("/api/system") ? MOCK_SYSTEM
      : path.startsWith("/api/ports") ? MOCK_PORTS
      : path.startsWith("/api/containers") ? MOCK_CONTAINERS
      : path.startsWith("/api/job") ? { job: null }
      : path.startsWith("/api/update") ? { enabled: true, current: "dev", latest: "dev", newer: false, selfupdate: true }
      : {};
    return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(data)) };
  };
  const QS = new URLSearchParams(location.search);
  try {
    localStorage.setItem("gsa.lang", QS.get("lang") || "hu");
    localStorage.setItem("gsa.theme", QS.get("theme") || "auto");
    applyTheme();
    localStorage.setItem("gsa.security", QS.get("sec") || "off");
    localStorage.setItem("gsa.services.system", QS.get("sys") || "closed");
  } catch { /* file: URL */ }
  window.addEventListener("load", () => setTimeout(() => {
    if (QS.get("q")) { const input = document.querySelector("#svc-search"); input.value = QS.get("q"); input.dispatchEvent(new Event("input")); }
    if (QS.get("chip")) [...document.querySelectorAll(".chip")][Number(QS.get("chip"))].click();
    if (QS.get("open")) [...document.querySelectorAll("button.svc-name")].find((b) => b.textContent.includes(QS.get("open"))).click();
    if (QS.get("rm")) [...document.querySelectorAll(".svc-details-actions .button")].find((b) => /Eltávolítás|Uninstall/.test(b.textContent)).click();
    if (QS.get("sysshow")) [...document.querySelectorAll(".system-switch .button")][0].click();
    if (QS.get("install")) [...document.querySelectorAll(".app-card")].find((c) => c.querySelector("h4").textContent.includes(QS.get("install"))).querySelector(".app-actions .button").click();
    if (QS.get("aulog")) [...document.querySelectorAll("#auto-updates .button")].find((b) => /Napló|Log/.test(b.textContent)).click();
    if (QS.get("twofa")) document.querySelector("#twofa-toggle").click();
    if (QS.get("clean")) document.querySelector("#cleanup").click();
    if (QS.get("bkbtn")) [...document.querySelectorAll("#backup-info .button")][Number(QS.get("bkbtn"))].click();
    if (QS.get("scroll")) window.scrollTo(0, Number(QS.get("scroll")));
    if (QS.get("shutdown")) { document.querySelector("#shutdown").click(); if (QS.get("wake")) document.querySelector("#wake-on").click(); }
    if (QS.get("log")) [...document.querySelectorAll(".service-actions .button")].find((b) => /Napló|Log/.test(b.textContent)).click();
  }, 1500));
})();
