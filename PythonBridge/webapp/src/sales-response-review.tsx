import {seasoningPrice} from './npd-model';
import {useCallback, useEffect, useState} from 'react';
import {call, text, type Row} from './api';
import {Badge, Modal, Notification} from './ui';
import {IconButton} from './icons';
import {LinkedPackagingRequestView} from './linked-packaging-request';
import {lazyComponent} from './lazy-component';
import {goTo} from './route';
import {pageAccess} from './workspace-access';
import {useSession} from './session';
// The NPD workspace loads only when a linked recipe is opened.
const LinkedRecipeRecord = lazyComponent(() => import('./npd').then(m => m.LinkedRecipeRecord));

type ResponseRow = Record<string, unknown> & {PalletPricing?: {UnitPrice?: string | number; CurrencyCode?: string}};
export type SalesReview = {
  ID: number;
  Kind: 'packaging' | 'recipe';
  OpportunityItemID: number;
  RequestID: number;
  RequestNumber: string;
  SheetNumber?: string;
  RowVersion: string;
  Stage?: string;
  ApprovalStatus?: string;
  SalesReviewStatus: string;
  CanReview: boolean;
  PIC?: string;
  ApprovedByName?: string;
  GroupVersions?: Record<string, string>;
  ParentItemID?: number;
  /** The Packaging Config captured when Sales accepted this family (migration 165). */
  PackagingConfigNumber?: string | null;
};
export function useSalesReviews(opportunityID: number | undefined) {
  const [data, setData] = useState<{packaging: SalesReview[]; recipe: SalesReview[]}>({packaging: [], recipe: []}),
    [revision, setRevision] = useState(0),
    [error, setError] = useState('');
  useEffect(() => {
    setData({packaging: [], recipe: []});
    setError('');
    if (!opportunityID) return;
    let active = true;
    void call<{packaging: SalesReview[]; recipe: SalesReview[]}>(
      `/api/opportunity/response-reviews?opportunity_id=${opportunityID}`
    )
      .then(result => {
        if (active) setData({packaging: result.packaging || [], recipe: result.recipe || []});
      })
      .catch(e => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [opportunityID, revision]);
  const refresh = useCallback(() => setRevision(n => n + 1), []);
  return {...data, error, refresh};
}
const numbers = (value: unknown) =>
  value == null ? '—' : Number(value).toLocaleString(undefined, {maximumFractionDigits: 3});
function parsed(value: unknown) {
  try {
    return typeof value === 'string' ? JSON.parse(value) : value;
  } catch {
    return null;
  }
}

export function SalesReviewCell({review, onSaved}: {review?: SalesReview; onSaved: () => void}) {
  const session = useSession();
  const [linked, setLinked] = useState<'request' | 'sheet' | null>(null);
  const [open, setOpen] = useState(false),
    [data, setData] = useState<{rows: ResponseRow[]; calculation?: Row} | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [note, setNote] = useState(''),
    [action, setAction] = useState<'Accept' | 'Return' | null>(null),
    [configOutcome, setConfigOutcome] = useState<{Status: string; ConfigNumber: string | null} | null>(null);
  useEffect(() => {
    if (!open || !review) return;
    let active = true;
    setData(null);
    setError('');
    setNote('');
    setAction(null);
    setConfigOutcome(null);
    // What acceptance will do with the Packaging Config (166): reuse an identical one, or create one.
    if (review.Kind === 'packaging' && pageAccess(session, 'packaging-configs'))
      void call<{items: {ItemID: number; Status: string; ConfigNumber: string | null}[]}>(
        '/api/packaging-configs/match?request_id=' + review.RequestID
      )
        .then(result => {
          const root = (result.items || []).find(m => m.ItemID === review.ID || m.ItemID === review.ParentItemID);
          if (active && root) setConfigOutcome(root);
        })
        .catch(() => {});
    void call<{rows: ResponseRow[]; calculation?: Row}>(`/api/opportunity/response-reviews/${review.Kind}/${review.ID}`)
      .then(result => {
        if (active) setData(result);
      })
      .catch(e => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [open, review?.ID]);
  if (!review) return <>—</>;
  const available =
    review.SalesReviewStatus === 'Pending' &&
    (review.Kind === 'recipe' ? review.ApprovalStatus === 'Approved' : review.Stage === 'Awaiting Sales');
  async function submit() {
    if (!review || !action) return;
    setBusy(true);
    setError('');
    try {
      await call(`/api/opportunity/response-reviews/${review.Kind}/${review.ID}`, {
        Action: action,
        RowVersion: review.RowVersion,
        GroupVersions: review.GroupVersions ?? null,
        Comment: note.trim() || null
      });
      setOpen(false);
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save Sales review.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="sales-review-cell">
        <Badge
          value={
            review.SalesReviewStatus === 'Pending'
              ? 'Awaiting Sales'
              : review.SalesReviewStatus === 'Not submitted'
                ? review.Stage || review.ApprovalStatus
                : review.SalesReviewStatus
          }
        />
        {review.Kind === 'packaging' &&
          review.SalesReviewStatus === 'Accepted' &&
          review.PackagingConfigNumber &&
          pageAccess(session, 'packaging-configs') && (
            <button
              type="button"
              className="record-link packaging-config-link"
              aria-label={'Open Packaging Config ' + review.PackagingConfigNumber}
              title="Accepted packaging saved as a reusable Packaging Config"
              onClick={() => goTo({page: 'packaging-configs', record: String(review.PackagingConfigNumber)})}
            >
              {review.PackagingConfigNumber}
            </button>
          )}
        {available && (
          <>
            <button
              type="button"
              className="record-link"
              aria-label={
                'View ' +
                (review.Kind === 'packaging' ? 'Packaging' : 'Recipe') +
                ' Request ' +
                review.RequestNumber +
                ' for Sales review'
              }
              onClick={() => setLinked('request')}
            >
              {review.RequestNumber}
            </button>
            {review.Kind === 'recipe' && review.SheetNumber && (
              <button
                type="button"
                className="record-link"
                aria-label={'View Recipe Sheet ' + review.SheetNumber + ' for Sales review'}
                onClick={() => setLinked('sheet')}
              >
                {review.SheetNumber}
              </button>
            )}
            <IconButton
              icon="right"
              label={'View ' + review.Kind + ' response ' + review.ID}
              onClick={() => setOpen(true)}
            />
          </>
        )}
      </div>
      {linked && review.Kind === 'packaging' && (
        <LinkedPackagingRequestView
          id={review.RequestID}
          number={review.RequestNumber}
          onClose={() => setLinked(null)}
        />
      )}
      {linked && review.Kind === 'recipe' && (
        <LinkedRecipeRecord
          kind={linked}
          id={linked === 'request' ? review.RequestID : review.ID}
          onClose={() => setLinked(null)}
        />
      )}
      {open && (
        <Modal
          label="Sales response review"
          className="dialog npd-dialog sales-response-dialog"
          onClose={() => {
            if (!busy) setOpen(false);
          }}
        >
          <header>
            <h2>{review.Kind === 'recipe' ? review.SheetNumber : review.RequestNumber + ' · Packaging response'}</h2>
            <Badge value={review.SalesReviewStatus === 'Pending' ? 'Awaiting Sales' : review.SalesReviewStatus} />
            <IconButton icon="close" label="Close Sales review" disabled={busy} onClick={() => setOpen(false)} />
          </header>
          <div className="npd-body">
            <Notification value={error} error />
            {!data && !error && <p role="status">Loading response…</p>}
            {data && (
              <>
                <p className="sales-review-metadata">
                  PIC: {text(review.PIC)} · Manager approval: {text(review.ApprovedByName)} · {review.RequestNumber}
                </p>
                {configOutcome && review.CanReview && (
                  <p className="sales-review-config" role="note">
                    {configOutcome.Status === 'Matches'
                      ? 'Packaging Config: identical to ' + configOutcome.ConfigNumber + '; acceptance reuses it.'
                      : 'Packaging Config: acceptance creates a new config' +
                        (configOutcome.Status === 'Changed'
                          ? ' (changed from ' + configOutcome.ConfigNumber + ').'
                          : '.')}
                  </p>
                )}
                {review.Kind === 'recipe' ? (
                  <>
                    <div className="sales-review-summary">
                      {['SeasoningRatio', 'SeasoningUSDPerLb', 'SeasoningLossPct'].map((key, index) => (
                        <div key={key}>
                          <span>
                            {['Seasoning Ratio (%)', 'Seasoning price (USD/lbs)', 'Loss by weight (%)'][index]}
                          </span>
                          <strong>
                            {numbers(
                              key === 'SeasoningUSDPerLb'
                                ? seasoningPrice(data.calculation, key)
                                : data.calculation?.[key]
                            )}
                          </strong>
                        </div>
                      ))}
                    </div>
                    {((data.calculation?.Warnings || []) as string[]).map((warning, index) => (
                      <p className="notice warning" key={index}>
                        {warning}
                      </p>
                    ))}
                    <table>
                      <thead>
                        <tr>
                          <th>Grade / Ingredient</th>
                          <th>Ratio (%)</th>
                          <th>Ingredient loss (%)</th>
                          <th>Price (USD/kg)</th>
                          <th>Total Qty (kg)</th>
                          <th>Note</th>
                        </tr>
                      </thead>
                      <tbody>
                        {((data.calculation?.Lines || parsed(data.rows[0]?.LinesJSON) || []) as Row[]).map(
                          (line, index) => (
                            <tr key={index}>
                              <td>
                                {text(
                                  line.IngredientNote ||
                                    line.Description ||
                                    line.IngredientDescription ||
                                    line.GradeNature ||
                                    line.GradePath ||
                                    line.IngredientID
                                )}
                              </td>
                              <td>{numbers(line.RatioPct)}</td>
                              <td>{numbers(line.LossPct)}</td>
                              <td>{numbers(line.USDPerKg)}</td>
                              <td>{numbers(line.TotalQtyMT == null ? null : Number(line.TotalQtyMT) * 1000)}</td>
                              <td>{text(line.Note)}</td>
                            </tr>
                          )
                        )}
                      </tbody>
                    </table>
                  </>
                ) : (
                  data.rows.map(row => (
                    <section className="sales-packaging-item" key={String(row.ID)}>
                      <h3>
                        {text(row.ProductCode)} · {text(row.ProductName)}
                      </h3>
                      <div className="sales-review-summary">
                        {Object.entries({
                          ResponseLayerCount: 'Packaging layers',
                          UnitsPerCarton: 'Primary units / Secondary',
                          UnitsPerTertiary: 'Secondary units / Tertiary',
                          UnitsPerQuaternary: 'Tertiary units / Quaternary',
                          ApplicableNetWeightGrams: 'Net weight (g)',
                          LengthMM: 'Length (mm)',
                          WidthMM: 'Width (mm)',
                          HeightMM: 'Height (mm)',
                          ResponsePalletSize: 'Pallet',
                          CartonsPerLayer: 'Cartons / layer',
                          LayersPerPallet: 'Layers / pallet',
                          SelectedContainerType: 'Container',
                          CartonsPerContainerFloor: 'Floor cartons / container',
                          ResponseNotes: 'Response notes'
                        }).map(([key, label]) => (
                          <div key={key}>
                            <span>{label}</span>
                            <strong>{text(row[key])}</strong>
                          </div>
                        ))}
                      </div>
                      <table>
                        <thead>
                          <tr>
                            <th>Layer</th>
                            <th>Type</th>
                            <th>MOQ</th>
                            <th>Price / unit</th>
                          </tr>
                        </thead>
                        <tbody>
                          {((row.LayerPrices || []) as Row[]).map(price => (
                            <tr key={String(price.PackagingOrder)}>
                              <td>{text(price.PackagingOrder)}</td>
                              <td>{text(price.PackagingTypeName)}</td>
                              <td>{numbers(price.FinalMOQ)}</td>
                              <td>
                                {numbers(price.UnitPrice)} {text(price.CurrencyCode)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      {row.PalletPricing && (
                        <p>
                          Pallet price: {numbers(row.PalletPricing.UnitPrice)} {text(row.PalletPricing.CurrencyCode)} /
                          pallet
                        </p>
                      )}
                    </section>
                  ))
                )}
                {review.CanReview && (
                  <>
                    <p>
                      {review.Kind === 'packaging'
                        ? 'The decision applies to the complete parent/child packaging family. '
                        : ''}
                      Accepting replaces the current Opportunity result. Returning keeps the current result and sends
                      this response back to the assigned team.
                    </p>
                    <label>
                      Sales review note
                      <textarea
                        aria-label="Sales review note"
                        rows={2}
                        maxLength={2000}
                        disabled={busy}
                        value={note}
                        onChange={e => setNote(e.target.value)}
                      />
                    </label>
                    {action && (
                      <p role="status">
                        Confirm {action === 'Accept' ? 'acceptance and publication' : 'return to the team'}.
                      </p>
                    )}
                  </>
                )}
              </>
            )}
          </div>
          <footer>
            {review.CanReview && data && (
              <>
                {action ? (
                  <>
                    <button type="button" disabled={busy} onClick={() => setAction(null)}>
                      Cancel decision
                    </button>
                    <button
                      type="button"
                      className="primary"
                      disabled={busy || (action === 'Return' && !note.trim())}
                      onClick={() => void submit()}
                    >
                      {busy ? 'Saving…' : 'Confirm ' + action.toLowerCase()}
                    </button>
                  </>
                ) : (
                  <>
                    <button type="button" disabled={busy || !note.trim()} onClick={() => setAction('Return')}>
                      Return response
                    </button>
                    <button type="button" className="primary" disabled={busy} onClick={() => setAction('Accept')}>
                      Accept response
                    </button>
                  </>
                )}
              </>
            )}
          </footer>
        </Modal>
      )}
    </>
  );
}
