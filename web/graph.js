// The overview graph: build nodes and edges from the overview data, lay
// them out with dagre (a layered graph layout, so nodes never overlap),
// and draw them as SVG with pan and zoom.

import { html, useState, useEffect, useRef, useMemo } from '/vendor/preact-htm.js';
import { fmtTokens } from './ui.js';

const GROUP_COLLAPSE_OVER = 3;

let measureCtx = null;
function textWidth(text, font = '600 13px -apple-system, BlinkMacSystemFont, Segoe UI, Inter, sans-serif') {
  if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d');
  measureCtx.font = font;
  return measureCtx.measureText(text).width;
}
const SUB_FONT = '400 11px -apple-system, BlinkMacSystemFont, Segoe UI, Inter, sans-serif';

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const GROUP_NOUN = {
  instructions: ['instruction file', 'instruction files'],
  skills: ['skill', 'skills'],
  commands: ['command', 'commands'],
  agents: ['subagent', 'subagents'],
  permissions: ['permission rule', 'permission rules'],
  hooks: ['hook', 'hooks'],
  mcp: ['MCP server', 'MCP servers'],
  plugins: ['plugin', 'plugins'],
  settings: ['setting', 'settings'],
};
/** Small groups start open, big ones start collapsed. The user can flip either. */
export function isOpen(expanded, g) {
  const gid = `g:${g.kind}`;
  if (expanded.has(gid)) return true;
  if (expanded.has(`!${gid}`)) return false;
  return g.count <= GROUP_COLLAPSE_OVER;
}

const groupText = (g) => plural(g.count, ...(GROUP_NOUN[g.kind] ?? [g.label, g.label]));

function sized(node) {
  const titleW = textWidth(node.title);
  const subW = node.sub ? textWidth(node.sub, SUB_FONT) : 0;
  const extraW = node.expander ? textWidth(node.expander, SUB_FONT) + 14 : 0;
  node.width = Math.ceil(Math.max(titleW + extraW, subW) + 30);
  node.height = node.sub ? 48 : 32;
  return node;
}

/**
 * Turn overview data into graph nodes and edges.
 * expanded: set of group ids the user opened. showRepoItems: draw what each repo adds.
 */
export function buildGraph(data, { expanded, showRepoItems }) {
  const nodes = [];
  const edges = [];

  const hub = sized({
    id: 'hub',
    type: 'hub',
    scope: 'user',
    title: `Global  ${data.global.display}`,
    sub: `Everywhere · ≈ ${fmtTokens(data.global.alwaysTokens)} tokens in every session`,
    href: '#/global',
  });
  nodes.push(hub);

  if (data.managed) {
    const count = data.managed.groups.reduce((n, g) => n + g.count, 0);
    nodes.push(sized({ id: 'managed', type: 'managed', scope: 'managed', title: 'Managed by your organisation', sub: `${plural(count, 'item', 'items')} · always wins`, href: '#/global' }));
    edges.push({ from: 'managed', to: 'hub' });
  }

  for (const g of data.global.groups) {
    const gid = `g:${g.kind}`;
    const open = isOpen(expanded, g);
    nodes.push(sized({ id: gid, type: 'group', scope: 'user', title: g.label, sub: groupText(g), expander: open ? '▾ hide' : '▸ show', toggle: gid }));
    edges.push({ from: gid, to: 'hub' });
    if (!open) continue;
    g.items.forEach((item, i) => {
      const id = `${gid}:${i}`;
      const title = item.name.length > 48 ? item.name.slice(0, 46) + '…' : item.name;
      nodes.push(sized({ id, type: 'item', scope: item.scope, title, full: item.name, href: '#/global', status: item.status }));
      edges.push({ from: id, to: gid });
    });
  }

  // CLAUDE.md files in folders above the repos. They flow into every repo below them.
  const parents = new Map();
  for (const repo of data.repos) {
    for (const p of repo.parents) {
      if (!parents.has(p.path)) parents.set(p.path, { ...p, repos: [] });
      parents.get(p.path).repos.push(repo.id);
    }
  }
  [...parents.values()].forEach((p, i) => {
    const id = `parent:${i}`;
    nodes.push(sized({ id, type: 'parent', scope: 'parent', title: p.display, sub: `Parent folder · ≈ ${fmtTokens(p.tokens)} tok`, href: null }));
    for (const r of p.repos) edges.push({ from: id, to: `repo:${r}`, kind: 'parent' });
  });

  for (const repo of data.repos) {
    const id = `repo:${repo.id}`;
    const own = repo.groups.reduce((n, g) => n + g.count, 0);
    const sub = `≈ ${fmtTokens(repo.alwaysTokens)} tok · ${own ? plural(own, 'own item', 'own items') : 'global only'}`;
    nodes.push(sized({ id, type: 'repo', scope: 'project', title: repo.name, sub, href: `#/repo/${repo.id}`, repo }));
    const n = repo.overrides.length + repo.shadowedGlobal.length;
    const r = repo.repeats.length;
    const tip = [
      n ? `Overrides or shadows global: ${[...repo.overrides, ...repo.shadowedGlobal].join(', ')}.` : '',
      r ? `Repeats the global value: ${repo.repeats.join(', ')}.` : '',
    ]
      .filter(Boolean)
      .join(' ');
    edges.push({
      from: 'hub',
      to: id,
      kind: n ? 'override' : 'flow',
      label: n ? `overrides ${n}` : r ? `repeats ${r}` : null,
      labelKind: n ? 'override' : 'repeat',
      tip: tip || null,
    });
    if (showRepoItems) {
      repo.groups.forEach((g) => {
        const gid = `${id}:${g.kind}`;
        const scopes = new Set(g.items.map((i) => i.scope));
        const scope = scopes.size === 1 ? [...scopes][0] : 'project';
        nodes.push(sized({ id: gid, type: 'rgroup', scope, title: groupText(g), href: `#/repo/${repo.id}` }));
        edges.push({ from: id, to: gid });
      });
    }
  }
  return { nodes, edges };
}

