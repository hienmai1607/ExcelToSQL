"""Overview report (docs/overview-report.md). Step rules on made-up rows, then a read of the desktop test DB.
Read-only: nothing is written.

  python tests/python/overview_desktop_contract.py
"""
import json
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "core"))
import overview_api as o  # noqa: E402
import work_status as w  # noqa: E402
from datetime import date  # noqa: E402


def row(stage="Draft", **summary):
    return {"ItemStage": stage, "StageSummaryJSON": json.dumps(summary)}


def states(item):
    return {k: v["state"] for k, v in w.item_steps(item)[0].items()}


class Steps(unittest.TestCase):
    def test_a_new_item_has_everything_open_and_no_recipe(self):
        s = states(row())
        self.assertEqual(s["review"], "open")
        self.assertEqual({s[k] for k in s if k.startswith("rcp-")}, {"na"})
        self.assertEqual(s["result"], "open")

    def test_packaging_steps_follow_the_request(self):
        s = states(row(PackagingStage="Pending Review", RequestNumber="PCR-1", PIC="pic", ProductReviewComplete=True))
        self.assertEqual([s[k] for k in ("review", "pkg-requested", "pkg-pic", "pkg-submitted", "pkg-approved")],
                         ["done", "done", "done", "done", "open"])
        returned, _ = w.item_steps(row(PackagingStage="Returned", RequestNumber="PCR-1", PIC="pic"))
        self.assertTrue(returned["pkg-approved"].get("blocked"))
        self.assertEqual(w.waiting_on("Draft", returned, "Returned")[:2], ["Sales", "Packaging team"])
        awaiting, _ = w.item_steps(row(PackagingStage="Awaiting Sales", RequestNumber="PCR-1", PIC="pic", ProductReviewComplete=True))
        self.assertEqual(w.waiting_on("Draft", awaiting, "Awaiting Sales")[0], "Sales")

    def test_recipe_steps_count_only_when_needed(self):
        s = states(row(Recipe={"Required": True, "Requested": True, "Assigned": True, "Submitted": False}))
        self.assertEqual([s[k] for k in ("rcp-requested", "rcp-pic", "rcp-submitted", "rcp-approved")], ["done", "done", "open", "open"])
        self.assertEqual(s["tcb-review"], "open")

    def test_stopped_and_proposed_items_are_not_held_back(self):
        self.assertEqual(set(states(row("Canceled")).values()), {"na"})
        proposed = states(row("Proposed"))
        self.assertEqual(proposed["proposed"], "done")
        self.assertEqual(proposed["result"], "open")
        self.assertEqual(proposed["pkg-requested"], "na")
        awarded = states(row("Awarded"))
        self.assertEqual((awarded["proposed"], awarded["result"]), ("done", "done"))
        self.assertEqual(w.waiting_on("Awarded", w.item_steps(row("Awarded"))[0], ""), [])
        self.assertEqual(w.waiting_on("On hold", w.item_steps(row("On hold"))[0], ""), ["On hold"])

    def test_item_status_from_the_evidence(self):
        status = lambda stage="Draft", **summary: w.describe({**row(stage, **summary), "BidClose": "2099-01-01"})["status"]
        self.assertEqual(status(), "Not started")
        self.assertEqual(status(ProductReviewComplete=True), "In work")
        ready = dict(ProductReviewComplete=True, PackagingStage="Approved", RequestNumber="PCR-1", PIC="pic",
                     TCBEntriesComplete=True, TCBReviewComplete=True)
        self.assertEqual(status(**ready), "Ready to propose")
        # A recipe still to approve keeps it in work.
        self.assertEqual(status(**ready, Recipe={"Required": True, "Requested": True}), "In work")
        for stage in ("Proposed", "On hold", "Awarded", "Lost", "Abandoned", "Canceled"):
            self.assertEqual(status(stage, **ready), stage)
        self.assertEqual(status("In progress", **ready), "Ready to propose")

    def test_late_only_while_the_work_runs(self):
        today = date(2026, 12, 19)
        self.assertTrue(w.is_late("In work", "2026-12-18", today))
        self.assertTrue(w.is_late("Ready to propose", date(2026, 1, 1), today))
        self.assertFalse(w.is_late("In work", "2026-12-19", today))
        self.assertFalse(w.is_late("Proposed", "2020-01-01", today))
        self.assertFalse(w.is_late("On hold", "2020-01-01", today))
        self.assertFalse(w.is_late("In work", None, today))

    def test_opportunity_status(self):
        s = w.opportunity_status
        self.assertEqual(s("Draft", ["In work", "Awarded"]), ("In work", ""))
        self.assertEqual(s("Draft", ["In work", "Ready to propose"]), ("In work", "1 of 2 ready"))
        self.assertEqual(s("Draft", ["Not started", "Proposed", "On hold"]), ("Not started", "1 of 2 ready, 1 on hold"))
        self.assertEqual(s("Draft", ["Ready to propose", "Proposed"]), ("Ready to propose", "1 proposed"))
        self.assertEqual(s("Draft", ["Proposed", "Lost"]), ("Proposed", ""))
        self.assertEqual(s("Closed", ["Lost", "Awarded"]), ("Awarded", "1 awarded, 1 lost"))
        self.assertEqual(s("Closed", ["Lost", "Canceled"]), ("Lost", ""))
        self.assertEqual(s("On hold", ["In work"]), ("On hold", ""))
        self.assertEqual(s("Draft", ["On hold", "Awarded"]), ("On hold", ""))
        self.assertEqual(s("Draft", []), ("No items", ""))

    def test_list_rows_get_the_status_and_mix_children_follow_the_parent(self):
        base = {"OpportunityID": 1, "HeaderStage": "Draft", "BidClose": "2020-01-01"}
        rows = [
            {**base, "ItemID": 10, **row(ProductReviewComplete=True)},
            {**base, "ItemID": 11, "ParentItemID": 10, **row()},
            {**base, "ItemID": 12, **row("Proposed")},
            {"OpportunityID": 2, "HeaderStage": "Draft", "ItemID": None},
        ]
        w.add_status(rows)
        self.assertEqual([r.get("ItemStatus") for r in rows], ["In work", "In work", "Proposed", None])
        self.assertTrue(rows[1]["ItemLate"])
        self.assertFalse(rows[2]["ItemLate"])
        self.assertEqual((rows[0]["HeaderStatus"], rows[0]["HeaderStatusNote"], rows[0]["HeaderLate"]), ("In work", "1 of 2 ready", True))
        self.assertEqual(rows[3]["HeaderStatus"], "No items")

    def test_summary_counts_items_steps_and_mix_children(self):
        rows = [
            {"OpportunityID": 1, "OpportunityNumber": "OPP-1", "HeaderStage": "Draft", "ItemID": 10, "ItemNumber": "1", "IsMixParent": True,
             **row(ProductReviewComplete=True)},
            {"OpportunityID": 1, "OpportunityNumber": "OPP-1", "HeaderStage": "Draft", "ItemID": 11, "ParentItemID": 10, "ItemNumber": "1.1", **row()},
            {"OpportunityID": 1, "OpportunityNumber": "OPP-1", "HeaderStage": "Draft", "ItemID": 12, "ItemNumber": "2", **row("Canceled")},
            {"OpportunityID": 2, "OpportunityNumber": "OPP-2", "HeaderStage": "Draft", "ItemID": None},
        ]
        first, empty = o.summarise(rows, {1: {"SalesPerson": "s", "MarketCode": "US"}})
        self.assertEqual([i["ItemNumber"] for i in first["Items"]], ["1", "2"])
        self.assertEqual(first["Items"][0]["Children"], 1)
        self.assertTrue(first["Items"][0]["Mix"])
        self.assertEqual(first["Progress"], 11)  # 1 of the 9 related steps of item 1 (no recipe); item 2 is canceled
        self.assertEqual(first["SalesPerson"], "s")
        self.assertEqual((empty["Items"], empty["Status"]), ([], "No items"))


