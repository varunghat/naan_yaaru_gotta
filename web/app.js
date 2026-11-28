'use strict';

/* ======================================================================
   Family tree app — vanilla JS, no dependencies.
   Data lives in data/people.csv (served by server.py at /api/people).
   ====================================================================== */

const COLS = ['ID', 'Name', 'Gender', 'Mother', 'Father', 'Spouse', 'Children', 'DOB', 'DOD', 'Alive', 'Photo'];
const W = 170, H = 64;               // node card size
const COUPLE_GAP = 30;               // gap between spouses in a row
const CLUSTER_GAP = 36;              // gap between unrelated groups in a row
const ROW_GAP = 120;                 // vertical gap between generations
const ISLAND_GAP = 160;              // space between the main tree and each unlinked piece
const ISLAND_PAD = 28;               // padding inside an unlinked piece's shaded box
const GENDER = {
  M:   { color: '#2563eb', sym: '♂', label: 'Male' },
  F:   { color: '#db2777', sym: '♀', label: 'Female' },
  O:   { color: '#7c3aed', sym: '⚧', label: 'Other' },
  UNK: { color: '#6b7280', sym: '?', label: 'Unknown' },
};
const SVGNS = 'http://www.w3.org/2000/svg';
const DATE_RE = /^(UNK|\d{4}(-\d{2}(-\d{2})?)?)?$/;

let people = new Map();             // ID -> row object (all values are strings)
let pos = new Map();                // ID -> {x (center), y (top)}  (visible people only)
let islands = [];                   // pieces (arrays of IDs) not linked to the main tree, set by computeLayout
let ego = localStorage.getItem('nyg.ego') || '';
let depth = localStorage.getItem('nyg.depth') || '3';   // '1'..'8' or 'all'
const collapsed = new Set(JSON.parse(localStorage.getItem('nyg.collapsed') || '[]'));
let pathIds = new Set();            // highlighted relationship path
const keepVisible = new Set();      // people just added/linked: shown even outside the ego depth
let showLoops = localStorage.getItem('nyg.loops') !== '0';  // on unless switched off
let loops = [];                     // see findLoops()
let loopIdx = -1;
const LOOP_COLORS = ['#f43f5e', '#f59e0b', '#10b981', '#8b5cf6', '#06b6d4', '#ec4899', '#84cc16', '#f97316'];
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

function spousePairs(vis = null) {
  const out = [], seen = new Set();
  for (const p of people.values()) {
    for (const s of spousesOf(p)) {
      const key = [p.ID, s.id].sort().join('|');
      if (seen.has(key) || (vis && (!vis.has(p.ID) || !vis.has(s.id)))) continue;
      seen.add(key); out.push([p.ID, s.id, s.status]);
    }
  }
  return out;
}

/* ---------------- visibility: ego neighbourhood + collapsed branches ---------------- */

function kidsIndex() {
  const kids = new Map([...people.keys()].map((id) => [id, []]));
  for (const c of people.values()) parentsOf(c).forEach((p) => kids.get(p).push(c.ID));
  return kids;
}
function neighbours(id, kids) {
  const p = people.get(id);
  return [...parentsOf(p), ...kids.get(id), ...spousesOf(p).map((s) => s.id)];
}

/** Set of IDs to draw, or null for everyone. */
function visibleSet() {
  const kids = kidsIndex();
  let vis = null;
  if (ego && people.has(ego) && depth !== 'all') {
    // everyone within `depth` steps of ego (step = parent, child or spouse link)
    vis = new Set([ego]);
    let frontier = [ego];
    for (let d = 0; d < +depth; d++) {
      const next = [];
      for (const id of frontier) for (const n of neighbours(id, kids)) if (!vis.has(n)) { vis.add(n); next.push(n); }
      frontier = next;
    }
    keepVisible.forEach((x) => people.has(x) && vis.add(x));
  }
  if (collapsed.size) {
    vis = vis || new Set(people.keys());
    const hide = new Set();
    for (const c of collapsed) {
      if (!vis.has(c)) continue;
      const stack = [...(kids.get(c) || [])];
      while (stack.length) {
        const x = stack.pop();
        if (hide.has(x) || x === ego) continue;
        hide.add(x); stack.push(...kids.get(x));
      }
    }
    hide.forEach((x) => vis.delete(x));
    keepVisible.forEach((x) => people.has(x) && vis.add(x));
    // drop people left floating (e.g. spouses who married into a hidden branch)
    let changed = true;
    while (changed) {
      changed = false;
      for (const id of vis) {
        if (id === ego) continue;
        const ns = neighbours(id, kids);
        if (ns.length && ns.some((n) => hide.has(n)) && !ns.some((n) => vis.has(n))) { vis.delete(id); hide.add(id); changed = true; }
      }
    }
  }
  return vis;
}

/* ---------------- relationships ---------------- */

const G = (p, m, f, n) => (p.Gender === 'M' ? m : p.Gender === 'F' ? f : n);
const ORD = ['zeroth', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];
const ordinal = (n) => ORD[n] || `${n}th`;
const removed = (n) => (['', 'once', 'twice', 'thrice'][n] || `${n} times`) + ' removed';
const greats = (n) => 'great-'.repeat(Math.max(0, n));

/** Every upward line from id: Map ancestor -> [array of people strictly between]. */
function upPaths(id, limit = 5000) {
  const out = new Map([[id, [[]]]]);
  let count = 0;
  const walk = (x, between) => {
    for (const p of parentsOf(people.get(x))) {
      if (between.includes(p) || p === id || ++count > limit) continue;
      if (!out.has(p)) out.set(p, []);
      out.get(p).push(between);
      walk(p, [...between, p]);
    }
  };
  walk(id, []);
  return out;
}

/**
 * Blood relationships of b to a: [{up, down, half, via:[ancestor ids]}] closest first.
 * A common ancestor c counts when some line a→c and some line b→c share no one but c,
 * so marriages inside the family show every distinct relationship (e.g. uncle AND cousin).
 */
