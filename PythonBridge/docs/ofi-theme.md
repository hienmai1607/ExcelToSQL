# ofi theme and dark mode (December 2026)

The workbench uses the ofi brand colours and offers Light, Dark and System themes. This covers the UX plan: step 1 (design tokens and theme), step 2 (tables and read-only states), step 3 (navigation) and step 4 (density and dialogs).

## What users see
- **Brand.** Colours come from the ofi logo: plum `#860064` and orange `#F88D2B`.
  - The sidebar and sign-in card show the ofi logo in place of the "P" tile.
  - Plum is used for actions, links and selection.
  - Orange is only a highlight, such as the active page marker. It is never used as text on a light surface.
- **Light sidebar.** The active page has a soft plum background, plum text and an orange marker. In dark mode the sidebar is a dark surface and the logo sits on a white tile.
- **Theme choice.** At the bottom of the sidebar, *Colour theme* offers Light, Dark or System.
  - **System** follows Windows and switches live when Windows changes.
  - The choice is saved in the user's profile. Profiles saved before this change keep their previous dark/light setting.
  - The sign-in page follows Windows until the profile has loaded.
- **Status colours keep one meaning:** green for success (Active, Approved, Completed), amber for warnings, red for errors and blue for information. Draft is neutral grey.
- **Text.** Small text is one pixel larger: 11–13 px instead of 10–12 px, so tables and fields read at 13 px. Page and dialog titles are 20 px. Fields show a plum focus ring.

## Tables (step 2)
- **One header style.** Every table, including the Recipe Sheet ingredient and Details level tables (previously solid plum), has a light header with muted text.
- **Lists use the screen.** A list page without a details section below it (Products, Customers, masters, Recipe Sheets…) lets its table grow to the bottom of the screen, ending above the assistant button. Opportunities and Packaging Requests, which open details under the list, keep the half-height list.
- **Cut-off text on hover.** When a table cell's text is cut off (…), hovering shows the full text. One listener (`src/truncation-titles.ts`) does this for every table. It never replaces a tooltip a screen sets itself, and it updates when the text changes.
- **Even digits.** Table cells use tabular figures, so numbers line up in columns.
- **Read-only Recipe Sheets** show a note explaining why the sheet can't be edited, and their values read as plain text instead of disabled boxes:
  - Approved: add a new version from its Recipe Request.
  - Submitted: read-only until the manager returns it.
  - View-only, or not the sheet's PIC.

## Navigation (step 3)
- **Ctrl K (⌘K on Mac), or the *Search…* box under the logo**, opens one search for pages and records.
  - **Pages:** type part of a page name. Word starts rank first, so `ingp` finds *Ingredient Pricing*. Only pages the user may open are listed.
  - **Records:** type a number to open the record directly: `OPP-2026-10373` opens that Opportunity; `RCP-28373` or `RCP 28373` opens that Recipe Sheet.
  - **Empty search** lists favourites, then recently opened pages, then all pages.
  - **Keys:** Up/Down move, Enter opens, Esc closes. Opening goes through the normal address and unsaved-changes guard.
- **Favourites.** Hovering a page in the sidebar shows a star. Starred pages appear in a *Favourites* group at the top of the sidebar and first in the search. Favourites are saved in the user's profile (`favourites`, up to 20 page keys), so they follow the user to other computers.
- **Collapsible groups.** Clicking a group title (Packaging, NPD / R&D, …) folds its pages away and shows how many it holds. The group of the page being viewed always stays open. Folded groups are remembered in that browser only. In the narrow icon rail every page stays visible.

## Density and dialogs (step 4)
- **Density.** Below *Colour theme*, *Density* offers **Comfortable** (default) or **Compact**.
  - Compact halves the top and bottom padding of table rows (10 → 5 px), uses 12 px cell text, and tightens fields and chips. It suits long, wide lists.
  - Screens that size their own grids, such as the Recipe Sheet tables and the Process Loss grid, keep their layout.
  - The choice is saved in the profile (`density`).
- **Dialog headers stay visible.** A long dialog keeps its title and close button at the top while its content scrolls. Action bars already stayed at the bottom.
- **Notifications** already float above the page as pop-overs, so they never push a form's content. They use the theme's status colours.

