import {useRef, useState} from 'react';
import {ApiError} from './api';
import {newId} from './id';
import {IconButton} from './icons';
import {Modal, Notification} from './ui';

const ROOT = '/api/npd/sheets/codes/excel/';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
type UploadRow = {
  Row: number;
  RowCount: number;
  RecipeCategory: string;
  NPDDescription: string;
  Nuts: string;
  IngredientCount: number;
  RecipeCode: string | null;
  Status: 'New' | 'New version' | 'Already exists' | 'Error' | 'Saved';
  Messages: string[];
};

/** A workbook goes up as the raw request body, so this does not use the JSON call(). */
async function send(path: string, body?: ArrayBuffer) {
  const headers: Record<string, string> = body ? {'Content-Type': XLSX} : {};
  const user = sessionStorage.getItem('bridge.testUser');
  if (user) headers['X-User-Name'] = user;
  let response: Response;
  try {
    response = await fetch(ROOT + path, {
      method: body ? 'POST' : 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers,
      body
    });
  } catch {
    throw new ApiError(0, 'Cannot reach the API. Check the connection, then retry.');
  }
  if (response.ok) return response;
  const detail = (await response.json().catch(() => null))?.detail;
  throw new ApiError(
    response.status,
    typeof detail === 'string' ? detail : 'API request failed (' + response.status + ').'
  );
}
const tone = {New: 'draft', 'New version': 'draft', 'Already exists': '', Error: 'block', Saved: 'approved'};
const count = (n: number, text: string) => n + ' ' + text + (n === 1 ? '' : 's');

