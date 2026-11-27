'use strict';

/* ======================================================================
   Family tree app — vanilla JS, no dependencies.
   Data lives in data/people.csv (served by server.py at /api/people).
   ====================================================================== */

const COLS = ['ID', 'Name', 'Gender', 'Mother', 'Father', 'Spouse', 'Children', 'DOB', 'DOD', 'Alive', 'Photo'];
const W = 190, H = 64;               // node card size
const COUPLE_GAP = 40;               // gap between spouses in a row
const CLUSTER_GAP = 50;              // gap between unrelated groups in a row
const ROW_GAP = 120;                 // vertical gap between generations
const GENDER = {
  M:   { color: '#2563eb', sym: '♂', label: 'Male' },
  F:   { color: '#db2777', sym: '♀', label: 'Female' },
  O:   { color: '#7c3aed', sym: '⚧', label: 'Other' },
  UNK: { color: '#6b7280', sym: '?', label: 'Unknown' },
};
const SVGNS = 'http://www.w3.org/2000/svg';
const DATE_RE = /^(UNK|\d{4}(-\d{2}(-\d{2})?)?)?$/;

let people = new Map();             // ID -> row object (all values are strings)
let pos = new Map();                // ID -> {x (center), y (top)}
const view = { x: 40, y: 40, k: 1 };
const photoVer = {};
const loadTime = Date.now();
const $ = (s) => document.querySelector(s);

/* ---------------- CSV ---------------- */

function parseCSV(text) {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; }
      else f += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n') { row.push(f); rows.push(row); row = []; f = ''; }
    else if (c !== '\r') f += c;
  }
  if (f !== '' || row.length) { row.push(f); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim() !== ''));
}

