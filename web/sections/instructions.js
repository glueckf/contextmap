// Instructions: every CLAUDE.md and rule file, rendered as Markdown, with
// its imports expanded right where they are pulled in. For one repo there is
// also "What Claude reads": all files that load at the start, in load order,
// as one continuous document.

import { html, useState, useEffect, useLayoutEffect, useRef, useMemo, createContext, useContext } from '/vendor/preact-htm.js';
import { useInstructions, matchesScope } from '../data.js';
import { ErrorBox, SCOPE_INFO, openFile, fmtTokens } from '../ui.js';
import { renderMarkdown } from '../markdown.js';
import { InlineEditor } from '../inline-editor.js';
import { InstructionsDialog } from '../editor.js';
import { SectionHead, RepoGroups, Scope, Tokens, Status } from './common.js';

const LATER = new Set(['conditional', 'on-demand']);
const CAP_PX = 420;

// Lets an import's Edit lift the height cap of the card it sits in, so the
// editor is never cut off.
const UncapContext = createContext(null);
// The root file of the card or part an import sits in, plus who imported
// each file first. Used to explain a duplicate import correctly.
const RootContext = createContext(null);
// Displays of the files on screen, so "also imported by X above" only says
// "above" when X really is shown.
const VisibleContext = createContext(null);
// Open editors per view, so a card with an open editor stays mounted when
// the scope filter would hide it.
const EditTrackContext = createContext(null);
const DocIdContext = createContext(null);

// The Files / What Claude reads choice is kept while you switch tabs.
let lastMode = 'files';
let nextEditorKey = 1;

const baseName = (p) => String(p).split(/[\\/]/).pop();
const isRule = (doc) => /[\\/]rules[\\/]/.test(doc.path);
const sumTokens = (docs) => docs.reduce((n, d) => n + (d.totalTokens ?? 0), 0);
const plural = (n, one, many) => (n === 1 ? `1 ${one}` : `${n} ${many}`);

/** File name for a card: "CLAUDE.md", "rules/api.md" or "src/payments/CLAUDE.md". */
function docTitle(doc) {
  if (doc.subfolder) return doc.name;
  if (isRule(doc)) return `rules/${baseName(doc.path)}`;
  return baseName(doc.path);
}

/**
 * A link like [setup](#setup) inside a CLAUDE.md would change the page's
 * route and close any open editor. Keep it on the page instead.
 */
