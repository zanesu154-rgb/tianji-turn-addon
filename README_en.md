# Localizator for MCBE

English · [简体中文](README.md)

Extracts the player-visible text from Minecraft Bedrock **add-ons** and **worlds**, replaces it with translation keys, and generates `.lang` files. Once the lang files are translated, the same add-on or map shows text in each player's game language.

**Use it online:** <https://zanesu154-rgb.github.io/tianji-turn-addon/> · [Changelog](CHANGELOG_en.md)

- A pure web tool: everything runs in your browser and **files are never uploaded** to any server
- Works on phones and computers; the interface is available in 简体中文, 繁體中文, English, 日本語, 한국어 and Русский

---

## Quick start

### Translate an add-on

1. Open the page and choose the **Add-on** tab.
2. Upload a `.mcaddon`, `.mcpack` or `.zip` (or drag it onto the page).
3. Wait for the progress bar to finish and check the summary.
4. Click **Download converted file** to get `<name>_i18n.mcaddon`.
5. Click **Download translation sheets**; it contains `source_<lang>.lang` (all original text) and `strings.csv`.
6. Translate the text into the target language, put it in the matching file under the resource pack's `texts/` folder (e.g. `fr_FR.lang`), and import the add-on into the game again.

> ⚠ Always convert the **original** add-on. Converting an already converted add-on does not fix earlier extraction results.

### Translate a world or structure

1. Choose the **World** tab.
2. Upload a `.mcworld`, `.mctemplate` (on mobile you can export a world as a template) or `.mcstructure`.
3. Signs, command blocks, NPCs, written books and more are converted to translation keys automatically. Text where the game does not support keys (container names, item names, etc.) is listed in the editor below, where you can change it to the target language directly.
4. Click **Download converted file**. The world gets its own translation pack, `resource_packs/<world name>_texts/`, which loads automatically; translate its lang files.

> ⚠ Back up your world before processing it.

---

## Options

