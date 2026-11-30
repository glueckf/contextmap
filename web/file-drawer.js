// A side panel that shows one config file. Markdown is rendered by default.
// Edit switches the panel to the editor in place.

import { html, useState, useRef } from '/vendor/preact-htm.js';
import { api } from './api.js';
import { useAsync, Scope, openFile, useConfigChanged } from './ui.js';
import { renderMarkdown } from './markdown.js';
import { InlineEditor } from './inline-editor.js';

/**
 * Props: path, onClose, ctx (unused, kept for older callers), editing
 * (start in the editor), actions (extra buttons for the header, like Move
 * and Delete for a skill), title (defaults to the file name).
 */
export function FileDrawer({ path, onClose, editing: startEditing = false, actions = null, title = null }) {
  const { data, error, reload } = useAsync(() => api.get(`/api/file?path=${encodeURIComponent(path)}`), [path]);
  const [tab, setTab] = useState('preview');
  const [editing, setEditing] = useState(startEditing);
  // An undo from the toast, or a save elsewhere, changes what this file
  // says. The listener is set up once, so it reads `editing` from a ref.
  const editingRef = useRef(editing);
  editingRef.current = editing;
  useConfigChanged(() => !editingRef.current && reload());
  const isMd = path.endsWith('.md');
  return html`<div class="backdrop" onClick=${(e) => e.target === e.currentTarget && !editing && onClose()}>
    <div class="drawer" role="dialog" aria-label=${title ?? 'File'}>
      <div class="dhead">
        <div style="min-width:0">
          <h2>${title ?? path.split(/[\\/]/).pop()}</h2>
          <div class="sub">${data?.display ?? path}</div>
        </div>
        ${data?.scope && html`<${Scope} scope=${data.scope} />`}
        <div class="spacer"></div>
        ${!editing && actions}
        ${!editing && data?.editable && html`<button class="small primary" onClick=${() => setEditing(true)}>${data.exists ? 'Edit' : 'Create'}</button>`}
        ${data && !data.editable && html`<span class="faint" style="font-size:12px" data-tip=${data.readOnlyReason ?? ''}>Read-only</span>`}
        <button class="small" onClick=${() => openFile(path)} title="Open in your own editor">Open in editor</button>
        <button class="small ghost" onClick=${onClose} aria-label="Close">✕</button>
      </div>
      <div class="dbody">
        ${error && html`<div class="callout warn">${error.message}</div>`}
        ${data && editing && html`<${InlineEditor} path=${path} display=${data.display} initial=${data.content} onDone=${() => { setEditing(false); reload(); }} />`}
        ${data && !editing && !data.exists && html`<div class="callout">This file does not exist yet.</div>`}
        ${data && data.hidden && html`<div class="callout">${data.hidden}</div>`}
        ${data &&
        !editing &&
        !data.hidden &&
        data.exists &&
        html`${isMd &&
          html`<div class="tabs">
            <button class=${tab === 'preview' ? 'on' : ''} onClick=${() => setTab('preview')}>Rendered</button>
            <button class=${tab === 'source' ? 'on' : ''} onClick=${() => setTab('source')}>Source</button>
          </div>`}
          ${isMd && tab === 'preview'
            ? html`<div class="preview" dangerouslySetInnerHTML=${{ __html: renderMarkdown(data.content) }}></div>`
            : html`<pre class="preview mono" style="white-space:pre-wrap;padding:12px">${data.content}</pre>`}`}
      </div>
    </div>
  </div>`;
}
