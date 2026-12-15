import {capturedMixQuantity, mixPackingError} from './mix-packing';
import {PackagingPeople} from './packaging-people';
import {applyReference, clearCopiedSection} from './packaging-copy-reference';
import {layerTares, packagingGross} from './packaging-weight';
import {layerCount, responseOrderFields, packagingStart, globalOrder} from './packaging-orders';
import {requestFamilies} from './request-families';
import {ItemReviewActions} from './item-review-actions';
import {canRespondPackaging} from './packaging-access';
import {useEffect, useRef, useState, type ReactNode} from 'react';
import {goTo} from './route';
import {PackagingConfigPicker} from './packaging-config-picker';
import {SampleMark, SampleReady, SampleReadyDetails, SampleRequestView, type SampleReadyReply} from './sample-flag';
import {pageAccess} from './workspace-access';
import {api, call, ApiError, text, date, type Row} from './api';
import {
  Modal,
  ErrorNote,
  Badge,
  Pager,
  Notification,
  FieldLabel,
  blockedReason,
  SaveHint,
  UNKNOWN_SAVE,
  MenuButton,
  type MenuItem
} from './ui';
import {Icon, IconButton} from './icons';
import {useSession} from './session';
import {webResponseFields as responseFields, fieldValues, fieldPayload, responseFieldActive} from './packaging-fields';
import {RequirementSections, webRequirementValues} from './requirement-sections';
import {numericEntryError} from './numeric-input';
import {useResponseTypes, responseTypeError, responseValues} from './response-input';
import {useProfile} from './profile';
import {ResponseSections, responseChange} from './response-sections';
import {prepareResponsePricing, activeResponsePricing} from './response-pricing';
import {pricingResponseValues, type PricingCalculation} from './pkg-pricing';
import {PricingHistory} from './pkg-pricing';
import {containerProfileError} from './container-loading';
import {isMixParent, packagingOrders} from './packaging-orders';
import {
  sameConfig,
  mixChildren,
  sameConfigRoot,
  mixConfigError,
  synchronizeMixConfigs,
  loadMixRequest,
  prepareSameConfigGroups,
  type ResponseEntry
} from './mix-same-config';
function mixResponseChildren(row: Row, entries: Entry[]) {
  try {
    const children =
      JSON.parse(String(row.MixResponseChildren ?? 'null')) ??
      entries
        .filter(
          e =>
            Number(e.row.RequestID) === Number(row.RequestID) &&
            Number(e.row.ParentItemID) === Number(row.OpportunityItemID)
        )
        .map(e => e.row);
    if (!Array.isArray(children)) return null;
    return JSON.stringify(
      children.map((child: Row) => {
        const draft = entries.find(entry => entry.row.ItemID === child.ItemID && entry.row.RequestID === row.RequestID);
        if (!draft) return child;
        const grams = draft.values.ApplicableNetWeightGrams || String(draft.row.WeightGrams ?? ''),
          tares = layerTares(draft.values.LayerTareJSON);
        for (const order of responseOrderFields) {
          const result = draft.pricingResults[order.order];
          if (result?.Tare && draft.pricing[order.order]?.Fingerprint === result.Fingerprint)
            tares[order.order] = result.Tare;
        }
        const layers = layerCount(draft.values.ResponseLayerCount),
          gross = packagingGross(grams, draft.values, layers, tares);
        return {
          ...child,
          ...draft.values,
          ApplicableNetWeightGrams: grams,
          CartonGrossWeightKG: gross[responseOrderFields[layers - 1].order],
          NutDensity: numericEntryError('NutDensity', draft.values.NutDensity) ? null : draft.values.NutDensity
        };
      })
    );
  } catch {
    return null;
  }
}
type Entry = ResponseEntry;
const savedValues = (row: Row) => ({
  ...fieldValues(row, responseFields),
  SameConfig: sameConfig(row.SameConfig) ? '1' : '0'
});
const entry = (row: Row, editable: boolean): Entry => ({
  row,
  values: {
    ...(editable ? responseValues(row) : fieldValues(row, responseFields)),
    SameConfig: sameConfig(row.SameConfig) ? '1' : '0'
  },
  done: false,
  error: '',
  pricing: {},
  pricingResults: {}
});
const responseDirty = (e: Entry) =>
  Object.keys(e.pricing).length > 0 || JSON.stringify(e.values) !== JSON.stringify(savedValues(e.row));