const csvEsc = (v) => (/[",\r\n]/.test(v ?? '') ? '"' + v.replace(/"/g, '""') + '"' : (v ?? ''));
const cmpId = (a, b) => a.localeCompare(b, undefined, { numeric: true });

function toCSV() {
  const ids = [...people.keys()].sort(cmpId);
  return [COLS.join(','), ...ids.map((id) => COLS.map((c) => csvEsc(people.get(id)[c])).join(','))].join('\r\n') + '\r\n';
}

function loadCSV(text) {
  const rows = parseCSV(text.replace(/^﻿/, ''));
  people = new Map();
  if (!rows.length) return;
  const hdr = rows[0].map((h) => h.trim().toLowerCase());
  for (const r of rows.slice(1)) {
    const p = {};
    COLS.forEach((c) => { const i = hdr.indexOf(c.toLowerCase()); p[c] = i >= 0 ? (r[i] ?? '').trim() : ''; });
    if (p.ID) people.set(p.ID, p);
  }
  normalize(true);
}

/* ---------------- data model helpers ---------------- */

const listIds = (s) => (!s || s === 'NO' || s === 'UNK') ? [] : s.split(';').map((x) => x.trim()).filter(Boolean);

function parseSpouses(s) {
  return listIds(s).map((x) => {
    const [id, st] = x.split(':').map((y) => (y || '').trim());
    return { id, status: (st || '').toLowerCase() === 'ex' ? 'ex' : 'current' };
  });
}
const spousesOf = (p) => parseSpouses(p.Spouse);

function setSpouses(p, list, emptyVal) {
  p.Spouse = list.length
    ? list.map((s) => `${s.id}:${s.status}`).join(';')
    : (emptyVal || (p.Spouse === 'NO' ? 'NO' : 'UNK'));
}

function linkSpouse(a, b, status) {
  const la = spousesOf(a).filter((s) => s.id !== b.ID); la.push({ id: b.ID, status }); setSpouses(a, la);
  const lb = spousesOf(b).filter((s) => s.id !== a.ID); lb.push({ id: a.ID, status }); setSpouses(b, lb);
}
function unlinkSpouse(a, b) {
  setSpouses(a, spousesOf(a).filter((s) => s.id !== b.ID), 'UNK');
  setSpouses(b, spousesOf(b).filter((s) => s.id !== a.ID), 'UNK');
}

const childrenOf = (id) => [...people.values()].filter((c) => c.Mother === id || c.Father === id);
const parentsOf = (p) => [p.Mother, p.Father].filter((x) => people.has(x));

/** true if a is an ancestor of b */
function isAncestor(a, b) {
  const stack = [b], seen = new Set();
  while (stack.length) {
    const x = people.get(stack.pop());
    if (!x) continue;
    for (const pid of [x.Mother, x.Father]) {
      if (pid === a) return true;
      if (people.has(pid) && !seen.has(pid)) { seen.add(pid); stack.push(pid); }
    }
  }
  return false;
}

/** Put parent into the child's empty Mother/Father slot (gender decides preference). */
function assignParent(child, parent) {
  const pref = parent.Gender === 'F' ? ['Mother', 'Father'] : ['Father', 'Mother'];
  for (const k of pref) if (child[k] === 'UNK') { child[k] = parent.ID; return true; }
  return false;
}

function newId() {
  let max = 0;
  for (const id of people.keys()) { const m = /^P(\d+)$/.exec(id); if (m) max = Math.max(max, +m[1]); }
  return 'P' + String(max + 1).padStart(3, '0');
}

function newPerson(fields = {}) {
  return { ID: newId(), Name: 'UNK', Gender: 'UNK', Mother: 'UNK', Father: 'UNK', Spouse: 'UNK',
    Children: 'UNK', DOB: '', DOD: '', Alive: 'UNK', Photo: '', ...fields };
}

const dispName = (p) => (p.Name === 'UNK' ? 'Unknown' : p.Name);
const label = (p) => `${dispName(p)} (${p.ID})`;

/** Clean values, keep links symmetric, and recompute Children from Mother/Father. */
function normalize(fromLoad = false) {
  const up = (v) => (v || '').trim().toUpperCase();
  for (const p of people.values()) {
    p.Name = (p.Name || '').trim() || 'UNK';
    const g = up(p.Gender);
    p.Gender = GENDER[g] ? g : ({ MALE: 'M', FEMALE: 'F', OTHER: 'O' }[g] || 'UNK');
    for (const k of ['Mother', 'Father']) if (!people.has(p[k]) || p[k] === p.ID) p[k] = 'UNK';
    if (p.Mother === p.Father) p.Father = 'UNK';
    const a = up(p.Alive);
    p.Alive = p.DOD && p.DOD !== 'UNK' ? 'FALSE' : (['TRUE', 'FALSE'].includes(a) ? a : 'UNK');
  }
  // spouses: drop dangling/duplicate references, then make every link two-way
  for (const p of people.values()) {
    const seen = new Set(), list = [];
    for (const s of spousesOf(p)) {
      if (s.id !== p.ID && people.has(s.id) && !seen.has(s.id)) { seen.add(s.id); list.push(s); }
    }
    setSpouses(p, list);
  }
  for (const p of people.values()) {
    for (const s of spousesOf(p)) {
      const o = people.get(s.id), ol = spousesOf(o);
      if (!ol.some((x) => x.id === p.ID)) { ol.push({ id: p.ID, status: s.status }); setSpouses(o, ol); }
    }
  }
  // hand-edited CSV may list children without the child pointing back; fix on load only
  if (fromLoad) {
    for (const p of people.values()) {
      for (const cid of listIds(p.Children)) {
        const c = people.get(cid);
        if (c && c.ID !== p.ID && c.Mother !== p.ID && c.Father !== p.ID && !isAncestor(c.ID, p.ID)) assignParent(c, p);
      }
    }
  }
  for (const p of people.values()) {
    const kids = childrenOf(p.ID).map((c) => c.ID).sort(cmpId);
    p.Children = kids.length ? kids.join(';') : (p.Children === 'NO' ? 'NO' : 'UNK');
  }
}

function spousePairs() {
  const out = [], seen = new Set();
  for (const p of people.values()) {
    for (const s of spousesOf(p)) {
      const key = [p.ID, s.id].sort().join('|');
      if (!seen.has(key)) { seen.add(key); out.push([p.ID, s.id, s.status]); }
    }
  }
  return out;
}

/* ---------------- layout ----------------
   The family is a graph, not a strict tree (cousin marriages, remarriage,
   half-siblings), so we lay it out in generation rows:
   1. assign each person a generation (children below parents, spouses level)
   2. group spouses in the same row into clusters
   3. order/position clusters by sweeping rows towards parents/children     */

function orderCluster(members) {
  if (members.length === 1) return members;
  const set = new Set(members);
  const sp = (id) => spousesOf(people.get(id)).filter((s) => set.has(s.id));
  const center = [...members].sort((a, b) => sp(b).length - sp(a).length || cmpId(a, b))[0];
  const out = [center], placed = new Set([center]), queue = [center];
  while (queue.length) {
    const cur = queue.shift();
    const list = sp(cur).filter((s) => !placed.has(s.id))
      .sort((a, b) => (a.status === 'ex' ? 0 : 1) - (b.status === 'ex' ? 0 : 1) || cmpId(a.id, b.id));
    for (const s of list) {
      const leftSide = cur === center ? s.status === 'ex' : out.indexOf(cur) < out.indexOf(center);
      if (leftSide) out.unshift(s.id); else out.push(s.id);
      placed.add(s.id); queue.push(s.id);
    }
  }
  members.forEach((m) => { if (!placed.has(m)) out.push(m); });
  return out;
}

function computeLayout() {
  pos = new Map();
  const ids = [...people.keys()].sort(cmpId);
  if (!ids.length) return;
  const par = (id) => parentsOf(people.get(id));
  const kids = new Map(ids.map((i) => [i, []]));
  ids.forEach((c) => par(c).forEach((p) => kids.get(p).push(c)));
  const pairs = spousePairs();

  // 1. generations (iterative relaxation; capped so bad data can't loop forever)
  const gen = new Map(ids.map((i) => [i, 0]));
  for (let iter = 0; iter < 200; iter++) {
    let changed = false;
    const bump = (id, v) => { if (v > gen.get(id)) { gen.set(id, v); changed = true; } };
    ids.forEach((c) => par(c).forEach((p) => bump(c, gen.get(p) + 1)));
    pairs.forEach(([a, b]) => { const m = Math.max(gen.get(a), gen.get(b)); bump(a, m); bump(b, m); });
    ids.forEach((p) => {
      if (!par(p).length && kids.get(p).length) bump(p, Math.min(...kids.get(p).map((k) => gen.get(k))) - 1);
    });
    if (!changed) break;
  }

  // 2. clusters of spouses in the same generation (union-find)
  const root = new Map(ids.map((i) => [i, i]));
  const find = (x) => { while (root.get(x) !== x) x = root.get(x); return x; };
  pairs.forEach(([a, b]) => { if (gen.get(a) === gen.get(b)) root.set(find(a), find(b)); });
  const comps = new Map();
  ids.forEach((i) => { const r = find(i); if (!comps.has(r)) comps.set(r, []); comps.get(r).push(i); });
  const maxGen = Math.max(...gen.values());
  const rows = Array.from({ length: maxGen + 1 }, () => []);
  for (const m of comps.values()) rows[gen.get(m[0])].push(orderCluster(m));

  // 3. horizontal placement
  const x = new Map();
  const width = (cl) => cl.length * W + (cl.length - 1) * COUPLE_GAP;
  const centerOf = (cl) => (x.get(cl[0]) + x.get(cl[cl.length - 1])) / 2;
  const mean = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : null);
  const parentIdeal = (cl) => mean(cl.flatMap(par).filter((p) => x.has(p)).map((p) => x.get(p)));
  const childIdeal = (cl) => mean(cl.flatMap((id) => kids.get(id)).filter((k) => x.has(k)).map((k) => x.get(k)));

  const place = (row, idealFn) => {
    const keyed = row.map((cl, i) => {
      const ideal = idealFn(cl);
      const cur = x.has(cl[0]) ? centerOf(cl) : null;
      return { cl, i, key: ideal ?? cur ?? Infinity };
    });
    keyed.sort((a, b) => (a.key - b.key) || (a.i - b.i));
    let cursor = -Infinity;
    const shifts = [];
    row.length = 0;
    for (const k of keyed) {
      const w = width(k.cl);
      const want = k.key === Infinity ? (cursor === -Infinity ? 0 : cursor) : k.key - w / 2;
      const left = Math.max(want, cursor);
      k.cl.forEach((id, j) => x.set(id, left + j * (W + COUPLE_GAP) + W / 2));
      if (k.key !== Infinity) shifts.push(left + w / 2 - k.key);
      cursor = left + w + CLUSTER_GAP;
      row.push(k.cl);
    }
    // re-centre the row so pushing right doesn't make it drift
    const s = mean(shifts);
    if (s) row.flat().forEach((id) => x.set(id, x.get(id) - s));
  };

  for (let g = 0; g <= maxGen; g++) place(rows[g], parentIdeal);
  for (let sweep = 0; sweep < 4; sweep++) {
    for (let g = maxGen - 1; g >= 0; g--) place(rows[g], childIdeal);
    for (let g = 1; g <= maxGen; g++) place(rows[g], parentIdeal);
  }
  ids.forEach((id) => pos.set(id, { x: x.get(id), y: gen.get(id) * (H + ROW_GAP) }));
}

/* ---------------- rendering ---------------- */

function svg(tag, attrs = {}, parent) {
  const e = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (parent) parent.append(e);
  return e;
}

const yr = (d) => (/^(\d{4})/.exec(d || '') || [])[1] || '';
function lifespan(p) {
  const b = yr(p.DOB), d = yr(p.DOD);
  if (p.Alive === 'FALSE') return `${b || '?'} – ${d || '?'}`;
  if (b) return `b. ${b}`;
  return p.Alive === 'UNK' ? 'status unknown' : '';
}
function photoUrl(p) {
  if (!p.Photo) return null;
  if (/^https?:\/\//i.test(p.Photo)) return p.Photo;
  return '/' + p.Photo.replace(/^\/+/, '') + '?v=' + (photoVer[p.ID] || loadTime);
}
function initials(p) {
  if (p.Name === 'UNK') return '?';
  return p.Name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
}

function adjacent(a, b) {
  const pa = pos.get(a), pb = pos.get(b);
  return pa.y === pb.y && Math.abs(Math.abs(pa.x - pb.x) - (W + COUPLE_GAP)) < 1;
}

function drawNode(p, parent) {
  const { x, y } = pos.get(p.ID);
  const g = GENDER[p.Gender];
  const dead = p.Alive === 'FALSE';
  const n = svg('g', { class: 'node' + (dead ? ' dead' : ''), 'data-id': p.ID, transform: `translate(${x - W / 2},${y})` }, parent);
  svg('title', {}, n).textContent = `${label(p)} — ${g.label}${dead ? ', deceased' : ''}`;
  svg('rect', { class: 'card', width: W, height: H, rx: 10 }, n);
  svg('rect', { class: 'bar', x: 0, y: 8, width: 5, height: H - 16, rx: 2.5, fill: g.color }, n);
  const url = photoUrl(p);
  if (url) {
    svg('circle', { cx: 37, cy: H / 2, r: 24, fill: g.color }, n);
    svg('image', { href: url, x: 15, y: H / 2 - 22, width: 44, height: 44, 'clip-path': 'url(#circ)', preserveAspectRatio: 'xMidYMid slice' }, n);
  } else {
    svg('circle', { cx: 37, cy: H / 2, r: 22, fill: g.color, opacity: 0.85 }, n);
    svg('text', { class: 'initials', x: 37, y: H / 2 }, n).textContent = initials(p);
  }
  let name = dispName(p);
  if (name.length > 15) name = name.slice(0, 14) + '…';
  svg('text', { class: 'name' + (p.Name === 'UNK' ? ' unk' : ''), x: 70, y: 28 }, n).textContent = name + (dead ? ' 💀' : '');
  svg('text', { class: 'sub', x: 70, y: 47 }, n).textContent = [lifespan(p), p.ID].filter(Boolean).join(' · ');
  svg('circle', { cx: W - 14, cy: 14, r: 9, fill: g.color }, n);
  svg('text', { class: 'badge-text', x: W - 14, y: 14.5 }, n).textContent = g.sym;
}

function drawEdges(parent) {
  // parent -> children, grouped by the exact parent pair
  const groups = new Map();
  for (const c of people.values()) {
    const ps = parentsOf(c).sort(cmpId);
    if (!ps.length) continue;
    const key = ps.join('|');
    if (!groups.has(key)) groups.set(key, { parents: ps, kids: [] });
    groups.get(key).kids.push(c.ID);
  }
  const perRow = new Map();
  for (const grp of groups.values()) {
    const kidY = Math.min(...grp.kids.map((k) => pos.get(k).y));
    const n = perRow.get(kidY) || 0; perRow.set(kidY, n + 1);
    const busY = kidY - ROW_GAP / 2 + ((n % 5) - 2) * 7;  // stagger overlapping buses
    const drops = [];
    const [a, b] = grp.parents;
    const isCouple = b && spousesOf(people.get(a)).some((s) => s.id === b);
    if (isCouple && adjacent(a, b)) {
      const pa = pos.get(a), pb = pos.get(b);
      drops.push({ x: (pa.x + pb.x) / 2, y: pa.y + H / 2 });
    } else {
      grp.parents.forEach((id) => { const p = pos.get(id); drops.push({ x: p.x, y: p.y + H }); });
    }
    const xs = [...drops.map((d) => d.x), ...grp.kids.map((k) => pos.get(k).x)];
    let d = drops.map((dr) => `M${dr.x},${dr.y}V${busY}`).join('');
    d += `M${Math.min(...xs)},${busY}H${Math.max(...xs)}`;
    grp.kids.forEach((k) => { const p = pos.get(k); d += `M${p.x},${busY}V${p.y}`; });
    svg('path', { class: 'edge child', d }, parent);
  }
  // spouses
  for (const [a, b, status] of spousePairs()) {
    const pa = pos.get(a), pb = pos.get(b);
    let d, lx, ly;
    if (adjacent(a, b)) {
      const [l, r] = pa.x < pb.x ? [pa, pb] : [pb, pa];
      d = `M${l.x + W / 2},${l.y + H / 2}H${r.x - W / 2}`;
      lx = (l.x + r.x) / 2; ly = l.y + H / 2 - 6;
    } else {
      // not side by side (e.g. second spouse elsewhere, or different rows): arc over the top
      const lift = 30 + Math.abs(pa.x - pb.x) * 0.08;
      d = `M${pa.x},${pa.y}C${pa.x},${pa.y - lift} ${pb.x},${pb.y - lift} ${pb.x},${pb.y}`;
      lx = (pa.x + pb.x) / 2; ly = Math.min(pa.y, pb.y) - lift * 0.75 - 4;
    }
    svg('path', { class: 'edge spouse ' + status, d }, parent);
    if (status === 'ex') svg('text', { class: 'edge-label', x: lx, y: ly }, parent).textContent = 'ex';
  }
}

function render() {
  computeLayout();
  const edges = $('#edges'), nodes = $('#nodes');
  edges.replaceChildren(); nodes.replaceChildren();
  drawEdges(edges);
  [...people.values()].forEach((p) => drawNode(p, nodes));
  $('#empty').hidden = people.size > 0;
  applyView();
  refreshSearch();
}

/* ---------------- pan / zoom ---------------- */

const canvas = $('#canvas');
function applyView() { $('#viewport').setAttribute('transform', `translate(${view.x},${view.y}) scale(${view.k})`); }
function zoomAt(mx, my, factor) {
  const k = Math.min(3, Math.max(0.15, view.k * factor));
  const f = k / view.k;
  view.x = mx - (mx - view.x) * f; view.y = my - (my - view.y) * f; view.k = k;
  applyView();
}
function zoomCenter(factor) { const r = canvas.getBoundingClientRect(); zoomAt(r.width / 2, r.height / 2, factor); }
function fit() {
  if (!pos.size) return;
  const ps = [...pos.values()];
  const x0 = Math.min(...ps.map((p) => p.x)) - W / 2, x1 = Math.max(...ps.map((p) => p.x)) + W / 2;
  const y0 = Math.min(...ps.map((p) => p.y)) - 60, y1 = Math.max(...ps.map((p) => p.y)) + H;
  const r = canvas.getBoundingClientRect();
  view.k = Math.min(1.2, Math.max(0.15, Math.min(r.width / (x1 - x0), r.height / (y1 - y0)) * 0.9));
  view.x = r.width / 2 - ((x0 + x1) / 2) * view.k;
  view.y = r.height / 2 - ((y0 + y1) / 2) * view.k;
  applyView();
}
function centerOn(id) {
  const p = pos.get(id); if (!p) return;
  const r = canvas.getBoundingClientRect();
  view.x = r.width / 2 - p.x * view.k; view.y = r.height / 2 - (p.y + H / 2) * view.k;
  applyView();
  const n = document.querySelector(`.node[data-id="${CSS.escape(id)}"]`);
  if (n) { n.classList.add('hl'); setTimeout(() => n.classList.remove('hl'), 1600); }
}

const pointers = new Map();
let drag = null, pinchDist = null;
canvas.addEventListener('pointerdown', (e) => {
  hideMenu();
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pointers.size === 1) {
    const node = e.target.closest('.node');
    drag = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, moved: false, id: node?.dataset.id };
  } else if (pointers.size === 2) {
    drag = null;
    const [a, b] = [...pointers.values()];
    pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
  }
});
canvas.addEventListener('pointermove', (e) => {
  if (!pointers.has(e.pointerId)) return;
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pointers.size === 2 && pinchDist) {
    const [a, b] = [...pointers.values()];
    const dist = Math.hypot(a.x - b.x, a.y - b.y);
    const r = canvas.getBoundingClientRect();
    zoomAt((a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top, dist / pinchDist);
    pinchDist = dist;
  } else if (drag) {
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 4) { drag.moved = true; canvas.classList.add('dragging'); }
    if (drag.moved) { view.x = drag.vx + dx; view.y = drag.vy + dy; applyView(); }
  }
});
function endPointer(e) {
  pointers.delete(e.pointerId);
  if (drag && !drag.moved && drag.id && e.type === 'pointerup') showMenu(drag.id, e.clientX, e.clientY);
  if (pointers.size === 0) { drag = null; canvas.classList.remove('dragging'); }
  if (pointers.size < 2) pinchDist = null;
}
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const r = canvas.getBoundingClientRect();
  zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * 0.0015));
}, { passive: false });

