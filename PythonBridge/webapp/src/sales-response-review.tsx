import {useCallback, useEffect, useState} from 'react';
import {call} from './api';
import {Badge} from './ui';
import {LinkedPackagingRequestView} from './linked-packaging-request';
import {lazyComponent} from './lazy-component';
import {goTo} from './route';
import {pageAccess} from './workspace-access';
import {useSession} from './session';
// The NPD workspace loads only when a linked recipe is opened.
const LinkedRecipeRecord = lazyComponent(() => import('./npd').then(m => m.LinkedRecipeRecord));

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
/** The packaging review Sales still has to decide for this item and request, if any. */
export const pendingPackagingReview = (reviews: SalesReview[], requestID: number, itemID: number) =>
  reviews.find(
    r =>
      r.RequestID === requestID &&
      r.OpportunityItemID === itemID &&
      r.SalesReviewStatus === 'Pending' &&
      r.Stage === 'Awaiting Sales'
  );
/** The review stage, and links to the read-only views where Sales accepts or returns the response. */
export function SalesReviewCell({review, onSaved}: {review?: SalesReview; onSaved: () => void}) {
  const session = useSession();
  const [linked, setLinked] = useState(false);
  if (!review) return <>—</>;
  const available =
    review.SalesReviewStatus === 'Pending' &&
    (review.Kind === 'recipe' ? review.ApprovalStatus === 'Approved' : review.Stage === 'Awaiting Sales');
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
        {/* One link: the record Sales accepts or returns. */}
        {available && (
          <button
            type="button"
            className="record-link"
            aria-label={
              (review.Kind === 'packaging'
                ? 'View Packaging Request ' + review.RequestNumber
                : 'View Recipe Sheet ' + review.SheetNumber) + ' for Sales review'
            }
            onClick={() => setLinked(true)}
          >
            {review.Kind === 'packaging' ? review.RequestNumber : review.SheetNumber}
          </button>
        )}
      </div>
      {linked && review.Kind === 'packaging' && (
        <LinkedPackagingRequestView
          id={review.RequestID}
          number={review.RequestNumber}
          onClose={() => setLinked(false)}
          review={review}
          onReviewed={onSaved}
        />
      )}
      {linked && review.Kind === 'recipe' && (
        <LinkedRecipeRecord
          kind="sheet"
          id={review.ID}
          onClose={() => setLinked(false)}
          reviews={[review]}
          onReviewed={onSaved}
        />
      )}
    </>
  );
}
