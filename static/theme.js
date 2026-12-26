"use strict";
/* Light, dark, or what the device asks for (the default). Loaded in the head, so the page never flashes in the other one. */
const THEMES = ["auto", "light", "dark"];
const DEVICE_DARK = window.matchMedia("(prefers-color-scheme: dark)");

function themeChoice() {
  try {
    const choice = localStorage.getItem("gsa.theme");
    return THEMES.includes(choice) ? choice : "auto";
  } catch { return "auto"; }   // private mode
}

function applyTheme(choice = themeChoice()) {
  document.documentElement.toggleAttribute("data-dark", choice === "dark" || (choice === "auto" && DEVICE_DARK.matches));
}

DEVICE_DARK.addEventListener("change", () => applyTheme());
applyTheme();
