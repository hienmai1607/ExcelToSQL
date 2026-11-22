# Architecture and performance improvements (November 2026)

These changes follow an architecture review focused on growth: more users, more data, and long-term maintenance. Each change was measured on the desktop `test` database before and after. Scripts and commands are listed under Verification.

## Results

| Area | Before | After | Change |
|---|---|---|---|
| Delete-icon eligibility check (one page, 25 Draft items) | 8,934 ms; 7,261 JSON documents parsed | 470 ms; 0 parsed | 19× faster |
| Opportunity editor lookups (desktop data: 6 Customers, 21 Products) | 32.8 KB with every Customer's Products | 23.6–27.4 KB per Customer (about 23.6 KB is Customers, ports, pallets and types) | −16 % to −28 % today; the Product part grows with one Customer, not the whole catalog |
| First-load JavaScript | 961 KB (282 KB gzip), one file | 671 KB (201 KB gzip) entry plus 15 page chunks loaded on first use; CSS byte-identical | −30 % raw, −29 % gzip |
| Recipe Sheet pricing (every automatic preview, save and review) | read every active ingredient price | reads only prices of the sheet's ingredients plus pinned prices | grows with the sheet, not the price master |
| Two NPD users saving different recipe items | second waits for the first (one global lock) | 0.0 s wait; same item and master edits still serialize | parallel saves |
| Playwright suite | 788 passed / 112 failed / 35 skipped; could not run as one suite | 805 passed / 111 failed / 35 skipped (951 tests), no new failures; the 111 are quarantined in CI | +17 passing (new tests), 1 old failure fixed |
| Automated checks | none; the full UI suite could not even load in one run | CI workflow: formatting, type-check + build, 52 database-free contracts (345 tests), Playwright in 3 shards | regressions visible on every push |
| Longest source line (readability) | 9,365 characters | 416 characters (Prettier, 120 columns) | compiled output unchanged |
| Links to screens | none (one address for everything) | `/workbench/<page>/<record>` for every page, Opportunities and Recipe Sheets | bookmark, share, refresh, Back/Forward |

## What changed

### Delete-icon check (`core/business_deletion_api.py`)
To show a delete icon, the API proves no saved business JSON references the record. Before, it read every JSON column of every table into Python and parsed each document.
- SQL Server now keeps only documents containing one of the candidate IDs' digits, using a binary-collation `CHARINDEX` so no linguistic comparison is done. Python then applies the same exact `json_reference` rules to those few documents.
- Any JSON reference to an ID contains its digits (`7`, `"7"`, `"7.0"`, `"0007"`), so no reference can be missed.
- The final delete repeats the full check inside its transaction, as before.

### Opportunity lookups (`core/main.py`, `webapp/src/opportunity-create.tsx`)
`GET /api/opportunity/lookups?customer_id=N` returns only that Customer's Products, Mix children and unready Mixes; `0` means no Customer has been chosen yet. Customers, ports, pallets and packaging types are unchanged. Without the parameter, the response is unchanged for other callers.

The editor requests its own Customer and reloads quietly when the Customer changes; only the first load shows the loading state.

### Page-level code loading (`webapp/src/lazy-component.tsx`, `main.tsx`, `vite.config.ts`)
Workspace pages and the large Opportunity dialogs load on first use:
- **Pages:** NPD, masters, administration, requests, Local AI.
- **Dialogs:** TCB Review, the Opportunity editor, Excel, Packaging Summary, Changes, the linked request and recipe viewers.

Each lazy component has its own invisible Suspense boundary, so the screen around it keeps its state.

**Stylesheet order is preserved exactly.** The cascade is order-sensitive. With pages loaded lazily, the stylesheets of those pages would move after the global overrides. That happened in a first attempt and broke three layouts.
- `src/styles.ts` imports every stylesheet first, in the order measured from the single-bundle build before code-splitting.
- `build.cssCodeSplit=false` keeps one CSS file.
- The built CSS is byte-for-byte identical to the pre-split build, with the same file hash.
- **When adding a stylesheet,** add it to `styles.ts` at the position matching its module.

