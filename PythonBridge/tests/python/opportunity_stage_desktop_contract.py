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

    def whole(self, opportunity, action, reason=None, key=None):
        version = self.rows('SELECT RowVersion FROM dbo.Opportunity WHERE ID=?', opportunity['ID'])[0]['RowVersion']
        body = stages.OpportunityStageChange(RequestID=key or uuid4(), Action=action, Reason=reason, RowVersion=version)
        return stages.change_opportunity(opportunity['ID'], body, self.admin)

    def test_item_on_hold_resumes_to_its_stage_and_can_be_abandoned(self):
        opportunity = self.opportunity()
        roots = self.roots(opportunity)
        self.change(roots[0], 'Propose')
        self.refused(422, 'reason', self.change, roots[0], 'Hold')
        self.assertEqual(self.change(roots[0], 'Hold', 'Customer budget review'), {'stage': 'On hold'})
        self.assertEqual((self.stage(roots[0]), self.header(opportunity)), ({'On hold'}, 'Draft'))
        rows = sorted_grid(self.admin.username, 1, 200, '[]', opportunity_number=opportunity['OpportunityNumber'])['rows']
        self.assertEqual(json.loads(next(r for r in rows if r['ItemID'] == roots[0])['StageSummaryJSON'])['ItemReason'], 'Customer budget review')
        self.refused(409, 'not possible while the item is On hold', self.change, roots[0], 'Award')
        key = uuid4()
        self.assertEqual(self.change(roots[0], 'Resume', key=key), {'stage': 'Proposed'})
        self.assertEqual(self.change(roots[0], 'Resume', key=key)['replayed'], True)
        self.change(roots[0], 'Hold', 'Again')
        self.refused(422, 'reason', self.change, roots[0], 'Abandon')
        self.assertEqual(self.change(roots[0], 'Abandon', 'No reply for 6 months'), {'stage': 'Abandoned'})
        self.refused(409, 'not possible while the item is Abandoned', self.change, roots[0], 'Resume')
        for item in roots[1:]: self.change(item, 'Cancel', 'Not needed')
        self.assertEqual(self.close(opportunity), {'stage': 'Abandoned'})
        self.assertEqual(self.header(opportunity), 'Abandoned')

    def test_whole_opportunity_on_hold_and_resumed(self):
        opportunity = self.opportunity(mix=True)
        roots = self.roots(opportunity)
        self.change(roots[0], 'Propose')
        self.refused(422, 'reason', self.whole, opportunity, 'Hold')
        key = uuid4()
        self.assertEqual(self.whole(opportunity, 'Hold', 'Customer moved the tender', key), {'stage': 'On hold'})
        self.assertEqual(self.whole(opportunity, 'Hold', 'Customer moved the tender', key)['replayed'], True)
        items = self.rows('SELECT Stage FROM dbo.OpportunityItem WHERE OpportunityID=?', opportunity['ID'])
        self.assertEqual(({r['Stage'] for r in items}, self.header(opportunity)), ({'On hold'}, 'On hold'))
        self.refused(409, 'Resume it first', self.change, roots[0], 'Resume')
        self.refused(409, 'not possible while the Opportunity is On hold', self.whole, opportunity, 'Hold', 'x')
        self.assertEqual(self.whole(opportunity, 'Resume'), {'stage': 'Draft'})
        self.assertEqual(self.header(opportunity), 'Draft')
        self.assertEqual(self.stage(roots[0]), {'Proposed'})
        for item in roots[1:]: self.assertEqual(self.stage(item), {'Draft'})
        self.refused(409, 'not on hold', self.whole, opportunity, 'Resume')

    def test_whole_opportunity_abandoned(self):
        opportunity = self.opportunity(mix=True)
        roots = self.roots(opportunity)
        self.whole(opportunity, 'Hold', 'Waiting')
        self.assertEqual(self.whole(opportunity, 'Abandon', 'Customer stopped answering'), {'stage': 'Abandoned'})
        items = self.rows('SELECT Stage FROM dbo.OpportunityItem WHERE OpportunityID=?', opportunity['ID'])
        self.assertEqual(({r['Stage'] for r in items}, self.header(opportunity)), ({'Abandoned'}, 'Abandoned'))
        self.refused(409, 'already closed', self.whole, opportunity, 'Resume')
        self.refused(409, 'The Opportunity is closed', self.change, roots[0], 'Resume')

    def test_abandoning_the_rest_closes_an_opportunity_with_a_result(self):
        found = self.rows('''SELECT TOP(1) o.ID,o.OpportunityNumber FROM dbo.Opportunity o WHERE o.Stage='Draft'
            AND NOT EXISTS(SELECT 1 FROM dbo.OpportunityItem i WHERE i.OpportunityID=o.ID AND i.Stage<>'Draft')
            AND (SELECT COUNT(*) FROM dbo.OpportunityItem i WHERE i.OpportunityID=o.ID AND i.ParentItemID IS NULL)>1 ORDER BY o.ID DESC''')
        if not found: self.skipTest('No Draft Opportunity with two items in the test DB.')
        opportunity = found[0]
        roots = self.roots(opportunity)
        self.change(roots[0], 'Propose'); self.change(roots[0], 'Award')
        self.assertEqual(self.whole(opportunity, 'Abandon', 'Rest dropped'), {'stage': 'Closed'})
        self.assertEqual([self.stage(i) for i in roots], [{'Awarded'}] + [{'Abandoned'}] * (len(roots) - 1))

    def requested_item(self):
        """A Draft root item with an open Packaging Request and an open Recipe Request item."""
        found = self.rows("""SELECT TOP(1) oi.ID,o.ID OpportunityID,o.OpportunityNumber FROM dbo.OpportunityItem oi JOIN dbo.Opportunity o ON o.ID=oi.OpportunityID
            WHERE oi.ParentItemID IS NULL AND oi.Stage='Draft' AND o.Stage='Draft'
            AND EXISTS(SELECT 1 FROM dbo.PackagingConfigurationRequestItem p WHERE p.OpportunityItemID=oi.ID AND p.IsOpen=1)
            AND EXISTS(SELECT 1 FROM dbo.NPDRecipeRequestItem r WHERE r.OpportunityItemID=oi.ID AND r.IsOpen=1) ORDER BY oi.ID DESC""")
        if not found: self.skipTest('No Draft item with open Packaging and Recipe requests in the test DB.')
        return found[0]

    def open_requests(self, item):
        return (self.rows('SELECT ID,Stage FROM dbo.PackagingConfigurationRequestItem WHERE OpportunityItemID=? AND IsOpen=1', item),
                self.rows('SELECT ID FROM dbo.NPDRecipeRequestItem WHERE OpportunityItemID=? AND IsOpen=1', item))

    def test_requests_are_held_resumed_and_canceled_with_the_item(self):
        item = self.requested_item()['ID']
        packaging, recipe = self.open_requests(item)
        expected = {'packaging': [r['ID'] for r in packaging], 'recipe': [r['ID'] for r in recipe]}
        with mock.patch.object(stages.notifications, 'notify') as notify:
            self.change(item, 'Hold', 'Budget review')
            notify.assert_called_once_with('RequestsOnHold', self.admin.username, expected, 'Budget review')
            self.assertEqual(self.open_requests(item), (packaging, recipe))  # held, not changed
            notify.reset_mock()
            self.change(item, 'Resume')
            notify.assert_called_once_with('RequestsResumed', self.admin.username, expected, None)
            notify.reset_mock()
            self.change(item, 'Abandon', 'No reply')
            notify.assert_called_once_with('RequestsCanceled', self.admin.username, expected, 'No reply')
        self.assertEqual(self.open_requests(item), ([], []))
        canceled = self.rows('SELECT Stage,ManagerComment FROM dbo.PackagingConfigurationRequestItem WHERE ID=?', expected['packaging'][0])[0]
        self.assertEqual(canceled['Stage'], 'Canceled')
        self.assertIn('abandoned', canceled['ManagerComment'])
        self.assertFalse(self.rows("SELECT 1 x FROM dbo.NPDRecipeSheet WHERE RequestItemID=? AND (ApprovalStatus='Pending' OR SalesReviewStatus='Pending')", expected['recipe'][0]))

    def test_no_work_on_requests_of_an_item_on_hold(self):
        item = self.requested_item()['ID']
        packaging, recipe = self.open_requests(item)
        with mock.patch.object(stages.notifications, 'notify'):
            self.change(item, 'Hold', 'Budget review')
        # A refused change ends the test transaction, so it is the last statement of this test.
        with self.assertRaises(Exception) as refused:
            self.cur.execute('UPDATE dbo.PackagingConfigurationRequestItem SET UpdatedAt=SYSUTCDATETIME() WHERE ID=?', packaging[0]['ID'])
        self.assertIn('53187', str(refused.exception))
        self.assertEqual(self.cur.execute('SELECT @@TRANCOUNT').fetchval(), 0)

    def test_a_shared_recipe_code_still_follows_into_a_held_sheet(self):
        """Approving or renaming a shared Recipe Code copies it into every sheet that reuses it; a sheet of an item
        on hold must take that copy. Work on the sheet stays blocked."""
        found = self.rows("""SELECT TOP(1) s.ID,s.SalesReviewStatus FROM dbo.NPDRecipeSheet s JOIN dbo.NPDRecipeRequestItem r ON r.ID=s.RequestItemID
            JOIN dbo.OpportunityItem oi ON oi.ID=r.OpportunityItemID WHERE oi.Stage='Draft' AND oi.ParentItemID IS NULL AND r.IsOpen=1
            AND oi.OpportunityID IN(SELECT ID FROM dbo.Opportunity WHERE Stage='Draft') ORDER BY s.ID DESC""")
        if not found: self.skipTest('No Recipe Sheet of an open request in the test DB.')
        sheet = found[0]
        item = self.rows('SELECT r.OpportunityItemID FROM dbo.NPDRecipeSheet s JOIN dbo.NPDRecipeRequestItem r ON r.ID=s.RequestItemID WHERE s.ID=?', sheet['ID'])[0]['OpportunityItemID']
        with mock.patch.object(stages.notifications, 'notify'):
            self.change(item, 'Hold', 'Budget review')
        self.cur.execute("UPDATE dbo.NPDRecipeSheet SET CodeComment=N'Code approved',CodeStatus=CodeStatus WHERE ID=?", sheet['ID'])
        # A refused change ends the test transaction, so it is the last statement of this test.
        with self.assertRaises(Exception) as refused:
            self.cur.execute("UPDATE dbo.NPDRecipeSheet SET SalesReviewStatus=? WHERE ID=?",
                             'Not submitted' if sheet['SalesReviewStatus'] == 'Returned' else 'Returned', sheet['ID'])
        self.assertIn('53187', str(refused.exception))

    def test_needs_opportunity_edit(self):
        item = self.roots(self.opportunity())[0]
        for scopes, pages in ((('Packaging',), None), (('Opportunity',), {'opportunities': 'display'})):
            self.refused(403, 'edit access', self.change, item, 'Propose', ctx=AccessContext(self.admin.user_id, self.admin.username, frozenset(scopes), pages))


if __name__ == '__main__':
    unittest.main()
