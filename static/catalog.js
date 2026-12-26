"use strict";

/* The recommended programs. How they are installed is decided by the root helper (APPS in admin_helper.py);
   their texts are in the lang-XX.js files, under apps. The ids must match. */
const APP_CATEGORIES = ["media", "files", "network", "watch"];

const APP_CATALOG = [
  {
    id: "jellyfin", icon: "🎬", category: "media", kind: "docker", web: { port: 8096 },
    homepage: "https://jellyfin.org",
  },
  {
    id: "samba", icon: "🗂️", category: "files", kind: "apt", password: true,
    homepage: "https://www.samba.org",
  },
  {
    id: "syncthing", icon: "🔄", category: "files", kind: "docker", web: { port: 8384 },
    homepage: "https://syncthing.net",
  },
  {
    id: "tailscale", icon: "🛡️", category: "network", kind: "apt",
    homepage: "https://tailscale.com",
  },
  {
    id: "adguardhome", icon: "🚫", category: "network", kind: "docker", web: { port: 3000, otherPort: 8053, process: "AdGuardHome" },
    homepage: "https://adguard.com/adguard-home/overview.html",
  },
  {
    id: "uptime-kuma", icon: "📈", category: "watch", kind: "docker", web: { port: 3001 },
    homepage: "https://uptime.kuma.pet",
  },
  {
    id: "vaultwarden", icon: "🔑", category: "watch", kind: "docker", web: { port: 8222 },
    homepage: "https://github.com/dani-garcia/vaultwarden",
  },
  {
    id: "fail2ban", icon: "🚷", category: "watch", kind: "apt",
    homepage: "https://github.com/fail2ban/fail2ban",
  },
];