/* ---------------- small DOM helpers ---------------- */

function h(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on') || k in e) e[k] = v;
    else e.setAttribute(k, v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) e.append(c);
  return e;
}
function sel(options, value) {
  const e = h('select');
  options.forEach(([v, l]) => e.append(h('option', { value: v }, l)));
  e.value = value ?? (options[0] ? options[0][0] : '');
  return e;
}
const field = (lbl, control, hint) => h('label', { class: 'row' }, h('span', {}, lbl), control, hint ? h('small', {}, hint) : null);

let statusTimer;
function flash(msg, isErr = false) {
  const s = $('#status');
  s.textContent = msg; s.classList.toggle('err', isErr);
  clearTimeout(statusTimer);
  if (!isErr) statusTimer = setTimeout(() => { s.textContent = ''; }, 2000);
}

/* ---------------- context menu ---------------- */

function hideMenu() { $('#menu').hidden = true; }
function showMenu(id, cx, cy) {
  const p = people.get(id); if (!p) return;
  const m = $('#menu');
  const hasFreeParent = p.Mother === 'UNK' || p.Father === 'UNK';
  const item = (text, fn, disabled = false) => h('button', { type: 'button', disabled, onclick: () => { hideMenu(); fn(p); } }, text);
  m.replaceChildren(
    h('h3', {}, label(p)),
    item('Edit details…', actEdit),
    h('hr'),
    item('Add parent…', actAddParent, !hasFreeParent),
    item('Add spouse…', actAddSpouse),
    item('Add child…', actAddChild),
    item('Add sibling…', actAddSibling),
    h('hr'),
    h('button', { type: 'button', class: 'danger', onclick: () => { hideMenu(); actDelete(p); } }, 'Delete person'),
  );
  m.hidden = false;
  const r = m.getBoundingClientRect();
  m.style.left = Math.min(cx, innerWidth - r.width - 8) + 'px';
  m.style.top = Math.min(cy, innerHeight - r.height - 8) + 'px';
}
document.addEventListener('pointerdown', (e) => { if (!e.target.closest('#menu')) hideMenu(); }, true);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideMenu(); });

