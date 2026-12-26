/* Gabo Ubuntu Server Admin – translations. One file for each language: lang-XX.js; how to add one: docs/translating.md */
"use strict";

const LANGS = {};   // code: the language's own name, in the order of the menus
const I18N = {};    // code: { key: text }, filled by the lang-XX.js files

function pickLang(serverDefault) {
  let lang = null;
  try { lang = localStorage.getItem("gsa.lang"); } catch { /* private mode */ }
  if (I18N[lang]) return lang;
  if (I18N[serverDefault]) return serverDefault;
  const device = (navigator.language || "").slice(0, 2).toLowerCase();
  return I18N[device] ? device : "en";
}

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
  for (const element of root.querySelectorAll("[data-i18n-placeholder]")) element.placeholder = t(element.dataset.i18nPlaceholder);
}

function hasStoredLang() {
  try { return Boolean(I18N[localStorage.getItem("gsa.lang")]); } catch { return false; }
}

function storeLang(lang) {
  try { localStorage.setItem("gsa.lang", lang); } catch { /* private mode */ }
}
