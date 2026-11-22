import {useEffect, useState} from 'react';
import {call} from './api';
import {ErrorNote, Modal, Pager} from './ui';
import {IconButton} from './icons';
import {useSession} from './session';
export type ContainerRecord = {
  ID: number;
  RowVersion: string;
  Code: string;
  Family: 'Dry' | 'Reefer';
  SizeFT: number;
  Status: string;
  Specifications: Record<string, number | null>;
};
export const containerFields: Record<string, string> = {
  length: 'Internal length (mm)',
  width: 'Internal width (mm)',
  height: 'Internal height (mm)',
  door_width: 'Door width (mm)',
  door_height: 'Door height (mm)',
  payload_kg: 'Maximum payload (kg)',
  clearance_length: 'Total length clearance (mm)',
  clearance_width: 'Total width clearance (mm)',
  clearance_height: 'Height clearance (mm)'
};
export function ContainerMaster({canWrite}: {canWrite: boolean}) {
  const admin = useSession().is_admin,
    editable = canWrite && admin;
  const [rows, setRows] = useState<ContainerRecord[]>([]),
    [edit, setEdit] = useState<ContainerRecord | null>(null),
    [error, setError] = useState(''),
    [busy] = useState(false);
  const [query, setQuery] = useState(''),
    [status, setStatus] = useState(''),
    [page, setPage] = useState(1),
    [size, setSize] = useState(25);
  const load = () =>
    call<{rows: ContainerRecord[]}>('/api/load-planning/containers')
      .then(x => setRows(x.rows))
      .catch(e => setError(e.message));
  useEffect(() => {
    load();
  }, []);
  const filtered = rows.filter(
      r => (!status || r.Status === status) && (r.Code + ' ' + r.Family).toLowerCase().includes(query.toLowerCase())
    ),
    visible = filtered.slice((page - 1) * size, page * size);
  function open(r: ContainerRecord) {
    setError('');
    setEdit(structuredClone(r));
  }

  if (!admin) return <p>Only Admin can maintain Container Type Master.</p>;
  return (
    <div className="customers-page opportunity-page">
      <div className="customer-heading">
        <h1>Container Type Master</h1>
      </div>
      <div className="actions">
        <IconButton icon="refresh" label="Refresh containers" disabled={busy} onClick={load} />
      </div>
      <ErrorNote value={error} />
      <div className="filters">
        <label>
          Search
          <input
            aria-label="Search containers"
            value={query}
            placeholder="Container code or family"
            onChange={e => {
              setQuery(e.target.value);
              setPage(1);
            }}
          />
        </label>
        <label>
          Status
          <select
            value={status}
            onChange={e => {
              setStatus(e.target.value);
              setPage(1);
            }}
          >
            <option value="">All statuses</option>
            <option>Active</option>
            <option>Block</option>
          </select>
        </label>
        <button
          type="button"
          onClick={() => {
            setQuery('');
            setStatus('');
            setPage(1);
          }}
        >
          Clear
        </button>
      </div>
      <section className="panel">
        <div className="table-wrap">
          <table className="master-table" aria-label="Container types">
            <thead>
              <tr>
                <th className="record-id-column">
                  ID{' '}
                  {editable && (
                    <IconButton
                      icon="plus"
                      label="Add container"
                      onClick={() =>
                        open({
                          ID: 0,
                          RowVersion: '',
                          Code: '',
                          Family: 'Dry',
                          SizeFT: 20,
                          Status: 'Active',
                          Specifications: {
                            length: null,
                            width: null,
                            height: null,
                            payload_kg: null,
                            clearance_length: 0,
                            clearance_width: 0,
                            clearance_height: 0
                          }
                        })
                      }
                    />
                  )}
                </th>
                <th>Container</th>
                <th>Family</th>
                <th>Internal dimensions (mm)</th>
                <th>Maximum payload (kg)</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {visible.map(r => (
                <tr key={r.ID}>
                  <td>
                    <button className="record-link" onClick={() => open(r)}>
                      #{r.ID}
                    </button>
                  </td>
                  <td>{r.Code}</td>
                  <td>{r.Family}</td>
                  <td>
                    {r.Specifications.length} × {r.Specifications.width} × {r.Specifications.height}
                  </td>
                  <td>{r.Specifications.payload_kg ?? '—'}</td>
                  <td>{r.Status}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!filtered.length && <div className="empty">No container types match.</div>}
        </div>
        <Pager
          page={page}
          size={size}
          total={filtered.length}
          busy={busy}
          onPage={setPage}
          onSize={n => {
            setSize(n);
            setPage(1);
          }}
          unit="containers"
        />
      </section>
      {edit && (
        <ContainerEditor
          row={edit}
          canWrite={editable}
          onClose={() => setEdit(null)}
          onSaved={async () => {
            setEdit(null);
            await load();
          }}
        />
      )}
    </div>
  );
}

export const newContainer = (): ContainerRecord => ({
  ID: 0,
  RowVersion: '',
  Code: '',
  Family: 'Dry',
  SizeFT: 20,
  Status: 'Active',
  Specifications: {
    length: null,
    width: null,
    height: null,
    payload_kg: null,
    clearance_length: 0,
    clearance_width: 0,
    clearance_height: 0
  }
});

export function ContainerEditor({
  row,
  canWrite,
  onClose,
  onSaved
}: {
  row: ContainerRecord;
  canWrite: boolean;
  onClose: () => void;
  onSaved: (record: ContainerRecord) => void | Promise<void>;
}) {
  const editable = canWrite && useSession().is_admin;
  const [edit, setEdit] = useState<ContainerRecord>(structuredClone(row)),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [confirm, setConfirm] = useState(false);
  async function save() {
    if (!editable || busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await call<{ID: number}>('/api/load-planning/containers', {
        ...edit,
        ID: edit.ID || null,
        RowVersion: edit.RowVersion || null
      });
      await onSaved({...edit, ID: result.ID});
    } catch (e) {
      setError((e as Error).message);
      setConfirm(false);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {' '}
      <Modal className="customer-drawer record-dialog" label="Container type" onClose={() => !busy && onClose()}>
        <div className="customer-editor-heading">
          <h2>{edit.ID ? 'Edit' : 'New'} container type</h2>
          <IconButton icon="close" label="Close container" disabled={busy} onClick={() => onClose()} />
        </div>
        <form
          className="record-dialog-form"
          onSubmit={e => {
            e.preventDefault();
            setConfirm(true);
          }}
        >
          <div className="record-dialog-content">
            <ErrorNote value={error} />
            <section className="master-section">
              <h3>Details</h3>
              <fieldset disabled={!editable || busy}>
                <div className="master-fields">
                  <label>
                    Code *
                    <input
                      required
                      maxLength={30}
                      value={edit.Code}
                      onChange={e => setEdit({...edit, Code: e.target.value})}
                    />
                  </label>
                  <label>
                    Family
                    <select
                      value={edit.Family}
                      onChange={e => setEdit({...edit, Family: e.target.value as 'Dry' | 'Reefer'})}
                    >
                      <option>Dry</option>
                      <option>Reefer</option>
                    </select>
                  </label>
                  <label>
                    Size (ft)
                    <input
                      required
                      type="number"
                      min={1}
                      max={100}
                      value={edit.SizeFT}
                      onChange={e => setEdit({...edit, SizeFT: Number(e.target.value)})}
                    />
                  </label>
                  {Object.entries(containerFields).map(([k, label]) => (
                    <label key={k}>
                      {label}
                      <input
                        required={['length', 'width', 'height'].includes(k)}
                        type="number"
                        min={k.startsWith('clearance') ? 0 : 0.001}
                        max={k === 'payload_kg' ? 1000000 : 20000}
                        step=".001"
                        value={edit.Specifications[k] ?? ''}
                        onChange={e =>
                          setEdit({
                            ...edit,
                            Specifications: {
                              ...edit.Specifications,
                              [k]: e.target.value === '' ? null : Number(e.target.value)
                            }
                          })
                        }
                      />
                    </label>
                  ))}
                  <label>
                    Status
                    <select value={edit.Status} onChange={e => setEdit({...edit, Status: e.target.value})}>
                      <option>Active</option>
                      <option>Block</option>
                    </select>
                  </label>
                </div>
              </fieldset>
            </section>
          </div>
          <div className="actions record-action-bar">
            <button className="primary" disabled={busy}>
              Review &amp; save
            </button>
          </div>
        </form>
      </Modal>
      {confirm && (
        <Modal label="Confirm container save" onClose={() => !busy && setConfirm(false)}>
          <h2>Save container type?</h2>
          <p>{edit?.Code}</p>
          <div className="actions">
            <button type="button" disabled={busy} onClick={() => setConfirm(false)}>
              Back
            </button>
            <button className="primary" type="button" disabled={busy} onClick={save}>
              Confirm save
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
