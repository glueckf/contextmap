// Editing in place. The editor replaces the rendered file where it was,
// instead of opening a dialog. Saving goes through the same steps as every
// other save: review the diff, confirm, backup, undo.

import { html, useState, useEffect } from '/vendor/preact-htm.js';
import { api } from './api.js';
import { toast, configChanged } from './ui.js';
import { renderMarkdown } from './markdown.js';
import { DiffView, undoLast } from './editor.js';

/** Plan, review and apply one operation. Used by the in-place editor. */
export function useSaveFlow() {
  const [plan, setPlan] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const review = async (op) => {
    setError(null);
    setBusy(true);
    try {
      setPlan(await api.post('/api/plan', op));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api.post('/api/apply', { id: plan.id });
      toast(`Saved: ${r.summary}`, { action: { label: 'Undo', run: undoLast }, ms: 10000 });
      setPlan(null);
      setBusy(false);
      configChanged();
      return true;
    } catch (e) {
      setError(e.message);
      setBusy(false);
      return false;
    }
  };
  return { plan, error, busy, review, confirm, back: () => setPlan(null) };
}

function jsonError(text) {
  try {
    const v = JSON.parse(text);
    if (!v || typeof v !== 'object' || Array.isArray(v)) return 'A settings file must be a JSON object.';
    return null;
  } catch (e) {
    return e.message;
  }
}

/**
 * An editor that sits where the content was shown.
 * Props: path, display, initial (current file text, '' for a new file),
 * onDone() after a save or cancel. Markdown gets Source / Split / Preview,
 * JSON files get live validation and can't be saved while invalid.
 * If `initial` is not given, the file is loaded first.
 */
export function InlineEditor({ path, display, initial, onDone }) {
  const isJson = path.endsWith('.json');
  const [loaded, setLoaded] = useState(initial !== undefined ? { content: initial } : null);
  const [text, setText] = useState(initial ?? '');
  const [view, setView] = useState('source');
  const flow = useSaveFlow();

  useEffect(() => {
    if (initial !== undefined) return;
    api
      .get(`/api/file?path=${encodeURIComponent(path)}`)
      .then((f) => {
        if (!f.editable) {
          toast(f.readOnlyReason ?? 'This file is read-only here.', { error: true });
          onDone?.();
          return;
        }
        setLoaded({ content: f.content });
        setText(f.content);
      })
      .catch((e) => {
        toast(e.message, { error: true });
        onDone?.();
      });
  }, [path]);

  if (!loaded) return html`<div class="inline-editor"><div class="loading">Loading…</div></div>`;

  const parseError = isJson ? jsonError(text) : null;
  const changed = text !== loaded.content;
  const content = isJson && !text.endsWith('\n') ? text + '\n' : text;
  // Escape closes only this editor, and asks before throwing away changes.
  const onKeyDown = (e) => {
    if (e.key !== 'Escape' || flow.plan) return;
    e.stopPropagation();
    if (!changed || window.confirm('Discard your changes to this file?')) onDone?.();
  };

  if (flow.plan) {
    return html`<div class="inline-editor reviewing">
      <div class="ie-head">
        <b>Review: ${flow.plan.summary}</b>
        <span class="muted">This is exactly what will be written. A backup is kept, and you can undo afterwards.</span>
      </div>
      ${flow.plan.notes?.map((n) => html`<div class="callout warn">${n}</div>`)}
      <${DiffView} changes=${flow.plan.changes} />
      <div class="ie-foot">
        ${flow.error && html`<span class="err">${flow.error}</span>`}
        <div class="spacer"></div>
        <button onClick=${flow.back} disabled=${flow.busy}>Back</button>
        <button class="primary" disabled=${flow.busy} onClick=${async () => (await flow.confirm()) && onDone?.()}>${flow.busy ? 'Saving…' : 'Confirm and save'}</button>
      </div>
    </div>`;
  }

  return html`<div class="inline-editor" onKeyDown=${onKeyDown}>
    <div class="ie-head">
      <span class="mono faint">${display ?? path}</span>
      <div class="spacer"></div>
      ${!isJson &&
      html`<div class="tabs compact">
        ${['source', 'split', 'preview'].map((v) => html`<button class=${view === v ? 'on' : ''} onClick=${() => setView(v)}>${v[0].toUpperCase() + v.slice(1)}</button>`)}
      </div>`}
    </div>
    ${isJson && html`<div class="callout">This shows the raw file, including any secrets in it. Invalid JSON can't be saved.</div>`}
    <div class=${view === 'split' && !isJson ? 'split' : ''}>
      ${(isJson || view !== 'preview') && html`<textarea class="editor-area" spellcheck="false" value=${text} onInput=${(e) => setText(e.target.value)} aria-label=${`Edit ${display ?? path}`}></textarea>`}
      ${!isJson && view !== 'source' && html`<div class="preview editor-preview" dangerouslySetInnerHTML=${{ __html: renderMarkdown(text) }}></div>`}
    </div>
    ${isJson && html`<div class=${parseError ? 'err' : 'muted'} style="font-size:12.5px">${parseError ? `Invalid JSON: ${parseError}` : 'Valid JSON.'}</div>`}
    <div class="ie-foot">
      ${flow.error && html`<span class="err">${flow.error}</span>`}
      <div class="spacer"></div>
      <button onClick=${() => onDone?.()}>Cancel</button>
      <button class="primary" disabled=${flow.busy || !changed || !!parseError} onClick=${() => flow.review({ type: 'writeFile', path, content })}>${flow.busy ? 'Checking…' : 'Review changes'}</button>
    </div>
  </div>`;
}
