#!/usr/bin/env node
/* Checks the translations: both languages have the same keys (and a function where the other has one), and every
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
vm.runInContext(`${read("static/i18n.js")}\nthis.I18N = I18N;`, sandbox);
const { en, hu } = sandbox.I18N;

const problems = [];
const langs = { en, hu };
for (const [name, table] of Object.entries(langs)) {
  const other = name === "en" ? hu : en;
  for (const key of Object.keys(table)) {
    if (!(key in other)) problems.push(`"${key}" is in ${name} but not in ${name === "en" ? "hu" : "en"}`);
    else if (typeof table[key] !== typeof other[key]) problems.push(`"${key}" is a ${typeof en[key]} in en but a ${typeof hu[key]} in hu`);
  }
}

for (const match of read("static/index.html").matchAll(/data-i18n(?:-[a-z]+)?="([a-z0-9_]+)"/g)) {
  if (!(match[1] in en)) problems.push(`index.html uses "${match[1]}", which has no translation`);
}
const scripts = [...read("static/index.html").matchAll(/<script src="\/([a-z0-9_-]+\.js)"/g)].map((match) => match[1]);
for (const name of scripts.filter((script) => script !== "i18n.js")) {
  for (const match of read(`static/${name}`).matchAll(/\bt\("([a-z0-9_]+)"/g)) {
    if (!(match[1] in en)) problems.push(`${name} uses "${match[1]}", which has no translation`);
  }
}

if (problems.length) {
  console.error([...new Set(problems)].join("\n"));
  process.exit(1);
}
console.log(`Translations OK: ${Object.keys(en).length} keys in en and hu.`);
