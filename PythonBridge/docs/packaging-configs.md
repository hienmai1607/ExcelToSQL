# Packaging Configs (165–166)

A **Packaging Config** (`PKC-0000000001`) keeps an accepted packaging configuration of one product as a reusable record, the way a Recipe Sheet keeps an approved recipe. It gives the team a searchable set of proven packaging setups, and a response can start from one.

- **One config per product and configuration.**
  - A Single product's config covers that product. A Mix product's config covers the parent and all its children, because a Mix family is answered and accepted as one unit.
  - Each accepted response links to exactly one config.
  - When Sales accepts a response whose configuration is **identical** to an existing config of the same product, the response is linked to that config (a new *use*). No duplicate is created. Any change in configuration creates a new config.
- **Created or reused on Sales acceptance,** in the same transaction in which Sales accepts the response and it is published to the Opportunity. Team saves, manager approval and Sales returns never create or link one.
- **Configuration only.** A config holds the packaging configuration, not the request:
  - It does not show the Opportunity, customer, due date, requester, request note, the Packaging request requirements, or the workflow (stage, PIC, approver).
  - For traceability, the config shows only its source request number (**Source request PCR-…**, for users who can see Packaging Requests). It opens that request read-only.
- **Frozen.** The config stores every item row as the request dialog read it when the config was first accepted, including dimensions, layer types, prices, pallet, container and Packing Way.
  - The response view needs these rows, so they also carry the requested layer count and configuration request.
  - Later master or Opportunity changes do not alter it.
  - Each later use keeps its own snapshot, so its prices are kept too.

## When are two configurations the same?

`core/packaging_config_fingerprint.py` builds a SHA-256 **fingerprint** from the configuration only.

- **Included:**
  - layer structure (first layer and count);
  - the packaging type, outer dimensions and materials (material and quantity per unit) of each layer;
  - units per layer;
  - dimensions;
  - applicable net weight and nut density;
  - pallet material, size, stacking and max height;
  - cartons per layer and layers per pallet;
  - the selected container type and container load profiles;
  - Same config.
- **Excluded:** prices, vendors, price tiers and MOQs (they change over time), load-plan and efficiency results (they are recalculated), tare weights (derived from material masters), notes, dates, users, IDs and all request information.
- **Normalised:** numbers are rounded to 6 decimals without trailing zeros, text is trimmed and case-folded, and layers and Mix children are listed in a fixed order.
- **Mix:** the parent's configuration plus each child's, keyed by child product.
- **Scope:** fingerprints are compared only within the **same product**. The same packaging for a different product is a different config, because net weight and density change the result.
- **Database guarantee:** a unique index on (Product, Fingerprint) over canonical configs prevents duplicates even when two acceptances happen at the same moment.

## Screens

**Packaging → Packaging Configs** (`/workbench/packaging-configs`)
- **Columns:** Config, Product, Type (Single, or Mix with its number of children), Packaging layers (e.g. `I–III Primary → Tertiary`), Net weight (g), Pallet, Container, Used (number of uses and the last date), Status.
- **Search** covers the PKC number and the product code or name (Mix children included). Type and Status filters apply at once. Config, Product and Used sort by clicking the heading.
- **Status:**
  - *Active* is a canonical config.
  - *Duplicate of PKC-…* marks a config that was accepted before migration 166 and is identical to an older one. Duplicates are kept with their numbers, never merged; new identical responses use the canonical config.

**A config** (`/workbench/packaging-configs/PKC-…`) opens read-only.
- **Summary banner:** status, product, type, layers, pallet, first acceptance and number of uses.
- **Use history:** each acceptance that used the config, with its date, user, layer prices and pallet price.
- **Source request PCR-…** opens the request the config was first accepted from, read-only.
- **N other configs for this product** filters the list to that product.
- **Duplicate:** a duplicate links to its canonical config.
- **Body:** each item's **Packaging configuration** (the accepted response sections: Product Info, Packing Way, Palletization, Efficiency, container and pricing), in the same layout as the request dialog. It has no Packaging request section, no request header, and no request-derived notes (the requested layer count beside Packing Way and Annual units in Product Info).

**Start from…** (request dialog → item header; for users who can edit that response)

One dialog for copying into a response. It replaces the former separate Copy reference dialog (December 2026).
- **Two sources, chosen at the top:**
  - **Packaging Configs** (default): accepted configurations.
  - **Any saved response**: responses that are not yet accepted. These include sibling items in progress, found by PKC, request, opportunity or product.
  - Without Packaging Configs access, only saved responses are offered.