export function layout({ nodes, edges }) {
  const g = new window.dagre.graphlib.Graph({ multigraph: true });
  g.setGraph({ rankdir: 'LR', nodesep: 14, ranksep: 70, edgesep: 10, marginx: 30, marginy: 30 });
  g.setDefaultEdgeLabel(() => ({}));
  for (const n of nodes) g.setNode(n.id, { width: n.width, height: n.height });
  edges.forEach((e, i) => {
    const label = e.label ? { width: textWidth(e.label, SUB_FONT) + 8, height: 14, labelpos: 'c' } : {};
    g.setEdge(e.from, e.to, label, `e${i}`);
  });
  window.dagre.layout(g);
  const laid = nodes.map((n) => ({ ...n, x: g.node(n.id).x, y: g.node(n.id).y }));

  // dagre centres nodes in their column. Columns read better aligned: the
  // left side (what flows into the global layer) against its right edge,
  // the right side (repos and what they add) against its left edge.
  const hubX = laid.find((n) => n.id === 'hub')?.x ?? 0;
  const columns = new Map();
  for (const n of laid) {
    const key = Math.round(n.x);
    if (!columns.has(key)) columns.set(key, []);
    columns.get(key).push(n);
  }
  for (const [x, col] of columns) {
    if (x < hubX) {
      const right = Math.max(...col.map((n) => n.x + n.width / 2));
      for (const n of col) n.x = right - n.width / 2;
    } else if (x > hubX) {
      const left = Math.min(...col.map((n) => n.x - n.width / 2));
      for (const n of col) n.x = left + n.width / 2;
    }
  }
  const byId = new Map(laid.map((n) => [n.id, n]));
  const laidEdges = edges.map((e) => {
    const a = byId.get(e.from);
    const b = byId.get(e.to);
    const start = { x: a.x + a.width / 2, y: a.y };
    const end = { x: b.x - b.width / 2, y: b.y };
    const label = e.label ? { width: textWidth(e.label, SUB_FONT) + 8 } : {};
    // Labels sit just before the target, where they can't collide with other edges' labels.
    return { ...e, ...label, start, end, x: end.x - (label.width ?? 0) / 2 - 8, y: end.y - 7 };
  });
  const { width, height } = g.graph();
  return { nodes: laid, edges: laidEdges, width, height };
}

/** A horizontal S-curve from the right side of one node to the left side of the next. */
function edgePath({ start, end }) {
  const mx = (start.x + end.x) / 2;
  return `M${start.x},${start.y} C${mx},${start.y} ${mx},${end.y} ${end.x},${end.y}`;
}

function GraphNode({ n, dim, match, onActivate }) {
  const x = n.x - n.width / 2;
  const y = n.y - n.height / 2;
  const cls = `gnode ${n.type} ${dim ? 'dim' : ''} ${match ? 'match' : ''}`;
  const tip = n.full ?? n.title;
  return html`<g class=${cls} transform="translate(${x},${y})" data-id=${n.id} onClick=${(ev) => onActivate(n, ev)}>
    <title>${tip}</title>
    <rect class="box" width=${n.width} height=${n.height} rx="7" />
    <rect class="stripe-${n.scope}" x="0" y="6" width="3" height=${n.height - 12} rx="1.5" />
    <text class="title" x="14" y=${n.sub ? 20 : 20}>${n.title}</text>
    ${n.sub && html`<text class="sub" x="14" y="37">${n.sub}</text>`}
    ${n.expander && html`<text class="expander" x=${n.width - 12} y="20" text-anchor="end">${n.expander}</text>`}
  </g>`;
}

