import {useEffect, useState} from 'react';
import {call} from './api';
import {timestamp} from './datetime';
import {IconButton} from './icons';
import {Badge, ErrorNote, Modal, Notification} from './ui';

type Settings = {EmailDomain?: string; TestTo?: string; AppURL?: string; BaseFolder?: string};
type Endpoint = {
  Purpose: string;
  Name: string;
  Description: string;
  IsEnabled: boolean;
  HasWebhook: boolean;
  Settings: Settings;
  UpdatedAt: string | null;
  UpdatedByName: string | null;
  RowVersion: string | null;
  /** Attachments that are not in SharePoint yet. */
  Copies?: {Pending: number; Failed: number} | null;
};
const path = '/api/administrator/webhooks';
const status = (row: Endpoint) => (row.IsEnabled ? 'On' : row.HasWebhook ? 'Off' : 'Not set up');

/** Power Automate endpoints, one per purpose. The saved address is a password, so the API never returns it. */
export function WebhookEndpoints() {
  const [rows, setRows] = useState<Endpoint[]>([]),
    [revision, setRevision] = useState(0),
    [busy, setBusy] = useState(true),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [editing, setEditing] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    setBusy(true);
    setError('');
    call<{rows: Endpoint[]}>(path)
      .then(data => active && setRows(data.rows))
      .catch(e => active && setError(e.message))
      .finally(() => active && setBusy(false));
    return () => {
      active = false;
    };
  }, [revision]);
  const current = rows.find(row => row.Purpose === editing);
  return (
    <div className="customers-page administrator-page">
      <div className="customer-heading">
        <h1>Power Automate</h1>
      </div>
      <div className="view-toolbar" role="toolbar" aria-label="Administrator tasks">
        <IconButton
          icon="refresh"
          label="Refresh Power Automate"
          disabled={busy}
          onClick={() => setRevision(n => n + 1)}
        />
      </div>
      <Notification value={notice} onDismiss={() => setNotice('')} />
      <ErrorNote value={error} />
      <section className="panel" aria-busy={busy}>
        <div className="table-wrap">
          <table aria-label="Power Automate endpoints">
            <thead>
              <tr>
                <th>Endpoint</th>
                <th>What it does</th>
                <th>Status</th>
                <th>Last changed</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(row => (
                <tr key={row.Purpose}>
                  <td>
                    <button
                      className="record-link"
                      aria-label={'Edit ' + row.Name}
                      onClick={() => setEditing(row.Purpose)}
                    >
                      {row.Name}
                    </button>
                  </td>
                  <td>
                    {row.Description}
                    {row.IsEnabled && !!row.Copies?.Pending && (
                      <CopyMissing copies={row.Copies} onDone={() => setRevision(n => n + 1)} />
                    )}
                  </td>
                  <td>
                    <Badge value={status(row)} />
                    {row.IsEnabled && row.Settings.TestTo && ' Test mode'}
                  </td>
                  <td>{row.UpdatedAt ? `${row.UpdatedByName}, ${timestamp(row.UpdatedAt)}` : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      {current && (
        <EndpointEditor
          key={current.Purpose + current.RowVersion}
          row={current}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setNotice(current.Name + ' saved.');
            setEditing(null);
            setRevision(n => n + 1);
          }}
        />
      )}
    </div>
  );
}