| Option | Description |
|---|---|
| Source language | The original language of the add-on. Auto-detected by default |
| Lang files to generate | Comma-separated list such as `en_US, zh_CN, ja_JP`. `en_US` (the game's fallback language) and any languages already in the pack are always generated |
| say / tell / me commands | The game does not translate `say`. By default it is converted to `tellraw` (looks the same, with the `[sender]` prefix; `/me` keeps its `* sender` format); it can also become a screen title, a message above the hotbar, or be left as is |
| Built-in script translation fields | When scripts contain their own translation tables, leave empty to auto-detect. If detection is wrong, specify fields manually (`s=en_US, v=vi_VN`) or per file (`dialogue_es.js:v=es_ES`); `off` disables it |
| Process scripts / Inject runtime translation | Whether to process `scripts/*.js`. Runtime translation handles text stored in variables and data tables; keep it on |
| Fill missing keys from other languages | Keeps existing target values for ordinary resource pack entries. For a missing key, the tool checks the selected or detected source language, then `en_US`, then the first language file in the same pack that contains the key, in read order. The copied text still needs translation. |
| Generate placeholder names | Generates English names from IDs for unnamed items / blocks / entities (skipped for items hidden from the creative inventory) |
| List command block names | Map authors often name command blocks as notes, so these are not listed for manual translation by default |
| Include items hidden from the creative inventory | Hidden items, blocks and spawn eggs are skipped by default. With language completion enabled, the tool still fills names it recognizes in player-facing contexts such as boss equipment and placement hints in Diversity. Select this option to include the other hidden names too. |
| Remove leftover template lang entries | On by default: entries copied from a common template (spawn egg / entity names of other packs, etc.) whose key and value match the built-in blacklist and that the pack never uses are removed from every language |
| Split multi-line text into separate keys | By default one paragraph is one key, with line breaks written as `\n` (confirmed to work in game) |

---

## What gets extracted

### Add-ons

| Location | Content |
|---|---|
| Items, blocks, entities | Names, boss bar names, interact button text, trade tables |
| NPC dialogue (`dialogue/`) | Names, text, buttons |
| Commands in functions, animation controllers and entity events | `title` / `titleraw` / `tellraw`; `say` per the option above |
| JSON UI (`ui/`) | Text shown in the interface; variables used inside expressions are left alone so the UI keeps working |
| Scripts (`scripts/`) | Form titles / buttons / bodies, `sendMessage`, `setActionBar`, `setTitle`, `runCommand` and more; text from variables and data tables is translated at runtime |
| Translation tables inside scripts | All language versions of a sentence share one key; existing translations go to the matching lang files |
| `structures/*.mcstructure` | Same as worlds |
| `manifest.json` | Pack name and description |

### Worlds and structures

| Location | Handling |
|---|---|
| Signs and hanging signs | Front and back text become translation keys |
| Command blocks and command block minecarts | `title` / `tellraw`; `say` per the option above |
| NPCs (including custom NPC entities) | Name, text, buttons |
| Written books (in chests, on lecterns, in player inventories) | Each page becomes a translation key |
| Behavior / resource packs bundled with the world | Processed like add-ons (e.g. dialogue used by `/dialogue`) |
| Container names, item names, item lore, name tags, book titles, world name | The game does not support keys here → edit them manually in the editor |

---

## Text that needs manual translation

Some places only accept plain text, such as `set_name` / `set_lore` in loot tables, `nameTag` in scripts, and item and container names in worlds. They appear in the **editor** below the results:

- **Manual translation**: edit each entry directly. Use the category checkboxes at the top to hide categories; hidden categories are not exported either
- **Export / import sheet**: for many entries, click "Export sheet", fill in the `translation` column in Excel or similar, then "Import sheet" to write everything back. Do not change the `ref` column, which records the location. CSVs saved by Excel in the system encoding can be imported too; edits made after a download are written back on the next download
- **Log language**: the processing log follows the interface language picked at the top right (Simplified / Traditional Chinese, English, Japanese, Korean, Russian), and so does the downloaded log; player-visible source text is never translated
- **Cleaning up packs in a world** (world mode): maps often carry packs that are not enabled, older copies of the same pack, or folders without a manifest; the game never loads them. The log lists them with their sizes; tick "Remove packs in the world that are not enabled, duplicated or invalid" to delete them. Map editing tools such as WorldEdit have a separate option, which also disables them. Packs with different uuids that define mostly the same entities / items (other versions of the same add-on) are flagged in the log; tick “Also remove other versions of the same add-on” to keep only the one listed first
- **Upper version hints**: besides the minimum version, the end of the log lists a “possible upper limit” when the pack relies on the removed Holiday Creator Features (block / item events and on_* triggers stop firing from 1.21.20), old script module names (mojang-minecraft etc.) or old server biome formats (not loaded from 1.21.110). Hints only, no files are changed
- **Worlds too**: when converting the original world again, put the previous `resource_packs/<name>_texts/` folder (or just its translated `texts/*.lang`) back in place; translations are not overwritten
- **Re-converting after translating**: put your translated lang (e.g. `zh_CN.lang`) back into the original pack's `texts/` and convert again; the previous keys and your translations are kept, only new entries are added and keys that are no longer used are removed. **Put back the previous `en_US.lang` together with your translation**: entries are then matched by source text; with the translation alone they are matched by key order, which can shift after the add-on or this tool is updated
- **Bundled packs in worlds** have a separate "Export bundled pack sheet" button. You can also open `packs_untranslatable.csv` from the downloaded workbook. Fill in `translation`, keep the file, location, original text and reference intact, then click "Import sheet". The bundled packs are updated when you download the world. To change existing entities with the same name in the save, edit `untranslatable.csv` separately.
- **Search / Browse all** (worlds): find and edit any NBT data in the world by key or value, e.g. search `CustomName` to rename everything at once

All edits are written back when you click "Download converted file".

Game limits: written books allow at most 256 characters and 14 lines per page, 50 pages, and 16 characters for the title. The editor shows character counts and splits overlong pages automatically.

---

## Downloads

| Button | Content |
|---|---|
| Download converted file | Add-on: `<name>_i18n.mcaddon` (a single .mcpack stays .mcpack); world: the converted world; single structure: a zip with the structure and its translation pack |
| Download translation sheets | `source_<lang>.lang`: all original text, ready to translate<br>`strings.csv`: every key with its text and location, plus existing translations<br>`untranslatable.csv`: text needing manual translation (fill in and import)<br>`input_aliases.csv`: player inputs such as chat phrases and name tags, so authors can add alternatives in other languages |
| Download log | Detailed processing log; please attach it when reporting a problem |

When LFMC recognizes a chat, search, or name tag input pipeline, it appends an `input_stage` column to `input_aliases.csv`. Translators can suggest phrases in `add_<lang>`. The pack author can then review and implement them in the script. Keep the original `maps_to` targets and regular expressions intact. LFMC does not import this sheet into scripts.

| input_stage | How the script uses the input |
|---|---|
| `normalize` | Replace a player phrase with a standard term. Start here when adding another language. |
| `expand` | Append a standard term when a synonym matches, keeping the original text. |
| `raw` | Match the original question, possibly ignoring case or surrounding spaces. |
| `normalized` | Match the normalized and expanded question. |
| `raw_or_normalized` | Test patterns on either version and score keywords on the processed version. |
| `math` | Replace arithmetic words with operators. |
| `name_tag` | Look up a block by a player's name tag. `phrases_now` lists the normalized aliases. Keep the block ID in `maps_to` unchanged. |
| `structure_search`, `biome_search` | The seed map matches part of a structure or biome name. With runtime injection and fixed Chinese text enabled, supplied Chinese names are searchable too. Keep the original ID in `maps_to`. |
| `chat_includes`, `chat_exact` | No Moon checks for a substring or an exact match, preserving case. |
| `chat_includes_lower`, `chat_exact_lower` | The same checks after converting the player's message to lowercase. |

In the seed map Find menu, select structures or biomes. When the pack has an unused search form and the current list has fixed translations, select **Type a name** at the end of the list. Enter part of a translated name or the original English name.

For these chat rows, `maps_to` identifies the character and the order of the checks. A phrase can occur in several branches. Use `file` to review how adjacent checks combine, their order, character state, and surrounding spaces. Preserve special input such as filenames and markers.

A blank stage means the processing step could not be verified. `phrases_now` gives examples. See `regex` for the full pattern.

---

## FAQ

**How is the "minimum game version" in the results worked out?**
For add-ons it is the highest of: the manifest `min_engine_version` (set by the author, often too low, for reference only); the game version that first shipped the `@minecraft/server` Script API version the pack depends on (from the official mapping); and the highest `format_version` among items / blocks / entities files (the game will not load files newer than itself). Packs that depend on a `-beta` Script API only run in that one game version with the Beta APIs experiment enabled, which is flagged separately. For worlds it reads `MinimumCompatibleClientVersion` from `level.dat`, raised if the packs inside the world need a newer version.

**The game still shows the original text after translating.**
Make sure the translations are in the matching file under the **resource pack's** `texts/` folder (e.g. `fr_FR.lang`) and the resource pack is enabled. Lang files in behavior packs only affect the pack name and description.

**The game shows a key name such as `item.xxx.name`.**
The current language's lang file is missing that key. Re-convert with "Fill missing keys from other languages" turned on, or add the key to that lang file.

**What are `%1$s`, `§a` and `\n` in the lang files?**
`%1$s` is filled in by the game at runtime (player names, numbers, etc.); keep it — you may move it, but **do not change it to `%s`**. `§a` and similar are color codes. `\n` is a line break.

**The add-on's own language setting no longer works.**
After conversion, text follows the game language, so the add-on's own language option mostly has no effect. The translated content itself is unchanged.

**The page shows an old version or asks me to reload.**
GitHub Pages caches files. Force-reload the page or clear the site's cache. The current version is shown at the bottom of the page.

---

## Known limitations

- Obfuscated scripts (with encoded strings) cannot be extracted
- What players type in chat does not go through lang files; chat keywords can only support other languages if the author adds those phrases to the regex
- The reasons in the downloaded sheets are currently in Chinese only; the processing log on the page follows the interface language
- The visit counter uses the third-party service Busuanzi; it only counts page views and never touches your files, and it is hidden if it fails to load

---

## Running locally and development

Open `index.html` in a browser (an internet connection is needed to load JSZip).

```
node test/run-tests.js   # end-to-end tests, requires Node 18+
```

```
index.html / style.css / app.js   UI, zip reading and writing
src/ui-i18n.js        interface languages
src/util.js           text detection, key names, lang reading and writing
src/context.js        key allocation, deduplication, reports
src/commands.js       command rewriting
src/json.js           items, blocks, entities, dialogue, UI, manifest
src/script.js         scripts (AST-based) + runtime translation
src/pipeline.js       add-on pipeline
src/world/            worlds: NBT, LevelDB, conversion, editor
vendor/acorn.js       JavaScript parser
test/                 test add-on and test scripts
```

## License

Released under the [MIT License](LICENSE).

Third-party components: [acorn](https://github.com/acornjs/acorn) (MIT), [JSZip](https://github.com/Stuk/jszip) (MIT or GPLv3; used here under MIT), [JSON5](https://github.com/json5/json5) (MIT).

`src/vanilla-names.js` (vanilla item / block / mob IDs mapped to the game's translation keys and English names) is generated from [Mojang/bedrock-samples](https://github.com/Mojang/bedrock-samples); that data is © Mojang AB, subject to the [Minecraft EULA](https://www.minecraft.net/en-us/eula), and not covered by this project's MIT license.

Minecraft is a trademark of Mojang Synergies AB. This is an unofficial tool and is not affiliated with Mojang or Microsoft.