function onMarkdownClick(e) {
  const a = e.target.closest?.('a[href^="#"]');
  if (!a) return;
  e.preventDefault();
  const id = decodeURIComponent(a.getAttribute('href').slice(1));
  if (id) document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function Markdown({ text }) {
  return html`<div class="ins-md" onClick=${onMarkdownClick} dangerouslySetInnerHTML=${{ __html: renderMarkdown(text) }}></div>`;
}

/**
 * If a text part ends with a line that is only the import itself, like
 * "@docs/conventions.md", drop that line. The labelled block right below
 * already shows it.
 */
function tidySegments(segments) {
  return segments.map((s, i) => {
    const next = segments[i + 1];
    if (s.type !== 'text' || next?.type !== 'import') return s;
    const lines = s.text.replace(/\s+$/, '').split('\n');
    if (lines[lines.length - 1].trim() !== `@${next.ref}`) return s;
    return { ...s, text: lines.slice(0, -1).join('\n') };
  });
}

/** Count duplicate and missing imports anywhere below a file, for its header. */
function importFlags(segments, chain, acc = { duplicate: 0, loop: 0, missing: 0 }) {
  for (const s of segments) {
    if (s.type !== 'import') continue;
    if (!s.exists) acc.missing += 1;
    else if (s.duplicate && chain.includes(s.path)) acc.loop += 1;
    else if (s.duplicate) acc.duplicate += 1;
    importFlags(s.segments, [...chain, s.path], acc);
  }
  return acc;
}

/**
 * For one root file: which file imported each file first. Discovery reads
 * imports depth first in text order, and walking the segments the same way
 * gives the same order.
 */
function firstImporters(rootPath, rootDisplay, segments) {
  const first = new Map();
  const walk = (segs, parent) => {
    for (const s of segs) {
      if (s.type !== 'import' || !s.exists || s.duplicate) continue;
      if (!first.has(s.path)) first.set(s.path, parent);
      walk(s.segments, { path: s.path, display: s.display });
    }
  };
  walk(segments, { path: rootPath, display: rootDisplay });
  return first;
}

/** Provides the root file context for the imports below one card or part. */
function Root({ doc, children }) {
  const value = useMemo(
    () => ({ path: doc.path, display: doc.display, first: firstImporters(doc.path, doc.display, doc.segments) }),
    [doc],
  );
  return html`<${RootContext.Provider} value=${value}>${children}</${RootContext.Provider}>`;
}

/** Keeps the card mounted while this editor is open, even if the scope filter hides it. */
function useTrackEditing(on, ownId) {
  const tracker = useContext(EditTrackContext);
  const fromContext = useContext(DocIdContext);
  const docId = ownId ?? fromContext;
  const key = useRef(null);
  if (key.current === null) key.current = nextEditorKey++;
  useEffect(() => {
    if (!tracker || !docId || !on) return undefined;
    tracker.set(key.current, docId, true);
    return () => tracker.set(key.current, docId, false);
  }, [on, tracker, docId]);
}

/** Which docs have an open editor in one view. Re-renders the section when that changes. */
function useEditTracker() {
  const [, bump] = useState(0);
  const ref = useRef(null);
  if (!ref.current) {
    const open = new Map();
    ref.current = {
      ids: () => new Set(open.values()),
      set(key, docId, on) {
        const had = open.has(key);
        if (on) open.set(key, docId);
        else open.delete(key);
        if (had !== on) bump((n) => n + 1);
      },
    };
  }
  return ref.current;
}

function FlagTags({ doc }) {
  const f = importFlags(doc.segments, [doc.path]);
  return html`${f.duplicate > 0 &&
    html`<span class="tag" data-tip="The same file is imported more than once. Claude reads it once. The repeat is marked where it occurs.">${plural(f.duplicate, 'duplicate import', 'duplicate imports')}</span>`}
  ${f.loop > 0 &&
    html`<span class="tag" data-tip="An import points back to a file that is already being read. Claude Code does not read it again. Marked where it occurs.">${plural(f.loop, 'import loop', 'import loops')}</span>`}
  ${f.missing > 0 && html`<span class="tag ins-tag-warn" data-tip="An import points to a file that does not exist. Claude Code skips it.">${plural(f.missing, 'import not found', 'imports not found')}</span>`}`;
}

/**
 * Text and import segments of one file, imports expanded recursively.
 * `parent` is the file these segments belong to, `chain` the paths of all
 * files above it, root first.
 */
function Segments({ segments, ctx, parent, chain }) {
  return html`${tidySegments(segments).map((s, i) =>
    s.type === 'text'
      ? s.text.trim()
        ? html`<${Markdown} key=${i} text=${s.text} />`
        : null
      : html`<${ImportBlock} key=${`${i}:${s.path}`} seg=${s} ctx=${ctx} parent=${parent} chain=${chain} />`,
  )}`;
}

/** Why a duplicate import is not read again: a loop, a repeat in this file, or an earlier import elsewhere. */
function DuplicateFlag({ seg, parent, chain }) {
  const root = useContext(RootContext);
  let tag = 'duplicate';
  let why;
  if (chain.includes(seg.path)) {
    tag = 'import loop';
    why =
      seg.path === root?.path
        ? html`This points back to <span class="mono">${seg.display}</span>, the file all of this starts from. Claude Code does not read it again.`
        : html`This points back to <span class="mono">${seg.display}</span>, which is already being read further up. Claude Code does not read it again.`;
  } else {
    const first = root?.first.get(seg.path);
    if (first && first.path === parent.path) why = 'Already imported above in this file. Claude reads it once, so it only counts once here.';
    else if (first)
      why = html`Already imported earlier by <span class="mono">${first.display}</span>. Claude reads it once, so it only counts once here.`;
    else why = 'Already imported earlier from this file. Claude reads it once, so it only counts once here.';
  }
  return html`<div class="ins-flag">
    <code>@${seg.ref}</code>
    <span class="tag">${tag}</span>
    <span class="muted">${why}</span>
  </div>`;
}

/** One import: a labelled, nested block, or a compact flag if it is a duplicate or missing. */
function ImportBlock({ seg, ctx, parent, chain }) {
  const [editing, setEditing] = useState(false);
  const uncap = useContext(UncapContext);
  const visible = useContext(VisibleContext);
  useTrackEditing(editing);
  if (!seg.exists) {
    return html`<div class="ins-flag warn">
      <code>@${seg.ref}</code>
      <span class="tag">file not found</span>
      <span class="muted">Claude Code skips this import. Expected at <span class="mono">${seg.display}</span>.</span>
    </div>`;
  }
  if (seg.duplicate) return html`<${DuplicateFlag} seg=${seg} parent=${parent} chain=${chain} />`;
  if (seg.hidden) {
    return html`<div class="ins-flag">
      <code>@${seg.ref}</code>
      <span class="tag">not shown</span>
      <span class="muted">${seg.hidden}</span>
    </div>`;
  }
  const nested = seg.totalTokens !== seg.tokens;
  const alsoShown = seg.alsoImportedBy && (!visible || visible.has(seg.alsoImportedBy));
  return html`<div class="ins-import">
    <div class="ins-import-head">
      <span class="ins-import-label">Imported from <button class="link mono" title="View this file" onClick=${() => ctx.onView(seg.path)}>${seg.display}</button></span>
      <code class="faint">@${seg.ref}</code>
      <span class="ins-tok"><${Tokens} n=${seg.tokens} />${nested && html`<span class="faint">, ≈ ${fmtTokens(seg.totalTokens)} with its imports</span>`}</span>
      ${seg.alsoImportedBy &&
      (alsoShown
        ? html`<span class="tag" data-tip="An earlier file pulls in the same file. It is counted in both totals here.">also imported by ${seg.alsoImportedBy} above</span>`
        : html`<span class="tag" data-tip="An earlier file pulls in the same file. That file is hidden by the scope filter right now. It is counted in both totals here."
            >also imported by ${seg.alsoImportedBy}</span
          >`)}
      <div class="spacer"></div>
      ${!editing &&
      (seg.editable
        ? html`<button
            class="small ghost"
            onClick=${() => {
              uncap?.();
              setEditing(true);
            }}
          >
            Edit
          </button>`
        : html`<span class="faint ins-ro" data-tip=${seg.readOnlyReason ?? ''} tabindex="0">Read-only</span>`)}
      <button class="small ghost" title="Open in your own editor" aria-label=${`Open ${seg.display} in your own editor`} onClick=${() => openFile(seg.path)}>↗</button>
    </div>
    <div class="ins-import-body">
      ${editing
        ? html`<${InlineEditor} path=${seg.path} display=${seg.display} onDone=${() => setEditing(false)} />`
        : html`<${Segments} segments=${seg.segments} ctx=${ctx} parent=${{ path: seg.path, display: seg.display }} chain=${[...chain, seg.path]} />`}
    </div>
  </div>`;
}

/**
 * Caps tall content with a fade and a "Show all" button. Focus moving into
 * the hidden part (Tab, find in page) opens it, so nothing ends up scrolled
 * out of sight inside the cap.
 */
function Capped({ children, on = true }) {
  const ref = useRef(null);
  const [tall, setTall] = useState(false);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    if (ref.current) setTall(ref.current.scrollHeight > CAP_PX + 40);
  });
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const reveal = (target) => {
      if (!el.classList.contains('capped')) return;
      setOpen(true);
      requestAnimationFrame(() => {
        el.scrollTop = 0;
        if (target instanceof Element) target.scrollIntoView({ block: 'nearest' });
      });
    };
    const onFocus = (e) => reveal(e.target);
    const onScroll = () => {
      if (el.scrollTop > 0) reveal(null);
    };
    el.addEventListener('focusin', onFocus);
    el.addEventListener('scroll', onScroll);
    return () => {
      el.removeEventListener('focusin', onFocus);
      el.removeEventListener('scroll', onScroll);
    };
  }, []);
  const capped = on && tall && !open;
  return html`<${UncapContext.Provider} value=${() => setOpen(true)}>
      <div class="ins-cap ${capped ? 'capped' : ''}" ref=${ref} style=${capped ? `max-height:${CAP_PX}px` : ''}>${children}</div>
    </${UncapContext.Provider}>
    ${on && tall && html`<div class="ins-more"><button class="small" aria-expanded=${open} onClick=${() => setOpen(!open)}>${open ? 'Show less' : 'Show all'}</button></div>`}`;
}