- **Same flow for both:** preview, per-section ticks, Copy, Undo.
- **Combining sources:** to take sections from different sources, copy again. Each copy keeps the source item of the sections it copied.
  - The notice lists every source and section copied, for example *Copied from PKC-…, PCR-… · PRD-… (Primary, Secondary)*.
  - **Undo copy** returns to the draft as it was before the first copy.

For Packaging Configs:
1. **Suggestions come first.** Configs of the same product come first, ordered by how well they match. Each card shows:
   - why it matches: *Same product*, *Same net weight*, *Same layers*;
   - its layers, net weight and pallet;
   - how often it has been used, and when it was last used.
   - Search by PKC number or product.
   - Duplicates are not offered; their canonical config is.
   - A config that has none of this response's sections cannot be chosen.
   - For a Mix child, the config's child of the same product is copied.
2. **Preview.** For each section (Primary … Quaternary, Palletization), the preview shows:
   - what the config has;
   - how many fields would change in the draft ("Same as draft" when nothing changes);
   - price warnings.
   - Price changes are not counted as configuration changes.
   - Untick a section to leave it unchanged. Sections the config lacks are listed as left unchanged.
3. **Copy N sections** fills the draft only.
   - Prices are looked up again in current masters, and the load plan must be recalculated.
   - A notice *Copied from … (sections)* appears, with **Undo copy**.
   - Nothing is saved until the response is saved.

**What acceptance will do**
- **Request dialog:** while a saved response is not yet accepted, its item header shows a chip:
  - **Matches PKC-… · reused on acceptance**: the saved configuration is identical.
  - **Changed from PKC-… · new config on acceptance**: it was copied from that config and then changed.
  - The chip reflects the *saved* response and updates after each save.
- **Sales review dialog:** before Sales decides, it says *identical to PKC-…; acceptance reuses it* or *acceptance creates a new config*.

**Links to a config**
- **Request dialog:** an accepted Single or Mix parent item shows its `PKC-…` number.
- **Opportunity Sales review column:** an accepted packaging response shows its `PKC-…` number.
- **Ctrl K:** typing `PKC 20` or `PKC-0000000020` opens that config.
- **Start from… → Any saved response:** responses that were accepted into a config show its PKC number, are listed first, and can be found by PKC number.

**Access**
- Page key `packaging-configs`, display only.
- **Default access:** Opportunity, Packaging and Packaging Manager users can display it.
- **Migration 165** grants display to every role that can see Packaging Requests or Opportunities. Administrators can change it in User role.
- The page grants no workflow scope.
- **Start from…** requires the same rights as editing that response.

## Data and SQL

Migration `sql/165_packaging_config.sql` (requires 164 and 159):
- **Table** `dbo.PackagingConfig`:
  - `ConfigNumber` is computed.
  - Columns: `RequestItemID` (unique; the response it was first accepted from), `RequestID`, `OpportunityItemID`, `ProductID`, product code and name, `ConfigType` (`Single`/`Mix`), `ChildCount`, `SnapshotJSON`, `SnapshotOrigin` (`Acceptance`/`Migration`), `SnapshotCapturedAt`, `AcceptedBy`, `AcceptedAt` and `RowVersion`.
- **Backfill:** every response already accepted gets a config, numbered in acceptance order. Its snapshot is captured from the approved (locked) rows the first time it is needed.
- **Page permission:** grants `packaging-configs` display as described under Access.

Migration `sql/166_packaging_config_reuse.sql` (requires 165):
- **`dbo.PackagingConfig.Fingerprint`** (`CHAR(64)`) and **`DuplicateOfConfigID`**.
  - A unique filtered index covers (`ProductID`, `Fingerprint`) where the config is not a duplicate.
- **Table `dbo.PackagingConfigUsage`:** one row per accepted response (Single product or Mix parent).
  - Columns: `ConfigID`, `RequestItemID` (unique), `RequestID`, `OpportunityItemID`, `SnapshotJSON` (that response, with its prices), `AcceptedBy`, `AcceptedAt`.
  - Backfill: one usage per existing config.
- **`dbo.usp_PackagingConfig_Capture`** (`@RequestItemID, @ActorID, @SnapshotJSON, @Fingerprint`) runs inside the Sales acceptance transaction.
  - It refuses a response that is not Approved, a Mix child and an invalid fingerprint.
  - It links to the product's canonical config with that fingerprint, or creates one, and always adds the usage.
  - It returns `ID, ConfigNumber, Reused`.
  - `UPDLOCK, HOLDLOCK` on the (Product, Fingerprint) seek serializes concurrent acceptances of the same configuration.