/** Copies the attachments that are not in SharePoint yet, a few at a time, while each round makes progress. */
function CopyMissing({copies, onDone}: {copies: {Pending: number; Failed: number}; onDone: () => void}) {
  const [left, setLeft] = useState(copies),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  async function run() {
    setBusy(true);
    setError('');
    try {
      for (;;) {
        const result = await call<{copied: number; error: string | null; Pending: number; Failed: number}>(
          path + '/attachments/copy-missing',
          {}
        );
        setLeft(result);
        if (!result.Pending) return onDone();
        if (!result.copied) {
          setError(result.error ? 'Stopped: ' + result.error + '.' : '');
          break;
        }
      }
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  }
  return (
    <div className="webhook-copies">
      <span role="status">
        {left.Pending} {left.Pending === 1 ? 'file is' : 'files are'} not in SharePoint yet
        {left.Failed > 0 && ` (${left.Failed} failed)`}.
      </span>
      <button type="button" className="link" disabled={busy} onClick={() => void run()}>
        {busy ? 'Copying…' : 'Copy now'}
      </button>
      {error && <span className="webhook-copy-error">{error}</span>}
    </div>
  );
}

function EndpointEditor({row, onClose, onSaved}: {row: Endpoint; onClose: () => void; onSaved: () => void}) {
  const email = row.Purpose === 'email';
  const start = {
    enabled: row.IsEnabled,
    url: '',
    remove: false,
    EmailDomain: row.Settings.EmailDomain ?? '',
    TestTo: row.Settings.TestTo ?? '',
    AppURL: row.Settings.AppURL ?? '',
    BaseFolder: row.Settings.BaseFolder ?? ''
  };
  const [form, setForm] = useState(start),
    [to, setTo] = useState(row.Settings.TestTo ?? ''),
    [busy, setBusy] = useState<'save' | 'test' | ''>(''),
    [error, setError] = useState(''),
    [tested, setTested] = useState('');
  const change = (patch: Partial<typeof start>) => {
    setForm(f => ({...f, ...patch}));
    setTested('');
  };
  const dirty = JSON.stringify(form) !== JSON.stringify(start),
    hasUrl = !!form.url.trim() || (row.HasWebhook && !form.remove);
  const problem =
    form.enabled && !hasUrl
      ? 'Enter the URL to turn this on.'
      : email && !form.EmailDomain.trim() && !form.TestTo.trim()
        ? 'Enter the email domain.'
        : '';
  const leave = () => {
    if (!busy && (!dirty || window.confirm('Discard the unsaved changes?'))) onClose();
  };
  async function save() {
    setBusy('save');
    setError('');
    const settings = email
      ? {EmailDomain: form.EmailDomain, TestTo: form.TestTo, AppURL: form.AppURL}
      : {BaseFolder: form.BaseFolder};
    try {
      await call(path + '/' + row.Purpose, {
        RowVersion: row.RowVersion,
        IsEnabled: form.enabled,
        WebhookURL: form.url.trim() || (form.remove ? '' : null),
        Settings: Object.fromEntries(Object.entries(settings).map(([k, v]) => [k, v.trim() || null]))
      });
      onSaved();
    } catch (e) {
      setError((e as Error).message);
      setBusy('');
    }
  }
  async function test() {
    setBusy('test');
    setError('');
    setTested('');
    try {
      const result = await call<{status: number}>(
        path + '/' + row.Purpose + '/test',
        email ? {To: to.trim()} : {To: null}
      );
      setTested(
        email
          ? `Power Automate accepted the test (HTTP ${result.status}). Check that the email arrives.`
          : result.status === 202
            ? 'Power Automate accepted the test (HTTP 202). Check that "Presales test.txt" is in the _Test folder.'
            : 'The flow finished. "Presales test.txt" should be in the _Test folder.'
      );
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy('');
  }
  return (
    <Modal label={row.Name} className="dialog webhook-dialog" onClose={leave} dirty={dirty}>
      <header className="customer-editor-heading">
        <h2>{row.Name}</h2>
        <IconButton icon="close" label="Close" disabled={!!busy} onClick={leave} />
      </header>
      <p className="administrator-help">{row.Description}</p>
      <fieldset className="webhook-fields" disabled={!!busy}>
        <label className="webhook-switch">
          <input type="checkbox" checked={form.enabled} onChange={e => change({enabled: e.target.checked})} />
          Turned on
        </label>
        <label>
          Power Automate URL
          <input
            type="password"
            autoComplete="new-password"
            maxLength={2000}
            placeholder={
              form.remove ? 'Will be removed' : row.HasWebhook ? 'Saved. Enter a new URL to replace it' : 'https://…'
            }
            value={form.url}
            onChange={e => change({url: e.target.value, remove: false})}
          />
          <small>Works like a password, so the saved URL is not shown.</small>
        </label>
        {row.HasWebhook && !form.url && (
          <button
            type="button"
            className="link"
            onClick={() => change({remove: !form.remove, enabled: form.remove ? form.enabled : false})}
          >
            {form.remove ? 'Keep the saved URL' : 'Remove the saved URL'}
          </button>
        )}
        {email && (
          <>
            <label>
              Email domain
              <input
                maxLength={200}
                placeholder="company.com"
                value={form.EmailDomain}
                onChange={e => change({EmailDomain: e.target.value})}
              />
              <small>
                Added to the login name
                {form.EmailDomain.trim() && `: name@${form.EmailDomain.trim()}`}.
              </small>
            </label>
            <label>
              Send everything to (test mode)
              <input
                type="email"
                maxLength={500}
                value={form.TestTo}
                onChange={e => change({TestTo: e.target.value})}
              />
              <small>Only this person gets the emails, marked [TEST]. Leave it blank for the real recipients.</small>
            </label>
            <label>
              App address for links
              <input
                maxLength={300}
                placeholder="http://server-name:8000"
                value={form.AppURL}
                onChange={e => change({AppURL: e.target.value})}
              />
              <small>Blank uses the address of the person who saved the request.</small>
            </label>
          </>
        )}
        {!email && (
          <label>
            Base folder
            <input
              maxLength={200}
              placeholder="Presales"
              value={form.BaseFolder}
              onChange={e => change({BaseFolder: e.target.value})}
            />
            <small>
              Files go to: {[form.BaseFolder.trim(), 'Customer', 'Opportunity number'].filter(Boolean).join(' / ')}
            </small>
          </label>
        )}
      </fieldset>
      <div className="webhook-test">
        {email && (
          <label>
            Send a test email to
            <input type="email" maxLength={500} disabled={!!busy} value={to} onChange={e => setTo(e.target.value)} />
          </label>
        )}
        <button
          type="button"
          disabled={!!busy || dirty || !row.HasWebhook || (email && !to.trim())}
          onClick={() => void test()}
        >
          {busy === 'test' ? 'Sending…' : 'Send test'}
        </button>
        {(dirty || !row.HasWebhook) && <small>Save first; the test uses the saved URL.</small>}
        {tested && <p role="status">{tested}</p>}
      </div>
      <ErrorNote value={error} />
      <div className="actions">
        {dirty && problem && <small className="webhook-problem">{problem}</small>}
        <button type="button" disabled={!!busy} onClick={leave}>
          Cancel
        </button>
        <button type="button" className="primary" disabled={!!busy || !dirty || !!problem} onClick={() => void save()}>
          {busy === 'save' ? 'Saving…' : 'Save'}
        </button>
      </div>
    </Modal>
  );
}