function bloodRelations(a, b) {
  const A = upPaths(a), B = upPaths(b);
  const groups = new Map();
  for (const [c, linesA] of A) {
    const linesB = B.get(c);
    if (!linesB) continue;
    const found = new Set();
    for (const la of linesA) {
      for (const lb of linesB) {
        if (la.some((x) => lb.includes(x)) || la.includes(b) || lb.includes(a)) continue;
        const key = `${la.length + (c === a ? 0 : 1)},${lb.length + (c === b ? 0 : 1)}`;
        if (found.has(key)) continue;
        found.add(key);
        const [up, down] = key.split(',').map(Number);
        if (!groups.has(key)) {
          const ids = [a, ...la, ...(c === a || c === b ? [] : [c]), ...[...lb].reverse(), b].filter((x, i, arr) => arr.indexOf(x) === i);
          groups.set(key, { up, down, via: [], ids });
        }
        groups.get(key).via.push(c);
      }
    }
  }
  const out = [...groups.values()].sort((x, y) => x.up + x.down - (y.up + y.down) || x.up - y.up);
  for (const r of out) {
    if (r.up === 0 || r.down === 0 || r.via.length > 1) { r.half = false; continue; }
    if (r.up === 1 && r.down === 1) {
      // siblings: half only if both have two known parents and just one is shared
      const pa = people.get(a), pb = people.get(b);
      r.half = [pa.Mother, pa.Father, pb.Mother, pb.Father].every((x) => x !== 'UNK');
    } else {
      r.half = spousesOf(people.get(r.via[0])).length > 1;
    }
  }
  return out;
}

function bloodTerm({ up, down, half }, b) {
  const h = half ? 'half-' : '';
  if (up === 0 && down === 0) return 'self';
  if (up === 0) return down === 1 ? G(b, 'son', 'daughter', 'child') : greats(down - 2) + 'grand' + G(b, 'son', 'daughter', 'child');
  if (down === 0) return up === 1 ? G(b, 'father', 'mother', 'parent') : greats(up - 2) + 'grand' + G(b, 'father', 'mother', 'parent');
  if (up === 1 && down === 1) return h + G(b, 'brother', 'sister', 'sibling');
  if (up === 1) return h + greats(down - 2) + G(b, 'nephew', 'niece', 'nibling');
  if (down === 1) return h + greats(up - 2) + G(b, 'uncle', 'aunt', 'parent\'s sibling');
  const rem = Math.abs(up - down);
  return `${h}${ordinal(Math.min(up, down) - 1)} cousin${rem ? ' ' + removed(rem) : ''}`;
}

/** Shortest chain of parent/child/spouse links from a to b: {ids, words}. */
function relationPath(a, b) {
  const kids = kidsIndex(), prev = new Map([[a, null]]), q = [a];
  while (q.length && !prev.has(b)) {
    const x = q.shift();
    for (const n of neighbours(x, kids)) if (!prev.has(n)) { prev.set(n, x); q.push(n); }
  }
  if (!prev.has(b)) return null;
  const ids = [];
  for (let x = b; x != null; x = prev.get(x)) ids.unshift(x);
  return { ids, words: pathWords(ids) };
}

function pathWords(ids) {
  const words = [];
  for (let i = 1; i < ids.length; i++) {
    const from = people.get(ids[i - 1]), to = people.get(ids[i]);
    if (from.Mother === to.ID || from.Father === to.ID) words.push(G(to, 'father', 'mother', 'parent'));
    else if (to.Mother === from.ID || to.Father === from.ID) words.push(G(to, 'son', 'daughter', 'child'));
    else {
      const ex = spousesOf(from).find((s) => s.id === to.ID)?.status === 'ex' ? 'ex-' : '';
      words.push(ex + G(to, 'husband', 'wife', 'spouse'));
    }
  }
  return words;
}

/** Describe how b is related to a. */
function describeRelation(a, b) {
  const pa = people.get(a), pb = people.get(b);
  const path = relationPath(a, b);
  const res = { terms: [], kin: [], path };
  if (a === b) { res.terms.push('the same person'); res.kin.push(null); return res; }
  const blood = bloodRelations(a, b);
  blood.forEach((r) => { res.terms.push(bloodTerm(r, pb)); res.kin.push(kinTerms(r.ids)); });
  if (blood.length && !spousesOf(pa).some((s) => s.id === b)) res.path = { ids: blood[0].ids, words: pathWords(blood[0].ids) };

  // by marriage
  const sp = spousesOf(pa).find((s) => s.id === b);
  if (sp) { res.terms.unshift((sp.status === 'ex' ? 'ex-' : '') + G(pb, 'husband', 'wife', 'spouse')); res.kin.unshift(kinTerms([a, b])); }
  if (!res.terms.length) {
    let best = null;
    const consider = (dist, text) => { if (!best || dist < best.dist) best = { dist, text }; };
    for (const s of spousesOf(pa)) {        // b is a blood relative of a's spouse
      const r = bloodRelations(s.id, b)[0];
      if (!r) continue;
      const t = bloodTerm(r, pb), dist = r.up + r.down;
      if (r.up === 1 && r.down === 0) consider(dist, G(pb, 'father', 'mother', 'parent') + '-in-law');
      else if (r.up === 1 && r.down === 1) consider(dist, G(pb, 'brother', 'sister', 'sibling') + '-in-law');
      else if (r.up === 0 && r.down === 1) consider(dist, 'step' + G(pb, 'son', 'daughter', 'child'));
      else consider(dist, `${G(people.get(s.id), 'husband', 'wife', 'spouse')}'s ${t}`);
    }
    for (const s of spousesOf(pb)) {        // b is the spouse of a's blood relative
      const r = bloodRelations(a, s.id)[0];
      if (!r) continue;
      const t = bloodTerm(r, people.get(s.id)), dist = r.up + r.down;
      if (r.up === 0 && r.down === 1) consider(dist, G(pb, 'son', 'daughter', 'child') + '-in-law');
      else if (r.up === 1 && r.down === 1) consider(dist, G(pb, 'brother', 'sister', 'sibling') + '-in-law');
      else if (r.up === 1 && r.down === 0) consider(dist, 'step' + G(pb, 'father', 'mother', 'parent'));
      else if (r.down === 1 && r.up >= 2) consider(dist, greats(r.up - 2) + G(pb, 'uncle', 'aunt', 'parent\'s sibling') + ' (by marriage)');
      else consider(dist, `${t}'s ${G(pb, 'husband', 'wife', 'spouse')}`);
    }
    if (best) { res.terms.push(best.text); res.kin.push(kinTerms(path && path.ids)); }
  }
  if (!res.terms.length && path) {        // e.g. "son's wife's mother" -> "daughter-in-law's mother"
    res.terms.push(englishChain(path.ids) || path.words.join("'s "));
    res.kin.push(kinTerms(path.ids));
  }
  res.connected = !!path;
  if (!res.terms.length) { res.terms.push('not connected in this tree'); res.kin.push(null); }
  return res;
}