/** Token counts for a file: its own text, and the total with imports. */
function DocTokens({ doc }) {
  const withImports = doc.totalTokens !== doc.ownTokens;
  return html`<span class="ins-tok" data-tip="Estimated tokens, about 4 characters per token. The first number is the file itself.">
    ≈ ${fmtTokens(doc.ownTokens)} tok${withImports && html`<span class="faint">, ≈ ${fmtTokens(doc.totalTokens)} with imports</span>`}
  </span>`;
}

/** Edit / Read-only and "Open in editor" for a file. */
function DocActions({ doc, onEdit }) {
  return html`${doc.editable
      ? html`<button class="small" onClick=${onEdit}>Edit</button>`
      : html`<span class="faint ins-ro" data-tip=${doc.readOnlyReason ?? 'Read-only here.'} tabindex="0">Read-only</span>`}
    <button class="small ghost" title="Open in your own editor" onClick=${() => openFile(doc.path)}>Open in editor</button>`;
}

const isEmpty = (doc) => !doc.segments.length && !String(doc.text ?? '').trim();

/** One instruction file as a card, rendered as Markdown. Edit swaps the body for the editor. */
function DocCard({ doc, ctx, outside }) {
  const [editing, setEditing] = useState(false);
  const skipped = doc.status === 'disabled';
  const [showSkipped, setShowSkipped] = useState(false);
  // The card sits outside its own DocIdContext, so it passes its id.
  useTrackEditing(editing, doc.id);
  let body = null;
  if (editing) body = html`<${InlineEditor} path=${doc.path} display=${doc.display} onDone=${() => setEditing(false)} />`;
  else if (skipped && !showSkipped) body = null;
  else if (isEmpty(doc)) body = html`<div class="ins-empty">Empty file. Claude reads nothing from it.</div>`;
  else
    body = html`<${Capped}><${Segments} segments=${doc.segments} ctx=${ctx} parent=${{ path: doc.path, display: doc.display }} chain=${[doc.path]} /></${Capped}>`;
  return html`<${DocIdContext.Provider} value=${doc.id}><${Root} doc=${doc}>
    <article class="ins-card ${skipped ? 'skipped' : ''} ${LATER.has(doc.status) ? 'later' : ''} ${body ? '' : 'no-body'}">
      <header class="ins-card-head">
        <div class="ins-card-title">
          <span class="ins-name">${docTitle(doc)}</span>
          <${Scope} scope=${doc.scope} />
          <${Status} status=${doc.status} note=${doc.statusNote} />
          <${DocTokens} doc=${doc} />
          <${FlagTags} doc=${doc} />
        </div>
        <div class="ins-card-actions">${!editing && html`<${DocActions} doc=${doc} onEdit=${() => setEditing(true)} />`}</div>
        <button class="link mono ins-path" title="View this file in the side panel" onClick=${() => ctx.onView(doc.path)}>${doc.display}</button>
        ${doc.statusNote &&
        html`<div class="ins-note">
          ${doc.statusNote}${skipped && !editing && html` <button class="link" onClick=${() => setShowSkipped(!showSkipped)}>${showSkipped ? 'Hide content' : 'Show content'}</button>`}
        </div>`}
        ${outside && html`<div class="ins-note ins-outside">Outside the current scope filter. It stays here while its editor is open.</div>`}
      </header>
      ${body && html`<div class="ins-card-body">${body}</div>`}
    </article>
  </${Root}></${DocIdContext.Provider}>`;
}