- **`dbo.usp_PackagingConfig_SetFingerprint`** fingerprints a config accepted before 166. If an older canonical config of the same product is identical, the new one becomes its duplicate.
- **`dbo.usp_PackagingConfig_SetSnapshot`** fills a migrated config's snapshot once, and its usage's.
- **Filling existing fingerprints:**
  - The API fills them per product the first time that product is matched or accepted.
  - `python scripts/packaging_config_fingerprints.py` fills all of them at once and reports duplicates. It is rerunnable and exits with 1 if any config could not be fingerprinted.
  - On the desktop `test` database it reported 23 configs, all fingerprinted, with 9 flagged as duplicates (repeated QA runs of products 645–648, e.g. PKC-0000000016 and PKC-0000000020 are identical to PKC-0000000012).

How acceptance links the config (`core/sales_response_review.py`):
1. **Before the lock:**
   - The family is read with the request editor's own reader (`request_views.item_read`).
   - Older configs of the product are fingerprinted.
2. **Inside the transaction:**
   - The snapshot's item RowVersions must equal the locked family's versions. Otherwise the result is `409 The packaging family changed. Refresh before reviewing.` and nothing is published.
   - The capture procedure links or creates the config.
3. **The reply** includes `PackagingConfig: "PKC-…"` and `PackagingConfigReused`. The NPD audit entry for the Sales decision records both.

API:
- **`GET /api/packaging-configs`** takes:
  - `search`, `config_type` and `status` (`Active`/`Duplicate`);
  - `product_id`, `page` and `page_size` (up to 200);
  - `sort`: `ConfigNumber`, `ProductCode`, `ProductName`, `AcceptedAt`, `LastUsedAt` or `UsageCount`, each `:asc` or `:desc`.
- **Request editor:** reads the same status together with its items (`GET /api/packaging/requests?…&config_match=true` adds `PackagingConfigMatch` to each Single/Mix parent row), so it does not read the request twice.
- **`GET /api/packaging-configs/match?request_id=`** returns, per Single product or Mix parent, `Linked` (accepted), `Matches`, `Changed` or `New`, with the config number.
  - *Changed* comes from the sections the response copied (`ReferenceSetupJSON` source items).
  - Users without draft access (Sales) get results only for responses awaiting Sales or accepted.
- **`GET /api/packaging-configs/{PKC-…}`** returns `{config, items, usages}`. Of the request, only `config.RequestNumber` is returned, for the source link.
- **`GET /api/packaging/items/{id}/config-suggestions?search=&start=&layers=`** returns ranked configs for one response, each with `SourceItemID`, `Reasons` and `sections`.
  - The picker previews with the existing `POST /api/packaging/items/{id}/copy-references/preview`.
- **Snapshot format:** snapshots are stored as `{"Version": 2, "Items": [...]}`. Older desktop snapshots (Version 1) also hold a `Request` block, which is ignored.
- **Before migration 166:**
  - The config endpoints return `503`.
  - Request, Sales review and saved-response reads omit the PKC numbers.
  - Start from… offers saved responses only.

## Deployment

1. Back up the database and stop the API.
2. Apply migrations through 164 if needed, then run `sql/165_packaging_config.sql` and `sql/166_packaging_config_reuse.sql` with `sqlcmd -S <server> -E -C -d <db> -b -i <file>`. Both are rerunnable.
3. Deploy `core/`, `scripts/` and `webapp/dist/` from the same commit and restart the API (all workers).
4. Optional: `python scripts/packaging_config_fingerprints.py --username <an active Admin>` to fingerprint all existing configs and list duplicates now, rather than lazily.
5. Users hard-refresh.

## Verification

```powershell
python -W ignore tests/python/sales_response_review_contract.py   # 6 Packaging Config tests (rollback-only)
python -W ignore scripts/packaging_config_fingerprints.py
cd webapp; npx.cmd playwright test tests/packaging-configs.spec.ts tests/packaging-config-use.spec.ts tests/sales-response-review.spec.ts
```

- **Python** (`sales_response_review_contract.py`):
  - An unchanged family reuses the canonical config: no new config row, a new usage with its own snapshot, and the Sales review shows that number.
  - A changed family creates a new Mix config, with the parent first, all children in the snapshot, every item Approved and a fingerprint stored.
  - The match endpoint reports *Matches* before acceptance and *Linked* after.
  - A Return links nothing.
  - The capture procedure refuses unaccepted responses, Mix children and invalid fingerprints.
- **Fingerprint stability:** on the desktop data, fingerprints were identical when computed from the live rows and from the stored JSON snapshots (23 of 23).
- **Playwright:**
  - `packaging-configs.spec.ts`: the list with Active/Duplicate status and usage, a config with its use history, the product filter and Ctrl K.
  - `packaging-config-use.spec.ts`: suggestion reasons, the per-section preview, copy and save with section provenance, Undo, and the Matches and Changed chips.
  - `sales-response-review.spec.ts`: the reuse note before acceptance.