/* ---------------- kin terms (editable mappings in kinterms/*.json) ----------------
   Every relationship gets a kin-type code in standard notation, built from the
   route ego -> person: F M P (parent), B Z Sb (sibling), S D C (child), H W Sp
   (spouse), with e/y for elder/younger siblings. e.g. MyZSD = mother's younger
   sister's son's daughter. kinterms/custom.json and kinterms/kannada.json map
   codes (or wildcard patterns) to words; see the "help" in those files.        */

let kinMaps = { custom: null, kannada: null, collapse: null };
const KIN_TOKEN = /(e|y)?(Sb|Sp|F|M|P|B|Z|S|D|C|H|W)/g;
const KIN_GENERIC = { P: ['F', 'M', 'P'], Sb: ['B', 'Z', 'Sb'], C: ['S', 'D', 'C'], Sp: ['H', 'W', 'Sp'] };
const birthYear = (id) => parseInt(people.get(id)?.DOB, 10) || null;
/** 'e' if x was born before `than`, 'y' if after, null if unknown or same year. */
function elderYounger(x, than) {
  const a = birthYear(x), b = birthYear(than);
  if (!a || !b || a === b) return null;
  return a < b ? 'e' : 'y';
}

/** Kin type of the route ids[0] (ego) -> ids[last]. */
function kinType(ids) {
  const steps = [];
  for (let i = 1; i < ids.length; i++) {
    const from = people.get(ids[i - 1]), to = people.get(ids[i]);
    if (from.Mother === to.ID || from.Father === to.ID) steps.push({ dir: 'up', t: G(to, 'F', 'M', 'P'), id: to.ID, prev: from.ID });
    else if (to.Mother === from.ID || to.Father === from.ID) steps.push({ dir: 'down', t: G(to, 'S', 'D', 'C'), id: to.ID, prev: from.ID });
    else steps.push({ dir: 'spouse', t: G(to, 'H', 'W', 'Sp'), id: to.ID, prev: from.ID,
      ex: spousesOf(from).find((s) => s.id === to.ID)?.status === 'ex' });
  }
  const tokens = [];
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i], n = steps[i + 1];
    if (s.dir === 'up' && n && n.dir === 'down') {          // a parent's child = a sibling
      tokens.push({ t: G(people.get(n.id), 'B', 'Z', 'Sb'), age: elderYounger(n.id, s.prev) });
      i++;
    } else tokens.push({ t: s.t, age: null, ex: !!s.ex });
  }
  const egoP = people.get(ids[0]);
  const rel = elderYounger(ids[ids.length - 1], ids[0]);
  return {
    tokens,
    egoG: egoP.Gender === 'M' ? 'm' : egoP.Gender === 'F' ? 'f' : null,
    targetAge: rel === 'e' ? '+' : rel === 'y' ? '-' : null,
    code: tokens.map((k) => (k.age || '') + k.t).join(''),
  };
}

function parseKinKey(key) {
  let k = key.trim(), egoG = null, targetAge = null;
  const m = /^([mf]):/.exec(k);
  if (m) { egoG = m[1]; k = k.slice(2); }
  if (/[+-]$/.test(k)) { targetAge = k.slice(-1); k = k.slice(0, -1); }
  const tokens = [];
  let at = 0, mm;
  KIN_TOKEN.lastIndex = 0;
  while ((mm = KIN_TOKEN.exec(k))) {
    if (mm.index !== at) return null;
    tokens.push({ age: mm[1] || null, t: mm[2] });
    at = KIN_TOKEN.lastIndex;
  }
  return at === k.length && tokens.length ? { tokens, egoG, targetAge } : null;
}

const parsedKeys = new WeakMap();
function parsedTerms(terms) {
  if (!parsedKeys.has(terms)) parsedKeys.set(terms, new Map(Object.keys(terms).map((k) => [k, parseKinKey(k)])));
  return parsedKeys.get(terms);
}

/** Score of key tokens p matched against tokens toks[start..], or -1. Exact letter 3, either-letter 1, e/y +1. */
function matchKinTokens(p, toks, start) {
  let score = 0;
  for (let i = 0; i < p.tokens.length; i++) {
    const pt = p.tokens[i], ct = toks[start + i];
    if (!ct) return -1;
    if (pt.t === ct.t) score += 3;
    else if (KIN_GENERIC[pt.t]?.includes(ct.t)) score += 1;
    else return -1;
    if (pt.age) { if (pt.age === ct.age) score += 1; else return -1; }
  }
  return score;
}

/** Best (most specific) matching term in a mapping file, or null. */
function lookupKin(map, kt) {
  if (!map || !map.terms) return null;
  const parsed = parsedTerms(map.terms);
  let best = null;
  for (const [key, val] of Object.entries(map.terms)) {
    const p = parsed.get(key);
    if (!p || p.tokens.length !== kt.tokens.length) continue;
    if (p.egoG && p.egoG !== kt.egoG) continue;
    if (p.targetAge && p.targetAge !== kt.targetAge) continue;
    const s = matchKinTokens(p, kt.tokens, 0);
    if (s < 0) continue;
    const score = s + (p.egoG ? 1 : 0) + (p.targetAge ? 1 : 0);
    if (!best || score > best.score) best = { score, val };
  }
  return best ? best.val : null;
}

