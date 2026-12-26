# Adding a language

Each language is one file. `XX` is its two-letter code, for example `de`.

1. Copy `static/lang-en.js` to `static/lang-XX.js`. In it, change `LANGS.en = "English"` to `LANGS.XX` with the language's
   own name, and `I18N.en` to `I18N.XX`. Translate the texts; the texts of the recommended programs are at the end, under `apps`.
2. Add the code to `LANGUAGES` in `server.py`, to `PAGE_LANGS` and the question below it in `install.sh`, and
   `<script src="/lang-XX.js" defer></script>` to `static/index.html`, in the same order as in `server.py`.
3. Run `node tests/check_i18n.js` and `python3 -m unittest discover -s tests`. They report missing texts, arguments and files.
4. Look at it: `python3 dev/preview.py`, then `http://127.0.0.1:8000/?lang=XX`, on a narrow window too.

Rules:

- Keep the keys, the placeholders (`{0}`, `{1}`), commands and paths as they are.
- Some texts are functions, because the plural depends on a number. Write the rule of your language there.
- A missing text is shown in English.

The install wizard, the `gabo-server-admin` command and the output of the tasks are not translated here: the first two speak
English and Hungarian, the last one English.