/** Cards in load order: what loads at the start, then what loads later, then what is skipped. */
function DocList({ docs, ctx, scope }) {
  const now = docs.filter((d) => d.status === 'active');
  const later = docs.filter((d) => LATER.has(d.status));
  const skipped = docs.filter((d) => d.status === 'disabled');
  const cards = (list) => list.map((d) => html`<${DocCard} key=${d.id} doc=${d} ctx=${ctx} outside=${!matchesScope(d, scope)} />`);
  return html`<div class="ins-list">
    ${cards(now)}
    ${later.length > 0 &&
    html`<div class="ins-subhead">Loaded later <span class="faint">Conditional rules and CLAUDE.md files in subfolders. Claude reads them only when it works with matching files.</span></div>
      ${cards(later)}`}
    ${skipped.length > 0 &&
    html`<div class="ins-subhead">Skipped <span class="faint">Excluded by claudeMdExcludes in your settings. Claude does not read these.</span></div>
      ${cards(skipped)}`}
  </div>`;
}

/** One file inside "What Claude reads". */
function ReadsPart({ doc, ctx, outside }) {
  return html`<${DocIdContext.Provider} value=${doc.id}><${Root} doc=${doc}>
    <section class="ins-part">
      <div class="ins-part-head">
        <button class="link mono" title="View this file" onClick=${() => ctx.onView(doc.path)}>${doc.display}</button>
        <${Scope} scope=${doc.scope} />
        <${DocTokens} doc=${doc} />
        ${outside && html`<span class="faint">Outside the scope filter, kept while you edit</span>`}
      </div>
      <div class="ins-part-body">
        ${isEmpty(doc)
          ? html`<div class="ins-empty">Empty file. Claude reads nothing from it.</div>`
          : html`<${Segments} segments=${doc.segments} ctx=${ctx} parent=${{ path: doc.path, display: doc.display }} chain=${[doc.path]} />`}
      </div>
    </section>
  </${Root}></${DocIdContext.Provider}>`;
}