/** Fallback description "X's Y's Z" built from a section of kinterms/collapse.json.
    Steps are collapsed greedily: at each point the longest matching key wins
    (MM -> grandmother, SW -> daughter-in-law), so "mother's mother's sister"
    reads "grandmother's sister". Values are a word (English adds 's) or
    [plain, possessive]. Returns null if some step has no word. */
function chainKin(sec, kt) {
  if (!sec || !sec.terms) return null;
  const parsed = parsedTerms(sec.terms), toks = kt.tokens, out = [];
  for (let i = 0; i < toks.length;) {
    let best = null;
    for (const [key, val] of Object.entries(sec.terms)) {
      const p = parsed.get(key);
      if (!p) continue;
      const L = p.tokens.length, end = i + L === toks.length;
      if (i + L > toks.length) continue;
      if (L > 1 && toks.slice(i, i + L).some((t) => t.ex)) continue;     // don't fold ex-spouses into in-law words
      if (p.egoG && (i > 0 || p.egoG !== kt.egoG)) continue;            // m:/f: only applies from ego
      if (p.targetAge && (!end || p.targetAge !== kt.targetAge)) continue;
      const s = matchKinTokens(p, toks, i);
      if (s < 0) continue;
      const score = L * 100 + s + (p.egoG ? 1 : 0) + (p.targetAge ? 1 : 0);
      if (!best || score > best.score) best = { score, val, L };
    }
    if (!best) return null;
    let [plain, poss] = Array.isArray(best.val) ? best.val : [best.val, best.val + (sec.possessive ?? "'s")];
    if (best.L === 1 && toks[i].ex && sec.ex) { plain = sec.ex + plain; poss = sec.ex + poss; }
    i += best.L;
    out.push(i < toks.length ? poss : plain);
  }
  return out.length ? out.join(' ') : null;
}

function kinTerms(ids) {
  if (!ids || ids.length < 2) return null;
  const kt = kinType(ids);
  return {
    code: kt.code,
    custom: lookupKin(kinMaps.custom, kt),
    kannada: lookupKin(kinMaps.kannada, kt) || chainKin(kinMaps.collapse?.kannada, kt),
  };
}

/** English description built step by step, with steps collapsed (see chainKin). */
function englishChain(ids) {
  return ids && ids.length > 1 ? chainKin(kinMaps.collapse?.english, kinType(ids)) : null;
}

async function loadKinMaps() {
  for (const name of Object.keys(kinMaps)) {
    try {
      const r = await fetch(`/kinterms/${name}.json`);
      if (!r.ok) continue;
      kinMaps[name] = JSON.parse(await r.text());
    } catch (e) {
      flash(`kinterms/${name}.json could not be read: ${e.message}`, true);
    }
  }
}

/* ---------------- loops ----------------
   A plain family tree has no cycles once each couple (with their children) is
   treated as one "union" node. A cycle in that person-union graph is a real
   loop: blood relatives who married (e.g. second cousins), or two families
   linked twice by marriage (e.g. two brothers marrying two sisters).          */

function findLoops() {
  const adj = new Map();
  const add = (a, b) => {
    if (!adj.has(a)) adj.set(a, new Set());
    if (!adj.has(b)) adj.set(b, new Set());
    adj.get(a).add(b); adj.get(b).add(a);
  };
  const union = (ids) => 'u:' + [...ids].sort(cmpId).join('+');
  for (const p of people.values()) {
    const ps = parentsOf(p);
    if (ps.length) { const u = union(ps); ps.forEach((x) => add('p:' + x, u)); add('p:' + p.ID, u); }
    for (const sp of spousesOf(p)) { const u = union([p.ID, sp.id]); add('p:' + p.ID, u); add('p:' + sp.id, u); }
  }
  // spanning forest; every edge outside it closes exactly one independent loop
  const seen = new Set(), tree = new Set();
  const ek = (a, b) => (a < b ? a + '|' + b : b + '|' + a);
  for (const start of adj.keys()) {
    if (seen.has(start)) continue;
    seen.add(start);
    const q = [start];
    while (q.length) {
      const x = q.shift();
      for (const y of adj.get(x)) if (!seen.has(y)) { seen.add(y); tree.add(ek(x, y)); q.push(y); }
    }
  }
  const out = [], keys = new Set();
  for (const [u, ns] of adj) {
    for (const v of ns) {
      if (u > v || tree.has(ek(u, v))) continue;
      // shortest way round: a path u -> v that doesn't use the edge u-v itself
      const prev = new Map([[u, null]]), q = [u];
      while (q.length && !prev.has(v)) {
        const x = q.shift();
        for (const y of adj.get(x)) { if ((x === u && y === v) || prev.has(y)) continue; prev.set(y, x); q.push(y); }
      }
      if (!prev.has(v)) continue;
      const cyc = [];
      for (let x = v; x != null; x = prev.get(x)) cyc.unshift(x);
      const key = [...cyc].sort().join(',');
      if (keys.has(key)) continue;
      keys.add(key);
      const persons = cyc.filter((n) => n.startsWith('p:')).map((n) => n.slice(2));
      out.push({ nodes: cyc, persons, ...loopLabel(persons) });
    }
  }
  return out.sort((a, b) => a.persons.length - b.persons.length);
}

