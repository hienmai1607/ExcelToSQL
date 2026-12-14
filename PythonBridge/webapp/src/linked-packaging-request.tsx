import {useEffect, useState} from 'react';
import {api, type Row} from './api';
import {Modal, ErrorNote} from './ui';
import {IconButton} from './icons';
import {RequestEditor} from './request-editor';
import {useSession} from './session';
import {pageAccess} from './workspace-access';
import {loadMixRequest} from './mix-same-config';
import {SalesDecision} from './sales-decision';
import type {SalesReview} from './sales-response-review';

// Resolve through the authorized read, not an editable header assembled from the Opportunity grid.
// With a Sales review, the view shows only the reviewed item (a parent with its children) and, for the
// requester, the Accept / Return buttons in its header.
export function LinkedPackagingRequestView({
  id,
  number,
  onClose,
  review,
  onReviewed
}: {
  id: number;
  number: string;
  onClose: () => void;
  review?: SalesReview;
  onReviewed?: () => void;
}) {
  const session = useSession();
  const [request, setRequest] = useState<Row | null>(null),
    [error, setError] = useState(''),
    [retry, setRetry] = useState(0),
    [others, setOthers] = useState(0);
  const loadReviewed: typeof api.requestItems = async (requestID, _page, _size, sort = '[]') => {
    const all = await loadMixRequest(requestID, sort, (r, page, size, order) =>
      api.requestItems(r, page, size, order, pageAccess(session, 'packaging-configs'))
    );
    const family = Object.keys(review!.GroupVersions ?? {[review!.ID]: ''}).map(Number),
      rows = all.rows.filter(row => family.includes(Number(row.ItemID)));
    setOthers(all.rows.filter(row => !row.ParentItemID && !family.includes(Number(row.ItemID))).length);
    return {...all, page: 1, rows, total: rows.length};
  };
  useEffect(() => {
    let active = true;
    setRequest(null);
    setError('');
    async function load() {
      for (let page = 1; active; page++) {
        const result = await api.requests(page, 50, number, '', '[]');
        if (!active) return;
        const match = result.rows.find(row => Number(row.RequestID) === id);
        if (match) {
          setRequest(match);
          return;
        }
        if (!result.rows.length || page * 50 >= result.total) break;
      }
      if (active)
        setError('This linked Packaging Request is no longer available. Refresh the Opportunity and try again.');
    }
    void load().catch(e => {
      if (active) setError(e.message);
    });
    return () => {
      active = false;
    };
  }, [id, number, retry]);
  if (request)
    return (
      <RequestEditor
        request={request}
        readOnly
        canAssign={false}
        user={session.username}
        onClose={onClose}
        onSaved={() => {}}
        loadItems={review ? loadReviewed : undefined}
        banner={
          review && others > 0 ? (
            <p className="muted sales-review-scope">
              Showing only the item under review. This request has {others} more item{others > 1 ? 's' : ''}.
            </p>
          ) : undefined
        }
        headerActions={
          review?.CanReview ? (
            <SalesDecision
              review={review}
              onDone={() => {
                onClose();
                onReviewed?.();
              }}
            />
          ) : undefined
        }
      />
    );
  return (
    <Modal label="Packaging request view" className="dialog opportunity-editor record-dialog" onClose={onClose}>
      <header className="customer-editor-heading">
        <h2>{number}</h2>
        <IconButton icon="close" label="Close request view" onClick={onClose} />
      </header>
      {error ? (
        <>
          <ErrorNote value={error} />
          <button type="button" onClick={() => setRetry(n => n + 1)}>
            Retry request
          </button>
        </>
      ) : (
        <p role="status">Loading Packaging Request…</p>
      )}
    </Modal>
  );
}
