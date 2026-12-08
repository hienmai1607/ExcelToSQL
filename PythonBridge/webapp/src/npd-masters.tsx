import {useState} from 'react';
import type {Row} from './api';
import {SharedMasterView} from './shared-master-view';
import {SharedMasterEditor} from './shared-master-editor';

const MASTERS = {
  'npd-categories': {
    title: 'NPD Category',
    rule: /^\d{1,3}$/,
    format: '1 to 3 digits',
    help: 'Starts the Recipe Code, e.g. 1 in 10001.01. Fixed once a Recipe Code uses it.'
  },
  'ingredient-groups': {
    title: 'Ingredient Group',
    rule: /^[A-Z0-9]{3}$/,
    format: '3 letters or digits',
    help: 'Part of the Internal code, e.g. FLV in RM.FLV-0446-SLA. Fixed once an ingredient uses it.'
  }
};

/** NPD Category and Ingredient Group: a Description and a Code each. */
export function NPDMasters({entity, canWrite}: {entity: keyof typeof MASTERS; canWrite: boolean}) {
  const {title, rule, format, help} = MASTERS[entity];
  const [revision, setRevision] = useState(0),
    [notice, setNotice] = useState(''),
    [editing, setEditing] = useState<{row: Row | null} | null>(null);
  return (
    <section className="customers-page">
      <SharedMasterView
        entity={entity}
        title={title}
        newLabel={'New ' + title}
        recordLabel={'View ' + title}
        canWrite={canWrite}
        initialSort="Code"
        revision={revision}
        notice={notice}
        onDismiss={() => setNotice('')}
        columns={{Description: 'Description', Code: 'Code', Status: 'Status'}}
        onEdit={row => setEditing({row})}
      />
      {editing && (
        <SharedMasterEditor
          row={editing.row}
          canWrite={canWrite}
          title={title}
          endpoint={'/api/npd/' + entity}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setNotice(title + ' saved.');
            setRevision(n => n + 1);
          }}
          initial={() => ({
            Description: String(editing.row?.Description ?? ''),
            Code: String(editing.row?.Code ?? ''),
            Status: String(editing.row?.Status ?? 'Active')
          })}
          validate={v =>
            !v.Description.trim()
              ? 'Description is required.'
              : rule.test(v.Code.trim())
                ? ''
                : 'Code must be ' + format + '.'
          }
          payload={v => ({Description: v.Description.trim(), Code: v.Code.trim(), Status: v.Status})}
          fields={(v, change) => (
            <>
              <label>
                Description *
                <input
                  aria-label="Description"
                  maxLength={100}
                  value={v.Description}
                  onChange={e => change('Description', e.target.value)}
                />
              </label>
              <label>
                Code *
                <input
                  aria-label="Code"
                  maxLength={3}
                  value={v.Code}
                  onChange={e => change('Code', e.target.value.toUpperCase())}
                />
                <small>
                  {format}. {help}
                </small>
              </label>
              <label>
                Status
                <select aria-label="Status" value={v.Status} onChange={e => change('Status', e.target.value)}>
                  <option>Active</option>
                  <option>Block</option>
                </select>
              </label>
            </>
          )}
        />
      )}
    </section>
  );
}