/** Name a loop after the couple who closes it, e.g. "P012 ⚭ P045 · second cousins". */
function loopLabel(persons) {
  const set = new Set(persons);
  let best = null;
  for (const a of persons) {
    for (const s of spousesOf(people.get(a))) {
      if (!set.has(s.id) || cmpId(a, s.id) > 0) continue;
      const r = bloodRelations(a, s.id)[0];
      let rel = null;
      if (r) {
        const t1 = bloodTerm(r, people.get(s.id));                         // spouse as seen from a
        const t2 = bloodTerm(bloodRelations(s.id, a)[0], people.get(a));   // a as seen from spouse
        const base = (t) => t.replace(/^(half-)?/, '');
        rel = /cousin/.test(t1) && base(t1) === base(t2) ? t1 + 's' : `${t2} & ${t1}`;
      }
      const cand = { couple: [a, s.id], rel, dist: r ? r.up + r.down : 99 };
      if (!best || cand.dist < best.dist) best = cand;
    }
  }
  if (!best) return { couple: [], text: 'linked twice through children' };
  const who = best.couple.map((id) => (people.get(id).Name === 'UNK' ? id : dispName(people.get(id)))).join(' ⚭ ');
  return { couple: best.couple, text: best.rel ? `${who} · ${best.rel}` : `${who} · families linked twice by marriage` };
}

/**
 * Trace a loop along the tree's own lines, using the geometry drawEdges() recorded.
 * Returns the outline as a list of points, or null if part of the loop isn't drawn.
 */
function loopOutline(L) {
  const pts = [], n = L.nodes.length;
  for (let i = 0; i < n; i++) {
    const u = L.nodes[i];
    if (!u.startsWith('u:')) continue;
    const a = L.nodes[(i - 1 + n) % n].slice(2), b = L.nodes[(i + 1) % n].slice(2);
    const g = edgeGeom.get(u);
    if (!g) return null;
    const partners = u.slice(2).split('+');
    if (partners.includes(a) && partners.includes(b) && g.spouse) {
      // along the spouse line
      pts.push(...(g.spouse.from === a ? g.spouse.pts : [...g.spouse.pts].reverse()));
    } else {
      // down/up the drop lines and along the bus between them
      const ra = g.routes.get(a), rb = g.routes.get(b);
      if (!ra || !rb) return null;
      pts.push(...ra, ...[...rb].reverse());
    }
  }
  return pts.length ? pts : null;
}

/** Which loop colour (if any) each person's card should take. */
function loopColours() {
  const m = new Map();
  if (!showLoops) return m;
  loops.forEach((L, i) => {
    if (!L.outline) return;
    L.persons.forEach((id) => { if (!m.has(id)) m.set(id, LOOP_COLORS[i % LOOP_COLORS.length]); });
  });
  return m;
}

function drawLoops(fillLayer, lineLayer) {
  loops.forEach((L) => { L.outline = null; });
  if (!showLoops) return;
  loops.forEach((L, i) => {
    const pts = loopOutline(L);
    if (!pts) return;
    L.outline = pts;
    const color = LOOP_COLORS[i % LOOP_COLORS.length];
    const cls = 'loop' + (i === loopIdx ? ' current' : '');
    const d = 'M' + pts.map((p) => p.join(',')).join('L') + 'Z';
    // shaded area underneath the lines…
    svg('path', { class: cls + ' loop-area', d, fill: color }, fillLayer);
    // …and the same lines, recoloured, on top of the normal ones
    svg('path', { class: cls + ' loop-line', d, stroke: color }, lineLayer);
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    svg('text', { class: 'loop-label', x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2, fill: color }, lineLayer).textContent = L.text;
  });
}

function goToLoop(step) {
  if (!loops.length) return;
  loopIdx = (loopIdx + step + loops.length) % loops.length;
  const L = loops[loopIdx];
  const everyone = [...new Set(L.nodes.flatMap((n) => (n.startsWith('p:') ? [n.slice(2)] : n.slice(2).split('+'))))];
  if (!everyone.every((id) => pos.has(id))) {
    // re-centre on the couple and widen the view until the whole loop fits
    const centre = L.couple[0] || L.persons[0];
    setEgo(centre);
    const far = Math.max(...everyone.map((id) => (relationPath(centre, id)?.ids.length || 99) - 1));
    depth = far > 8 ? 'all' : String([1, 2, 3, 4, 5, 6, 8].find((d) => d >= far) || 8);
    $('#depth').value = depth; localStorage.setItem('nyg.depth', depth);
  }
  showLoops = true; $('#show-loops').checked = true; localStorage.setItem('nyg.loops', '1');
  render();
  fitTo(everyone);
  $('#loop-info').textContent = `${loopIdx + 1}/${loops.length}: ${L.text}`;
}

/* ---------------- layout ----------------
   The family is a graph, not a strict tree (cousin marriages, remarriage,
   half-siblings), so we lay it out in generation rows:
   1. assign each person a generation (children below parents, spouses level)
   2. group spouses in the same row into clusters
   3. order/position clusters by sweeping rows towards parents/children     */