const changed = (e: Entry) => !e.done && responseDirty(e);
export function RequestEditor({
  request,
  canAssign,
  user,
  onClose,
  onSaved,
  initialPage = 1,
  focusItemID,
  sort = '[]',
  readOnly = false,
  loadItems = api.requestItems,
  title,
  dialogLabel,
  banner,
  configLinks = true,
  configurationOnly = false,
  headerActions
}: {
  readOnly?: boolean;
  /** Item source; a Packaging Config passes its accepted snapshot instead of the live request. */
  loadItems?: typeof api.requestItems;
  title?: string;
  dialogLabel?: string;
  banner?: ReactNode;
  /** Link accepted items to their Packaging Config (off inside the config itself). */
  configLinks?: boolean;
  /** A Packaging Config shows only the configuration: no request header, requirements or workflow. */
  configurationOnly?: boolean;
  /** Buttons in the dialog header, before Close (the Sales decision). */
  headerActions?: ReactNode;
  request: Row;
  canAssign: boolean;
  user: string;
  onClose: () => void;
  onSaved: () => void;
  initialPage?: number;
  focusItemID?: number;
  sort?: string;
}) {
  const [pics, setPics] = useState<Row[]>([]);
  useEffect(() => {
    let active = true;
    if (canAssign)
      api
        .pics()
        .then(d => {
          if (active) setPics(d.rows);
        })
        .catch(e => {
          if (active) setError(e.message);
        });
    return () => {
      active = false;
    };
  }, [canAssign]);
  const session = useSession(),
    guard = useRef(false),
    content = useRef<HTMLDivElement>(null),
    focused = useRef(false);
  const {profile, ready, saving: profileSaving, save: saveProfile} = useProfile();
  const [entries, setEntries] = useState<Entry[]>([]),
    responseTypes = useResponseTypes();
  const [mixFull, setMixFull] = useState(false),
    loadedMix = useRef('');
  const [page, setPage] = useState(initialPage),
    [size, setSize] = useState(profile.settings.requests?.editor_page_size ?? 25),
    [total, setTotal] = useState(0),
    [tick, setTick] = useState(0);
  const [loading, setLoading] = useState(true),
    [busy, setBusy] = useState(false),
    [uncertain, setUncertain] = useState(false),
    [error, setError] = useState(''),
    [message, setMessage] = useState(''),
    [saveSeverity, setSaveSeverity] = useState<'success' | 'warning' | 'error'>('success');
  const [confirm, setConfirm] = useState(false);
  const [pricingHistory, setPricingHistory] = useState<number | null>(null);
  // Start from…: the item being filled from a config or another response, and per item what was copied
  // (sources and sections, accumulated over several copies) with the draft before the first copy, for Undo.
  const [configItem, setConfigItem] = useState<number | null>(null),
    [copiedConfig, setCopiedConfig] = useState<
      Record<
        number,
        {
          sources: string[];
          sections: string[];
          before: Pick<Entry, 'values' | 'pricing' | 'pricingResults'>;
          /** The draft values right after the last copy; a difference means the user edited since. */
          after: string;
        }
      >
    >({});
  const showMatches = configLinks && !configurationOnly && pageAccess(session, 'packaging-configs');
  // The live request is read with each item's Packaging Config status (migration 166) in the same call.
  const readItems: typeof api.requestItems = (id, p, s, so) =>
    loadItems === api.requestItems ? api.requestItems(id, p, s, so, showMatches) : loadItems(id, p, s, so);
  // What Sales acceptance will do with each saved response: reuse a config, or create one.
  const configMatches = Object.fromEntries(
    entries
      .filter(e => e.row.PackagingConfigMatch)
      .map(e => [
        Number(e.row.ItemID),
        e.row.PackagingConfigMatch as unknown as {Status: string; ConfigNumber: string | null}
      ])
  ) as Record<number, {Status: string; ConfigNumber: string | null}>;
  const canResponse = (r: Row) => !readOnly && canRespondPackaging(session, r);
  // Sample ready ticks whose details are not saved yet, and details that were edited. Saved apart from the response.
  const [sampleOpen, setSampleOpen] = useState<Record<number, boolean>>({}),
    [sampleDirty, setSampleDirty] = useState<Record<number, boolean>>({});
  function sampleSaved(id: number, {Items, ...reply}: SampleReadyReply) {
    setEntries(xs =>
      xs.map(e => {
        const own = Items.find(i => i.ItemID === Number(e.row.ItemID));
        return own ? {...e, row: {...e.row, ...(own.ItemID === id ? reply : {}), ...own}} : e;
      })
    );
    setSampleOpen(open => ({...open, [id]: false}));
    onSaved();
  }
  const dirty = entries.some(changed),
    sampleUnsaved = Object.values(sampleDirty).some(Boolean),
    unsaved = dirty || sampleUnsaved;
  function leave() {
    if (!busy && (!unsaved || window.confirm('Discard unsaved request changes?'))) onClose();
  }
  function move(action: () => void, keepDraft = false) {
    if (!busy && ((mixFull && keepDraft) || !unsaved || window.confirm('Discard unsaved request changes?'))) action();
  }
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (unsaved || busy) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    const nav = (e: Event) => {
      if (busy || (unsaved && !window.confirm('Discard unsaved request changes?'))) e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    window.addEventListener('bridge:navigate', nav);
    return () => {
      window.removeEventListener('beforeunload', warn);
      window.removeEventListener('bridge:navigate', nav);
    };
  }, [unsaved, busy]);
  useEffect(() => {
    let active = true;
    const key = request.RequestID + ':' + tick + ':' + sort;
    if (mixFull && loadedMix.current === key) return;
    setLoading(true);
    setError('');
    readItems(Number(request.RequestID), page, size, sort)
      .then(async d => {
        const full =
          d.total > d.rows.length ||
          d.rows.some(r => isMixParent(r) || !!r.ParentItemID || sameConfig(r.MixSameConfig));
        const data = full ? await loadMixRequest(Number(request.RequestID), sort, readItems) : d;
        if (active) {
          setEntries(data.rows.map(r => entry(r, canResponse(r))));
          setTotal(data.total);
          setMixFull(full);
          loadedMix.current = full ? key : '';
        }
      })
      .catch(e => {
        if (active) {
          setEntries([]);
          setError(e.message);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [request.RequestID, page, size, tick, sort]);
  useEffect(() => {
    setCopiedConfig({});
    setSampleOpen({});
  }, [tick]);
  useEffect(() => {
    if (!loading && focusItemID && !focused.current) {
      const target = content.current?.querySelector<HTMLElement>('[data-item-id="' + focusItemID + '"]');
      if (target) {
        target.scrollIntoView({block: 'start'});
        focused.current = true;
      }
    }
  }, [loading, entries, focusItemID]);
  // The items-per-page choice is remembered in the profile as soon as it changes.
  async function rememberPageSize(next: number) {
    if (!ready || next === (profile.settings.requests?.editor_page_size ?? 25)) return;
    try {
      await saveProfile({...profile.settings, requests: {...profile.settings.requests, editor_page_size: next}});
    } catch (e) {
      setSaveSeverity('warning');
      setMessage('Items per page changed for now, but could not be saved to your profile: ' + (e as Error).message);
    }
  }
  function update(id: unknown, patch: Partial<Entry> | ((previous: Entry) => Partial<Entry>)) {
    setEntries(xs => {
      const previous = xs.find(e => e.row.ItemID === id);
      if (!previous) return xs;
      const changes = typeof patch === 'function' ? patch(previous) : patch;
      let next = xs.map(e => (e.row.ItemID === id ? {...e, ...changes, error: ''} : e));
      const member = next.find(e => e.row.ItemID === id),
        root = member && sameConfigRoot(member, next);
      if (
        member?.row.ParentItemID &&
        previous &&
        ([
          'ApplicableNetWeightGrams',
          'UnitsPerCarton',
          'UnitsPerTertiary',
          'ResponseLayerCount',
          'FirstPMType',
          'SecondPMType',
          'ThirdPMType',
          'LayerTareJSON'
        ].some(k => member.values[k] !== previous.values[k]) ||
          JSON.stringify(member.pricing) !== JSON.stringify(previous.pricing))
      ) {
        next = next.map(e =>
          e.row.RequestID === member.row.RequestID && e.row.OpportunityItemID === member.row.ParentItemID
            ? {...e, values: {...e.values, LoadPlanJSON: '', ContainerPlansJSON: '{}'}}
            : e
        );
      }
      return root ? synchronizeMixConfigs(next, new Set([root.row.ItemID])) : next;
    });
  }
  function toggleSameConfig(e: Entry, enabled: boolean) {
    if (enabled) {
      const issue = mixConfigError(e, entries, canResponse);
      if (issue) {
        setError(issue);
        return;
      }
    }
    setError('');
    update(e.row.ItemID, {values: {...e.values, SameConfig: enabled ? '1' : '0'}});
  }
  const families = requestFamilies(entries, e => e.row);
  const visibleGroups = mixFull ? families.slice((page - 1) * size, page * size) : families;
  const groupCount = mixFull ? families.length : total;
  function saveGroups() {
    const pending = entries.filter(changed),
      used = new Set<unknown>(),
      groups: Entry[][] = [];
    for (const e of pending) {
      if (used.has(e.row.ItemID)) continue;
      const group = families.find(group => group.includes(e)) || [e];
      for (const member of group) used.add(member.row.ItemID);
      groups.push(group);
    }
    return groups;
  }
  async function review() {
    for (const root of entries.filter(
      e => isMixParent(e.row) && sameConfig(e.values.SameConfig) && saveGroups().some(g => g.includes(e))
    )) {
      const issue = mixConfigError(root, entries, canResponse);
      if (issue) {
        setError(issue);
        return;
      }
    }
    for (const e of saveGroups().flat()) {
      if (responseDirty(e)) {
        if (e.row.ParentItemID) {
          const issue = mixPackingError(
            capturedMixQuantity(
              e.row,
              entries.map(x => x.row)
            ),
            e.values
          );
          if (issue) {
            setError(text(e.row.ProductCode) + ': ' + issue);
            return;
          }
        }
        const profileError = containerProfileError(e.values, e.row.ConfigurationRequest, !!e.row.ParentItemID);
        if (profileError) {
          setError(profileError);
          return;
        }
        if (!canResponse(e.row)) {
          setError('This response is not editable. Refresh the request.');
          return;
        }
        for (const f of responseFields) {
          if (
            f.readOnly ||
            !responseFieldActive(f.key, e.values, e.row.ConfigurationRequest, !!e.row.ParentItemID, isMixParent(e.row))
          )
            continue;
          const v = e.values[f.key];
          const typeError = responseTypeError(
            f.key,
            v,
            e.row[f.key],
            responseTypes.types,
            e.values.ResponseLayerCount,
            e.row.ResponseLayerCount ?? e.row.RequestedLayerCount,
            !!e.row.ParentItemID,
            isMixParent(e.row),
            packagingStart(e.row, mixResponseChildren(e.row, entries))
          );
          if (typeError) {
            setError(typeError);
            return;
          }
          if (
            v &&
            f.numeric &&
            ((v !== String(e.row[f.key] ?? '') && numericEntryError(f.key, v)) ||
              (f.integer && (!/^\d+$/.test(v) || Number(v) <= 0)))
          ) {
            setError('Check ' + f.label + ' for ' + text(e.row.ProductCode));
            return;
          }
        }
      }
    }
    setBusy(true);
    setError('');
    try {
      const pendingIDs = new Set(
        saveGroups()
          .flat()
          .map(e => e.row.ItemID)
      );
      let next = await prepareSameConfigGroups(entries, responseTypes.types, pendingIDs, prepareResponsePricing);
      const prepared: Entry[] = [];
      for (const e of next)
        prepared.push(
          pendingIDs.has(e.row.ItemID) && !sameConfigRoot(e, next)
            ? {...e, ...(await prepareResponsePricing(e.row, e.values, e.pricing, responseTypes.types))}
            : e
        );
      next = prepared;
      setEntries(next);
      setConfirm(true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    if (guard.current || uncertain) return;
    guard.current = true;
    setBusy(true);
    setError('');
    let saved = 0,
      failed = false;
    try {
      for (const group of saveGroups()) {
        const e = group[0];
        let row = e.row;
        try {
          if (group.length > 1 || responseDirty(e)) {
            const payload = group.map((member, index) => {
              const r = member.row,
                existing = Object.fromEntries(
                  ['MaterialID', 'WidthMM', 'LengthMM', 'ResponseNotes'].map(k => [k, r[k] ?? null])
                );
              return {
                ...existing,
                ...fieldPayload(
                  member.values,
                  responseFields,
                  r.ConfigurationRequest,
                  !!r.ParentItemID,
                  isMixParent(r)
                ),
                RowNum: index + 1,
                ID: r.ItemID,
                RowVersion: r.ItemRowVersion,
                ...(isMixParent(r) ? {SameConfig: sameConfig(member.values.SameConfig)} : {}),
                ...(Object.keys(member.pricing).length
                  ? {PricingCalculations: activeResponsePricing(member.values, member.pricing)}
                  : {})
              };
            });
            const result = await call<{results: Row[]}>('/api/packaging/response/batch', {rows: payload});
            if (
              result.results?.length !== group.length ||
              result.results.some(r => !['OK', 'ERROR'].includes(String(r.Status)))
            )
              throw new Error('Save outcome unknown. Close and refresh before retrying.');
            if (result.results.some(r => r.Status !== 'OK'))
              throw new ApiError(
                409,
                String(result.results.find(r => r.Status !== 'OK')?.Message || 'Response was not saved.')
              );
            onSaved();
          }
          setEntries(xs => xs.map(x => (group.some(g => g.row.ItemID === x.row.ItemID) ? {...x, done: true} : x)));
          saved += group.length;
        } catch (err) {
          failed = true;
          const message = (err as Error).message;
          setEntries(xs => xs.map(x => (group.some(g => g.row.ItemID === x.row.ItemID) ? {...x, error: message} : x)));
          if (!(err instanceof ApiError) || err.status === 0 || err.status >= 500) {
            setUncertain(true);
            break;
          }
        }
      }
      setSaveSeverity(failed ? (saved ? 'warning' : 'error') : 'success');
      setMessage(saved + ' item(s) saved.' + (failed ? ' Some changes were not saved; see the item messages.' : ''));
      if (!failed) setTick(n => n + 1);
    } finally {
      guard.current = false;
      setBusy(false);
      setConfirm(false);
    }
  }
  const requestNote = String(request.RequestNotes ?? entries[0]?.row.RequestNotes ?? '').trim();
  return (
    <Modal
      label={dialogLabel ?? (readOnly ? 'Packaging request view' : 'Edit Packaging request')}
      className="dialog opportunity-editor record-dialog"
      dirty={unsaved}
      onClose={leave}
    >
      <div className="customer-editor-heading">
        <h2>{title ?? text(request.RequestNumber)}</h2>
        {!configurationOnly && (
          <div className="request-editor-header">
            <strong>
              {text(request.OpportunityNumber)} · {text(request.CustomerName)}
            </strong>
            <Badge value={request.RequestStatus} />
            <span>
              <small>Response due</small> {date(request.ResponseDue)}
            </span>
            <span>
              <small>Requested by</small> {text(request.RequestedByName)}
            </span>
            {!!requestNote && (
              <div className="request-header-note" title={requestNote}>
                <small>Request note</small>
                <p>{requestNote}</p>
              </div>
            )}
          </div>
        )}
        {headerActions}
        <IconButton icon="close" label="Close request editor" disabled={busy} onClick={leave} />
      </div>
      <div className="record-dialog-content" ref={content}>
        {banner}
        <ErrorNote value={error || responseTypes.error} />
        <Notification value={message} severity={saveSeverity} onDismiss={() => setMessage('')} />
        {uncertain && <ErrorNote value="Save outcome uncertain. Close and refresh before making further changes." />}
        {loading ? (
          <p>Loading items…</p>
        ) : (
          <div className="request-editor-list">
            {visibleGroups.map(group => (
              <section
                className={'request-editor-family' + (group.length > 1 ? '' : ' single')}
                key={String(group[0].row.ItemID)}
                aria-label={'Item group ' + group[0].row.ItemID}
              >
                {group.length > 1 && (
                  <h3>
                    Parent item · {text(group[0].row.ProductCode)} <small>{group.length - 1} child item(s)</small>
                  </h3>
                )}
                {group.map(e => {
                  const r = e.row,
                    id = Number(r.ItemID),
                    root = sameConfigRoot(e, entries),
                    first = root ? mixChildren(root, entries)[0] : undefined,
                    linked = !!root && !!r.ParentItemID && first?.row.ItemID !== id,
                    blocked = !!root && !!mixConfigError(root, entries, canResponse);
                  // Start from…: one dialog for accepted Packaging Configs (recommended) and any saved response.
                  const startMenu =
                    canResponse(r) && !linked && !blocked ? (
                      <button
                        type="button"
                        className="start-from-button"
                        aria-label={'Start from for item ' + id}
                        title="Fill this response from a Packaging Config or another saved response"
                        disabled={busy || uncertain || e.done}
                        onClick={() => setConfigItem(id)}
                      >
                        <Icon name="copy" />
                        Start from…
                      </button>
                    ) : null;
                  const moreItems: MenuItem[] =
                    session.is_admin || session.scopes.some(s => ['Packaging', 'PackagingManager'].includes(s))
                      ? [
                          {
                            label: 'Saved pricing history',
                            ariaLabel: 'View saved pricing for item ' + id,
                            disabled: busy,
                            onClick: () => setPricingHistory(id)
                          }
                        ]
                      : [];
                  return (
                    <section
                      className={'panel request-editor-item' + (r.ParentItemID ? ' request-editor-child' : '')}
                      key={id}
                      data-item-id={id}
                      aria-label={'Request item ' + id}
                    >
                      <header>
                        <strong>
                          {r.ParentItemID && (
                            <small className="request-child-label">
                              Child {text(r.MixChildNumber)} of {text(group[0].row.ProductCode)} ·{' '}
                            </small>
                          )}
                          {text(r.ProductCode)} · {text(r.ItemDescription)}
                        </strong>
                        {!configurationOnly && (
                          <div className="request-item-samples">
                            <SampleMark kind="Packaging" show={!r.ParentItemID && r.PackagingSampleRequired} />
                            {!r.ParentItemID && (
                              <SampleReady
                                row={r}
                                readOnly={readOnly}
                                open={!!sampleOpen[id]}
                                onOpen={open => setSampleOpen(all => ({...all, [id]: open}))}
                                onSaved={reply => sampleSaved(id, reply)}
                              />
                            )}
                          </div>
                        )}
                        <div className="request-item-assignment">
                          {showMatches &&
                            !r.ParentItemID &&
                            !r.PackagingConfigNumber &&
                            ['Matches', 'Changed'].includes(configMatches[id]?.Status) && (
                              <button
                                type="button"
                                className={'config-match-chip ' + configMatches[id].Status.toLowerCase()}
                                title={
                                  configMatches[id].Status === 'Matches'
                                    ? 'The saved response is identical to this config. Sales acceptance links it instead of creating a new one.'
                                    : 'The saved response was copied from this config and then changed. Sales acceptance creates a new config.'
                                }
                                onClick={() =>
                                  move(() =>
                                    goTo({page: 'packaging-configs', record: String(configMatches[id].ConfigNumber)})
                                  )
                                }
                              >
                                {configMatches[id].Status === 'Matches'
                                  ? 'Matches ' + configMatches[id].ConfigNumber + ' · reused on acceptance'
                                  : 'Changed from ' + configMatches[id].ConfigNumber + ' · new config on acceptance'}
                              </button>
                            )}
                          {configLinks && !r.ParentItemID && !!r.PackagingConfigNumber && (
                            <button
                              type="button"
                              className="record-link packaging-config-link"
                              aria-label={'Open Packaging Config ' + String(r.PackagingConfigNumber)}
                              title="Accepted packaging saved as a reusable Packaging Config"
                              onClick={() =>
                                move(() => goTo({page: 'packaging-configs', record: String(r.PackagingConfigNumber)}))
                              }
                            >
                              {String(r.PackagingConfigNumber)}
                            </button>
                          )}
                          {readOnly && !configurationOnly && <Badge value={r.ItemStage} />}
                          {!readOnly && !r.ParentItemID ? (
                            <ItemReviewActions
                              item={r}
                              group={group.map(e => e.row)}
                              canAssign={canAssign}
                              user={user}
                              pics={pics}
                              refreshing={busy || loading || uncertain || unsaved}
                              layout="header"
                              extra={startMenu}
                              moreItems={moreItems}
                              onSaved={() => {
                                setTick(n => n + 1);
                                setSaveSeverity('success');
                                setMessage('Item group updated successfully.');
                                onSaved();
                              }}
                            />
                          ) : (
                            <>
                              {!configurationOnly && (readOnly || !!r.ParentItemID) && <PackagingPeople item={r} />}
                              {!configurationOnly && !!r.ParentItemID && <Badge value={r.ItemStage} />}
                              {startMenu}
                              <MenuButton icon="more" ariaLabel={'More actions for item ' + id} items={moreItems} />
                            </>
                          )}
                        </div>
                      </header>

                      {!configurationOnly && !r.ParentItemID && (!!r.SampleReady || sampleOpen[id]) && (
                        <SampleReadyDetails
                          key={String(r.SampleVersion)}
                          rows={group.map(e => e.row)}
                          readOnly={readOnly}
                          onDirty={changed => setSampleDirty(all => ({...all, [id]: changed}))}
                          onSaved={reply => sampleSaved(id, reply)}
                        />
                      )}
                      {!configurationOnly && (
                        <details open={readOnly}>
                          <summary>Packaging requirements</summary>
                          <RequirementSections
                            row={r}
                            values={webRequirementValues(r)}
                            child={!!r.ParentItemID}
                            shelfLife={r.ShelfLifeDays}
                            sample={r.ParentItemID ? undefined : <SampleRequestView row={r} kind="Packaging" />}
                          />
                        </details>
                      )}
                      {copiedConfig[id] && (
                        <p className="config-copied" role="status">
                          Copied from {copiedConfig[id].sources.join(', ')} ({copiedConfig[id].sections.join(', ')}).
                          Review, then save the response.
                          <button
                            type="button"
                            disabled={busy || uncertain || e.done}
                            onClick={() => {
                              if (
                                JSON.stringify(e.values) !== copiedConfig[id].after &&
                                !window.confirm(
                                  'Undo copy also discards the changes you made after copying. Undo anyway?'
                                )
                              )
                                return;
                              update(id, copiedConfig[id].before);
                              setCopiedConfig(({[id]: _, ...rest}) => rest);
                            }}
                          >
                            Undo copy
                          </button>
                        </p>
                      )}
                      <ErrorNote value={e.error} />
                      {e.done && <p>Saved</p>}
                      {!r.ParentItemID && r.ItemStage === 'Pending Review' && canResponse(r) && (
                        <label>
                          Manager review note (optional)
                          <textarea
                            aria-label={'Manager review note for item ' + id}
                            maxLength={1000}
                            value={e.values.ReviewNote || ''}
                            disabled={busy || e.done}
                            onChange={event => update(id, {values: {...e.values, ReviewNote: event.target.value}})}
                          />
                        </label>
                      )}

                      <details open>
                        <summary>{configurationOnly ? 'Packaging configuration' : 'Packaging response'}</summary>
                        <fieldset
                          className={!canResponse(r) || e.done ? 'display-only-fields' : undefined}
                          disabled={busy || uncertain}
                        >
                          <ResponseSections
                            editable={canResponse(r) && !e.done && !uncertain && !busy}
                            configurationOnly={configurationOnly}
                            values={e.values}
                            requestedLayers={r.RequestedLayerCount}
                            netWeight={r.WeightGrams}
                            configuration={r.ConfigurationRequest}
                            product={{
                              ...r,
                              CapturedMixUnitQuantity: capturedMixQuantity(
                                r,
                                entries.map(x => x.row)
                              ),
                              ...(linked
                                ? {
                                    LayerDimensionCaptures: e.copiedDimensions ?? first?.row.LayerDimensionCaptures,
                                    ResponseLayerCount:
                                      first?.row.ResponseLayerCount ?? first?.row.RequestedLayerCount ?? null
                                  }
                                : {}),
                              MixResponseChildren: mixResponseChildren(r, entries)
                            }}
                            configHelp={
                              linked
                                ? 'Packaging settings copied from ' +
                                  text(first?.row.ProductCode) +
                                  '. Nut Density remains independent.'
                                : undefined
                            }
                            sameConfigControl={
                              isMixParent(r) ? (
                                <label className="same-config-toggle">
                                  <FieldLabel
                                    help={
                                      'Copy the first child’s packaging settings to the other children. Density stays separate.' +
                                      (blocked && root === e
                                        ? ' Linked packaging cannot be edited until all children are editable. Turn off Same config to edit independently.'
                                        : '')
                                    }
                                  >
                                    Same config
                                  </FieldLabel>
                                  <input
                                    type="checkbox"
                                    role="switch"
                                    aria-label="Same config"
                                    disabled={!canResponse(r) || e.done}
                                    checked={sameConfig(e.values.SameConfig)}
                                    onChange={event => toggleSameConfig(e, event.target.checked)}
                                  />
                                </label>
                              ) : undefined
                            }
                            configReadOnly={linked || blocked}
                            onChange={(key, value) => {
                              update(id, previous =>
                                responseChange(
                                  previous.values,
                                  previous.pricing,
                                  key,
                                  value,
                                  responseTypes.pallets,
                                  r.ConfigurationRequest,
                                  r
                                )
                              );
                            }}
                            types={responseTypes.types}
                            onTypesChanged={responseTypes.setTypes}
                            pallets={responseTypes.pallets}
                            loading={responseTypes.loading}
                            itemID={id}
                            pricing={e.pricing}
                            pricingResults={e.pricingResults}
                            onPricingApply={(input, result) =>
                              update(id, {
                                pricing: {...e.pricing, [input.PackagingOrder]: input},
                                pricingResults: {...e.pricingResults, [input.PackagingOrder]: result},
                                values: clearCopiedSection(
                                  {...e.values, ...pricingResponseValues(input, result)},
                                  globalOrder(input.PackagingOrder, packagingStart(r, mixResponseChildren(r, entries)))
                                )
                              })
                            }
                          />
                        </fieldset>
                      </details>
                    </section>
                  );
                })}
              </section>
            ))}
          </div>
        )}
      </div>
      <footer className="record-dialog-footer">
        <Pager
          page={page}
          size={size}
          total={groupCount}
          busy={loading || busy || uncertain}
          onPage={n => move(() => setPage(n), true)}
          onSize={n =>
            move(() => {
              setSize(n);
              setPage(1);
              void rememberPageSize(n);
            }, true)
          }
          unit="parent / standalone items"
        />
        <div className="actions record-action-bar">
          <IconButton
            icon="refresh"
            label="Refresh items"
            disabled={busy || loading || uncertain}
            onClick={() => move(() => setTick(n => n + 1))}
          />
          {!readOnly && (
            <>
              <SaveHint
                reason={
                  busy || loading
                    ? ''
                    : blockedReason([
                        [uncertain, UNKNOWN_SAVE],
                        [dirty && sampleUnsaved, 'Save the sample details first.'],
                        [!dirty, 'No changes yet.']
                      ])
                }
              />
              <button
                className="primary"
                disabled={!dirty || sampleUnsaved || busy || loading || uncertain}
                onClick={review}
              >
                Review &amp; save
              </button>
            </>
          )}
        </div>
      </footer>
      {confirm && (
        <Modal
          label="Confirm request save"
          onClose={() => {
            if (!busy) setConfirm(false);
          }}
        >
          <h2>Save changes to {saveGroups().flat().length} item(s)?</h2>
          {saveGroups()
            .flat()
            .some(e => e.row.ItemStage === 'Pending Review') && (
            <p>Confirming will save edits and send each submitted parent/child family to Sales for acceptance.</p>
          )}
          <p>
            Each parent and its children are saved together atomically. Standalone items are saved independently. Same
            config is a separate choice for copying packaging settings.
          </p>
          <div className="actions">
            <button disabled={busy} onClick={() => setConfirm(false)}>
              Back
            </button>
            <button disabled={busy} onClick={save}>
              Confirm save
            </button>
          </div>
        </Modal>
      )}
      {configItem !== null &&
        (() => {
          const e = entries.find(x => Number(x.row.ItemID) === configItem);
          if (!e) return null;
          const start = packagingStart(e.row, mixResponseChildren(e.row, entries));
          return (
            <PackagingConfigPicker
              itemID={configItem}
              start={start}
              layers={layerCount(e.values.ResponseLayerCount)}
              child={!!e.row.ParentItemID}
              values={e.values}
              configs={pageAccess(session, 'packaging-configs')}
              onClose={() => setConfigItem(null)}
              onApply={(reply, source) => {
                const applied = applyReference(e, reply, start);
                setCopiedConfig(previous => ({
                  ...previous,
                  [configItem]: {
                    sources: [...new Set([...(previous[configItem]?.sources ?? []), source])],
                    sections: packagingOrders
                      .concat(['Palletization'] as never[])
                      .filter(section =>
                        [...(previous[configItem]?.sections ?? []), ...Object.keys(reply.sections)].includes(section)
                      ),
                    before: previous[configItem]?.before ?? {
                      values: e.values,
                      pricing: e.pricing,
                      pricingResults: e.pricingResults
                    },
                    after: JSON.stringify(applied.values)
                  }
                }));
                update(configItem, applied);
                setConfigItem(null);
              }}
            />
          );
        })()}
      {pricingHistory !== null && <PricingHistory itemID={pricingHistory} onClose={() => setPricingHistory(null)} />}
    </Modal>
  );
}