## Field typography standard (consistency pass)
An automated audit of every page, and the first Edit and New dialog on each, found these inconsistencies:
- **Captions:** up to four styles in one form (12/13 px, weight 500/600) and a shrunken 11.8 px in packaging response cards.
- **Values:** some bold and some not, because form controls inherit the caption's weight through `font: inherit`.
- **Gaps:** 4–9 px between caption and box, so fields in one row did not line up.
- **Cut-off values:** values hidden with no way to read them.
- **Empty space:** a Shelf life field at the browser's default width.

One standard now applies everywhere:
- **Caption:** 12 px, weight 600, muted colour, 16 px line height, 6 px above its box. This is the base `label` rule in `style.css`; per-screen size, weight and gap overrides were removed from 25 rules.
- **Value:** 13 px, regular weight (400), text colour, for every input, drop-down and text area (`theme.css`).
- **Checkbox and radio options** read as normal 13 px text: they are choices, not captions.
- **Stand-alone captions** (for example *Grades*) look like every other caption.
- **Packing Way layer cards** reserve two caption lines, so boxes line up across layers even when a caption wraps.
- **Cut-off values:** a drop-down or text box too narrow for its value shows the full value as a tooltip on hover and on keyboard focus (`truncation-titles.ts`). Port of Entry is wider.
- **Exceptions:** dense widgets that size their own text keep it: the load planner, grade tree cards and the Process Loss grid.

When adding a form, use a plain `<label>` around the caption and control. Don't set font size, weight or gap on it.

## Packing Way tables (request and response)
Packing Way layers are now tables instead of one box per layer: one row per layer, one column per field, and each caption once in the header. In the boxes, labels repeated four times, wrapped onto two lines, cut values off, and did not line up across layers.
- **Request** (Opportunity editor; read-only in the Packaging request): Layer · Units · Type · Transparent / opaque · Recyclable requirement · Recycled content · Metalized / aluminum · Special comments.
  - Read only, the Type column is titled *Requested type*.
- **Response** (Packaging response): Layer · Units · Net weight (g) · Gross weight (g) · Dimension · Type (with its master edit and Pricing Calculator buttons) · MOQ Unit · Price per Unit.
  - The currency follows the price.
- **Layer badge.** The layer column shows the badge I–IV and the layer name on the layer's tint. Every layer after Primary shows its count as "× n"; the final layer is a fixed "× 1".
- **No horizontal scroll bar.** Columns have fixed proportional widths (`table-layout: fixed`), so the table always fits its space. A value too long for its column shows in full on hover. Below 900 px each row becomes a stacked card with the caption beside each value.
- **Unchanged.** Field names for screen readers ("Primary Type", "No of Secondary Unit", "Tertiary net weight (g)", …) and every save and validation rule. Rows are named "Primary packaging requirements" / "Primary packaging response".
- The narrow tabbed layout (`compact`) still shows one layer at a time.

## Faster entry (UX round 2)
- **Searchable drop-downs.** A drop-down with 10 or more choices (types, products, ports, ingredients, …) opens a search panel instead of the browser list. The panel is at least 320 px wide, so long names are readable.
  - **Opening:** click it, or start typing while it has focus.
  - **Searching:** any part of the name or code matches; several words must all match.
  - **Choosing:** Up/Down move, Enter or click chooses, Esc closes without changing the value.
  - **Display:** choices shaped "CODE — Name" show the name first and the code in small text.
  - **Unchanged:** the real drop-down stays in the page, so saving, validation, keyboard focus and screen readers work as before.
  - **Exceptions:** short drop-downs and touch screens keep the browser's own list. A screen can opt out with `data-native-select` (`src/select-search.ts`).
- **Number boxes show thousand separators** (12,000) when not being edited, and plain digits while typing. This covers the Opportunity editor's exchange rate, net weight, annual units and shelf price, matching the boxes that already did this. The saved value is unchanged; a pasted "12,000" is read as 12000 (`GroupedInput` in `src/numeric-input.tsx`).
- **Disabled saves say why.** Beside a disabled *Review & save* or *Save sheet*, a short note gives the reason. It is also the button's tooltip. The editors covered are Opportunity, Packaging response, Customers, masters, Product Mix and Recipe Sheet. Reasons:
  - No changes yet.
  - The last save result is unknown. Refresh before saving again.
  - No Products are available for this Customer.
  - This response is read-only for you.
  - Nothing to save yet.

  Busy and loading states show no note, since they pass on their own (`blockedReason` and `SaveHint` in `src/ui.tsx`).
