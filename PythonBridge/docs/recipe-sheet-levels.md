# Recipe Sheet processing levels

Details contains a separate recipe for each retained captured Level 1 nut grade. Each nut has a final blend percentage and sequential processing levels. Each level totals 100%; its first row is the raw nut or preceding level output, and that row is display-only: it always takes 100% minus the ingredient lines. Output names are entered manually. The nut selector, blend ratio and each level output header use compact inline controls. Remove nut is not shown; each level has a Process Type and Loss (see below). Explanatory notes use info icons.

Full view expands every previous-level input, multiplies all level ratios and the nut blend percentage, and combines repeated Ingredient IDs into one priced row. Raw nut grades remain separate. Pricing, vendor, notes, direct prices and existing loss/buffer inputs remain in Full view. Identities and ratios are derived from Details by the API.

Example: 40% Cashews, 96% raw at Level 1 and 94.22% previous output at Level 2 contributes 36.18048% raw Cashews. Oil added at both levels contributes both weighted amounts to one oil row.

Existing flat sheets remain usable. Details setup initializes equivalent one-level recipes; users can name outputs and add further levels. Process names are no longer required; previously captured names remain compatible with saved snapshots. Pricing metadata is retained by GradePath or IngredientID. Six-place ratio serialization rounding is reconciled only for complete recipes.

Details are captured in CalculationJSON.RecipeDetails and copied into new revisions. The API validates and derives Full lines on preview, save, submission and approval. Draft permits incomplete levels; Price Ready and Final require complete levels. Existing return, manager approval and Sales acceptance rules remain in place. Loss/buffer behavior is unchanged.

Deployment: updated core and webapp/dist, restart API, refresh browser. No SQL migration is required for this change.


## Level Process Type and loss

Each level header has **Process type** (active Process Type Master entries) and **Loss (%)** to the right of Output name.

- Choosing a Process Type applies its default Loss for that nut: the row for the nut's exact captured grade (RawGradeID) wins; otherwise the "All grades" row; otherwise the Process Type Master's own Loss %; otherwise 0%. The loss stays editable, and changing the Process Type re-applies its default. If the Process Type has a [Default Recipe](process-default-recipe.md), it fills the level's ingredient lines.
- **Loss (%) per line.** Details shows a Loss (%) column on every line, including line 1 (the nut or previous-level output). A line follows the level Loss until it is edited; an edited line is highlighted, keeps its value when the level Loss changes, and has a reset icon that returns it to the level Loss.
- Each line entering a level is divided by its own yield. Line 1 carries the earlier output, so earlier material compounds through Line 1 of every later level, while a Level 2 ingredient is divided only by its own Level 2 yield. Example: Level 1 at 5% with Cashews 90% gives Buffer 90 / 0.95 = 94.74%; with Sunflower oil 10% overridden to 20% loss, its Buffer is 10 / 0.80 = 12.5%.
- **Full view:** Ingredient Loss (%) is display-only and shows each line's combined loss, (1 − Ratio / Buffer) × 100. Repeated ingredients are combined. Buffer Ratio (%) defaults to the calculated value and is editable. A manual buffer is highlighted, keeps its value when Details change, and can be reset to the calculated value; its tooltip shows the calculated value. Buffers drive Total Qty, pricing tiers and Cost of FG with Buffer, and must not be below the line ratio.
- **Footer:** Loss by weight (%) covers the whole recipe, including nut buffers.
- **TCB:** the loss published as the default Seasoning Process Loss excludes nut-line buffers, because TCB applies its own raw-grade process losses. For sheets without level losses this equals the previous value.

Flat sheets with no Details keep their previous behaviour: Ingredient Loss is editable on ingredient lines and Buffer is calculated. Existing Details without a Process Type have 0% loss, so their ratios and prices are unchanged.

Storage: `ProcessTypeID`/`LossPct` per level and optional per-line overrides (`BaseLossPct` for line 1, `LossPct` per ingredient; empty means "follows the level") in CalculationJSON.RecipeDetails, and an optional `BufferRatioPct` per line in LinesJSON. The calculation adds `LossByWeightPct` and `CalculatedBufferRatio`. No SQL migration is required. Deploy `core` and `webapp/dist`, then restart the API.

Checks: `python tests/python/recipe_level_loss_contract.py`, `python tests/python/process_default_recipe_contract.py`, `webapp/tests/recipe-levels.spec.ts`.

## Final Process view

Recipe Sheets with Details have a third tab, **Final Process**, next to Details and Full view. It lists only what enters the **last level** of each nut, using the same columns and price controls as Full view.

- **Ratios are % of the finished recipe.** Each line is weighted by its nut's blend ratio, so the table totals 100% like Full view.
- **One line per nut:**
  - A nut with a single level shows its raw grade, the same line as in Full view (prices stay editable there).
  - A nut with more levels shows the previous level's output (its Output name, or Process type + grade), marked "Level k output". Its VND and USD price per kg are a display-only **rolled-up cost** of the earlier levels: each input of a level is divided by its yield, then weighted by its ratio, level by level. The cost is "—" when any earlier price is missing.
- **Ingredients of the last level are combined** across nuts (one line per ingredient). Their price, vendor and note controls are the Full view line's, so a change in either view is the same change.
- Loss (%) and Buffer Ratio (%) show the last level only: the output line uses the last level's Line 1 loss, and a combined ingredient shows (1 − Ratio / Buffer) × 100. Total Qty is Buffer × the estimated MT.
- The view adds nothing to the saved sheet; it is computed in the browser from the Details and the current prices (`finalProcessRows` in `webapp/src/recipe-levels.ts`).

No SQL migration and no API change are required. Deploy `webapp/dist` and hard-refresh.

Checks: `npx.cmd playwright test tests/recipe-levels.spec.ts -g "Final Process"`.
