"""Desktop rollback checks for Sample Tracking (migrations 173, 175 and 178, docs/sample-tracking.md)."""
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
import sales_response_review as sales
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
        for module in (npd, samples, sales):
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
        # The NPD manager's approval is enough: the sheet still awaits Sales.
        reviewed = npd.sheet_review(row['ID'], npd.Review(RowVersion=row['RowVersion'], Action='Approve'), self.admin)['row']
        self.assertEqual((reviewed['ApprovalStatus'], reviewed['SalesReviewStatus']), ('Approved', 'Pending'))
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
        done = self.save(edited, [samples.Item(**{**{k: edited['items'][0][k] for k in samples.Item.model_fields}, 'CompleteDate': '2026-12-13'})], DispatchDate=date(2026, 12, 14), Courier='DHL')
        self.assertEqual(done['items'][0]['CompleteDate'], '2026-12-13')
        edited = done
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

    def clear(self, item_id):
        self.cur.execute('''DELETE d FROM dbo.PackagingSampleDetail d JOIN dbo.PackagingConfigurationRequestItem q ON q.ID=d.RequestItemID
            WHERE q.OpportunityItemID=?''', item_id)

    def awaiting(self):
        """An accepted Single product put back to the manager and approved again, so that it awaits Sales."""
        found = npd.query(self.cur, '''SELECT TOP(1) u.RequestID,u.RequestItemID,u.OpportunityItemID,u.ConfigID,o.CustomerID FROM dbo.PackagingConfigUsage u
            JOIN dbo.PackagingConfigurationRequestItem q ON q.ID=u.RequestItemID JOIN dbo.OpportunityItem i ON i.ID=u.OpportunityItemID
            JOIN dbo.Opportunity o ON o.ID=i.OpportunityID JOIN dbo.Customer c ON c.ID=o.CustomerID
            WHERE q.Stage='Approved' AND o.Stage='Draft' AND c.Status='Active' AND NOT EXISTS(SELECT 1 FROM dbo.OpportunityItem child WHERE child.ParentItemID=i.ID)
             AND NOT EXISTS(SELECT 1 FROM dbo.PackagingConfigurationRequestItem other WHERE other.OpportunityItemID=q.OpportunityItemID AND other.ID<>q.ID)''')
        if not found: self.skipTest('No accepted Single product in the test DB.')
        found = found[0]
        self.clear(found['OpportunityItemID'])
        self.cur.execute('UPDATE dbo.OpportunityItem SET PackagingSampleRequired=1 WHERE ID=?', found['OpportunityItemID'])
        self.cur.execute('DELETE dbo.PackagingConfigUsage WHERE RequestItemID=?', found['RequestItemID'])
        self.stage(found, 'Pending Review')
        return found

    def stage(self, found, stage):
        if stage == 'Pending Review':
            self.cur.execute("UPDATE dbo.PackagingConfigurationRequestItem SET Stage='Pending Review',IsOpen=1 WHERE ID=?", found['RequestItemID'])
        else:
            row = self.row('PackagingConfigurationRequestItem', found['RequestItemID'])
            self.cur.execute('EXEC dbo.usp_PackagingRequestItem_Transition ?,?,?,?,?', self.admin.username, row['ID'], npd.rv(row['RowVersion'], True), stage, 'QA')
        while self.cur.nextset(): pass

    def decide(self, found, action):
        row = self.row('PackagingConfigurationRequestItem', found['RequestItemID'])
        return sales.decide('packaging', row['ID'], sales.Decision(Action=action, RowVersion=row['RowVersion'], GroupVersions={row['ID']: row['RowVersion']}, Comment='QA'), self.admin)

    def test_packaging_sample_is_ready_and_sent_while_awaiting_sales(self):
        found = self.awaiting()
        target = found['RequestItemID']
        state = lambda: samples.sample_ready_by_item(self.cur, [found['RequestID']]).get(target)
        def confirm(on=True):
            return samples.confirm_sample_ready(target, samples.SampleReady(SampleReady=on, RowVersion=(state() or {}).get('SampleVersion'),
                                                                           Items=[dict(ItemID=target, Quantity=2, DetailsNote='Printed')]), self.ctx('Packaging'))
        offered = lambda: [c for c in samples.available(found['CustomerID'], self.admin)['configs'] if c['PackagingRequestItemID'] == target]
        reason = lambda: next(w['Reason'] for w in samples.available(found['CustomerID'], self.admin)['waiting'] if w['SampleType'] == 'Packaging' and w['OpportunityItemID'] == found['OpportunityItemID'])
        item = samples.Item(SampleType='Packaging', OpportunityItemID=found['OpportunityItemID'], PackagingRequestItemID=target, MockupQty=2)
        # Not before the Packaging Manager approved.
        self.assertIsNone(state())
        self.refused(409, 'once the Packaging Manager approves', confirm)
        self.assertIn('approved by the Packaging Manager', reason())
        self.stage(found, 'Approved')
        self.assertEqual(self.row('PackagingConfigurationRequestItem', target)['Stage'], 'Awaiting Sales')
        self.assertIn('not confirmed Sample ready', reason())
        self.refused(422, 'Sample ready', self.create, item, customer=found['CustomerID'])
        self.assertTrue(confirm()['SampleReady'])
        self.assertEqual([(c['RequestStage'], c['PackagingConfigID'], c['RequestID']) for c in offered()], [('Awaiting Sales', None, found['RequestID'])])
        early = self.create(item, customer=found['CustomerID'])
        sent = lambda made: samples.sample_detail(made['row']['SampleNumber'], self.admin)['items'][0]
        self.assertEqual((sent(early)['ConfigNumber'], sent(early)['RequestID'], offered()[0]['LastSample']), (None, found['RequestID'], early['row']['SampleNumber']))
        # A return by Sales removes the tick and keeps the details; the parcel is not changed.
        self.decide(found, 'Return')
        self.assertIsNone(state())
        self.assertEqual(offered(), [])
        self.stage(found, 'Pending Review'); self.stage(found, 'Approved')
        self.assertEqual({k: state()[k] for k in ('SampleReady', 'SampleReadyAt', 'SampleQuantity', 'SampleDetails')},
                         {'SampleReady': False, 'SampleReadyAt': None, 'SampleQuantity': 2, 'SampleDetails': 'Printed'})
        confirm()
        later = self.create(item, customer=found['CustomerID'])
        # Acceptance keeps the tick. Only the parcel with the accepted response gets its Packaging Config.
        config = self.accept(found)
        self.assertTrue(state()['SampleReady'])
        self.assertEqual((sent(early)['ConfigNumber'], sent(later)['ConfigNumber']), (None, config))
        self.assertEqual([c['ConfigNumber'] for c in offered()], [config])
        self.assertIn(later['row']['ID'], [r['ID'] for r in samples.sample_list(config, '', 1, 200, self.admin)['rows']])

    def accept(self, found):
        """What Sales acceptance stores; the capture itself is covered by the packaging config contract."""
        self.cur.execute("UPDATE dbo.PackagingConfigurationRequestItem SET Stage='Approved',IsOpen=0 WHERE ID=?", found['RequestItemID'])
        self.cur.execute('INSERT dbo.PackagingConfigUsage(ConfigID,RequestItemID,RequestID,OpportunityItemID,AcceptedBy,AcceptedAt) VALUES(?,?,?,?,?,SYSUTCDATETIME())',
                         found['ConfigID'], found['RequestItemID'], found['RequestID'], found['OpportunityItemID'], self.admin.user_id)
        return self.cur.execute('SELECT ConfigNumber FROM dbo.PackagingConfig WHERE ID=(SELECT COALESCE(DuplicateOfConfigID,ID) FROM dbo.PackagingConfig WHERE ID=?)', found['ConfigID']).fetchval()

    def test_packaging_sample_needs_its_request_confirmed_ready(self):
        found = npd.query(self.cur, '''SELECT TOP(1) u.ID UsageID,u.RequestID,u.RequestItemID,u.OpportunityItemID,k.ID,k.ConfigNumber,o.CustomerID FROM dbo.PackagingConfigUsage u JOIN dbo.PackagingConfig k ON k.ID=u.ConfigID
            JOIN dbo.PackagingConfigurationRequestItem q ON q.ID=u.RequestItemID
            JOIN dbo.OpportunityItem i ON i.ID=u.OpportunityItemID JOIN dbo.Opportunity o ON o.ID=i.OpportunityID JOIN dbo.Customer c ON c.ID=o.CustomerID
            WHERE k.DuplicateOfConfigID IS NULL AND q.Stage='Approved' AND c.Status='Active' ''')
        if not found: self.skipTest('No accepted Packaging Request in the test DB.')
        found = found[0]
        self.clear(found['OpportunityItemID'])
        self.cur.execute('UPDATE dbo.OpportunityItem SET PackagingSampleRequired=1 WHERE ID=?', found['OpportunityItemID'])
        item = samples.Item(SampleType='Packaging', OpportunityItemID=found['OpportunityItemID'], PackagingRequestItemID=found['RequestItemID'], MockupQty=3, Remarks='With label')
        self.refused(422, 'Sample ready', self.create, item, customer=found['CustomerID'])
        reasons = lambda: {w['OpportunityItemID']: w['Reason'] for w in samples.available(found['CustomerID'], self.admin)['waiting'] if w['SampleType'] == 'Packaging'}
        self.assertIn('not confirmed Sample ready', reasons()[found['OpportunityItemID']])
        state = lambda: samples.sample_ready_by_item(self.cur, [found['RequestID']])[found['RequestItemID']]
        def confirm(ctx, on=True, target=found['RequestItemID'], version=None, quantity=2, note='Printed'):
            return samples.confirm_sample_ready(target, samples.SampleReady(SampleReady=on, RowVersion=version or state()['SampleVersion'],
                                                                           Items=[dict(ItemID=target, Quantity=quantity, DetailsNote=note)]), ctx)
        for ctx in (self.ctx('Opportunity'), self.ctx('NPD'), self.ctx('PackagingManager', requests='display')): self.refused(403, 'Packaging access', confirm, ctx)
        self.refused(422, 'Quantity', confirm, self.admin, quantity=None)
        self.assertIsNone(state()['SampleVersion'])  # Nothing was saved for it yet.
        marked = confirm(self.ctx('Packaging'))
        first = marked['SampleVersion']
        marked = confirm(self.admin, note='Printed ')
        self.assertEqual(marked['SampleVersion'], first)
        today = self.cur.execute('SELECT CONVERT(DATE,DATEADD(HOUR,7,SYSUTCDATETIME()))').fetchval().isoformat()
        self.assertEqual((marked['SampleQuantity'], marked['SampleDetails'], marked['SampleCompleteDate']), (2, 'Printed', today))
        self.assertEqual((marked['SampleReady'], marked['SampleReadyByName']), (True, self.admin.username))
        self.assertEqual(confirm(self.admin), marked)  # A retry changes nothing.
        self.assertEqual(samples.sample_ready_by_item(self.cur, [found['RequestID']])[found['RequestItemID']], {k: v for k, v in marked.items() if k != 'Items'})
        self.refused(409, 'changed', confirm, self.admin, version='AAAAAAAAAAE=', quantity=9)
        # Correcting the details later keeps the day it was ticked.
        self.cur.execute("UPDATE dbo.PackagingSampleDetail SET SampleReadyAt='2026-12-01T18:00:00' WHERE RequestItemID=?", found['RequestItemID'])
        corrected = confirm(self.admin, quantity=4, note=None)
        self.assertEqual((corrected['SampleQuantity'], corrected['SampleDetails'], corrected['SampleCompleteDate']), (4, None, '2026-12-02'))
        self.assertNotIn(found['OpportunityItemID'], reasons())
        offered = next(c for c in samples.available(found['CustomerID'], self.admin)['configs'] if c['PackagingConfigID'] == found['ID'] and c['OpportunityItemID'] == found['OpportunityItemID'])
        self.assertEqual((offered['SampleQuantity'], offered['CompleteDate'], offered['Children']), (4, '2026-12-02', []))
        made = self.create(item, customer=found['CustomerID'])
        self.assertEqual((made['items'][0]['ConfigNumber'], made['items'][0]['MockupQty'], made['items'][0]['Remarks']), (found['ConfigNumber'], 3, 'With label'))
        self.assertEqual(made['items'][0]['CompleteDate'], '2026-12-02')
        # The complete date is Packaging's: what the record sends for it is not used.
        again = self.save(made, [samples.Item(**{**{k: made['items'][0][k] for k in samples.Item.model_fields}, 'CompleteDate': '2026-01-01', 'MockupQty': 1})])
        self.assertEqual((again['items'][0]['CompleteDate'], again['items'][0]['MockupQty']), ('2026-12-02', 1))
        withdrawn = confirm(self.admin, False)
        self.assertEqual((withdrawn['SampleReadyByName'], withdrawn['SampleCompleteDate'], withdrawn['SampleQuantity']), (None, None, 4))
        waiting = self.cur.execute("SELECT TOP(1) ID FROM dbo.PackagingConfigurationRequestItem WHERE Stage='Assigned'").fetchval()
        if waiting: self.refused(409, 'once the Packaging Manager approves', confirm, self.admin, True, waiting, 'AAAAAAAAAAE=')
        self.refused(404, 'not found', confirm, self.admin, True, 2147483647, 'AAAAAAAAAAE=')

    def test_a_mix_is_confirmed_on_its_parent_with_each_child(self):
        # Turn an accepted request of two items into a family: the second becomes the child of the first.
        found = npd.query(self.cur, '''SELECT TOP(1) u.ID UsageID,u.RequestID,u.RequestItemID,u.OpportunityItemID,COALESCE(k.DuplicateOfConfigID,k.ID) ConfigID,o.CustomerID,
            child.ID ChildID,child.OpportunityItemID ChildItemID,child.ProductCode ChildCode
            FROM dbo.PackagingConfigUsage u JOIN dbo.PackagingConfig k ON k.ID=u.ConfigID JOIN dbo.PackagingConfigurationRequestItem q ON q.ID=u.RequestItemID
            JOIN dbo.OpportunityItem i ON i.ID=u.OpportunityItemID JOIN dbo.Opportunity o ON o.ID=i.OpportunityID JOIN dbo.Customer c ON c.ID=o.CustomerID
            JOIN dbo.PackagingConfigurationRequestItem child ON child.RequestID=u.RequestID AND child.ID<>q.ID JOIN dbo.OpportunityItem ci ON ci.ID=child.OpportunityItemID
            WHERE q.Stage='Approved' AND c.Status='Active' ORDER BY CASE WHEN ci.ParentItemID=i.ID THEN 0 ELSE 1 END''')
        if not found: self.skipTest('No accepted Packaging Request with two items in the test DB.')
        found = found[0]
        if self.row('OpportunityItem', found['ChildItemID'])['ParentItemID'] != found['OpportunityItemID']:
            self.cur.execute('DISABLE TRIGGER ALL ON dbo.OpportunityItem')
            self.cur.execute('ALTER TABLE dbo.OpportunityItem NOCHECK CONSTRAINT ALL')
            self.cur.execute('UPDATE dbo.OpportunityItem SET ParentItemID=? WHERE ID=?', found['OpportunityItemID'], found['ChildItemID'])
        parent, child = found['RequestItemID'], found['ChildID']
        state = lambda: samples.sample_ready_by_item(self.cur, [found['RequestID']])
        self.assertEqual(state()[child], {'SampleQuantity': None, 'SampleDetails': None})
        def confirm(target, *items):
            return samples.confirm_sample_ready(target, samples.SampleReady(SampleReady=True, RowVersion=state()[parent]['SampleVersion'], Items=list(items)), self.admin)
        both = [dict(ItemID=parent, Quantity=2, DetailsNote='Gift box'), dict(ItemID=child, Quantity=6, DetailsNote='Pouch')]
        self.refused(422, 'do not belong', confirm, parent, *both, dict(ItemID=2147483647, Quantity=1))
        self.refused(422, 'Quantity', confirm, parent, both[1])
        marked = confirm(parent, *both)
        self.assertIn({'ItemID': child, 'SampleQuantity': 6, 'SampleDetails': 'Pouch'}, marked['Items'])
        item = samples.Item(SampleType='Packaging', OpportunityItemID=found['OpportunityItemID'], PackagingRequestItemID=found['RequestItemID'], MockupQty=2)
        made = self.create(item, customer=found['CustomerID'])
        expected = {'ProductCode': found['ChildCode'], 'Quantity': 6, 'DetailsNote': 'Pouch'}
        kept = lambda items: {k: v for k, v in next(c for c in items[0]['Children'] if c['ProductCode'] == found['ChildCode']).items() if k != 'ProductName'}
        self.assertEqual(kept(made['items']), expected)
        # The parcel keeps what was sent when Packaging corrects the child later.
        confirm(parent, both[0], {**both[1], 'Quantity': 8})
        self.assertEqual(kept(samples.sample_detail(made['row']['SampleNumber'], self.admin)['items']), expected)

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
        fields(self.item_id, RecipeSampleNote=' Two flavours ', RecipeSampleDate='2099-12-20', PackagingSampleNote='Printed', PackagingSampleDate='2099-12-22')
        saved = self.row('OpportunityItem', self.item_id)
        self.assertEqual((saved['RecipeSampleNote'], str(saved['RecipeSampleDate']), saved['PackagingSampleNote'], str(saved['PackagingSampleDate'])),
                         ('Two flavours', '2099-12-20', 'Printed', '2099-12-22'))
        fields(self.item_id, SpecialComments='QA 2')
        self.assertEqual(self.row('OpportunityItem', self.item_id)['RecipeSampleNote'], 'Two flavours')
        dates = npd.query(self.cur, "SELECT FieldName,NewValue FROM dbo.OpportunityChangeLog WHERE ItemID=? AND FieldName LIKE '%SampleDate'", self.item_id)
        self.assertEqual({r['FieldName']: r['NewValue'] for r in dates}, {'RecipeSampleDate': '2099-12-20', 'PackagingSampleDate': '2099-12-22'})
        logged = npd.query(self.cur, "SELECT FieldName FROM dbo.OpportunityChangeLog WHERE ItemID=? AND FieldName LIKE '%SampleRequired' AND NewValue='1'", self.item_id)
        self.assertEqual({r['FieldName'] for r in logged}, {'RecipeSampleRequired', 'PackagingSampleRequired'})
        self.assertIn((self.item_id, 'No approved Recipe Sheet'), [(w['OpportunityItemID'], w['Reason']) for w in samples.available(self.customer, self.admin)['waiting']])
        # A linked Recipe Request locks the recipe requirements, not this tick.
        self.setup_recipe_after_tick()
        for shown in (npd.request_items(self.request['ID'], self.admin)['rows'][0], npd.sheet_read(self.sheet['ID'], self.admin)['row']):
            self.assertEqual((shown['RecipeSampleRequired'], shown['RecipeSampleNote'], shown['RecipeSampleDate']), (True, 'Two flavours', '2099-12-20'))
        fields(self.item_id, RecipeSampleRequired=False)
        self.assertEqual(state(), (False, True))
        # The note and date go with the tick.
        saved = self.row('OpportunityItem', self.item_id)
        self.assertEqual((saved['RecipeSampleNote'], saved['RecipeSampleDate'], saved['PackagingSampleNote']), (None, None, 'Printed'))
        with self.assertRaisesRegex(Exception, 'valid Sample Date'): fields(self.item_id, PackagingSampleDate='soon')
        # A new date cannot be in the past; a recorded one stays valid after it has passed.
        with self.assertRaisesRegex(Exception, 'Sample Date cannot be in the past'): fields(self.item_id, PackagingSampleDate='2026-01-05')
        self.cur.execute("UPDATE dbo.OpportunityItem SET PackagingSampleDate='2026-01-05' WHERE ID=?", self.item_id)
        fields(self.item_id, PackagingSampleDate='2026-01-05', PackagingSampleNote='Kept')
        self.assertEqual(self.row('OpportunityItem', self.item_id)['PackagingSampleNote'], 'Kept')
        with self.assertRaisesRegex(Exception, 'Sample Date cannot be in the past'): fields(self.item_id, PackagingSampleDate='2026-01-06')
        with self.assertRaisesRegex(Exception, 'yes or no'): fields(self.item_id, RecipeSampleRequired='maybe')

    def setup_recipe_after_tick(self):
        self.source = npd.one(self.cur, 'SELECT ' + npd.OPPORTUNITY_SELECT + ' ' + npd.OPPORTUNITY_SOURCE + ' WHERE i.ID=?', self.item_id)
        self.setup_recipe()


if __name__ == '__main__':
    unittest.main()
