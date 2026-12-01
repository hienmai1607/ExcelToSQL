# Test suite refresh and two UI fixes (November 2026)

Many contracts and browser specs failed on a clean checkout, so real regressions could not be seen. They were gone through one by one. Each failure was either an **out-of-date test** (the product had changed on purpose and the test was never updated), now aligned with the documented behaviour, or a **real bug**, now fixed.

No SQL migration is required for this page. The Mix item deletion fix has its own migration 163, described in [Opportunity item deletion](opportunity-item-delete.md).

## Bugs fixed

| Area | Problem | Fix |
| --- | --- | --- |
| Packaging response actions (`item-review-actions.tsx`) | **Submit** appeared for Admin on an item with no PIC (clicking it only raised "Assign PIC before submitting"). It also appeared for a manager on an item already **Pending Review**. | Submit now requires an assigned PIC and an item still in Assigned, Working or Returned, consistent with Cancel. |
| Full Playwright run (`item-view-fields.ts`) | `npx playwright test` with no file filter stopped before running anything. `item-view-fields.ts` imported `costSections` through the `shipment-sections.tsx` component, which pulls in CSS that Playwright's loader can't parse. | It imports from the plain-data `shipment-model.ts`. |
| Wide dialogs (`pkg-pricing.css`, `opportunity-losses.css`, `tcb-calculator.css`, `product-grades.css`, `packaging-summary.css`) | The Pricing Calculator (and potentially TCB, Loss, Grades and Packaging Summary dialogs) could be capped at 500px wide: the generic `.dialog { max-width: 500px }` loads later in the bundle and won by import order. Pricing component cards then stacked instead of sitting side by side. | Width rules are written as `.dialog.<name>`, so they no longer depend on CSS import order. |

## Tests aligned with current behaviour

| Test | Current behaviour it now checks |
| --- | --- |
| `npd_recipe_contract`, `recipe_scope_contract` | Recipe Info always contains a Seasoning component (86b816a). On an excluded grade it has ratio 0 and no price. |
| `mix_child_others_contract` | Mix Packing is one parent rate. Legacy Mixes start from the weight-weighted child average ([TCB packing](tcb-packing-final-box-totals.md)). |
| `product_mix_contract`, `packaging_fields_web_contract`, `packaging_scope_sql_contract` | Product Category must be an active Category Master row. Tests create the category inside their rolled-back transaction. |
| `opportunity_mix_sql_contract`, `packaging_scope_sql_contract` | Excel saves send the current `template_version` (taken from `TEMPLATE_VERSIONS`). |
| `packaging_fields_web_contract`, `packaging_scope_sql_contract` | Old migrations (23–71) are no longer replayed in setUp, so the tests use today's procedures. Response layers use real top-level Packaging Types. The Opportunity grid shows a packaging response only once Approved. |
| `packaging_scope_sql_contract` | A Mix child request copies the parent's logistics (migration 86). |
| `business_deletion_contract` | Its Packaging Type fixture respects `CK_PackagingType_AutoCopyDim`. |
| `shipment.spec.ts` | Packing is entered in TCB, not the Opportunity editor. Payment term follows Margin in reading order. |
| `products.spec.ts` | Weight units come from the UoM master; Category is required. |
| `opportunity-edit.spec.ts` | The Packaging Request tab has a fixed column set; layout prefixes are checked on TCB Review. |
| `packaging-polish.spec.ts`, `compact-interactions.spec.ts`, `packaging-fields.spec.ts` | Locked types are read-only text. Packing Way labels scale between 10 and 12px. Layers are bordered sections. Review actions wrap in their cell. Saved layouts gain new columns. Managers don't approve their own PIC work. The request editor shows review actions. |
| `pkg-pricing.spec.ts` | The footer stays pinned while content scrolls, measured after its status line appears. |

## Still failing (known)