- **Labelled page toolbars.** The icon buttons beside page titles show a word: **Refresh · Layout · Sort · Excel** (and *Save layout*). They are in that order on every page. On phones they return to icons only.

## Editing comfort (UX round 3)
- **Open-views trail.** The trail under a dialog's actions ("Opportunities List › Edit Opportunity") now uses readable names for every page, for example *Recipe Sheets List* instead of "recipe-sheets List". Pages added later get a readable name from their address. It is quiet text rather than a floating box. List pages keep 80 px of room at the bottom, so the assistant button never covers the last row or the pager.
- **Unsaved changes.** An editor with changes shows **● Unsaved changes** beside its title (the `dirty` option of `Modal` in `src/ui.tsx`). This covers the Opportunity, Packaging request, Packaging response, Customer, master and Recipe Sheet editors.
- **Ctrl+S / ⌘S** in any dialog presses that dialog's enabled save button (*Review & save*, *Save sheet*, …), so its review step and every rule still apply. The browser's "Save page" dialog never opens.
- **Page size.** Every list already starts at 25 rows and remembers each user's own choice from *Per page*. The Opportunity change log shows 50, since it is a history. Smaller pages seen on some lists are users' saved choices.
- **Loading.** A list that is loading shows a thin plum bar moving along its top; rows already shown stay visible, dimmed. With reduced motion turned on, the bar is static.
- **Empty results.** One look everywhere: the message, a hint and, on Opportunities and Packaging Requests, a **Clear filters** button when filters hide rows. It does the same as the filter bar's *Clear* (`EmptyState` in `src/ui.tsx`).

## How it works
- **`webapp/src/tokens.css`** is imported first.
  - It defines every colour, text size, spacing, radius and shadow as variables.
  - It holds light values on `:root` and dark values on `:root[data-theme='dark']`, with an operating-system fallback before the profile loads.
  - Old variable names (`--accent`, `--muted`, `--display-ink`, …) are aliases, so existing rules keep working.
- **The page stylesheets refer only to tokens.** About 430 hard-coded colours were mapped by colour family, lightness and use (background, border, text). The old `[data-theme=dark]` colour overrides were removed; the dark token values replace them.
  - What remains hard-coded: neutral shadows; the Stage Summary rainbow and the 3D load-planner colours, which are data visualisation and the same in both themes; and the sidebar rules that `theme.css` overrides.
- **`webapp/src/theme.css`** is loaded after the page stylesheets. It covers the sidebar, logo, headings, focus ring, Draft chip and the theme choice.
- **When adding styles,** use the tokens (`var(--surface)`, `var(--text-muted)`, `var(--primary)`, `var(--success-soft)`, …) rather than colour codes. Then dark mode works without extra rules.
- **Logo:** `webapp/src/assets/ofi-logo.png`, 7 KB, cropped from the brand logo without the tagline.
- **Profile settings:** `theme` (`light`, `dark`, `system`; empty = use the earlier `dark` flag), `density` (`comfortable`, `compact`) and `favourites` in `core/preferences_api.py` and `webapp/src/profile.tsx`.
- **Navigation code:** `webapp/src/command-palette.tsx` (search) and `webapp/src/workspace-sidebar.tsx` (favourites, groups, Ctrl K).

## Migration and deployment
No SQL migration is required. The profile JSON gains optional `theme`, `density` and `favourites` values.
1. Deploy `core/` and `webapp/dist/` from the same commit; the API must accept the new setting.
2. Restart the API, including its worker processes.
3. Users hard-refresh.

## Verification
```powershell
cd webapp
npm.cmd run build
npx.cmd playwright test tests/profile.spec.ts tests/theme.spec.ts tests/navigation.spec.ts
```
Checked on the desktop in Chrome, in light and dark, at 1366 and 1920 px with no horizontal overflow:
- the sign-in page
- Opportunities and their details, TCB Review and Stage Summary
- Recipe Sheet (Details and Full view)
- Products, Packaging Requests, Ingredients Master and Customers