/** Pan and zoom state for an SVG, with a "fit" helper. */
function useViewport(svgRef, contentSize) {
  const [view, setView] = useState({ x: 0, y: 0, k: 1 });
  const drag = useRef(null);
  const fit = () => {
    const svg = svgRef.current;
    if (!svg || !contentSize.width) return;
    const { width, height } = svg.getBoundingClientRect();
    const k = Math.min(1.1, Math.max(0.15, Math.min(width / contentSize.width, height / contentSize.height) * 0.95));
    setView({ k, x: (width - contentSize.width * k) / 2, y: Math.max(10, (height - contentSize.height * k) / 2) });
  };
  const onWheel = (ev) => {
    ev.preventDefault();
    const rect = svgRef.current.getBoundingClientRect();
    const mx = ev.clientX - rect.left;
    const my = ev.clientY - rect.top;
    setView((v) => {
      const k = Math.min(3, Math.max(0.1, v.k * Math.exp(-ev.deltaY * (ev.ctrlKey ? 0.01 : 0.0015))));
      return { k, x: mx - ((mx - v.x) * k) / v.k, y: my - ((my - v.y) * k) / v.k };
    });
  };
  const onDown = (ev) => {
    drag.current = { sx: ev.clientX, sy: ev.clientY, moved: false, start: view };
    svgRef.current.classList.add('dragging');
  };
  const onMove = (ev) => {
    const d = drag.current;
    if (!d) return;
    const dx = ev.clientX - d.sx;
    const dy = ev.clientY - d.sy;
    if (Math.abs(dx) + Math.abs(dy) > 3) d.moved = true;
    setView({ ...d.start, x: d.start.x + dx, y: d.start.y + dy });
  };
  const onUp = () => {
    svgRef.current?.classList.remove('dragging');
    setTimeout(() => (drag.current = null), 0);
  };
  const wasDrag = () => drag.current?.moved === true;
  return { view, setView, fit, handlers: { onWheel, onMouseDown: onDown, onMouseMove: onMove, onMouseUp: onUp, onMouseLeave: onUp }, wasDrag };
}

export function OverviewGraph({ data, filter, showRepoItems }) {
  const [expanded, setExpanded] = useState(new Set());
  const svgRef = useRef(null);
  const laid = useMemo(() => layout(buildGraph(data, { expanded, showRepoItems })), [data, expanded, showRepoItems]);
  const vp = useViewport(svgRef, laid);
  // Fit once on first layout. Expanding a group later keeps the user's zoom.
  const fitted = useRef(false);
  useEffect(() => {
    if (fitted.current) return;
    vp.fit();
    fitted.current = true;
  }, [laid.width, laid.height]);

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    svg.addEventListener('wheel', vp.handlers.onWheel, { passive: false });
    return () => svg.removeEventListener('wheel', vp.handlers.onWheel);
  });

  const q = filter.trim().toLowerCase();
  const matches = (n) => !q || n.type !== 'repo' || n.title.toLowerCase().includes(q);
  const repoDim = (n) => q && n.type === 'repo' && !matches(n);
  const dimIds = new Set(laid.nodes.filter(repoDim).map((n) => n.id));

  const toggle = (gid) => {
    setExpanded((prev) => {
      const g = data.global.groups.find((x) => `g:${x.kind}` === gid);
      const wasOpen = g ? isOpen(prev, g) : false;
      const next = new Set(prev);
      next.delete(gid);
      next.delete(`!${gid}`);
      next.add(wasOpen ? `!${gid}` : gid);
      return next;
    });
  };

  const activate = (n) => {
    if (vp.wasDrag()) return;
    if (n.toggle) toggle(n.toggle);
    else if (n.href) location.hash = n.href;
  };

  return html`<div class="graph-wrap">
    <svg ref=${svgRef} ...${{ onMouseDown: vp.handlers.onMouseDown, onMouseMove: vp.handlers.onMouseMove, onMouseUp: vp.handlers.onMouseUp, onMouseLeave: vp.handlers.onMouseLeave }} role="img" aria-label="Graph of the global layer and repos">
      <g transform="translate(${vp.view.x},${vp.view.y}) scale(${vp.view.k})">
        ${laid.edges.map(
          (e) => html`<path class="gedge ${e.kind === 'override' ? 'override' : ''} ${dimIds.has(e.to) ? 'dim' : ''}" d=${edgePath(e)}>${e.tip && html`<title>${e.tip}</title>`}</path>`,
        )}
        ${laid.edges
          .filter((e) => e.label && !dimIds.has(e.to))
          .map(
            (e) => html`<g>
              <rect class="glabel-bg" x=${e.x - e.width / 2} y=${e.y - 8} width=${e.width} height="14" rx="3" />
              <text class="glabel ${e.labelKind === 'repeat' ? 'repeat' : ''}" x=${e.x} y=${e.y + 3} text-anchor="middle">${e.label}<title>${e.tip}</title></text>
            </g>`,
          )}
        ${laid.nodes.map((n) => html`<${GraphNode} key=${n.id} n=${n} dim=${dimIds.has(n.id)} match=${q && n.type === 'repo' && matches(n)} onActivate=${activate} />`)}
      </g>
    </svg>
    <div class="graph-tools">
      <button class="small ghost" onClick=${() => vp.setView((v) => ({ ...v, k: v.k * 1.2 }))} title="Zoom in">+</button>
      <button class="small ghost" onClick=${() => vp.setView((v) => ({ ...v, k: v.k / 1.2 }))} title="Zoom out">−</button>
      <button class="small" onClick=${vp.fit}>Fit</button>
    </div>
    <div class="graph-hint">Drag to pan, scroll to zoom. Click a repo to see everything that applies there.</div>
  </div>`;
}