export function RecipeCodeUpload({
  onClose,
  onShowSaved
}: {
  /** saved: whether the list must be read again. */
  onClose: (saved: boolean) => void;
  onShowSaved: () => void;
}) {
  // The file is kept in memory, so what is saved is exactly what was checked.
  const [file, setFile] = useState<{name: string; body: ArrayBuffer; key: string} | null>(null),
    [rows, setRows] = useState<UploadRow[] | null>(null),
    [saved, setSaved] = useState(false),
    [unknown, setUnknown] = useState(false),
    [problems, setProblems] = useState(false),
    [busy, setBusy] = useState(''),
    [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  async function run(label: string, action: () => Promise<void>) {
    setBusy(label);
    setError('');
    try {
      await action();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }
  const download = () =>
    run('Preparing the template…', async () => {
      const url = URL.createObjectURL(await (await send('template')).blob()),
        link = document.createElement('a');
      link.href = url;
      link.download = 'Recipe_Code_Upload.xlsx';
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    });
  const choose = (picked?: File) =>
    picked &&
    run('Checking ' + picked.name + '…', async () => {
      setFile(null);
      setRows(null);
      setSaved(false);
      setProblems(false);
      if (!/\.xlsx$/i.test(picked.name)) throw new Error('Choose an Excel workbook (.xlsx).');
      const body = await picked.arrayBuffer();
      const checked = (await (await send('preview', body)).json()) as {rows: UploadRow[]};
      setFile({name: picked.name, body, key: newId()});
      setRows(checked.rows);
    });
  const save = () =>
    file &&
    run('Saving…', async () => {
      try {
        const result = (await (await send('import?key=' + file.key, file.body)).json()) as {rows: UploadRow[]};
        setRows(result.rows);
        setSaved(true);
        setUnknown(false);
      } catch (e) {
        const status = e instanceof ApiError ? e.status : 0;
        if (status && status < 500) throw e;
        // Same file and key: recipes that were saved are returned, not saved again.
        setUnknown(true);
        throw new Error('The result is not known. Choose Save again: recipes already saved are not saved twice.');
      }
    });
  const usable = (rows ?? []).filter(r => r.Status === 'New' || r.Status === 'New version').length,
    done = (rows ?? []).filter(r => r.Status === 'Saved').length,
    errors = (rows ?? []).filter(r => r.Status === 'Error').length,
    existing = (rows ?? []).filter(r => r.Status === 'Already exists').length,
    shown = (rows ?? []).filter(r => !problems || r.Status === 'Error' || r.Status === 'Already exists');
  return (
    <Modal
      label="Upload recipes from Excel"
      className="dialog npd-dialog recipe-upload"
      dirty={!!usable && !saved}
      onClose={() => !busy && onClose(saved || unknown)}
    >
      <header>
        <h2>Upload recipes from Excel</h2>
        <IconButton
          icon="close"
          label="Close Upload recipes"
          disabled={!!busy}
          onClick={() => onClose(saved || unknown)}
        />
      </header>
      <div className="npd-body">
        <Notification value={error} error onDismiss={() => setError('')} />
        {!saved && (
          <div className="recipe-upload-steps">
            <p>
              Fill the template with one row for each ingredient, then choose the file. It is checked first; nothing is
              saved until you confirm.
            </p>
            <button type="button" disabled={!!busy} onClick={download}>
              Download template
            </button>
            <button
              type="button"
              className={rows ? undefined : 'primary'}
              disabled={!!busy}
              onClick={() => input.current?.click()}
            >
              {rows ? 'Choose another file' : 'Choose file'}
            </button>
            <input
              ref={input}
              type="file"
              hidden
              aria-label="Excel file"
              accept=".xlsx"
              onChange={e => {
                void choose(e.target.files?.[0]);
                // The same file can be chosen again after it is corrected.
                e.target.value = '';
              }}
            />
          </div>
        )}
        {busy && <p role="status">{busy}</p>}
        {rows && (
          <>
            <div className="recipe-upload-summary">
              <strong>{file?.name}</strong>
              <span>
                {[
                  saved ? count(done, 'recipe') + ' saved as Draft' : count(usable, 'recipe') + ' to save',
                  existing && existing + ' skipped (already there)',
                  errors && count(errors, 'recipe') + ' with errors'
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
              {errors + existing > 0 && (
                <label>
                  <input type="checkbox" checked={problems} onChange={e => setProblems(e.target.checked)} /> Only
                  recipes that are not saved
                </label>
              )}
            </div>
            <div className="table-wrap">
              <table aria-label="Recipes in the file">
                <thead>
                  <tr>
                    {['Excel row', 'Category', 'NPD Description', 'Nuts', 'Ingredients', 'Recipe Code', 'Result'].map(
                      h => (
                        <th key={h}>{h}</th>
                      )
                    )}
                  </tr>
                </thead>
                <tbody>
                  {shown.map(r => (
                    <tr key={r.Row}>
                      <td>
                        {r.Row}
                        {r.RowCount > 1 && ' (' + r.RowCount + ' rows)'}
                      </td>
                      <td>{r.RecipeCategory || '—'}</td>
                      <td>{r.NPDDescription || '—'}</td>
                      <td>{r.Nuts || '—'}</td>
                      <td>{r.IngredientCount}</td>
                      <td>{r.RecipeCode ?? (r.Status === 'New' ? 'Automatic' : '—')}</td>
                      <td>
                        <span className={'badge ' + tone[r.Status]}>{r.Status}</span>
                        {r.Messages.map(m => (
                          <p key={m}>{m}</p>
                        ))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
      <footer>
        <button type="button" disabled={!!busy} onClick={() => onClose(saved || unknown)}>
          {saved ? 'Close' : 'Cancel'}
        </button>
        {saved
          ? done > 0 && (
              <button type="button" className="primary" onClick={onShowSaved}>
                Show my Drafts
              </button>
            )
          : rows && (
              <button type="button" className="primary" disabled={!!busy || !usable} onClick={save}>
                {unknown ? 'Save again' : 'Save ' + count(usable, 'recipe') + ' as Draft'}
              </button>
            )}
      </footer>
    </Modal>
  );
}
