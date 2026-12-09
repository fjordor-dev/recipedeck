# RecipeDeck

A local-first recipe library and kitchen companion for Obsidian. Import recipes from URLs or pasted text, browse TheMealDB, organize with custom category pills, cook hands-free with a built-in kitchen timer and Screen Wake Lock, plan weekly meals, and send selected ingredients to your shopping list.

![RecipeDeck Library](assets/library.png)

## Features

- **Visual Recipe Grid & Compact List:** Browse your local Markdown recipes with photos, prep time, made count, favorites, and clickable tags.
- **Custom Category Pills (`+ Category`):** Create and reorder custom categories (e.g., *Sourdough*, *Sweet Baking*, *Dinner*) directly on the filter bar or in Settings—matching both the `category` property and tags, with quick-select chips when adding or editing recipes.
- **Distraction-Free Cook Mode (`🍳 Cook`):** Collapse the photo, action buttons, planner strip, and scaler with one tap so ingredients and steps fill the screen, while keeping a live mini-timer pinned in the header.
- **Built-in Kitchen Timer & Screen Wake Lock (`⏱`):** Start quick presets, enter custom minutes, or tap timers auto-detected from recipe steps. Includes synthesized Web Audio chime + vibration alerts and automatic Screen Wake Lock (plus a manual `Keep awake` toggle) so your phone screen stays on while cooking or baking.
- **Portion Scaler & Metric Converter (`⚖️ Metric`):** Scale recipes by `0.5x`, `1x`, `1.5x`, `2x`, or any custom multiplier, and convert `cups`, `tbsp`, `tsp`, `oz`, `lb`, and `°F` to metric units (`dl`, `g`, `kg`, `°C`) in real time.
- **Selective Shopping List & Cleanup:** Expand `🛒 Add to shopping list` to check off only the specific ingredients you need (`Add selected`) or add everything (`Add all`), and use `🧹 Clean checked` to remove completed `- [x]` items from your shopping list.
- **Weekly Meal Planner (`📅 Meal Plan`):** Plan meals across Monday–Sunday via quick day chips or the weekly board, roll random suggestions (`🎲`), and send the whole week's ingredients to your shopping list in one click.
- **Multiple Ways to Add Recipes (`+ Add / Find`):**
  - **Import URL:** Extracts structured recipe data (`JSON-LD` with HTML fallback) and opens an editable preview before saving.
  - **Paste Raw Text (`📋 Paste text`):** Paste copied recipes from locked sites, books, or notes and split them into title, ingredients, and instructions automatically.
  - **Search TheMealDB:** Search online or pick a random dish (`🎲 Random`) with full ingredients and instructions.
  - **Manual Entry & Photo Upload (`📷 Upload photo`):** Create recipes from scratch and attach local photos (auto-compressed to `≤ 50 KB`).
- **Daily Note Mirroring:** Optionally log cooked meals (`✓ Mark as made`) automatically into today's Daily Note, supporting nested date folders (`YYYY/MM/`).

## Screenshots

### Cook Mode (Mobile) & Selective Shopping List
| Distraction-Free Cook Mode with Live Timer | Pick Specific Ingredients to Buy |
| :---: | :---: |
| ![Cook Mode on Mobile](assets/mobile-cook.png) | ![Selective Shopping List Picker](assets/shopping-picker.png) |

### Weekly Meal Planner & Recipe Import
| Weekly Meal Plan (`📅 Meal Plan`) | Import URL, Paste Text & Search TheMealDB |
| :---: | :---: |
| ![Weekly Meal Planner](assets/meal-plan.png) | ![Add and Find Recipes](assets/add-find.png) |

## Installation

### Manual Installation
1. Download `main.js`, `manifest.json`, and `styles.css` from the latest [GitHub Release](../../releases).
2. Create a folder at `<your-vault>/.obsidian/plugins/recipedeck/`.
3. Copy the three files into that folder.
4. Reload Obsidian and enable **RecipeDeck** under **Settings -> Community plugins**.

### Via BRAT
1. Install the **BRAT** community plugin in Obsidian.
2. Open **BRAT -> Add Beta plugin** and enter `https://github.com/fjordor-dev/recipedeck`.
3. Enable **RecipeDeck** under **Settings -> Community plugins**.

## Privacy & Networking

RecipeDeck is local-first and stores all recipes, images, and shopping lists as plain Markdown and image files inside your vault. No personal data, notes, or telemetry are ever sent externally.

Online lookups are strictly user-initiated and can be disabled completely under **Settings -> RecipeDeck -> Offline mode**:

| Destination | Purpose |
| --- | --- |
| User-supplied recipe URLs | Fetching recipe metadata (`JSON-LD` / HTML) when you click **Fetch recipe** |
| `www.themealdb.com` | User-initiated recipe search and random meal lookup |
| Recipe image URLs | Optional local image download into your vault (auto-compressed to `≤ 50 KB`) |

## License

Released under the [MIT License](LICENSE).

---

## Part of the Deck Suite

A collection of local-first visual library and workflow plugins for Obsidian — vibe-coded with AI assistance.

- **[ReadDeck](https://github.com/fjordor-dev/readdeck)** — Visual book library & built-in EPUB reader
- **[WatchDeck](https://github.com/fjordor-dev/watchdeck)** — Visual movie & TV series library
- **[SpinDeck](https://github.com/fjordor-dev/spindeck)** — Visual music library & listening log
- **[RecipeDeck](https://github.com/fjordor-dev/recipedeck)** — Visual recipe library & kitchen companion
- **[PlantDeck](https://github.com/fjordor-dev/plantdeck)** — Visual indoor plant library & care tracker
- **[GameDeck](https://github.com/fjordor-dev/gamedeck)** — Visual video game library & play log
- **[CollectDeck](https://github.com/fjordor-dev/collectdeck)** — Local-first collection catalog & custom database
- **[HealthDeck](https://github.com/fjordor-dev/healthdeck)** — Local-first personal health journal & medical log
- **[ConfigDeck](https://github.com/fjordor-dev/configdeck)** — Plugin notes, profiles, secret scrubber, diffs & portable vault snapshots