/** All files that load at the start, concatenated in load order, as one document. */
function ReadsView({ docs, allDocs, ctx, scope, repoName }) {
  const startup = docs.filter((d) => d.status === 'active' || d.status === 'disabled');
  const active = docs.filter((d) => d.status === 'active' && matchesScope(d, scope));
  const later = docs.filter((d) => LATER.has(d.status));
  const allActive = allDocs.filter((d) => d.status === 'active');
  const filtered = scope && scope !== 'all';
  return html`<div class="ins-reads-wrap">
    <div class="ins-reads-total">
      <b>≈ ${sumTokens(allActive).toLocaleString()} tokens</b>
      <span class="muted">from ${plural(allActive.length, 'file', 'files')}, read at the start of every session in ${repoName ?? 'this repo'}. In the order Claude Code loads them, imports included.</span>
    </div>
    ${filtered &&
    html`<div class="callout">Only showing ${SCOPE_INFO[scope]?.label ?? scope} files (≈ ${fmtTokens(sumTokens(active))} tokens). Pick All scopes to see the whole document.</div>`}
    ${startup.length === 0
      ? html`<div class="empty-group">Nothing at this scope is read at the start.</div>`
      : html`<div class="ins-reads">
          ${startup.map((d) =>
            d.status === 'disabled'
              ? html`<div class="ins-reads-skip" key=${d.id}>
                  <span class="tag">skipped</span>
                  <button class="link mono" onClick=${() => ctx.onView(d.path)}>${d.display}</button>
                  <span class="faint">${d.statusNote}</span>
                </div>`
              : html`<${ReadsPart} key=${d.id} doc=${d} ctx=${ctx} outside=${!matchesScope(d, scope)} />`,
          )}
        </div>`}
    ${later.length > 0 &&
    html`<div class="ins-later">
      <div class="ins-subhead">Loaded later <span class="faint">Not part of the start. Claude reads these when it works with matching files.</span></div>
      ${later.map(
        (d) => html`<div class="ins-later-row" key=${d.id}>
          <button class="link mono" onClick=${() => ctx.onView(d.path)}>${d.subfolder ? d.name : d.display}</button>
          <${Scope} scope=${d.scope} />
          <${Tokens} n=${d.totalTokens} />
          <span class="faint">${d.statusNote}</span>
        </div>`,
      )}
    </div>`}
  </div>`;
}

