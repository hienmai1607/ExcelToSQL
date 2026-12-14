"""Desktop rollback checks for Sample Tracking (migration 173, docs/sample-tracking.md)."""
import json
import sys
import unittest
from contextlib import contextmanager
from datetime import date
from pathlib import Path
from unittest import mock
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'core'))
sys.path.insert(0, str(Path(__file__).parent))
import npd_desktop_contract as fixture
import npd_api as npd
import sample_tracking_api as samples
from auth import AccessContext
from fastapi import HTTPException


@contextmanager
def savepoint(ctx, item_id=None):
    """npd.transaction without its full rollback, so a refused call keeps the fixture's transaction."""
    with npd.get_raw_cursor() as cur:
        assert cur.execute('SELECT @@TRANCOUNT').fetchval(), 'The fixture transaction has ended.'
        cur.execute('SAVE TRANSACTION Refused')
        try: yield cur
        except Exception as exc:
            cur.execute('ROLLBACK TRANSACTION Refused')
            if isinstance(exc, ValueError): raise HTTPException(422, str(exc)) from exc
            raise


class SampleTracking(unittest.TestCase):
    tearDown, setup_recipe, row = fixture.Desktop.tearDown, fixture.Desktop.setup_recipe, fixture.Desktop.row

    def setUp(self):
        for module in (npd, samples):
            patcher = mock.patch.object(module, 'transaction', savepoint)
            patcher.start(); self.addCleanup(patcher.stop)
        fixture.Desktop.setUp(self)
        self.item_id = self.source['OpportunityItemID']
        self.customer = self.row('Opportunity', self.source['OpportunityID'])['CustomerID']

    def ctx(self, *scopes, **permissions):
        return AccessContext(self.admin.user_id, self.admin.username, frozenset(scopes), permissions or None)

    def refused(self, status, text, call, *args, **more):
        with self.assertRaises(HTTPException) as failed: call(*args, **more)
        self.assertEqual(failed.exception.status_code, status, failed.exception.detail)
        self.assertIn(text, failed.exception.detail)

    def approve(self):
        self.setup_recipe()
        row = fixture.submit(self.sheet['ID'], self.sheet['RowVersion'], self.admin)['row']
        self.sheet = npd.sheet_review(row['ID'], npd.Review(RowVersion=row['RowVersion'], Action='Approve'), self.admin)['row']

    def recipe(self, **more):
        return samples.Item(**{**dict(SampleType='Recipe', OpportunityItemID=self.item_id, RecipeSheetID=self.sheet['ID'], PICUserID=self.admin.user_id,
                                      Requirement='Less salt', UnitQty=10, WeightPerUnitG='50.5'), **more})

    def create(self, *items, ctx=None, customer=None, key=None, **header):
        body = samples.NewSample(CreationKey=key or uuid4(), CustomerID=customer or self.customer, Items=list(items), **header)
        return samples.sample_create(body, ctx or self.admin)

    def save(self, result, items=None, **header):
        row = result['row']
        keep = [samples.Item(**{k: i[k] for k in samples.Item.model_fields}) for i in result['items']] if items is None else items
        return samples.sample_save(row['ID'], samples.SaveSample(**{**dict(RowVersion=row['RowVersion'], MarketRegion=row['MarketRegion'],
                                                                           Destination=row['Destination']), **header}, Items=keep), self.admin)

    def test_recipe_sample_needs_an_approved_sheet_and_keeps_what_was_sent(self):
        self.setup_recipe()
        self.refused(422, 'approved Recipe Sheet', self.create, self.recipe())
        row = fixture.submit(self.sheet['ID'], self.sheet['RowVersion'], self.admin)['row']
        self.refused(422, 'approved Recipe Sheet', self.create, self.recipe())
        npd.sheet_review(row['ID'], npd.Review(RowVersion=row['RowVersion'], Action='Approve'), self.admin)
        offered = next(r for r in samples.available(self.customer, self.admin)['recipes'] if r['RecipeSheetID'] == self.sheet['ID'])
        self.assertEqual((offered['RecipeCode'], offered['RequestedByName'], offered['PIC']), (self.sheet['RecipeCode'], self.admin.username, self.admin.username))
        key = uuid4()
        made = self.create(self.recipe(), key=key, MarketRegion='USA / East', Destination='1 QA street')
        self.assertRegex(made['row']['SampleNumber'], r'^SMP-\d{10}$')
        self.assertEqual((made['row']['CreatedByName'], made['row']['DispatchDate'], made['row']['MarketRegion']), (self.admin.username, None, 'USA / East'))
        item = made['items'][0]
        self.assertEqual((item['RecipeCode'], item['NPDDescription'], item['ProductCode'], item['OpportunityNumber'], item['RequestedByName']),
                         (self.sheet['RecipeCode'], self.sheet['NPDDescription'], self.source['ProductCode'], self.source['OpportunityNumber'], self.admin.username))
        self.assertEqual(self.create(self.recipe(), key=key)['row']['ID'], made['row']['ID'])
        self.assertEqual(samples.sample_detail(made['row']['SampleNumber'], self.admin)['history'][0]['Action'], 'Create')
        # The code is what was sent, even when NPD later changes the sheet.
        self.cur.execute("UPDATE dbo.NPDRecipeSheet SET RecipeCode='99999.99' WHERE ID=?", self.sheet['ID'])
        self.assertEqual(samples.sample_detail(made['row']['SampleNumber'], self.admin)['items'][0]['RecipeCode'], self.sheet['RecipeCode'])
        self.assertEqual(next(r for r in samples.available(self.customer, self.admin)['recipes'] if r['RecipeSheetID'] == self.sheet['ID'])['LastSample'], made['row']['SampleNumber'])

    def test_dispatch_save_and_search(self):
        self.approve()
        empty = self.create()
        self.refused(422, 'Courier Service', self.save, empty, [self.recipe()], DispatchDate=date(2026, 12, 14))
        self.refused(422, 'at least one sample', self.save, empty, [], DispatchDate=date(2026, 12, 14), Courier='DHL')
        sent = self.save(empty, [self.recipe(), self.recipe(WeightPerUnitG=500, UnitQty=2)], DispatchDate=date(2026, 12, 14), Courier='DHL', AWBNo='QA-AWB-1')
        self.assertEqual((sent['row']['DispatchDate'], len(sent['items'])), ('2026-12-14', 2))
        self.refused(409, 'changed', self.save, empty, [])
        edited = self.save(sent, [samples.Item(**{**{k: sent['items'][0][k] for k in samples.Item.model_fields}, 'UnitQty': 12})], DispatchDate=date(2026, 12, 14), Courier='DHL')
        self.assertEqual([(i['ID'], i['UnitQty']) for i in edited['items']], [(sent['items'][0]['ID'], 12)])
        self.refused(409, 'removed', self.save, edited, [samples.Item(**{k: sent['items'][1][k] for k in samples.Item.model_fields})])
        for text in (sent['row']['SampleNumber'], self.source['OpportunityNumber'], self.sheet['RecipeCode']):
            self.assertIn(sent['row']['ID'], [r['ID'] for r in samples.sample_list(text, 'Dispatched', 1, 200, self.admin)['rows']], text)
        self.assertNotIn(sent['row']['ID'], [r['ID'] for r in samples.sample_list('', 'Preparing', 1, 200, self.admin)['rows']])
        self.refused(404, 'not found', samples.sample_detail, 'SMP-99999999999999', self.admin)

    def test_item_rules_and_other_customers(self):
        self.approve()
        self.refused(422, 'Unit Qty', self.create, self.recipe(UnitQty=None))
        self.refused(422, 'other sample type', self.create, self.recipe(MockupQty=1))
        self.refused(422, 'active PIC', self.create, self.recipe(PICUserID=2147483647))
        other = self.cur.execute("SELECT TOP(1) ID FROM dbo.Customer WHERE ID<>? AND Status='Active'", self.customer).fetchval()
        self.refused(422, "this customer's", self.create, self.recipe(), customer=other)

    def test_packaging_sample_needs_its_request_confirmed_ready(self):
        found = npd.query(self.cur, '''SELECT TOP(1) u.ID UsageID,u.RequestID,u.RequestItemID,u.OpportunityItemID,k.ID,k.ConfigNumber,o.CustomerID FROM dbo.PackagingConfigUsage u JOIN dbo.PackagingConfig k ON k.ID=u.ConfigID
            JOIN dbo.PackagingConfigurationRequestItem q ON q.ID=u.RequestItemID
            JOIN dbo.OpportunityItem i ON i.ID=u.OpportunityItemID JOIN dbo.Opportunity o ON o.ID=i.OpportunityID JOIN dbo.Customer c ON c.ID=o.CustomerID
            WHERE k.DuplicateOfConfigID IS NULL AND q.Stage='Approved' AND c.Status='Active' ''')
        if not found: self.skipTest('No accepted Packaging Request in the test DB.')
        found = found[0]
        self.cur.execute('UPDATE dbo.PackagingConfigUsage SET SampleReady=0,SampleReadyBy=NULL,SampleReadyAt=NULL WHERE OpportunityItemID=?', found['OpportunityItemID'])
        self.cur.execute('UPDATE dbo.OpportunityItem SET PackagingSampleRequired=1 WHERE ID=?', found['OpportunityItemID'])
        item = samples.Item(SampleType='Packaging', OpportunityItemID=found['OpportunityItemID'], PackagingConfigID=found['ID'], MockupQty=3, Remarks='With label')
        self.refused(422, 'Sample ready', self.create, item, customer=found['CustomerID'])
        reasons = lambda: {w['OpportunityItemID']: w['Reason'] for w in samples.available(found['CustomerID'], self.admin)['waiting'] if w['SampleType'] == 'Packaging'}
        self.assertIn('not confirmed Sample ready', reasons()[found['OpportunityItemID']])
        confirm = lambda ctx, on=True, target=found['RequestItemID']: samples.confirm_sample_ready(target, samples.SampleReady(SampleReady=on), ctx)
        for ctx in (self.ctx('Opportunity'), self.ctx('NPD'), self.ctx('PackagingManager', requests='display')): self.refused(403, 'Packaging access', confirm, ctx)
        marked = confirm(self.ctx('Packaging'))
        self.assertEqual((marked['SampleReady'], marked['SampleReadyByName']), (True, self.admin.username))
        self.assertEqual(confirm(self.admin), marked)  # A retry changes nothing.
        self.assertEqual(samples.sample_ready_by_item(self.cur, [found['RequestID']])[found['RequestItemID']], marked)
        self.assertNotIn(found['OpportunityItemID'], reasons())
        self.assertIn(found['ID'], [c['PackagingConfigID'] for c in samples.available(found['CustomerID'], self.admin)['configs']])
        made = self.create(item, customer=found['CustomerID'])
        self.assertEqual((made['items'][0]['ConfigNumber'], made['items'][0]['MockupQty'], made['items'][0]['Remarks']), (found['ConfigNumber'], 3, 'With label'))
        self.assertIsNone(confirm(self.admin, False)['SampleReadyByName'])
        waiting = self.cur.execute("SELECT TOP(1) ID FROM dbo.PackagingConfigurationRequestItem WHERE Stage='Assigned'").fetchval()
        if waiting: self.refused(409, 'once Sales accepts', confirm, self.admin, True, waiting)
        self.refused(404, 'not found', confirm, self.admin, True, 2147483647)

    def test_access(self):
        self.approve()
        for ctx in (self.ctx('Opportunity'), self.ctx('Packaging'), self.ctx('NPD', **{'sample-tracking': 'display'})):
            samples.sample_list('', '', 1, 25, ctx)
            self.refused(403, 'edit access', self.create, ctx=ctx)
        self.refused(403, 'display access', samples.sample_list, '', '', 1, 25, self.ctx('RawMaterial'))
        self.create(ctx=self.ctx('NPD'))

    def test_sample_required_on_the_opportunity_item(self):
        def fields(item_id, **values):
            version = self.cur.execute('SELECT RowVersion FROM dbo.OpportunityItem WHERE ID=?', item_id).fetchval()
            self.cur.execute('EXEC dbo.usp_OpportunityItem_Fields_Save ?,?,?,?,0', self.admin.username, item_id, version, json.dumps(values))
            while self.cur.nextset(): pass
        state = lambda: (self.row('OpportunityItem', self.item_id)['RecipeSampleRequired'], self.row('OpportunityItem', self.item_id)['PackagingSampleRequired'])
        self.assertEqual(state(), (False, False))
        fields(self.item_id, RecipeSampleRequired=True)
        self.assertEqual(state(), (True, False))
        fields(self.item_id, PackagingSampleRequired=True, SpecialComments='QA')
        self.assertEqual(state(), (True, True))
        logged = npd.query(self.cur, "SELECT FieldName FROM dbo.OpportunityChangeLog WHERE ItemID=? AND FieldName LIKE '%SampleRequired' AND NewValue='1'", self.item_id)
        self.assertEqual({r['FieldName'] for r in logged}, {'RecipeSampleRequired', 'PackagingSampleRequired'})
        self.assertIn((self.item_id, 'No approved Recipe Sheet'), [(w['OpportunityItemID'], w['Reason']) for w in samples.available(self.customer, self.admin)['waiting']])
        # A linked Recipe Request locks the recipe requirements, not this tick.
        self.setup_recipe_after_tick()
        self.assertTrue(npd.request_items(self.request['ID'], self.admin)['rows'][0]['RecipeSampleRequired'])
        self.assertTrue(npd.sheet_read(self.sheet['ID'], self.admin)['row']['RecipeSampleRequired'])
        fields(self.item_id, RecipeSampleRequired=False)
        self.assertEqual(state(), (False, True))
        with self.assertRaisesRegex(Exception, 'yes or no'): fields(self.item_id, RecipeSampleRequired='maybe')

    def setup_recipe_after_tick(self):
        self.source = npd.one(self.cur, 'SELECT ' + npd.OPPORTUNITY_SELECT + ' ' + npd.OPPORTUNITY_SOURCE + ' WHERE i.ID=?', self.item_id)
        self.setup_recipe()


if __name__ == '__main__':
    unittest.main()
