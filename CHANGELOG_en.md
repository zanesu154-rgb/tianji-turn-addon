# Changelog

Grouped by date; each day shows the last version of that day (the current version is in the page footer). Versions look like "date-build".

[简体中文](CHANGELOG.md)

## 2026.12.31-282 (2026-12-31)

### Fixed

- Fix BTA6 leaderboard game names sometimes staying untranslated depending on the player name. Use the registered game label for each entry, preserving nicknames, amounts and ranks (#508).
- Correct the titles of 17 games in BTA6 legacy FULL worlds and imports. Menus, rules and statistics now identify the game being played. Keep verified edits and comments without changing bets or accounting (#489).
- BTA6 tactical radio and football confirmations now name the player’s choice of English or Español. Correct old FULL language buttons and titles that showed the game rules prompt, preserving verified edits (#495).
- Keep the selected book language in The Acknowledgment for categories and confirmation messages. Preserve verified manual translations and the layout of the opening prompt on reimport (#503).
- Preserve separate translations for materials and pages with identical source text in The Acknowledgment. When reimporting several translations, prefer an intact export order and keep translated text out of missing English rows (#501).
- Preserve guidebook instructions ending in semicolons, blank lines and formatting when splitting text into lines. On reimport, keep the verified layout of an earlier translation and warn when it differs from the selected option (#499).
- Keep guidebook titles and buttons from picking up a different page or a same-named entity on reimport. Check marked history against the scripts, preserve separate translations and fallbacks, and warn if the layout is uncertain (#498).
- Fix an extra rawtext layer in prebuilt messages such as guidebook titles, body text and buttons. Preserve authored groups, formatting and translation arguments (#497).

## 2026.12.30-274 (2026-12-30)

### Fixed

- Correct displaced BTA6 legacy FULL casino guide labels, music controls and feedback, language selection and leaderboard headings. Preserve verified edits, button order, settings and transactions (#491).
- Keep player names literal on the BTA6 top winners board, including names that match items, colors or menu labels. Preserve game labels, amounts, ranks and saved data (#493).

## 2026.12.29-272 (2026-12-29)

### Fixed

- Correct loss and refund notices, Lucky Dice choices and settlement details when converting an older BTA6 FULL world. Keep wager amounts, payouts and verified edits intact (#488).
- Correct buy and cash-out actions, bank and vault transfers, cashier controls, amount prompts and packing notices in older BTA6 translations. Keep the matching source action for missing Chinese-only rows and preserve annotated edits without changing transactions (#486).

## 2026.12.28-270 (2026-12-28)

### Fixed

- Correct reversed survival pickup controls, the enable label and the save confirmation in the BTA6 casino admin menu. Distinguish disabled pickup from a busy machine in older pretranslated worlds. Preserve the original setting, permissions and custom translations (#484).
- Fix mismatched BTA6 casino names in menus and the point editor, along with misplaced dialogue in older pretranslated worlds. Preserve verified name edits and comments without changing other client languages (#481).
- Fix BTA6 rules, statistics and paytable buttons that showed wheel instructions from older translations. Prevent missing lines and repeated imports from labeling a zero bet as a casino rebuild (#480).

## 2026.12.27-267 (2026-12-27)

### Fixed

- Fix Spanish BTA6 repeat-bet buttons, the horse race submit button and round prompts that displayed bingo rules after importing older FULL translations. Preserve translated repeat bets and their amounts in extracted worlds (#479).
- Fixed missing translations on single BTA6 2.7.0 roulette bets and stale labels that displayed entity names, poker hands or the wrong betting area. Keep valid edits and show the original number label when its translation is missing (#477).
- Restore BTA6 Back labels in the wallet, deliveries, jobs and casino when older translations show betting instructions. Keep Yes, Back and Exit on their own keys in partial Chinese histories and guard misplaced original labels on the affected buttons (#475).
- Keep BTA6 casino controls on their own keys when a Chinese-only history has gaps. Preserve edits. If an older export saved another control’s fallback, show the intended original label for verified rebuild, back and no-bet conflicts (#473).
- Restore the original BTA6 rebuild action, replacement warning and back labels when older FULL translations display unrelated game instructions. Keep valid edits and confirmation behavior (#471).
- Keep the original no-bet option when imported BTA6 translations put wheel payout instructions in six games. Preserve editable language files and other options (#469).
- Prevent BTA6 coin flip losses from appearing as wins after importing older bilingual FULL translations. When a loss uses the bold green win format, show the original loss message with the actual amount. Keep the language files editable (#467).
- Use existing translations for recent rounds, results and card numbers in the shared BTA6 wheel, roulette, horse racing and bingo menu. Preserve the original line breaks, numbers and player names. Keep the affected line in its original language when a translation is missing or win and loss formatting conflicts (#465).
- Restore the green and purple wheel labels when importing only the older BTA6 FULL Chinese file. Keep edited labels and reuse verified colour keys on subsequent imports (#463).
- Preserve stored frame names in the Gen 7 furniture camera list even if they match a menu label. Translate the actor time, hold and cut indicators separately (#461).
- Keep both saved and unsaved translations when reimporting both languages in the Gen 7 furniture camera editor. Its native forms use the matching empty or selected-frame body and keep scene, frame and group names intact (#459).
- Recognize written book pages with a literal line break as the substitution argument. Keep existing translation keys and extract only plain text from mixed pages (#443).
- Keep permission tags and block placement constants out of translation sheets. Preserve literal tag lists inside translated messages and allow independent display labels to be translated (#441).
- Exclude Canopy slash command aliases from the player input sheet. Keep chat rules with identical text and leave command registration and script event handling unchanged (#440).
- Keep stock English menu and item names out of other locales in legacy resource packs matching the 1.9.0.5 dictionary. Preserve custom names and translations, and remove unchanged vanilla copies from old autofill sections on reimport (#439).
- Clarify the fallback order for missing resource pack entries and add tests for source selection and reimported translations. Conversion behavior is unchanged (#438).
- Fill missing names for boss equipment, colorblind aids, administrator-issued barrels and placement hints in Diversity. Other hidden entries keep their existing filters (#437).
- Group the built-in kingdom menu templates in Sieged by English source key. Keep per-language arguments, unique branches, and previously edited translations (#436).
- Restore translated text in The Acknowledgment before recoloring and composing pages and recipe lists. Reconvert the original pack with translated language files. Missing rows keep the selected book language (#435).

## 2026.12.26-248 (2026-12-26)

### Fixed

- Localize named templates, enchantment names and costs in TC Self-Enchant menus. Preserve gaps and Vietnamese text when reusing Chinese translations (#434).
- Localize the No Moon terminal title, password controls and configuration descriptions. Preserve writable form inputs, literal event names and prior field translations (#433).
- Search seed maps by their supplied fixed Chinese names. List searchable names and No Moon chat conditions by character, distinguishing substrings, exact matches and case handling (#432).
- Extract biome names for the seed map and localize nearby and visited labels separately from distances. Apply fixed Chinese text before trimming and padding map fields (#431).
- Use fixed Chinese text for custom command descriptions and result messages when runtime injection and Chinese text baking are enabled. Keep the source on missing translations or mismatched arguments (#430).
- Localize say after a legacy execute target and coordinates, keep the original executor and restore missing world language rows from the active source when filling gaps (#429).
- Keep shorthand subtitle and form tooltip properties valid when injecting runtime translation (#428).

## 2026.12.21-241 (2026-12-21)

### Fixed

- Keep translated BTA6 paragraphs and tutorial pages on their own keys when reimporting bilingual files with runtime translation disabled (#426).
- Prevent repeated BTA6 language imports from adding blank lines before generated sections. Preserve spacing and comments added by translators (#424).

## 2026.12.20-239 (2026-12-20)

### Fixed

- Use the existing translations for the BTA6 action bar prompt and ball name when switching balls with the bag. Keep other HUD messages intact (#422).
- Keep world templates without database files in World mode, preserve the .mctemplate extension and explain that only pack content is processed (#419).
- Keep empty translation columns on pack name and description rows in multilingual CSV exports for add-ons and worlds (#418).
- Preserve BTA6 mission titles with edited colors or added numbers on Chinese-only imports (#414).
- Translate the active mission line on the BTA6 phone and keep the mission title and the surrounding text independently editable (#413).

## 2026.12.19-234 (2026-12-19)

### Fixed

- Keep the BTA6 Bodyguard mission title separate from the mob name across bilingual and Chinese-only imports (#412).
- Use the equipment shop label in the BTA6 NPC point menu when the Spanish caption also means team (#409).
- Keep BTA6 ball, kit and NPC point labels on the correct options when importing only the Chinese file from a bilingual export (#408).
- Translate BTA6 bank notices when cash or change does not fit in the inventory. Each message shows the exact amount deposited (#403).
- Use the translated handcuffs name in the BTA6 shop and receipts when the item ID, display key and both source labels match (#402).
- Keep BTA6 police and hospital names and placement prompts separate when a translation is missing from a Chinese-only import. Preserve custom names and fall back only for missing lines (#399).
- Use the existing translations for BTA6 job salary messages. Show the amount actually paid, including a partial payment near the daily cap (#398).
- Show the same translated names in the BTA6 purchase and sell menus. Match by item ID and keep the payout, icon and selection order (#397).
- Keep the Spanish police job separate from the police station in the BTA6 job menu. Without a dedicated job translation, the button keeps the same role name as the hiring message (#393).
- Use existing BTA6 translations for successful purchases and sales. Keep item names, quantities, prices and the chat prefix, including translations with a different word order (#391).
- Keep BTA6 shop titles, jobs and products aligned when only Chinese translations are reimported from a bilingual export. Preserve separate translations for the café, drinks, gear and furniture (#389, #394).
- Keep BTA6 Spanish snack names distinct from places and furniture in shops and deliveries. Check item IDs and retain manual edits, alternate translations, prices and quantities (#390).
- Show translated BTA6 zone descriptions beside custom place names. Fall back separately for missing English and Spanish rows, preserving notification priority and duration (#387).
- Localize the BTA6 roulette, wheel, horse racing and bingo countdowns while keeping live seconds, source dictionaries and prior translations intact (#384).
- Keep both BTA6 Casino War button translations and the extra stake when importing Chinese-only translation history (#205).
- Localize the connection and timeout hint at six Song Player request failure sites, preserving commands, user input and existing keys (#382).
- Restore 23 missing names for Stone Factory machine buttons, backpack tank levels and the empty slingshot while preserving placeholders and existing translations (#187).
- Fill the missing name of a captured dragon orb in AdventureCraft, keeping the empty orb translation and lore separate (#187).
- Reuse the BTA6 team message translation when sending the actual team name, preserving names and colors (#205).
- Preserve shared title command translations when script order changes. Keep conflicting drafts available for review (#371).
- Keep existing translations and color codes for the BTA6 foul subtitle and both surround warnings in Chinese-only history (#205).
- Fill missing names for items and blocks with explicit creative categories even when commands are hidden (#187).
- BTA6 now retains the Blockball team message and its green reset after the team name when importing Chinese-only history (#205).
- Fill missing names for brewing items in Caves & Kingdoms, disks and a disk core in Adrift, and the equipped grappling hook in More Mobs! (#187).
- BTA6 civilian dialogue and horn messages now translate lines separately while preserving the ✚ before the veterinarian name and keeping unknown names intact (#199).
- BTA6 now translates six more default locations in maps, waypoints and escort tasks, and shows translated place names in GPS confirmations. Custom names and coordinates are preserved (#201).
- The converter now fills missing names for hidden items visible in storage interfaces in Stonefactory and Adrift and in crafting and drops in Productive Bees (#187).
- Build Your Vehicle now uses the selected fixed translations for the 3D labels in three pairing tutorial steps (#171).
- BTA6 bilingual reimports retain Chinese translations for multiline text and page fragments across 14 fields, including property purchases, the wallet and tutorials (#205).
- Script titles with selectors and interpolation preserve argument evaluation order. Ambiguous translations for identical text are kept and flagged for review (#354).
- Skyblock now translates the biome heading and two guide captions while keeping the dynamic name and its spacing (#219).
- Skyblock quest and achievement forms translate visible labels while retaining markers used to track progress and claim rewards (#218).
- Stonefactory and Adrift chest forms now translate headings and enchantment labels while preserving button markers and costs (#198).
- Compound V now retains learning progress arguments, multiline rewards and Torch label colours when translations are reimported (#178, #179).
- Build Your Vehicle now translates material names and facing directions while preserving custom names (#170).
- Both Effortless Building placement messages now show the translated name of the selected building mode (#170).
- AdventureCraft guide and staff forms now translate plain labels passed as keys and keep valid dynamic keys working (#190).
- Script commands that contain literal private-use placeholder sequences now stay intact instead of interrupting conversion (#357).

## 2026.12.16-196 (2026-12-16)

### Fixed

- Bedrock Reimagined now keeps waypoint privacy labels and icons paired with their own translations when reimporting Chinese text (#355).
- With runtime injection off, scripts with dynamic messages still translate independent static text and preserve dynamic arguments (#351).

## 2026.12.15-194 (2026-12-15)

### Fixed

- Lucky Dice in Soul Craft now display the translation for the selected effect while keeping the command target and cooldown notice intact (#192).
- Soul Craft now keeps script translations for lore checks separate from matching item names and restores missing rows independently (#348).

## 2026.12.13-192 (2026-12-13)

### Fixed

- Soul Craft keeps each enchantment notice with its own translation when a row is missing from a Chinese-only import (#347).
- Soul Craft harvest messages now use the localized entity name and a separate rarity label while preserving drops and unknown names (#191).
- The More Mobs! input sheet now groups sloth name tag aliases by block and omits internal potion effect IDs. Block lookups and the fallback for unknown names stay unchanged (#226).
- The Verity input alias sheet now lists question normalization and synonym expansion. A final column distinguishes raw, processed and arithmetic matches while preserving patterns and reply keys (#228).
- Verity now omits unused private dictionaries and their input rules from translation sheets. Shared chat lines keep their original keys and translations across partial Chinese imports and repacked archives (#227, #343).
- Switching line splitting in Music Player keeps Delete, Sort and Search mapped to their own translations across imports. The score screen reuses translated lines or complete messages (#340).
- Rhythm game hit feedback now has a separate translation for each score counter. Original colors, spacing, controls and scoring are preserved (#223).
- Keep the original argument list for translated playback messages when toggling line splitting so progress appears once. Untranslated messages follow the current setting (#337).
- Preserve track names in the manager, download progress and playback bar even when they match a control. Keep the placeholder for missing names translatable (#335).
- Translate live search prompts, progress, scores and numeric dropdown labels on native forms while keeping string state, input subscriptions and IDs intact. Prevent missing dropdown, slider or toggle translations from displacing adjacent labels on Chinese-only reimport (#223, #334).
- Use existing translations for literal CustomForm titles. Keep titles, preset buttons and descriptions aligned on Chinese-only reimport across long runs of unchanged lines, gaps and shared entity names. Preserve inputs and callbacks (#197, #332).
- Exclude request headers from the Music Player translation sheet and keep page controls bound to their own translations when a Chinese-only history is missing rows (#224, #330).
- Localize Galactic Horizons tracker channels, toggle notices and compass labels. Keep per-locale names, bearings, distances and scoreboard behavior (#213).
- Match named arguments in Galactic Horizons messages. Timers, temperature and tracker counts retain their own translations and fall back independently (#213).
- Keep a shortened one- or two-line translation of the Galactic Horizons language menu description on Chinese-only reimport (#325).
- Give the three language options in Galactic Horizons separate translations. Keep the existing English key and user edits (#212).
- Fill missing target languages and declarations in resource subpacks that contain language files. Keep local translations and include new parent keys in all three Galactic Horizons variants (#211).
- Recognize paired decorative arrows in the Adrift tellraw credits while preserving the original symbols, colors and line breaks (#194).
- Edit the two Caves & Kingdoms summon names in the manual translation sheet. Fixed Chinese output verifies the entity ID and original label while preserving colors, quotes and spawn arguments (#225).
- Show the executing entity for command blocks using execute as with say in tellraw mode. Ordinary command blocks retain their own names (#229).
- Use the existing English and Spanish labels for BTA6 roulette dropdowns. Missing options fall back individually, preserving numeric ranges and default selections (#318, #199).
- Keep BTA6 menu titles and buttons aligned when importing only Chinese from a bilingual export. Preserve separate translations for game titles, colors and resources with matching names (#316, #318).
- BTA6 repeat, deal, poker stakes and other amount buttons now use the matching author language. Chinese-only histories with numbered arguments keep call and fold on their own keys (#199, #315).
- BTA6 dice, card, racing and counter menus now use the original English and Spanish balance keys while preserving amounts, formatting and adjacent rows (#199).
- The bundled pack sheet now accepts BTA6 group names and English and Spanish role labels. Display and refresh keep colors, stars and saved names. A missing role in a Chinese-only history retains its original key (#203, #312).
- The world editor can export and import the bundled pack sheet separately. It checks the file, location and source before writing scripts and structures on download, keeping pack references separate from save records (#310).
- Added editable character, carry, base and conveyor labels in Brainrot Heist. Baked Simplified Chinese keeps player names intact and reuses line-by-line translations and independent character names (#203).
- Added editable material, category, standalone and format fields for Random Quality equipment names. Baked Simplified Chinese reuses existing translations while preserving colors, custom names and classification data (#203).
- Separated visible item labels from their IDs in Security Add-On. Manual edits and baked Simplified Chinese preserve IDs and metadata and reuse earlier whole-line translations (#203).
- Recover item IDs from translated lore written by a linked module in the same behavior pack, without changing ordinary display reads or existing translations (#305).
- Edit dedicated entity-name tables and player-name templates through the manual worksheet. Preserve player names when baking Chinese and allow edits to be reverted (#203).
- Random Quality inspection messages now pass item names, rarity, quality and gem bonuses as separate arguments and preserve effect icons, colors, numbers and item IDs (#301).
- Keep icons, colors and translations in Random Quality equipment lore when baking Simplified Chinese. Missing labels fall back independently and the encoded equipment data stays intact (#230).
- Returning the original behavior pack with its complete generated translation pack now restores sibling folders and the dependency using the existing resource pack UUID and version (#298).
- A single behavior pack now gets a companion resource pack with its previous script translations even when all keys are reused. Matching exported language folders without a manifest also participate in source matching (#296).
- Extract the colored On label in Ultimate Vein Miner settings confirmations while keeping the existing Off and trigger mode translations (#231).
- Keep chat prefix colors together in Brainrot Heist and support older four-argument translations. Preserve player names in welcome, theft, purchase and base release messages even when they match translated labels (#216, #294).
- Reuse existing translations for lock states and event names on the Brainrot Heist action bar, preserving balances, rates, slot counts, event timers and colors (#217).
- Keep independent collection names in Brainrot Heist across repeated imports. Missing translations fall back to the matching entity name or source without shifting later entries (#290).
- Fill missing localized names, descriptions and language declarations for behavior packs and world templates that already reference translation keys. Preserve the manifest, existing translations and content keys (#193).
- Keep historical action bar, menu and HUD translations separate from generated item and entity names in Jujutsu. Preserve original aliases and fall back only for the missing entry (#287).
- Translate skill names, costs and roulette labels in the Jujutsu HUD. Reuse existing translations and center the roulette name for each locale within the original 36-byte UTF-8 field (#173).
- Keep indexed author language tables and their switching logic intact, export only rows also used by other scripts, and retain previous translations (#222).
- Keep dynamic translation keys intact when adding them to raw text lists, so tutorial books in Stonefactory and Adrift display localized entries instead of key names (#189).
- Localize quest item lore in packs such as Ultimate Pale Garden that declare the Script API version as an array. Preserve room and lore keys, match items by their original text on exit and reset, and check each behavior pack independently (#195).
- Localize Jujutsu Kaisen ID card EXP, achievement categories and list hints. New previews are clipped from each language’s first hint line; existing previews are preserved (#172).

- Extract the Progress Complete heading in Jujutsu Kaisen achievement notifications without changing dynamic categories or fixed-width actionbar data (#174).

- Keep the Compound V power limit notice translated across archive page line wraps and preserve player names even when they match translated terms (#177).

- Make the generated Directions label in the Compound V mastery guide translatable without changing the stat ID or value (#175).

- Localize the Laser Eyes range and damage topics in the Compound V mastery guide while preserving upgrade values and existing description translations (#176).

## 2026.12.10-142 (2026-12-10)

### Fixed

- BTA6 Coin Flip reuses the balance translation while preserving both amounts, the formatting reset, and line breaks.

## 2026.12.08-141 (2026-12-08)

### Fixed

- BTA6 Coin Flip reuses the win and loss translations while preserving the payout, loss, and landing side.
- BTA6 Coin Flip reuses the payout multiplier translation with the configured multiplier.

## 2026.12.07-139 (2026-12-07)

### Fixed

- BTA6 Coin Flip reuses the result and face translations for the actual landing side, preserving color and layout.

## 2026.12.06-138 (2026-12-06)

### Fixed

- BTA6 slot menus reuse the payout result translation while preserving the settled amount, symbols, and layout.
- BTA6 Lucky Wheel paid and free spin results reuse the payout translation, preserving the settled amount and layout.
- The BTA6 Lucky Wheel reuses the multiplier translation independently of its payout result.
- The BTA6 Lucky Wheel reuses the daily prize translation while preserving the credited amount and claim state.

## 2026.12.05-134 (2026-12-05)

### Fixed

- The BTA6 video slot wild-symbol instructions use existing translations and preserve the symbol name and matching rules.
- The BTA6 jackpot paytable uses existing translations for the contribution rule and preserves the percentage and three-crown requirement.
- The BTA6 jackpot paytable uses the existing Mega Jackpot label translation while preserving the crown, multiplier, and amount.
- BTA6 slot menus reuse the current-bet translation, preserving the amount, color, and body layout.
- BTA6 slot menus reuse the chips and cash translation, preserving amount formatting and line breaks.

## 2026.12.04-129 (2026-12-04)

### Fixed

- The BTA6 slot machine spin button uses existing translations and preserves the bet amount and button icon.
- The BTA6 Lucky Wheel paid spin button uses existing translations and preserves free spins and daily rewards.
- The BTA6 Lucky Wheel balance line uses existing translations and preserves amounts, colors, and result text.
- The BTA6 casino statistics net result uses existing translations and preserves its sign and color.
- BTA6 casino statistics use existing translations for games played, wins, losses, and draws while preserving counts and colors.
- BTA6 casino statistics use existing translations for total bets, total payouts, and the best single-game win while preserving currency formatting and colors.
- BTA6 casino raise buttons use existing translations and preserve the current bet, formatting, and icon.
- BTA6 three-reel slot paytables use existing translations for verified symbol names and preserve multipliers and jackpot amounts.
- BTA6 three-reel slot bonus descriptions use existing translations and preserve the symbol and both multipliers.

## 2026.12.03-120 (2026-12-03)

### Fixed

- The BTA6 bodyguard objective countdown uses the existing translation and preserves the mission time limit.
- The BTA6 security post objective uses the existing countdown translation and preserves the original mission time limit and rewards.
- The BTA6 wallet packing notice uses the existing translation and shows the total packed amount.
- The BTA6 bank deposit and withdrawal dropdowns use the existing translation for “All” and preserve amounts and option order.
- The BTA6 bank history uses existing transaction type translations and preserves dates, amounts, and notes.
- BTA6 bank deposit and withdrawal notices use existing translations and preserve the requested amounts and notification order.
- BTA6 bank transfer notices use existing translations for each recipient and preserve the amount and the other player’s name.
- BTA6 taxi zone entry notices show the translated travel hint for unrecognized place names and preserve existing place translations.
- The BTA6 place rename notice uses the existing translation and preserves the saved name.
- The BTA6 new place notice uses the existing translation and keeps the default name selected by the world language.
- BTA6 football handball and tackle commentary uses existing translations and preserves player names and timing.

## 2026.12.02-109 (2026-12-02)

### Fixed

- BTA6 soldier status forms reuse the existing translation for an absent commander and fall back to the add-on's language when no translation is available.
- The BTA6 map opening uses the existing welcome translation in each typewriter frame, preserving the timing and cursor.
- The BTA6 hospital bill subtitle reuses the existing translation and shows the amount actually collected on respawn.
- BTA6 achievement reward subtitles use the existing translations and preserve currency formatting.
- The BTA6 VIP escort action bar uses the existing objective translation and preserves the destination name, direction, distance, and timer.
- BTA6 maps, GPS, and VIP escorts use verified bank and police station translations while preserving custom destination names.

## 2026.12.01-103 (2026-12-01)

### Fixed

- BTA6 2.7.0 team buttons no longer generate invalid JavaScript after conversion. Fallback titles, chat, and the five-line HUD panel retain their original display behavior and layout.
- BTA6 reuses existing translations for salaries, current jobs, HUD dates, daily rewards, reputation, hiring notices, bill splitting, on-duty text, and wanted-level increases. Wanted reasons use verified keys where available and retain the add-on’s wording otherwise.
- BTA6 soldier forms retain translation parameters and the add-on’s language fallback. Shop buttons can reuse existing translations for item and furniture-block names alongside their prices.
- Vehicle Workshop Ore UI text confirmed to be read-only can be localized. Editable fields and logic values retain their behavior.
- Compound V achievement routing markers stay outside translated titles, and objective phrases before semicolons can reuse their translations.

## 2026.11.23-102 (2026-11-23)

### Fixed

- When an arrow or color changes in a Compound V reward line, the runtime checks for a whole-line translation before splitting at the colon. Dynamic stat labels still fall back to label translation.

## 2026.11.23-101 (2026-11-23)

### Fixed

- Compound V stat labels can translate suffixes such as `Depth`, `Distance`, `Ticks`, `Rings`, and `Rise` on their own. Suffix extraction follows the description table used for placeholder replacement and preserves existing language keys.

## 2026.11.23-100 (2026-11-23)

### Fixed

- Opening the Compound V mastery book could trigger the Watchdog while the runtime repeatedly scanned the script dictionary for each button. The runtime now filters dictionary entries by prefix, matches pattern literals in order, and translates only the arguments it uses.

## 2026.11.23-99 (2026-11-23)

### Fixed

- Topics before a colon in upgrade descriptions can now be translated on their own. Scripts register shared topics with their existing language keys, so the upgrade screen can translate them regardless of script load order. ([#163](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/163))

## 2026.11.23-98 (2026-11-23)

### Fixed

- Aligning several thousand plain sentences after putting only the translated lang files back scored word associations in every cell of the band. The browser's main thread ran for minutes and the tab reported that the page was not responding. A long series now aligns by placeholders and length only, and the scan yields back to the page while it works ([#162](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/162))

## 2026.11.23-97 (2026-11-23)

### Fixed

- Converting again with only the translated lang files rechecked every previous key in the same series for every new sentence. A series of several thousand entries stalled the scan on UI and script files. Claims now look only at the nearby index, and a sentence that does not match is still left unmatched ([#161](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/161))

## 2026.11.23-96 (2026-11-23)

### Fixed

- On the adapter learning monitor, `% learned` swallowed the whole row after newlines were turned into spaces, so the translation of "learned" moved in front of the description and the bar no longer sat on its own line. A row that already translates on its own keeps the original line break ([#160](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/160))
- A color code in front of a challenge goal let `with … selected` swallow `- Goal:`, which came out as the ability name first and the goal still in English. The line is matched again with the color code removed, so the goal and `blocks swum underwater` translate separately ([#160](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/160))
- The power archive collapses repeated spaces, so `DOSSIER 01 / ALL POWERS` and `Scroll to browse powers` missed and only the last "powers" was replaced. The same pattern is also stored with the spaces collapsed ([#160](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/160))
- When a dossier page starts in the middle of a paragraph, each sentence is registered on its own. A finished sentence on that line translates; a sentence that continues on the next page stays as written ([#160](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/160))
- Action-bar `ready` and the learning monitor's `LOCKED` / `RETAINED` are registered. A status word after a bar still matches when nothing else on that line is a word ([#160](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/160))
- The action bar cuts a repeated ability name off the front of a message, and `Blink` was cutting into `Blinked`, leaving `ed 5 blocks!`. The ability name now has to end on a word boundary ([#160](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/160))

## 2026.11.23-95 (2026-11-23)

### Fixed

- A handbook page titled with a trailing ` (continued)` no longer matched the original title. The word in parentheses is registered, and the title is matched first ([#159](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/159))
- The power archive wraps text at 62 columns, cutting a sentence in the middle. Consecutive non-blank lines are joined with spaces and matched again ([#159](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/159))
- Adapter progress `0% learned` was dropped after the percent sign moved into the argument, because `learned` looked like it was not a sentence. It is registered now ([#159](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/159))
- A leading `+ ` on the grant button kept `GRANT … to …` from matching. The prefix stays, and the sentence after it is translated ([#159](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/159))

## 2026.11.23-94 (2026-11-23)

### Fixed

- Items hidden from the creative inventory whose names contain color codes (Hulk ability items such as `Hulk · Calm Down`) are still held by the player. Those names are extracted. Technical items with no color code are still skipped ([#158](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/158))
- A prize description followed by ` · 300s` did not match as a whole. The description before that suffix is translated first ([#158](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/158))
- `Lucky Shot - Luck 1` inside a reward line's argument did not match. Translating an argument is no longer blocked by the outer match ([#158](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/158))
- A literal `%` elsewhere in a sentence that has arguments (for example `train 20% → 80%`) is no longer written as `%%`, so a custom form does not draw two percent signs ([#158](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/158))

## 2026.11.22-93 (2026-11-22)

### Fixed

- Identifier fragments with no space, such as `prefix + "_seconds"` and `kind + "Push"`, were registered as patterns (`%1$s_seconds`, `%1$sPush`). Those fragments are no longer registered ([#157](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/157))
- Keys in a move's explanation table (`pull`, `push`) are shown on the number line as `Pull` and `Push`. Those labels are registered, so `Pull: 0.3` can match ([#157](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/157))

## 2026.11.22-92 (2026-11-22)

### Fixed

- A second `- Goal:` pattern that ends with a period cut the objective at that period, so the sentence no longer matched its own pattern and stayed in the original language. The period is tried as part of the argument ([#156](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/156))
- Short patterns such as `%1$s power` and `%1$s unlocked from this power` cut buttons and descriptions in the middle of a word (`About your power`, `Not unlocked from this power`). When the full sentence is registered, that sentence is used ([#156](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/156))
- Unit words after a move's numbers (`health`, `blocks`, `seconds`) stayed in the original language. Those units are registered, so a value like `3 health` can match ([#156](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/156))
- `How long {x} lasts before ending.` is only shown after `{x}` is replaced, so the brace form never matched. The filled-in sentence matches as a pattern, and the word that replaces `{x}` is registered too ([#156](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/156))
- When an upgrade line uses `I → II` instead of digits, the name before the colon is registered too ([#156](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/156))
- `${n}%` became `%%` inside a translation that has arguments, and a custom form drew both percent signs. That one percent sign stays on the argument ([#156](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/156))

## 2026.11.22-91 (2026-11-22)

### Fixed

- When a custom form stores its body and later hands it to a real form, the whole text was registered as one pattern, and a short button label swallowed the following sentence. Each line is now registered on its own, and it still matches after a light background replaces `§8` with `§7` ([#155](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/155))
- A skill action bar that joins a name, an ability, and `§a [READY]` (or `§7 [3s]`) on one line did not match. Those status tokens are registered, and the line is translated piece by piece ([#155](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/155))
- A leading `- Goal:` swallowed the whole objective into a placeholder. A more specific pattern is used, so the objective text is no longer left in the original language ([#155](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/155))
- Personality buttons such as `§aManiac challenges` were skipped because, once the color code was removed, only one lowercase word remained ([#155](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/155))
- When an upgrade line uses `2 to 3` or `25 resource` instead of an arrow, the name before the colon is registered too, so the name after `Applies to:` can match ([#155](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/155))

## 2026.11.21-90 (2026-11-21)

### Improved

- When an older `setLore` cannot use translation keys, the log suggests "Bake Simplified Chinese" ([#138](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/138))

### Fixed

- Writing JSON back turned decimals such as `1.0` and `0.0` into integers, so float entity properties became invalid and later properties went missing (scripts reported "Property … does not exist") ([#144](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/144))
- Pattern text shown after the author replaced `·` `→` etc. with ASCII, and titles with a leading number (e.g. "01  Unstable Sneeze - Practice 1"), were not matched ([#143](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/143))
- On full-page text, one pattern could swallow neighbouring lines into its arguments; text that the UI turns into ASCII (`—` `·` `→`) before showing was not matched; the part before the colon of upgrade descriptions, cut out by code ("Applies to: …"), had no translation ([#142](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/142))
- Pages that scripts build by joining a title, several paragraphs and a footer were not matched to translations (e.g. ability guide pages); all-caps titles, "label: value" lines and `->` used instead of `→` are matched too ([#141](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/141))
- Hover text shown through property_bag in custom UIs (e.g. "Face Slot" in a trinket screen) was not listed; it is now listed for manual translation ([#140](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/140))
- Text arguments in messages the author builds with translation keys (`{translate, with:["Wall"]}`) were not translated ([#139](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/139))
- IDs shown directly in messages (`Slot: ${slot}`) could not be translated; they are now registered as translatable words, IDs used in logic are unaffected ([#139](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/139))
- Selectors such as `@s` in `title … actionbar` text were written into lang as text, so the player name no longer showed ([#138](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/138))
- UI comparisons on `$variables` (e.g. `$temp_container_title = '…'`) were not detected, so baking Chinese broke custom container screens ([#138](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/138))
- Titles used by scripts to send data to a custom HUD (read by prefix and character position) were turned into translation keys, so the UI could not read them ([#137](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/137))

## 2026.11.19-82 (2026-11-19)

### Improved

- When both the resource pack and the behavior pack have lang files, the resource pack wins (the game only reads text from resource packs) ([#134](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/134))

### Fixed

- Script messages that reference lang keys with `%key` (e.g. `§7%stats.total:`) were extracted as text and became `%%` in lang, breaking the reference ([#136](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/136))
- A manifest.json with an extra `}` at the end made the whole pack be skipped (the game reads it fine); the log now warns when a manifest cannot be read ([#135](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/135))
- If the manifest sets the pack name/description directly but the lang files also have pack.name, the manifest now wins and the old line is removed ([#134](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/134))
- Renaming custom item names in a world did not update `@e[type=item,name=…]` in commands, breaking map logic ([#133](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/133))

## 2026.11.18-78 (2026-11-18)

### New

- Added this changelog; click the version number in the page footer to open it ([#127](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/127))

### Improved

- Keys filled into other language files keep the section comments and inline notes from the English file, in the original order ([#132](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/132))
- The visitor counter now uses Vercount (keeps the old Busuanzi numbers); shows -- instead of disappearing when the service is down ([#125](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/125))

### Fixed

- .mcfunction files using only `\r` line breaks made processing a world's packs fail (Cannot read properties of null) ([#131](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/131))
- Display text joined with underscores in commands (e.g. "Spawnpoint_Save") was not extracted ([#130](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/130))
- Punctuation-only messages ("???", "...") were not extracted, so other languages could not use their own form ([#129](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/129))
- Processing a world failed with "t is not a function" when a book page went over the length limit ([#126](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/126))
- Added a site icon; no more favicon.ico 404 in the console ([#124](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/124))

## 2026.11.17-70 (2026-11-17)

### New

- The tool is now called Localizator for MCBE in the English, Japanese, Korean and Russian UI ([#119](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/119))
- Bilingual (Chinese/English) bug report template on GitHub ([#121](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/121))

### Improved

- Notes, "not localizable" reasons, editor categories and locations now follow the UI language ([#122](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/122))
- Scoreboard display names are a separate category, hidden by default ([#117](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/117))

### Fixed

- Renaming an entity in a world did not update the name argument of summon commands, breaking map logic ([#123](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/123))
- Importing a sheet failed for multi-line translations without quotes ([#118](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/118))
- With "only unedited" checked, the exported sheet still contained edited rows ([#120](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/120))

## 2026.11.16-64 (2026-11-16)

### New

- Vanilla name table now covers 17 languages, so add-ons written in other languages match vanilla names ([#115](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/115))

### Improved

- The manual-translation export merges identical source texts into one row ([#113](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/113))
- Better detection of debug output; ASCII HUD fields that would break if edited are no longer listed for manual translation ([#116](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/116))

### Fixed

- Commands stored in a constant before runCommand were extracted as text ([#114](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/114))

## 2026.11.15-60 (2026-11-15)

### Fixed

- JSZip now ships with the site, fixing "JSZip is not defined" on flaky networks ([#112](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/112))

## 2026.11.14-59 (2026-11-14)

### New

- Add-on authors' own localizeText(player, …) now picks the existing translation for the player's language ([#111](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/111))

### Improved

- Lines identical to the source in a target language are moved to the to-translate section ([#108](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/108))
- Words separated by selection marks or slashes are translated piece by piece; enchantment ID table ([#106](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/106), [#107](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/107))
- Dropdown options built from object keys are registered for translation ([#109](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/109))

### Fixed

- Molang expressions, pipe-separated data records and key enums were extracted ([#105](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/105))
- New keys referenced by %key in names contained a colon and showed up as raw keys ([#110](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/110))

## 2026.11.13-51 (2026-11-13)

### New

- Identical source texts merged into one row in manual translation; renaming an entity in a world updates name= selectors and scripts that look it up by name ([#95](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/95), [#99](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/99))
- Written book pages in loot and trade tables become translation keys ([#92](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/92))

### Improved

- Item/entity names reuse existing keys instead of creating _1; item.x and item.x.name share one key ([#96](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/96), [#97](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/97))
- Reconverting with only the translated lang aligns keys with the previous run, fixing shifted translations ([#103](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/103))
- Newline warnings are collapsed; unspawnable projectiles no longer get placeholder names ([#98](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/98))
- The log shows a possible maximum game version ([#94](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/94))

### Fixed

- Library text (licences, compiler errors, log tags…), command strings and ID-only arguments were extracted ([#93](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/93), [#101](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/101), [#102](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/102))
- Variables used by text_tts and options built from ID lists were missed ([#100](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/100), [#104](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/104))

## 2026.11.12-37 (2026-11-12)

### New

- The processing log follows the UI language (Traditional Chinese / English / Japanese / Korean / Russian) ([#84](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/84), [#90](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/90))
- World mode: list/remove unused, duplicate or broken packs and map-editing tools; detects older versions of the same add-on ([#82](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/82), [#85](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/85), [#86](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/86), [#87](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/87))
- Sponsor button in the top bar ([#83](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/83))

### Improved

- Lore written as translation keys is restored when scripts read it back, avoiding repeated appends ([#78](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/78))
- When command-block say/me becomes tellraw, the sender name becomes a translation key too ([#81](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/81), [#91](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/91))

### Fixed

- Converting a world again overwrote translations put back earlier ([#89](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/89))
- (+DATA) lore markers, equipment slot names and function commands in command fields were extracted ([#80](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/80), [#88](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/88))
- Names were shown twice when the name key also had a description line ([#79](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/79))

## 2026.11.11-22 (2026-11-11)

### New

- Shows the minimum game version and the manifest version in the log ([#59](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/59), [#60](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/60))
- Built-in vanilla name table; supports script functions that turn IDs into English names ([#64](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/64))
- Reconverting reuses translated lang files; downloaded manual translations can still be written back after editing ([#75](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/75))
- Imported rows are marked as edited; unused old keys in put-back lang files are removed ([#77](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/77))
- /me commands become tellraw; the world name can be edited ([#69](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/69))
- Items in item frames, glow item frames and dropped items are extracted ([#61](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/61))
- "Bake Simplified Chinese" option (Simplified Chinese UI only) for plain-text-only spots such as name tags ([#74](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/74))

### Improved

- The sheet includes keys that exist in the pack but have no translation yet ([#67](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/67))
- Missed text in crosshair block names, UI hover tips, quest screens and reward item names ([#72](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/72), [#73](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/73), [#76](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/76))
- RPG-style scripts: text showing as [object Object], action bar, item descriptions, colour codes in formatted text ([#62](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/62), [#65](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/65), [#66](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/66))
- Script dictionary entries reuse existing keys with the same text in the resource pack lang ([#63](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/63))

### Fixed

- A minimap drawn with glyphs hung the script (watchdog) ([#56](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/56))
- Text in fixed-length ASCII HUDs was translated and broke the display ([#57](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/57))
- Leftover template entries in lang files; %% doubled in lang; hidden block names missed ([#58](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/58), [#68](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/68), [#70](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/70), [#71](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/71))

## 2026.11.10-13 (2026-11-10)

### New

- Redesign: two-column layout, multilingual UI, LED visitor counter ([#50](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/50), [#51](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/51))
- Manual-translation texts in add-ons can be edited on the page, or exported to a sheet and written back ([#49](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/49))
- Behavior/resource packs inside a world are extracted too (NPC dialogue, functions, scripts) ([#45](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/45))
- Option to extract items hidden from the creative inventory ([#55](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/55))
- README rewritten as a user guide, English version and MIT licence added ([#53](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/53))

### Improved

- Script dictionaries split into one file per language are separated automatically ([#52](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/52))
- Debug output, developer notes and internal IDs are no longer extracted ([#54](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/54))

### Fixed

- Reconverting a converted pack injected and extracted twice; reconverting a world overwrote the earlier translation pack ([#42](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/42), [#44](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/44), [#47](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/47))
- Missing dialogue for custom NPC entities and New Recipe toasts; English sentences containing function/return were skipped ([#43](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/43), [#46](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/46), [#47](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/47))
- Item description keys (unsupported in game) were still listed; @attributes key references were extracted ([#48](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/48))

## 2026.11.09-10 (2026-11-09)

### New

- When converting several add-ons together, text goes to each pack's own resource pack ([#39](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/39))
- Structure files in add-ons can be edited or imported from a sheet ([#40](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/40))
- Option to list command block names before converting ([#37](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/37))

### Fixed

- The page froze after analysing large worlds with thousands of entries ([#38](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/38))
- Text in ternaries, joined lists and skill panel stat lines were missed ([#32](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/32), [#33](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/33), [#34](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/34), [#35](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/35))
- Templates that build translation keys were extracted ([#36](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/36))
- Error message when page files are partially loaded; write-back path for root-level structure packs ([#41](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/41))

## 2026.11.08-08 (2026-11-08)

### New

- Lectern book titles listed for manual translation ([#24](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/24))

### Improved

- The "not localizable" report drops false positives, technical markers and duplicates ([#29](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/29))

### Fixed

- Script dictionaries registered per language were not separated ([#28](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/28), [#30](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/30))
- %key references, keys with accented letters and commands like event entity were extracted as text ([#25](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/25), [#26](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/26), [#27](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/27), [#31](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/31))

## 2026.11.07-21 (2026-11-07)

### New

- First release: extracts player-visible text from add-ons and generates multilingual lang files ([#1](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/1), [#2](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/2))
- Merges built-in script translation tables into each language's lang; exports an input alias table ([#3](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/3), [#4](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/4), [#5](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/5), [#7](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/7), [#8](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/8))
- World page: extracts signs, command blocks and NPC text and generates a resource pack ([#9](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/9))
- World NBT editor: edit untranslatable text, import/export sheets, search and browse; supports .mcstructure and player data ([#10](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/10), [#11](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/11), [#12](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/12))
- Written book text, say/tell and boss bar names become translation keys; long books are split into pages ([#13](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/13), [#14](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/14), [#17](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/17), [#19](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/19))
- Choose which categories to extract ([#18](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/18))

### Fixed

- Browser cache mixing old and new files ([#6](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/6))
- UI labels showing keys, mixed %1$s/%s, indented multi-line text and arguments in messages ([#1](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/1), [#20](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/20), [#21](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/21), [#22](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/22), [#23](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/23))