/* ---------------- person form ---------------- */

/**
 * opts: { title, person?, defaults?, extras?: [{key,label,options,value}],
 *         link?: {label, candidates}, full?: bool, onSave(vals) }
 */
function openForm(opts) {
  const { title, person, defaults = {}, extras = [], link, full = false, onSave } = opts;
  const src = person || newPerson({ ID: '', ...defaults });
  const dlg = $('#dlg'), form = $('#form');
  form.replaceChildren(h('h2', {}, title));

  const extraEls = {};
  for (const ex of extras) {
    extraEls[ex.key] = sel(ex.options, ex.value);
    form.append(field(ex.label, extraEls[ex.key], ex.hint));
  }

  const details = h('fieldset', {}, h('legend', {}, person ? 'Details' : 'New person'));
  let linkSel = null;
  if (link && link.candidates.length) {
    linkSel = sel([['', '— no, create a new person —'], ...link.candidates.map((c) => [c.ID, label(c)])], '');
    linkSel.onchange = () => { details.hidden = !!linkSel.value; };
    form.append(field(link.label, linkSel));
  }

  const name = h('input', { type: 'text', value: src.Name === 'UNK' ? '' : src.Name, placeholder: 'Leave blank if unknown (UNK)' });
  const gender = sel(Object.entries(GENDER).map(([k, g]) => [k, `${g.sym} ${g.label}`]), src.Gender);
  const dob = h('input', { type: 'text', value: src.DOB, placeholder: 'YYYY-MM-DD, YYYY or UNK' });
  const dod = h('input', { type: 'text', value: src.DOD, placeholder: 'YYYY-MM-DD, YYYY or UNK' });
  const alive = sel([['TRUE', 'Alive'], ['FALSE', 'Deceased'], ['UNK', 'Unknown']], src.Alive);
  const photo = h('input', { type: 'file', accept: 'image/*' });
  const removePhoto = h('input', { type: 'checkbox' });
  details.append(
    field('Name', name),
    field('Gender', gender),
    field('Date of birth', dob),
    field('Date of death', dod, 'Setting a date of death marks the person as deceased.'),
    field('Alive?', alive),
    field('Photo', photo),
  );
  if (src.Photo) {
    details.append(field('Current photo', h('span', {}, h('img', { class: 'photo-prev', src: photoUrl(src), alt: '' }), ' ',
      h('label', {}, removePhoto, ' remove'))));
  }

  // full edit: relationships
  let mother, father, spouseBox, noSp, noCh;
  if (full) {
    const cands = [...people.values()].filter((x) => x.ID !== src.ID && !isAncestor(src.ID, x.ID)).sort((a, b) => cmpId(a.ID, b.ID));
    const pOpts = [['UNK', 'Unknown (UNK)'], ...cands.map((c) => [c.ID, label(c)])];
    mother = sel(pOpts, src.Mother);
    father = sel(pOpts, src.Father);
    const rel = h('fieldset', {}, h('legend', {}, 'Relationships'),
      field('Mother', mother),
      field('Father', father, 'Any gender may be placed in either slot.'));

    spouseBox = h('div', { class: 'spouses' });
    const others = [...people.values()].filter((x) => x.ID !== src.ID).sort((a, b) => cmpId(a.ID, b.ID));
    const addRow = (id = '', status = 'current') => {
      const r = h('div', { class: 'sprow' },
        sel([['', '— choose —'], ...others.map((c) => [c.ID, label(c)])], id),
        sel([['current', 'current'], ['ex', 'ex']], status),
        h('button', { type: 'button', title: 'Remove link', onclick: () => r.remove() }, '×'));
      spouseBox.append(r);
    };
    spousesOf(src).forEach((s) => addRow(s.id, s.status));
    noSp = sel([['UNK', 'Unknown (UNK)'], ['NO', 'No spouse (NO)']], src.Spouse === 'NO' ? 'NO' : 'UNK');
    rel.append(
      h('div', { class: 'row' }, h('span', {}, 'Spouses'), spouseBox),
      h('div', { class: 'row' }, h('span', {}), h('button', { type: 'button', onclick: () => addRow() }, '+ Link spouse')),
      field('If no spouses', noSp),
    );

    const kids = childrenOf(src.ID);
    if (kids.length) {
      rel.append(field('Children', h('span', { class: 'readonly' }, kids.map(label).join(', ')),
        'Children are linked through each child\'s Mother/Father.'));
    } else {
      noCh = sel([['UNK', 'Unknown (UNK)'], ['NO', 'No children (NO)']], src.Children === 'NO' ? 'NO' : 'UNK');
      rel.append(field('Children', noCh));
    }
    form.append(details, rel);
  } else {
    form.append(details);
  }

  const err = h('p', { class: 'error' });
  form.append(err, h('div', { class: 'actions' },
    h('button', { type: 'button', onclick: () => dlg.close() }, 'Cancel'),
    h('button', { type: 'submit', class: 'primary' }, 'Save')));

  form.onsubmit = async (ev) => {
    ev.preventDefault();
    err.textContent = '';
    const v = {
      linkId: linkSel ? linkSel.value : '',
      extras: Object.fromEntries(Object.entries(extraEls).map(([k, e]) => [k, e.value])),
      Name: name.value.trim() || 'UNK', Gender: gender.value,
      DOB: dob.value.trim().toUpperCase(), DOD: dod.value.trim().toUpperCase(), Alive: alive.value,
      photoFile: photo.files[0] || null, removePhoto: removePhoto.checked,
    };
    if (full) {
      Object.assign(v, {
        Mother: mother.value, Father: father.value, noSpouse: noSp.value, noChildren: noCh ? noCh.value : null,
        spouses: [...spouseBox.querySelectorAll('.sprow')].map((r) => {
          const [a, b] = r.querySelectorAll('select'); return { id: a.value, status: b.value };
        }).filter((s) => s.id),
      });
    }
    if (!v.linkId && (!DATE_RE.test(v.DOB) || !DATE_RE.test(v.DOD))) { err.textContent = 'Dates must be YYYY-MM-DD, YYYY-MM, YYYY or UNK.'; return; }
    try {
      await onSave(v);
      dlg.close();
    } catch (e) {
      err.textContent = e.message;
    }
  };
  dlg.showModal();
  (linkSel || name).focus();
}