class Desktop(unittest.TestCase):
    """Reads the desktop test DB through the same query as the Opportunity list."""

    def setUp(self):
        from db import get_raw_cursor
        with get_raw_cursor() as cur:
            name = cur.execute("SELECT TOP(1) u.UserName FROM dbo.Users u JOIN dbo.UserAccess a ON a.UserID=u.ID WHERE a.Scope='Admin' AND u.IsActive=1").fetchval()
        if not name:
            self.skipTest("No active Admin user.")
        self.ctx = type("Ctx", (), {"username": name, "scopes": frozenset({"Admin", "Opportunity"}), "permissions": None, "is_admin": True})()

    def test_every_opportunity_has_a_status_and_each_item_every_step(self):
        result = o.overview(None, None, None, None, None, None, None, ctx=self.ctx)
        self.assertLessEqual(len(result["opportunities"]), result["total"])
        keys = {k for k, *_ in o.STEPS}
        for record in result["opportunities"]:
            self.assertIn(record["Status"], w.STATUSES)
            self.assertTrue(0 <= record["Progress"] <= 100)
            for item in record["Items"]:
                self.assertEqual(set(item["Steps"]), keys)
                self.assertTrue(all(s["state"] in ("done", "open", "na") for s in item["Steps"].values()))
        self.assertEqual([s["Key"] for s in result["steps"]], [k for k, *_ in o.STEPS])

    def test_list_status_filter_and_sort(self):
        from opportunity_views import status_grid
        everything = status_grid(self.ctx.username, 1, 500, "[]")
        headers = {r["OpportunityNumber"]: r for r in everything["rows"]}
        if not headers:
            self.skipTest("No Opportunity.")
        self.assertTrue(all(r["HeaderStatus"] in w.STATUSES for r in headers.values()))
        status = next(iter(headers.values()))["HeaderStatus"]
        only = status_grid(self.ctx.username, 1, 500, "[]", stage=status)
        self.assertEqual({r["OpportunityNumber"] for r in only["rows"]}, {n for n, r in headers.items() if r["HeaderStatus"] == status})
        self.assertEqual(only["total"], len({r["OpportunityNumber"] for r in only["rows"]}))
        late = status_grid(self.ctx.username, 1, 500, "[]", stage="Late")
        self.assertEqual({r["OpportunityNumber"] for r in late["rows"]}, {n for n, r in headers.items() if r["HeaderLate"]})
        # Sorting on Status pages in Python: one page of 1 holds a whole Opportunity, in status order.
        ranked = [status_grid(self.ctx.username, page, 1, '[{"column":"HeaderStage","direction":"asc"}]')["rows"][0]["HeaderStatus"]
                  for page in range(1, len(headers) + 1)]
        self.assertEqual(ranked, sorted(ranked, key=w.STATUSES.index))
        # A stage saved in an old layout still filters on the stored stage.
        draft = status_grid(self.ctx.username, 1, 500, "[]", stage="Draft")
        self.assertTrue(all(r["HeaderStage"] == "Draft" for r in draft["rows"]))

    def test_market_filter_and_one_opportunity(self):
        everything = o.overview(None, None, None, None, None, None, None, ctx=self.ctx)["opportunities"]
        if not everything:
            self.skipTest("No Opportunity.")
        market = everything[0]["MarketCode"]
        if market:
            only = o.overview(None, None, None, None, market, None, None, ctx=self.ctx)["opportunities"]
            self.assertTrue(only and all(r["MarketCode"] == market for r in only))
        number = everything[0]["OpportunityNumber"]
        rows = o.overview_items(number, ctx=self.ctx)["rows"]
        self.assertTrue(rows and all(r["OpportunityNumber"] == number for r in rows))
        json.dumps(rows, default=str)


if __name__ == "__main__":
    unittest.main()