### Formatting (`.prettierrc.json`, `npm run format`, `npm run format:check`)
Prettier 3.10.1 (pinned) formats `src/` and `tests/` at 120 columns, with single quotes and no bracket spacing; line endings follow the file (`auto`). Stylesheets are excluded until the CSS is consolidated.
- The one-time pass was mechanical. The compiled JavaScript is identical except that a few text runs are split into adjacent pieces (`"Per page "` becomes `"Per page"` + `" "`), which renders the same text.
- CI fails if a file is not formatted. Run `npm run format` before committing.

### Screen addresses (`src/route.ts`, `main.tsx`, `npd.tsx`, `workspace-sidebar.tsx`, `core/main.py`)
- **Every page has an address**, `/workbench/<page>`. Switching pages updates it, and Back/Forward switch pages. The existing unsaved-changes guard (`bridge:navigate`) can still refuse to leave, in which case the address is restored.
- **Only pages the user can open are accepted.** The address check uses the same list as the navigation (`navigationGroups` / `navigablePage`). Any other page in the address falls back to the user's own page.
- **`/workbench/opportunities/<number>`** opens that Opportunity's details. Opening or closing details updates the address, so Back closes them. An unknown or inaccessible number shows a message and returns to the list.
- **`/workbench/recipe-sheets/RCP-<id>`** and **`/workbench/recipe-requests/RCP-<id>`** open that sheet on the respective page. A sheet opened from a Recipe Request gets the Recipe Requests address; closing it, or pressing Back, returns to the request. Sheet numbers are `RCP-` plus the zero-padded ID.
- **The API serves page addresses.** `WorkbenchFiles` returns `index.html` for paths without a file, so a bookmarked or refreshed address works. Missing assets with an extension still return 404.

### Recipe pricing reads (`core/npd_api.py` `all_prices`)
A sheet's calculation reads active prices only for its ingredients and for any price a line has pinned, so a stale selection is still explained exactly as before.

### NPD locking (`core/npd_api.py` `transaction`)
- **Master and request-level writes** (ingredients, prices, Default Recipes, request create, assignment, close) hold `NPDWorkspace` exclusively, as before.
- **Recipe Sheet create, save and review** hold `NPDWorkspace` shared plus an exclusive `NPDRequestItem:<id>` lock.

So different items save in parallel, the same item still serializes, and master changes never happen in the middle of a sheet calculation. Locks are always taken workspace-first, so they cannot deadlock.

### Continuous integration (`.github/workflows/pythonbridge-ci.yml`)
Windows runners matching local development run three jobs:
- `npm ci` and `npm run build` (type-check plus Vite build);
- the database-free Python contracts listed in `tests/python/ci_contracts.txt`;
- Playwright in three shards.

Tests already failing before this work are listed in `webapp/tests/quarantine.txt` and skipped only when `QUARANTINE=1`. Local runs still execute everything. Remove a line from that file when its test is fixed.

## Deployment

No SQL migration is required. Deploy `core/` and `webapp/dist/` from the same commit, restart the API including its worker processes, and have users hard-refresh. The API restart is needed for page addresses to work after a refresh. CI runs on GitHub after the commit is pushed.

## Verification

```powershell
python tests/python/npd_lock_contract.py                 # parallel items, serialized item/master (desktop DB)
python tests/python/npd_lock_contract.py --measure       # prints the wait times above
python -m unittest business_deletion_contract opportunity_item_delete_contract   # PYTHONPATH=core;tests/python
cd webapp; npx.cmd playwright test tests/opportunity-create.spec.ts -g "for its Customer only"
npx.cmd playwright test tests/routes.spec.ts        # page and record addresses, Back/Forward, fallback
npm.cmd run format:check                             # formatting
```

Follow-up: the Opportunity editor's fields are now sized by content; see [field sizing](opportunity-editor-field-sizing.md).