/** Files / What Claude reads. In the all-repos view the second needs a repo. */
function ModeToggle({ mode, setMode, canRead }) {
  const button = (m, label, disabled = false) =>
    html`<button aria-pressed=${mode === m} class=${mode === m ? 'on' : ''} disabled=${disabled} onClick=${() => setMode(m)}>${label}</button>`;
  return html`<div class="ins-mode">
    <div class="tabs compact" role="group" aria-label="View">${button('files', 'Files')} ${button('reads', 'What Claude reads', !canRead)}</div>
    ${!canRead && html`<span class="faint">Pick a repo above to see everything Claude reads there, in order, as one document.</span>`}
  </div>`;
}

/** Visible docs for one view: what matches the scope, plus any card with an open editor. */
function keepVisible(allDocs, scope, tracker) {
  const editing = tracker.ids();
  return allDocs.filter((d) => matchesScope(d, scope) || editing.has(d.id));
}

export function InstructionsSection({ target, scope, ctx, embedded }) {
  const { data, error } = useInstructions(target);
  const [mode, setModeState] = useState(lastMode);
  const setMode = (m) => {
    lastMode = m;
    setModeState(m);
  };
  const filesTracker = useEditTracker();
  const readsTracker = useEditTracker();
  const isRepo = target !== 'all' && target !== 'global';
  const showReads = isRepo && mode === 'reads';

  const allDocs = data?.docs ?? [];
  const docs = allDocs.filter((d) => matchesScope(d, scope));
  const startDocs = docs.filter((d) => d.status === 'active');
  const filesDocs = keepVisible(allDocs, scope, filesTracker);
  const readsDocs = keepVisible(allDocs, scope, readsTracker);

  const notAtStart = docs.length - startDocs.length;
  const tokenNote =
    data && target !== 'all' && notAtStart > 0
      ? ` The token count covers the ${plural(startDocs.length, 'file', 'files')} read at the start. ${notAtStart === 1 ? 'The other one loads later or is skipped.' : `The other ${notAtStart} load later or are skipped.`}`
      : '';
  const actions = html`<button class="small" onClick=${() => ctx.openDialog(html`<${InstructionsDialog} ctx=${ctx} onClose=${() => ctx.openDialog(null)} open=${(c, p) => c.onView(p, { editing: true })} />`)}>Edit instructions</button>`;
  const head = html`<${SectionHead}
    title="Instructions"
    count=${data ? docs.length : undefined}
    tokens=${data && target !== 'all' ? sumTokens(startDocs) : undefined}
    explain=${`CLAUDE.md files and rules. Claude reads them in full at the start of a session. Imports are shown where they are pulled in.${tokenNote}`}
    actions=${actions}
  />`;

  // Both views stay mounted and only one is shown, so an editor open in one
  // survives a switch to the other.
  let content;
  if (error) content = html`<${ErrorBox} error=${error} />`;
  else if (!data) content = html`<div class="loading">Loading…</div>`;
  else
    content = html`<div hidden=${showReads}>
        <${EditTrackContext.Provider} value=${filesTracker}>
          <${VisibleContext.Provider} value=${new Set(filesDocs.map((d) => d.display))}>
            <${RepoGroups}
              items=${filesDocs}
              all=${target === 'all'}
              empty=${allDocs.length ? 'No instruction files at this scope.' : 'No CLAUDE.md or rule files yet. Use Edit instructions to create one.'}
              render=${(items) => html`<${DocList} docs=${items} ctx=${ctx} scope=${scope} />`}
            />
          </${VisibleContext.Provider}>
        </${EditTrackContext.Provider}>
      </div>
      ${isRepo &&
      html`<div hidden=${!showReads}>
        <${EditTrackContext.Provider} value=${readsTracker}>
          <${VisibleContext.Provider} value=${new Set(readsDocs.filter((d) => d.status === 'active').map((d) => d.display))}>
            <${ReadsView} docs=${readsDocs} allDocs=${allDocs} ctx=${ctx} scope=${scope} repoName=${data.repo?.name ?? ctx.repo?.name} />
          </${VisibleContext.Provider}>
        </${EditTrackContext.Provider}>
      </div>`}`;

  return html`<div class="ins-section">
    ${head}
    ${target !== 'global' && html`<${ModeToggle} mode=${isRepo ? mode : 'files'} setMode=${setMode} canRead=${isRepo} />`}
    ${content}
  </div>`;
}