async function resizeImage(file, max) {
  const bmp = await createImageBitmap(file);
  const s = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise((res) => c.toBlob(res, 'image/jpeg', 0.85));
}
async function uploadPhoto(id, file) {
  const blob = await resizeImage(file, 320);
  const r = await fetch('/api/photo/' + encodeURIComponent(id), { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: blob });
  if (!r.ok) throw new Error('Photo upload failed: ' + (await r.text()));
  photoVer[id] = Date.now();
  return (await r.json()).path;
}

/** Copy simple fields from the form onto a person (uploads photo if chosen). */
async function applyFields(p, v) {
  let photoPath = p.Photo;
  if (v.removePhoto) photoPath = '';
  if (v.photoFile) photoPath = await uploadPhoto(p.ID, v.photoFile);
  Object.assign(p, {
    Name: v.Name, Gender: v.Gender, DOB: v.DOB, DOD: v.DOD,
    Alive: v.DOD && v.DOD !== 'UNK' ? 'FALSE' : v.Alive, Photo: photoPath,
  });
}

/** Build a new person from form values (not yet added to `people`). */
async function createFrom(v, fields = {}) {
  const p = newPerson(fields);
  await applyFields(p, v);
  return p;
}

async function save() {
  normalize();
  render();
  const r = await fetch('/api/people', { method: 'PUT', headers: { 'Content-Type': 'text/csv; charset=utf-8' }, body: toCSV() });
  if (!r.ok) { flash('Save failed', true); throw new Error('Save failed: ' + (await r.text())); }
  flash('Saved ✓');
}

