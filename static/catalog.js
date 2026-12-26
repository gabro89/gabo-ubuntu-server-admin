"use strict";

/* The recommended programs. How they are installed is decided by the root helper (APPS in admin_helper.py);
   this is what the page shows about them. The ids must match. */
const APP_CATEGORIES = ["media", "files", "network", "watch"];

const APP_CATALOG = [
  {
    id: "jellyfin", icon: "🎬", category: "media", kind: "docker", web: { port: 8096 },
    homepage: "https://jellyfin.org",
    en: {
      name: "Jellyfin",
      summary: "Your own Netflix: films, series and music from the server, on the TV, phone and browser.",
      details: "Put your files in /srv/media on the server; Jellyfin sorts them, downloads covers and descriptions, and streams them to its apps (Android TV, iOS, Android, smart TVs) and the browser. Free, no account needed.",
      note: "On first opening, a short setup asks for an admin user and the media folder: choose /media.",
    },
    hu: {
      name: "Jellyfin",
      summary: "Saját Netflix: filmek, sorozatok és zenék a szerverről, a tévén, a telefonon és a böngészőben.",
      details: "A fájljaidat a szerveren a /srv/media mappába tedd; a Jellyfin rendezi őket, letölti a borítókat és leírásokat, és lejátssza az alkalmazásaiban (Android TV, iOS, Android, okostévék) és a böngészőben. Ingyenes, nem kell hozzá fiók.",
      note: "Első megnyitáskor egy rövid beállító kér egy admin felhasználót és a médiamappát: a /media mappát válaszd.",
    },
  },
  {
    id: "samba", icon: "🗂️", category: "files", kind: "apt", password: true,
    homepage: "https://www.samba.org",
    en: {
      name: "Samba share",
      summary: "A shared folder on the server that Windows, macOS and phones open like a network drive.",
      details: "Creates the /srv/share folder and shares it as \\\\server\\share. You sign in with the server's user name and the password you give here.",
      note: "",
    },
    hu: {
      name: "Samba megosztás",
      summary: "Megosztott mappa a szerveren, amit a Windows, a macOS és a telefon hálózati meghajtóként nyit meg.",
      details: "Létrehozza a /srv/share mappát, és \\\\szerver\\share néven megosztja. A szerver felhasználónevével és az itt megadott jelszóval lehet belépni.",
      note: "",
    },
  },
  {
    id: "syncthing", icon: "🔄", category: "files", kind: "docker", web: { port: 8384 },
    homepage: "https://syncthing.net",
    en: {
      name: "Syncthing",
      summary: "Keeps folders in sync between the server, your laptop and your phone, e.g. for photo backup.",
      details: "Every device keeps its own copy and changes travel directly between them, without a cloud service. Install Syncthing on the other devices too, then pair them in its web page.",
      note: "Set a user name and password in its web page (Actions → Settings → GUI) after the first opening.",
    },
    hu: {
      name: "Syncthing",
      summary: "Szinkronban tartja a mappákat a szerver, a laptop és a telefon között, pl. a fotók mentéséhez.",
      details: "Minden eszközön megvan a saját másolat, a változások közvetlenül mennek közöttük, felhő nélkül. A többi eszközre is telepítsd a Syncthinget, aztán a webes felületén párosítsd őket.",
      note: "Első megnyitás után állíts be felhasználót és jelszót a felületén (Actions → Settings → GUI).",
    },
  },
  {
    id: "tailscale", icon: "🛡️", category: "network", kind: "apt",
    homepage: "https://tailscale.com",
    en: {
      name: "Tailscale",
      summary: "Safe access to the server from anywhere, as if you were at home, without opening ports on the router.",
      details: "A private network between your devices (free for personal use). After installing, sign in with a Google, Microsoft or Apple account; install the Tailscale app on your phone or laptop with the same account, and the server's pages open from anywhere.",
      note: "Installed from Tailscale's own package repository.",
    },
    hu: {
      name: "Tailscale",
      summary: "Biztonságos elérés bárhonnan, mintha otthon lennél, porttovábbítás nélkül a routeren.",
      details: "Saját privát hálózat az eszközeid között (otthoni használatra ingyenes). Telepítés után jelentkezz be Google-, Microsoft- vagy Apple-fiókkal; a telefonodra vagy laptopodra is tedd fel a Tailscale appot ugyanazzal a fiókkal, és a szerver oldalai bárhonnan megnyílnak.",
      note: "A Tailscale saját csomagtárolójából települ.",
    },
  },
  {
    id: "adguardhome", icon: "🚫", category: "network", kind: "docker", web: { port: 3000, otherPort: 8053, process: "AdGuardHome" },
    homepage: "https://adguard.com/adguard-home/overview.html",
    en: {
      name: "AdGuard Home",
      summary: "Blocks ads and trackers for every device at home, also on the TV and in apps.",
      details: "A DNS server that filters out ad and tracker addresses. Set the server's IP address as the DNS server in your router (or on single devices) to use it.",
      note: "The first opening runs its setup, open to everyone on the home network until you finish it, so do it right away. For the admin web interface choose port 3000 there, and leave the DNS server on 53.",
    },
    hu: {
      name: "AdGuard Home",
      summary: "Kiszűri a reklámokat és a követőket az otthoni hálózat minden eszközén, a tévén és az appokban is.",
      details: "Egy DNS-szerver, ami kiszűri a reklám- és követőcímeket. A routerben (vagy az egyes eszközökön) állítsd be a szerver IP-címét DNS-szervernek, hogy használja.",
      note: "Első megnyitáskor a beállítója fut, ami a befejezéséig az otthoni hálózaton bárkinek nyitva áll, ezért csináld meg rögtön. A webes admin felületnek ott a 3000-es portot add meg, a DNS-szerver maradjon az 53-ason.",
    },
  },
  {
    id: "uptime-kuma", icon: "📈", category: "watch", kind: "docker", web: { port: 3001 },
    homepage: "https://uptime.kuma.pet",
    en: {
      name: "Uptime Kuma",
      summary: "Watches your services and web pages, and sends a message when something stops.",
      details: "Checks web pages, ports and servers every minute, keeps a history and notifies you by e-mail, Telegram, Discord and many others.",
      note: "",
    },
    hu: {
      name: "Uptime Kuma",
      summary: "Figyeli a szolgáltatásaidat és weboldalaidat, és üzen, ha valami leáll.",
      details: "Percenként ellenőrzi a weboldalakat, portokat és szervereket, előzményt vezet, és értesít e-mailben, Telegramon, Discordon és sok más módon.",
      note: "",
    },
  },
  {
    id: "vaultwarden", icon: "🔑", category: "watch", kind: "docker", web: { port: 8222 },
    homepage: "https://github.com/dani-garcia/vaultwarden",
    en: {
      name: "Vaultwarden",
      summary: "Your own password manager, used with the free Bitwarden apps and browser extensions.",
      details: "Keeps your passwords on your server instead of a cloud service. The Bitwarden apps on the phone and in the browser connect to it.",
      note: "The Bitwarden apps need HTTPS: the easiest way is Tailscale, on the server: sudo tailscale serve --bg --https=8443 http://127.0.0.1:8222 (port 443 is for this panel). Over plain http only the server page itself opens.",
    },
    hu: {
      name: "Vaultwarden",
      summary: "Saját jelszókezelő, az ingyenes Bitwarden appokkal és böngészőbővítményekkel.",
      details: "A jelszavaidat a saját szervereden tárolja felhő helyett. A telefonon és a böngészőben a Bitwarden appok csatlakoznak hozzá.",
      note: "A Bitwarden appokhoz HTTPS kell: a legegyszerűbb a Tailscale-lel, a szerveren: sudo tailscale serve --bg --https=8443 http://127.0.0.1:8222 (a 443-as port ennek a panelnek jut). Sima http-n csak maga a szerveroldal nyílik meg.",
    },
  },
  {
    id: "fail2ban", icon: "🚷", category: "watch", kind: "apt",
    homepage: "https://github.com/fail2ban/fail2ban",
    en: {
      name: "Fail2ban",
      summary: "Bans addresses that keep guessing passwords, for example on SSH.",
      details: "Watches the logs and blocks an address for a while after repeated failed sign-ins. Works right after installing, with the SSH protection switched on.",
      note: "",
    },
    hu: {
      name: "Fail2ban",
      summary: "Kitiltja a jelszót próbálgató címeket, például SSH-n.",
      details: "Figyeli a naplókat, és többszöri sikertelen belépés után egy időre letiltja a címet. Telepítés után azonnal működik, az SSH-védelem be van kapcsolva.",
      note: "",
    },
  },
];