After the November 2026 architecture work, a full run gives **805 passed, 111 failed, 35 skipped** (951 tests). Every one of the 111 failed on the previous commit, compared by file and title.
- The failures are listed in `webapp/tests/quarantine.txt`. CI skips them (`QUARANTINE=1`, 840 tests run); local runs still execute them.
- Most are layout and wording assertions written for earlier versions of TCB Review, Packaging Summary, Packing Way, Pallet Master and TCB versions.
- Rewrite them spec by spec, and remove each line when its test passes. See [architecture and performance](architecture-performance-2026-11.md).

## Deployment

Deploy `webapp/dist/` built from the same commit and hard-refresh browsers. No API change or SQL migration is needed for this page.

## Verification

```powershell
$env:PYTHONPATH="core;tests/python"
python tests/python/npd_recipe_contract.py; python tests/python/recipe_scope_contract.py
python tests/python/mix_child_others_contract.py; python tests/python/product_mix_contract.py
python tests/python/opportunity_mix_sql_contract.py; python tests/python/packaging_fields_web_contract.py
python tests/python/packaging_scope_sql_contract.py; python -m unittest business_deletion_contract
cd webapp; npx.cmd playwright test tests/shipment.spec.ts tests/products.spec.ts tests/opportunity-edit.spec.ts tests/packaging-polish.spec.ts tests/compact-interactions.spec.ts tests/packaging-fields.spec.ts tests/pkg-pricing.spec.ts
```

## December 2026: TCB and Opportunity losses tests restored

The 39 skipped tests in `tcb.spec.ts`, `tcb-versions.spec.ts` and `opportunity-losses.spec.ts` were rewritten against the current TCB Review and run again. All three files pass in full: 24 + 12 + 43 tests. The skip list (`webapp/tests/quarantine.txt`) is down from 111 to 72.

**Real problems the tests found, now fixed:**
- **Packaging Summary could not be opened.** Its item-row button only appeared in the Opportunity "Packaging Responses" tab, which was removed when responses moved into the Packaging Request tab (`docs/sales-response-review.md`). The button now appears in the Packaging Request tab (`main.tsx`).
- **Process Loss "Test all" never showed a result for older-format losses.** The grid displays them converted to per-grade rows with a generated formula, but Test all sent the unconverted rows. The server's answer therefore never matched the displayed formula, and the result stayed "—". Test all now sends exactly what the grid shows (`opportunity-losses.tsx`). The server returns 14.5% for 1−(1−5%)(1−10%), which was checked in-process.
- **The validation list did not focus the named field.** Clicking a problem such as "Seasoning: ratio must be between 0 and 100%" focused the first field of the item. Recipe fields are now tagged with their problem key and marked `aria-invalid`, so the list focuses exactly the field it names (`opportunity-commercial-tabs.tsx`, `opportunity-losses.tsx`).
- **Raw Material cards were in data order.** They show beside their tree rows, but reading and Tab order were unsorted. They now follow the numeric hierarchy (`grade-tree.tsx`).

**Deliberate changes the old tests predated (documented where noted):**
- RM counts the raw share of each Level 1 recipe (RM Ratio), so RM + components + processing = product (d200d6a, `docs/tcb-packing-final-box-totals.md`).
- Every Level 1 grade has its own recipe. RM Ratio is calculated as 100 − component ratios. Oil and the typed RM Ratio are gone; fields are named per grade, e.g. "Processing ($/lbs) 0/1" (`docs/npd-recipes.md`).
- Processing with Loss = Processing ÷ grade yield, used in Line product.
- Nested processing is allowed (a7828e6).
- The first grade of a group is calculated as 100% minus its siblings.
- Prices reload explicitly after a grade or material change.
- Money shows 2 decimals. Floor/Both loading shows Floor load cost instead of Palletization.
- The old Product Loss panel became the Process Loss grid. Customer-currency totals share the USD row. Comparisons are views inside TCB Review.

Where a new expected value is a calculation, it was worked out by hand and the app matched (e.g. 2.83, 3.10 and 4.33 USD).