/* ---------------- actions ---------------- */

function actEdit(p) {
  openForm({
    title: `Edit ${label(p)}`, person: p, full: true,
    onSave: async (v) => {
      for (const k of ['Mother', 'Father']) {
        const id = v[k];
        if (id !== 'UNK' && (id === p.ID || isAncestor(p.ID, id))) throw new Error(`${k} can't be this person or one of their descendants.`);
      }
      if (v.Mother !== 'UNK' && v.Mother === v.Father) throw new Error('Mother and Father must be different people.');
      const ids = v.spouses.map((s) => s.id);
      if (new Set(ids).size !== ids.length) throw new Error('The same spouse is listed twice.');

      await applyFields(p, v);
      p.Mother = v.Mother; p.Father = v.Father;
      for (const old of spousesOf(p)) if (!ids.includes(old.id)) unlinkSpouse(p, people.get(old.id));
      for (const s of v.spouses) linkSpouse(p, people.get(s.id), s.status);
      if (!v.spouses.length) p.Spouse = v.noSpouse;
      if (v.noChildren) p.Children = v.noChildren;
      await save();
    },
  });
}

function actAddChild(p) {
  const spouses = spousesOf(p).map((s) => ({ ...s, person: people.get(s.id) }));
  const spouseIds = new Set(spouses.map((s) => s.id));
  const others = [...people.values()].filter((x) => x.ID !== p.ID && !spouseIds.has(x.ID)).sort((a, b) => cmpId(a.ID, b.ID));
  const def = spouses.find((s) => s.status === 'current') || spouses[0];
  openForm({
    title: `Add child of ${label(p)}`,
    defaults: { Alive: 'TRUE' },
    extras: [{
      key: 'other', label: 'Other parent', value: def ? def.id : 'UNK',
      options: [['UNK', 'Unknown / not recorded'],
        ...spouses.map((s) => [s.id, `${label(s.person)} — ${s.status === 'ex' ? 'ex-spouse' : 'spouse'}`]),
        ...others.map((o) => [o.ID, label(o)])],
    }],
    link: {
      label: 'Child already in tree?',
      candidates: [...people.values()].filter((x) => x.ID !== p.ID && !isAncestor(x.ID, p.ID)
        && x.Mother !== p.ID && x.Father !== p.ID && (x.Mother === 'UNK' || x.Father === 'UNK')),
    },
    onSave: async (v) => {
      const other = people.get(v.extras.other) || null;
      if (v.linkId) {
        const c = people.get(v.linkId);
        if (other && (other.ID === c.ID || isAncestor(c.ID, other.ID))) throw new Error('That would make someone their own ancestor.');
        const need = [p, other].filter((x) => x && c.Mother !== x.ID && c.Father !== x.ID).length;
        const free = [c.Mother, c.Father].filter((x) => x === 'UNK').length;
        if (need > free) throw new Error(`${label(c)} already has parents recorded; use Edit to change them.`);
        assignParent(c, p);
        if (other && c.Mother !== other.ID && c.Father !== other.ID) assignParent(c, other);
      } else {
        const c = await createFrom(v);
        assignParent(c, p);
        if (other) assignParent(c, other);
        people.set(c.ID, c);
      }
      await save();
    },
  });
}