function orderCluster(members) {
  if (members.length === 1) return members;
  const set = new Set(members);  // spouses outside this cluster are ignored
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

function computeLayout(vis) {
  pos = new Map();
  islands = [];
  const ids = [...people.keys()].filter((id) => !vis || vis.has(id)).sort(cmpId);
  if (!ids.length) return;
  const par = (id) => parentsOf(people.get(id)).filter((p) => !vis || vis.has(p));
  const kids = new Map(ids.map((i) => [i, []]));
  ids.forEach((c) => par(c).forEach((p) => kids.get(p).push(c)));
  const pairs = spousePairs(vis);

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

  // 2. split into connected pieces. Each piece is laid out on its own, so a branch that
  //    gets cut off (delete / unlink) stays together instead of mixing into the main rows.
  //    The main piece (ego's, else the biggest) goes first; the others sit to its right.
  const pieceRoot = new Map(ids.map((i) => [i, i]));
  const pfind = (v) => { while (pieceRoot.get(v) !== v) v = pieceRoot.get(v); return v; };
  const join = (a, b) => { const ra = pfind(a), rb = pfind(b); if (ra !== rb) pieceRoot.set(ra, rb); };
  ids.forEach((c) => par(c).forEach((p) => join(c, p)));
  pairs.forEach(([a, b]) => join(a, b));
  const pieceMap = new Map();
  ids.forEach((i) => { const r = pfind(i); if (!pieceMap.has(r)) pieceMap.set(r, []); pieceMap.get(r).push(i); });
  const pieces = [...pieceMap.values()].sort((a, b) =>
    (b.includes(ego) - a.includes(ego)) || (b.length - a.length) || cmpId(a[0], b[0]));

  const x = new Map();
  let right = null;
  islands = [];
  pieces.forEach((piece, i) => {
    layoutPiece(piece, gen, par, kids, pairs, x);
    const xs = piece.map((id) => x.get(id));
    if (right !== null) {                          // shift this piece to the right of the previous ones
      const dx = right + ISLAND_GAP - (Math.min(...xs) - W / 2);
      piece.forEach((id) => x.set(id, x.get(id) + dx));
    }
    right = Math.max(...piece.map((id) => x.get(id))) + W / 2;
    if (i > 0) islands.push(piece);
  });
  ids.forEach((id) => pos.set(id, { x: x.get(id), y: gen.get(id) * (H + ROW_GAP) }));
}

/** Steps 3-4 of the layout for one connected piece: spouse clusters, then rows. Writes into x. */
function layoutPiece(ids, gen, par, kids, pairs, x) {
  const inPiece = new Set(ids);
  // 3. clusters of spouses in the same generation (union-find)
  const root = new Map(ids.map((i) => [i, i]));
  const find = (v) => { while (root.get(v) !== v) v = root.get(v); return v; };
  pairs.forEach(([a, b]) => { if (inPiece.has(a) && inPiece.has(b) && gen.get(a) === gen.get(b)) root.set(find(a), find(b)); });
  const comps = new Map();
  ids.forEach((i) => { const r = find(i); if (!comps.has(r)) comps.set(r, []); comps.get(r).push(i); });
  const minGen = Math.min(...ids.map((i) => gen.get(i)));
  const maxGen = Math.max(...ids.map((i) => gen.get(i)));
  const rows = Array.from({ length: maxGen + 1 }, () => []);
  for (const m of comps.values()) rows[gen.get(m[0])].push(orderCluster(m));

  // 4. horizontal placement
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

  for (let g = minGen; g <= maxGen; g++) place(rows[g], parentIdeal);
  for (let sweep = 0; sweep < 4; sweep++) {
    for (let g = maxGen - 1; g >= minGen; g--) place(rows[g], childIdeal);
    for (let g = minGen + 1; g <= maxGen; g++) place(rows[g], parentIdeal);
  }
}

/** Shaded box + label behind each piece that isn't linked to the main tree. */
function drawIslands(layer) {
  islands.forEach((piece) => {
    const ps = piece.map((id) => pos.get(id));
    const x0 = Math.min(...ps.map((p) => p.x)) - W / 2 - ISLAND_PAD, x1 = Math.max(...ps.map((p) => p.x)) + W / 2 + ISLAND_PAD;
    const y0 = Math.min(...ps.map((p) => p.y)) - ISLAND_PAD - 34, y1 = Math.max(...ps.map((p) => p.y)) + H + ISLAND_PAD;
    svg('rect', { class: 'island', x: x0, y: y0, width: x1 - x0, height: y1 - y0, rx: 18 }, layer);
    svg('text', { class: 'island-label', x: x0 + 14, y: y0 + 22 }, layer).textContent =
      `Not linked to the main tree · ${piece.length} ${piece.length === 1 ? 'person' : 'people'}`;
  });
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

function drawNode(p, parent, kids, loopColour) {
  const { x, y } = pos.get(p.ID);
  const g = GENDER[p.Gender];
  const dead = p.Alive === 'FALSE';
  const hidden = neighbours(p.ID, kids).filter((n) => !pos.has(n)).length;
  const cls = ['node', dead && 'dead', p.ID === ego && 'ego', pathIds.has(p.ID) && 'onpath', hidden && 'more',
    loopColour && 'inloop'].filter(Boolean).join(' ');
  const n = svg('g', { class: cls, 'data-id': p.ID, transform: `translate(${x - W / 2},${y})` }, parent);
  svg('title', {}, n).textContent = `${label(p)} — ${g.label}${dead ? ', deceased' : ''}`;
  svg('rect', { class: 'card', width: W, height: H, rx: 10, ...(loopColour ? { style: `stroke:${loopColour}` } : {}) }, n);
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
  if (name.length > 13) name = name.slice(0, 12) + '…';
  svg('text', { class: 'name' + (p.Name === 'UNK' ? ' unk' : ''), x: 70, y: 28 }, n).textContent = name + (dead ? ' 💀' : '');
  svg('text', { class: 'sub', x: 70, y: 47 }, n).textContent = [lifespan(p), p.ID].filter(Boolean).join(' · ');
  svg('circle', { cx: W - 14, cy: 14, r: 9, fill: g.color }, n);
  svg('text', { class: 'badge-text', x: W - 14, y: 14.5 }, n).textContent = g.sym;
  if (p.ID === ego) svg('text', { class: 'ego-tag', x: W / 2, y: -8 }, n).textContent = 'EGO';
  if (hidden) {
    svg('title', {}, svg('text', { class: 'more-tag', x: W - 8, y: H - 8 }, n)).textContent = `${hidden} hidden relative(s): click → "Centre on this person" or raise the depth`;
    n.lastChild.prepend(`+${hidden}`);
  }
}

/*
 * edgeGeom: union key ("u:<ids joined by +>", same as findLoops) -> where its lines are:
 *   routes: person -> points from their card to the children's bus line
 *   spouse: { from, pts } the spouse line between the two partners
 */
let edgeGeom = new Map();
const geomFor = (ids) => {
  const k = 'u:' + [...ids].sort(cmpId).join('+');
  if (!edgeGeom.has(k)) edgeGeom.set(k, { routes: new Map(), spouse: null });
  return edgeGeom.get(k);
};

function drawEdges(parent, vis) {
  edgeGeom = new Map();
  // parent -> children, grouped by the exact parent pair
  const groups = new Map();
  for (const c of people.values()) {
    if (!pos.has(c.ID)) continue;
    const ps = parentsOf(c).filter((p) => pos.has(p)).sort(cmpId);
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
    const onPath = grp.kids.some((k) => pathIds.has(k)) && grp.parents.some((p) => pathIds.has(p));
    const geo = geomFor(grp.parents);
    if (isCouple && adjacent(a, b)) {
      const pa = pos.get(a), pb = pos.get(b), mx = (pa.x + pb.x) / 2, my = pa.y + H / 2;
      drops.push({ x: mx, y: my });
      for (const id of grp.parents) {
        const p = pos.get(id), side = p.x < mx ? p.x + W / 2 : p.x - W / 2;
        geo.routes.set(id, [[side, my], [mx, my], [mx, busY]]);
      }
    } else {
      grp.parents.forEach((id) => {
        const p = pos.get(id);
        drops.push({ x: p.x, y: p.y + H });
        geo.routes.set(id, [[p.x, p.y + H], [p.x, busY]]);
      });
    }
    grp.kids.forEach((k) => { const p = pos.get(k); geo.routes.set(k, [[p.x, p.y], [p.x, busY]]); });
    const xs = [...drops.map((d) => d.x), ...grp.kids.map((k) => pos.get(k).x)];
    let d = drops.map((dr) => `M${dr.x},${dr.y}V${busY}`).join('');
    d += `M${Math.min(...xs)},${busY}H${Math.max(...xs)}`;
    grp.kids.forEach((k) => { const p = pos.get(k); d += `M${p.x},${busY}V${p.y}`; });
    svg('path', { class: 'edge child' + (onPath ? ' onpath' : ''), d }, parent);
  }
  // spouses
  for (const [a, b, status] of spousePairs(vis)) {
    const pa = pos.get(a), pb = pos.get(b);
    let d, lx, ly, pts;
    if (adjacent(a, b)) {
      const sa = pa.x < pb.x ? pa.x + W / 2 : pa.x - W / 2, sb = pb.x < pa.x ? pb.x + W / 2 : pb.x - W / 2;
      d = `M${sa},${pa.y + H / 2}H${sb}`;
      pts = [[sa, pa.y + H / 2], [sb, pb.y + H / 2]];
      lx = (pa.x + pb.x) / 2; ly = pa.y + H / 2 - 6;
    } else {
      // not side by side (e.g. second spouse elsewhere, or different rows): arc over the top
      const lift = 30 + Math.abs(pa.x - pb.x) * 0.08;
      d = `M${pa.x},${pa.y}C${pa.x},${pa.y - lift} ${pb.x},${pb.y - lift} ${pb.x},${pb.y}`;
      pts = [];
      for (let t = 0; t <= 1.0001; t += 1 / 16) {   // sample the same curve for loop outlines
        const u = 1 - t;
        pts.push([u * u * u * pa.x + 3 * u * u * t * pa.x + 3 * u * t * t * pb.x + t * t * t * pb.x,
          u * u * u * pa.y + 3 * u * u * t * (pa.y - lift) + 3 * u * t * t * (pb.y - lift) + t * t * t * pb.y]);
      }
      lx = (pa.x + pb.x) / 2; ly = Math.min(pa.y, pb.y) - lift * 0.75 - 4;
    }
    geomFor([a, b]).spouse = { from: a, pts };
    svg('path', { class: 'edge spouse ' + status + (pathIds.has(a) && pathIds.has(b) ? ' onpath' : ''), d }, parent);
    if (status === 'ex') svg('text', { class: 'edge-label', x: lx, y: ly }, parent).textContent = 'ex';
  }
}

function render() {
  if (ego && !people.has(ego)) setEgo('');
  const vis = visibleSet();
  computeLayout(vis);
  const kids = kidsIndex();
  const edges = $('#edges'), nodes = $('#nodes');
  edges.replaceChildren(); nodes.replaceChildren(); $('#loops').replaceChildren(); $('#loop-lines').replaceChildren();
  $('#islands').replaceChildren();
  drawIslands($('#islands'));
  loops = findLoops();
  drawEdges(edges, vis);                        // records line geometry used by the loops
  drawLoops($('#loops'), $('#loop-lines'));
  const lc = loopColours();
  [...people.values()].filter((p) => pos.has(p.ID)).forEach((p) => drawNode(p, nodes, kids, lc.get(p.ID)));
  $('#empty').hidden = people.size > 0;
  $('#count').textContent = `${pos.size} of ${people.size} shown`;
  $('#loop-count').textContent = `(${loops.length})`;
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
function fitTo(ids) {
  const ps = ids.map((id) => pos.get(id)).filter(Boolean);
  if (!ps.length) return;
  const x0 = Math.min(...ps.map((p) => p.x)) - W, x1 = Math.max(...ps.map((p) => p.x)) + W;
  const y0 = Math.min(...ps.map((p) => p.y)) - 80, y1 = Math.max(...ps.map((p) => p.y)) + H + 60;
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
  const relLine = ego && ego !== id && people.has(ego)
    ? h('p', { class: 'menu-rel' }, (() => {
      const r = describeRelation(ego, id), k = r.kin[0];
      if (!r.connected) return 'Not connected to ego';
      return `Ego's ${(k && k.custom) || r.terms[0]}` + (k && k.kannada ? ` · ${k.kannada}` : '');
    })()) : null;
  const hasKids = childrenOf(id).length > 0;
  m.replaceChildren(
    h('h3', {}, label(p)),
    relLine,
    item(id === ego ? 'This is the ego' : 'Make ego (centre tree here)', () => { setEgo(id); render(); centerOn(id); }, id === ego),
    ego && ego !== id ? item('Show relation to ego', () => showRelation(id)) : null,
    hasKids ? item(collapsed.has(id) ? 'Expand descendants' : 'Collapse descendants', () => toggleCollapse(id)) : null,
    h('hr'),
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

/** Save after adding/linking people: keep them on screen (even outside the ego depth) and flash them. */
async function saveAndReveal(...ids) {
  ids.filter(Boolean).forEach((id) => keepVisible.add(id));
  await save();
  for (const id of ids.filter(Boolean)) {
    const n = document.querySelector(`.node[data-id="${CSS.escape(id)}"]`);
    if (n) { n.classList.add('hl'); setTimeout(() => n.classList.remove('hl'), 1800); }
  }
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
        await saveAndReveal(c.ID, other?.ID);
      } else {
        const c = await createFrom(v);
        assignParent(c, p);
        if (other) assignParent(c, other);
        people.set(c.ID, c);
        await saveAndReveal(c.ID, other?.ID);
      }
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
      await saveAndReveal(c.ID, ph?.ID);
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
      await saveAndReveal(s.ID);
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
      await saveAndReveal(par.ID);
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
    onSave: async (v) => { const p = await createFrom(v); people.set(p.ID, p); await saveAndReveal(p.ID); centerOn(p.ID); },
  });
}

/* ---------------- ego, depth, collapse, relationship panel ---------------- */

function setEgo(id) {
  ego = id || '';
  keepVisible.clear();
  localStorage.setItem('nyg.ego', ego);
  pathIds = new Set();
  $('#ego').value = ego && people.has(ego) ? label(people.get(ego)) : '';
  $('#relpanel').hidden = !ego;
  $('#rel-target').value = '';
  $('#rel-out').replaceChildren();
}

function toggleCollapse(id) {
  if (collapsed.has(id)) collapsed.delete(id); else collapsed.add(id);
  localStorage.setItem('nyg.collapsed', JSON.stringify([...collapsed]));
  render();
}

function showRelation(id) {
  if (!ego || !people.has(id)) return;
  const r = describeRelation(ego, id);
  const target = people.get(id);
  $('#relpanel').hidden = false;
  $('#rel-target').value = label(target);
  const out = $('#rel-out');
  const k = r.kin[0];
  const word = (i) => (r.kin[i] && r.kin[i].custom) || r.terms[i];
  out.replaceChildren(
    r.connected
      ? h('p', { class: 'rel-main' }, h('b', {}, label(target)), " is ego's ", h('b', {}, word(0)))
      : h('p', { class: 'rel-main' }, h('b', {}, label(target)), ' is not connected to ego in this tree'),
    k && k.custom && k.custom !== r.terms[0] ? h('p', { class: 'rel-sub' }, 'English: ' + r.terms[0]) : null,
    k && k.kannada ? h('p', { class: 'rel-kn', lang: 'kn' }, 'ಕನ್ನಡ: ' + k.kannada) : null,
    k && k.code ? h('p', { class: 'rel-sub', title: 'Use this code as a key in kinterms/custom.json or kinterms/kannada.json' }, 'Kin type: ' + k.code) : null,
    r.terms.length > 1 ? h('p', {}, 'Also: ' + r.terms.slice(1).map((t, i) => {
      const kk = r.kin[i + 1];
      return word(i + 1) + (kk && kk.kannada ? ` (${kk.kannada})` : '');
    }).join('; ')) : null,
    r.path && r.path.words.length ? h('p', { class: 'rel-path' }, 'Path: ego → ' + r.path.words.join(' → ')) : null,
  );
  pathIds = new Set(r.path ? r.path.ids : []);
  // make sure the whole path is on screen
  if (r.path && r.path.ids.some((x) => !pos.has(x)) && depth !== 'all') {
    depth = String(Math.min(8, Math.max(+depth, r.path.ids.length - 1)));
    if (r.path.ids.length - 1 > 8) depth = 'all';
    $('#depth').value = depth; localStorage.setItem('nyg.depth', depth);
  }
  render();
}

function idFromLabel(v) {
  const m = /\(([^()]+)\)\s*$/.exec(v || '');
  return m && people.has(m[1]) ? m[1] : (people.has((v || '').trim()) ? v.trim() : null);
}

$('#ego').addEventListener('change', (e) => {
  const id = idFromLabel(e.target.value);
  if (id) { setEgo(id); render(); centerOn(id); }
});
$('#ego-clear').onclick = () => { setEgo(''); render(); fit(); };
$('#depth').value = depth;
$('#depth').addEventListener('change', (e) => {
  depth = e.target.value; localStorage.setItem('nyg.depth', depth);
  keepVisible.clear();
  render(); if (ego) centerOn(ego); else fit();
});
$('#rel-target').addEventListener('change', (e) => { const id = idFromLabel(e.target.value); if (id) showRelation(id); });
$('#rel-clear').onclick = () => { pathIds = new Set(); $('#rel-target').value = ''; $('#rel-out').replaceChildren(); render(); };
$('#show-loops').checked = showLoops;
$('#show-loops').addEventListener('change', (e) => {
  showLoops = e.target.checked; localStorage.setItem('nyg.loops', showLoops ? '1' : '0');
  if (!showLoops) { loopIdx = -1; $('#loop-info').textContent = ''; }
  render();
});
$('#loop-prev').onclick = () => goToLoop(-1);
$('#loop-next').onclick = () => goToLoop(1);
$('#btn-expand-all').onclick = () => { collapsed.clear(); localStorage.setItem('nyg.collapsed', '[]'); render(); };

/* ---------------- search ---------------- */

function refreshSearch() {
  const dl = $('#names');
  dl.replaceChildren(...[...people.values()].map((p) => h('option', { value: label(p) })));
}
$('#search').addEventListener('change', (e) => {
  const id = idFromLabel(e.target.value);
  if (!id) return;
  if (!pos.has(id)) { setEgo(id); render(); }   // not on screen: re-centre the tree on them
  centerOn(id); e.target.value = '';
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
  await loadKinMaps();
  setEgo(people.has(ego) ? ego : '');
  render();
  if (ego) centerOn(ego); else fit();
})();
