"""Desktop rollback checks for the Sales stage buttons (docs/opportunity-stages.md)."""
import json
import sys
import unittest
from pathlib import Path
from unittest import mock
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'core'))
sys.path.insert(0, str(Path(__file__).parent))
import npd_api as npd
import opportunity_stage_api as stages
from auth import AccessContext
from db import engine, reuse_transaction
from fastapi import HTTPException
from opportunity_views import sorted_grid
from sample_tracking_desktop_contract import savepoint


class Stages(unittest.TestCase):
    def setUp(self):
        self.connection = engine.raw_connection()
        self.cur = self.connection.cursor()
        assert self.cur.execute('SELECT DB_NAME()').fetchval() == 'test', 'Desktop integration is restricted to test.'
        self.cur.execute('BEGIN TRANSACTION')
        self.context = reuse_transaction(self.connection)
        self.context.__enter__()
        patcher = mock.patch.object(stages, 'transaction', savepoint)
        patcher.start()
        self.addCleanup(patcher.stop)
        user = self.cur.execute("SELECT TOP(1) u.ID,u.UserName FROM dbo.Users u JOIN dbo.UserAccess a ON a.UserID=u.ID WHERE a.Scope='Admin' AND u.IsActive=1 ORDER BY u.ID").fetchone()
        self.admin = AccessContext(user[0], user[1], frozenset({'Admin'}))

    def tearDown(self):
        self.cur.execute('IF @@TRANCOUNT>0 ROLLBACK TRANSACTION')
        self.context.__exit__(None, None, None)
        self.cur.close()
        self.connection.close()

    def rows(self, sql, *values):
        return npd.query(self.cur, sql, *values)

    def opportunity(self, mix=False):
        """A Draft Opportunity whose items are all Draft; with a Mix when asked."""
        found = self.rows('''SELECT TOP(1) o.ID,o.OpportunityNumber FROM dbo.Opportunity o WHERE o.Stage='Draft' AND EXISTS(SELECT 1 FROM dbo.OpportunityItem i WHERE i.OpportunityID=o.ID)
            AND NOT EXISTS(SELECT 1 FROM dbo.OpportunityItem i WHERE i.OpportunityID=o.ID AND i.Stage<>'Draft')
            AND (?=0 OR EXISTS(SELECT 1 FROM dbo.OpportunityItem i WHERE i.OpportunityID=o.ID AND i.ParentItemID IS NOT NULL)) ORDER BY o.ID DESC''', int(mix))
        if not found: self.skipTest('No suitable Draft Opportunity in the test DB.')
        return found[0]

    def roots(self, opportunity):
        return [r['ID'] for r in self.rows('SELECT ID FROM dbo.OpportunityItem WHERE OpportunityID=? AND ParentItemID IS NULL ORDER BY ID', opportunity['ID'])]

    def family(self, item):
        return self.rows('SELECT ID,Stage,RowVersion FROM dbo.OpportunityItem WHERE ID=? OR ParentItemID=? ORDER BY ID', item, item)

    def change(self, item, action, reason=None, key=None, versions=None, ctx=None):
        body = stages.ItemStageChange(RequestID=key or uuid4(), Action=action, Reason=reason, Versions=versions or {r['ID']: r['RowVersion'] for r in self.family(item)})
        return stages.change_item(item, body, ctx or self.admin)

    def close(self, opportunity, key=None, version=None):
        version = version or self.rows('SELECT RowVersion FROM dbo.Opportunity WHERE ID=?', opportunity['ID'])[0]['RowVersion']
        return stages.close(opportunity['ID'], stages.CloseOpportunity(RequestID=key or uuid4(), RowVersion=version), self.admin)

    def refused(self, status, text, call, *args, **more):
        with self.assertRaises(HTTPException) as failed: call(*args, **more)
        self.assertEqual(failed.exception.status_code, status, failed.exception.detail)
        self.assertIn(text, failed.exception.detail)

    def stage(self, item):
        return {r['Stage'] for r in self.family(item)}

    def header(self, opportunity):
        return self.rows('SELECT Stage FROM dbo.Opportunity WHERE ID=?', opportunity['ID'])[0]['Stage']

    def test_propose_reopen_award_and_close(self):
        opportunity = self.opportunity()
        roots = self.roots(opportunity)
        key, first = uuid4(), self.family(roots[0])
        self.assertEqual(self.change(roots[0], 'Propose', key=key), {'stage': 'Proposed'})
        self.assertEqual((self.stage(roots[0]), self.header(opportunity)), ({'Proposed'}, 'Draft'))
        # A repeated request, with the versions it was first sent with, is not applied twice.
        again = self.change(roots[0], 'Propose', key=key, versions={r['ID']: r['RowVersion'] for r in first})
        self.assertEqual(again, {'stage': 'Proposed', 'replayed': True})
        history = self.rows('SELECT FromStage,ToStage FROM dbo.OpportunityItemStageHistory WHERE OpportunityItemID=? ORDER BY ID', roots[0])
        self.assertEqual([tuple(r.values()) for r in history], [('Draft', 'In progress'), ('In progress', 'Proposed')])
        self.refused(409, 'This item changed', self.change, roots[0], 'Award', versions={r['ID']: r['RowVersion'] for r in first})
        self.change(roots[0], 'Reopen', 'New price')
        self.assertEqual(self.stage(roots[0]), {'Draft'})
        self.refused(409, 'not possible while the item is Draft', self.change, roots[0], 'Award')
        self.refused(409, 'Every item must be', self.close, opportunity)
        for item in roots:
            self.change(item, 'Propose')
            self.change(item, 'Award')
        self.refused(409, 'not possible while the item is Awarded', self.change, roots[0], 'Reopen')
        key = uuid4()
        self.assertEqual(self.close(opportunity, key), {'stage': 'Closed'})
        self.assertEqual(self.close(opportunity, key)['replayed'], True)
        self.assertEqual(self.header(opportunity), 'Closed')
        self.refused(409, 'already closed', self.close, opportunity)
        self.refused(409, 'The Opportunity is closed', self.change, roots[0], 'Award')
        logged = self.rows("SELECT NewValue,ChangedBy FROM dbo.OpportunityChangeLog WHERE OpportunityID=? AND EntityLevel='Header' AND FieldName='Stage' ORDER BY ID DESC", opportunity['ID'])
        self.assertEqual(tuple(logged[0].values()), ('Closed', self.admin.username))

    def test_lost_and_canceled_need_a_reason_which_the_summary_shows(self):
        opportunity = self.opportunity()
        roots = self.roots(opportunity)
        self.change(roots[0], 'Propose')
        self.refused(422, 'reason', self.change, roots[0], 'Lose', ' ')
        self.refused(422, 'reason', self.change, roots[0], 'Cancel')
        self.change(roots[0], 'Lose', 'Price too high')
        rows = sorted_grid(self.admin.username, 1, 200, '[]', opportunity_number=opportunity['OpportunityNumber'])['rows']
        shown = next(r for r in rows if r['ItemID'] == roots[0])
        self.assertEqual((shown['ItemStage'], json.loads(shown['StageSummaryJSON'])['ItemReason']), ('Lost', 'Price too high'))
        self.assertNotIn('_ItemStageReason', shown)

    def test_all_items_canceled_cancels_the_opportunity(self):
        opportunity = self.opportunity()
        for item in self.roots(opportunity): self.change(item, 'Cancel', 'Tender withdrawn')
        self.assertEqual(self.close(opportunity), {'stage': 'Canceled'})
        self.assertEqual(self.header(opportunity), 'Canceled')

    def test_mix_children_follow_their_parent(self):
        opportunity = self.opportunity(mix=True)
        parent = self.rows('SELECT TOP(1) ParentItemID ID FROM dbo.OpportunityItem WHERE OpportunityID=? AND ParentItemID IS NOT NULL', opportunity['ID'])[0]['ID']
        members = self.family(parent)
        child = next(r for r in members if r['ID'] != parent)
        self.refused(422, 'follows its Mix parent', self.change, child['ID'], 'Propose')
        self.refused(409, 'This item changed', self.change, parent, 'Propose', versions={parent: next(r['RowVersion'] for r in members if r['ID'] == parent)})
        self.change(parent, 'Propose')
        self.assertEqual(self.stage(parent), {'Proposed'})
        self.change(parent, 'Award')
        self.assertEqual(self.stage(parent), {'Awarded'})

    def test_needs_opportunity_edit(self):
        item = self.roots(self.opportunity())[0]
        for scopes, pages in ((('Packaging',), None), (('Opportunity',), {'opportunities': 'display'})):
            self.refused(403, 'edit access', self.change, item, 'Propose', ctx=AccessContext(self.admin.user_id, self.admin.username, frozenset(scopes), pages))


if __name__ == '__main__':
    unittest.main()