function actAddSibling(p) {
  const hasParents = p.Mother !== 'UNK' || p.Father !== 'UNK';
  openForm({
    title: `Add sibling of ${label(p)}`,
    defaults: { Alive: 'TRUE' },
    extras: [{
      key: 'share', label: 'Shared parents', value: 'both',
      options: [['both', 'Both parents (full sibling)'], ['Mother', 'Mother only (half sibling)'], ['Father', 'Father only (half sibling)']],
      hint: hasParents ? null : 'No parents recorded yet — an unknown (UNK) parent will be created to link the siblings.',
    }],
    onSave: async (v) => {
      const share = v.extras.share;
      let ph = null;
      if (!hasParents) { ph = newPerson(); people.set(ph.ID, ph); }   // reserve its ID first
      let c;
      try { c = await createFrom(v); } catch (e) { if (ph) people.delete(ph.ID); throw e; }
      if (ph) p[share === 'Mother' ? 'Mother' : 'Father'] = ph.ID;
      if (share !== 'Father') c.Mother = p.Mother;
      if (share !== 'Mother') c.Father = p.Father;
      people.set(c.ID, c);
      await save();
    },
  });
}

function actAddSpouse(p) {
  const existing = new Set(spousesOf(p).map((s) => s.id));
  openForm({
    title: `Add spouse of ${label(p)}`,
    defaults: { Alive: 'TRUE', Gender: p.Gender === 'M' ? 'F' : p.Gender === 'F' ? 'M' : 'UNK' },
    extras: [{ key: 'status', label: 'Relationship', value: 'current', options: [['current', 'Current spouse'], ['ex', 'Ex-spouse']] }],
    link: {
      label: 'Spouse already in tree?',
      candidates: [...people.values()].filter((x) => x.ID !== p.ID && !existing.has(x.ID)).sort((a, b) => cmpId(a.ID, b.ID)),
    },
    onSave: async (v) => {
      let s;
      if (v.linkId) s = people.get(v.linkId);
      else { s = await createFrom(v); people.set(s.ID, s); }
      linkSpouse(p, s, v.extras.status);
      await save();
    },
  });
}

