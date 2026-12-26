#!/usr/bin/env node
/* Checks the translations: every language has the keys of English with the same arguments, and every
   key the page (data-i18n…) or its scripts (t("…")) use exists. Run: node tests/check_i18n.js */
"use strict";

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

const sandbox = {
  window: { location: { search: "" } },
  localStorage: { getItem: () => null, setItem: () => {} },
  navigator: { language: "en", languages: ["en"] },
  document: { documentElement: {}, querySelectorAll: () => [], querySelector: () => null },
};
vm.createContext(sandbox);
const files = fs.readdirSync(path.join(root, "static")).filter((name) => /^lang-..\.js$/.test(name));
vm.runInContext(`${["i18n.js", ...files, "catalog.js"].map((name) => read(`static/${name}`).replace('"use strict";', "")).join("\n")}
this.I18N = I18N; this.LANGS = LANGS; this.APP_CATALOG = APP_CATALOG;`, sandbox);
const { I18N, LANGS, APP_CATALOG } = sandbox;
const { en } = I18N;

const problems = [];
const placeholders = (text) => [...new Set(String(text).match(/\{\d\}/g) || [])].sort().join();
/* what a text function gives; the numbers of arguments and the arguments that appear must be the same */
const used = (text) => [701, 702, 703, 704].filter((mark) => text(701, 702, 703, 704).includes(mark)).join();

function compare(table, model, where) {
  for (const key of new Set([...Object.keys(table), ...Object.keys(model)])) {
    const name = `${where}${key}`;
    if (!(key in table)) problems.push(`"${name}" is missing`);
    else if (!(key in model)) problems.push(`"${name}" is not in en`);
    else if (typeof table[key] !== typeof model[key]) problems.push(`"${name}" is a ${typeof table[key]}, in en a ${typeof model[key]}`);
    else if (typeof table[key] === "object") compare(table[key], model[key], `${name}.`);
    else if (typeof table[key] === "function" ? used(table[key]) !== used(model[key]) : placeholders(table[key]) !== placeholders(model[key])) {
      problems.push(`"${name}" does not use the same arguments as in en`);
    }
  }
}
for (const file of files) {
  const lang = file.slice(5, 7);
  if (!LANGS[lang] || !I18N[lang]) problems.push(`${file} does not set LANGS.${lang} and I18N.${lang}`);
  else compare(I18N[lang], en, `${lang}: `);
}
for (const { id } of APP_CATALOG) if (!en.apps[id]) problems.push(`the program ${id} of catalog.js has no text`);

for (const match of read("static/index.html").matchAll(/data-i18n(?:-[a-z]+)?="([a-z0-9_]+)"/g)) {
  if (!(match[1] in en)) problems.push(`index.html uses "${match[1]}", which has no translation`);
}
const scripts = [...read("static/index.html").matchAll(/<script src="\/([a-z0-9_-]+\.js)"/g)].map((match) => match[1]);
for (const name of scripts.filter((script) => !/^(?:i18n|lang-..)\.js$/.test(script))) {
  for (const match of read(`static/${name}`).matchAll(/\bt\("([a-z0-9_]+)"/g)) {
    if (!(match[1] in en)) problems.push(`${name} uses "${match[1]}", which has no translation`);
  }
}

if (problems.length) {
  console.error([...new Set(problems)].join("\n"));
  process.exit(1);
}
console.log(`Translations OK: ${Object.keys(en).length} keys in ${files.map((name) => name.slice(5, 7)).join(", ")}.`);