function actAddParent(p) {
  const slots = ['Mother', 'Father'].filter((k) => p[k] === 'UNK');
  if (!slots.length) return;
  const otherParent = people.get(p.Mother) || people.get(p.Father);
  const extras = [{ key: 'slot', label: 'Add as', value: slots[0], options: slots.map((k) => [k, k]),
    hint: 'Any gender may be placed in either slot.' }];
  if (otherParent) {
    extras.push({ key: 'rel', label: `Relation to ${dispName(otherParent)}`, value: 'current',
      options: [['current', 'Spouse'], ['ex', 'Ex-spouse'], ['none', 'Not married / unknown']] });
  }
  openForm({
    title: `Add parent of ${label(p)}`,
    defaults: { Alive: 'UNK', Gender: slots[0] === 'Mother' ? 'F' : 'M' },
    extras,
    link: {
      label: 'Parent already in tree?',
      candidates: [...people.values()].filter((x) => x.ID !== p.ID && x !== otherParent && !isAncestor(p.ID, x.ID))
        .sort((a, b) => cmpId(a.ID, b.ID)),
    },
    onSave: async (v) => {
      let par;
      if (v.linkId) par = people.get(v.linkId);
      else { par = await createFrom(v); people.set(par.ID, par); }
      p[v.extras.slot] = par.ID;
      if (otherParent && v.extras.rel !== 'none') linkSpouse(par, otherParent, v.extras.rel);
      await save();
    },
  });
}

async function actDelete(p) {
  if (!confirm(`Delete ${label(p)}? Their links to parents, spouses and children will be removed.`)) return;
  for (const o of people.values()) {
    if (o.Mother === p.ID) o.Mother = 'UNK';
    if (o.Father === p.ID) o.Father = 'UNK';
  }
  for (const s of spousesOf(p)) unlinkSpouse(p, people.get(s.id));
  people.delete(p.ID);
  try { await save(); } catch (e) { alert(e.message); }
}

function actAddStandalone() {
  openForm({
    title: 'Add person',
    defaults: { Alive: 'TRUE' },
    onSave: async (v) => { const p = await createFrom(v); people.set(p.ID, p); await save(); centerOn(p.ID); },
  });
}

/* ---------------- search ---------------- */

function refreshSearch() {
  const dl = $('#names');
  dl.replaceChildren(...[...people.values()].map((p) => h('option', { value: label(p) })));
}
$('#search').addEventListener('change', (e) => {
  const m = /\(([^()]+)\)\s*$/.exec(e.target.value);
  if (m && people.has(m[1])) { centerOn(m[1]); e.target.value = ''; }
});

/* ---------------- boot ---------------- */

$('#btn-add').onclick = actAddStandalone;
$('#btn-add-first').onclick = actAddStandalone;
$('#btn-fit').onclick = fit;
$('#btn-zoom-in').onclick = () => zoomCenter(1.25);
$('#btn-zoom-out').onclick = () => zoomCenter(0.8);

(async function init() {
  try {
    const r = await fetch('/api/people');
    if (!r.ok) throw new Error(r.statusText);
    loadCSV(await r.text());
  } catch (e) {
    const box = $('#error');
    box.textContent = 'Naan Yaaru Gotta could not load the family data.\nStart the app with:  python server.py\nthen open http://127.0.0.1:8000';
    box.hidden = false;
    return;
  }
  render();
  fit();
})();
