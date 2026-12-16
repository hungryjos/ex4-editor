// EX-4 editor: UI. Logica zit in ex4.js, de mapping in mapping.json.
import * as ex4 from './ex4.js';

/** Anonieme gebeurtenis voor de statistieken (alleen de publieke online versie laadt PostHog; anders doet dit niets).
 * Nooit inhoud van memories, namen of SysEx meesturen. */
const track = (event, props = {}) => { try { window.posthog?.capture?.(event, props); } catch { /* geen statistieken */ } };
const $ = (s) => document.querySelector(s);
const fill = (node, ...kids) => node.replaceChildren(...kids.flat().filter((k) => k != null));
const el = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null) e.append(k);
  return e;
};

const state = { fxColor: localStorage.getItem('fxkleur') !== '0', sys: null, cmp: null, srMode: null, mapping: null, dump: null, raw: null, fileName: '', mem: 1, midi: null, out: null, input: null,
  live: false, liveSent: null, liveCount: 0, view: 'memory',
  ex4ch: +(localStorage.getItem('ex4ch') || 1) };
const SEND_PAUSE_MS = 50;
const VERSIE = '16 Dec 2026'; // zichtbaar in de kop: oude pagina = niet herladen
const FX_LABEL = ['FX1', 'FX2', 'FX3', 'FX4'];

function status(msg, kind = '') {
  const s = $('#status');
  s.textContent = msg;
  s.className = 'status ' + kind;
}

/** Lokale tijd als 20261207-173704 (zoals de bestanden in dumps/ en backups/). */
function localStamp(d = new Date()) {
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

// ---------- laden ----------
let EMPTY_HTML = null; // vaste starttekst uit index.html
async function init() {
  EMPTY_HTML = $('#editor').innerHTML;
  $('#versie').textContent = VERSIE;
  state.mapping = await (await fetch('mapping.json')).json();
  $('#file').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (f) track('syx_opened');
    if (f) loadBytes(new Uint8Array(await f.arrayBuffer()), f.name);
    e.target.value = '';
  });
  $('#midi').addEventListener('click', connectMidi);
  $('#receive').addEventListener('click', receiveDump);
  $('#read').addEventListener('click', confirmRead);
  $('#live').addEventListener('click', toggleLive);
  $('#store').addEventListener('click', confirmStore);
  $('#store-to').addEventListener('input', fillStoreBody);
  $('#tab-memory').addEventListener('click', () => { state.view = 'memory'; render(); });
  $('#view-system').addEventListener('click', () => { $('details.meer').open = false; openSystem(); });
  $('#ex4ch').value = state.ex4ch;
  $('#ex4ch').addEventListener('change', (e) => { state.ex4ch = Math.min(16, Math.max(1, +e.target.value || 1)); e.target.value = state.ex4ch; localStorage.setItem('ex4ch', state.ex4ch); });
  for (const id of ['#save', '#read', '#receive', '#live', '#sysbackup']) $(id).addEventListener('click', () => { $('details.meer').open = false; });
  $('#read-from').addEventListener('input', fillReadBody);
  $('#read-to').addEventListener('input', fillReadBody);
  $('#save').addEventListener('click', saveSyx);
  $('#sysbackup').addEventListener('click', saveSystem);
  // ?file=../dumps/xxx.syx laadt meteen een dump van de lokale server
  const f = new URLSearchParams(location.search).get('file');
  if (f) {
    const r = await fetch(f);
    if (r.ok) loadBytes(new Uint8Array(await r.arrayBuffer()), f.split('/').pop());
    else status(`Cannot load ${f} (${r.status})`, 'err');
  }
  if (state.view !== 'memory') render();
}

function loadBytes(bytes, name) {
  if (state.dump && state.dump.changes().length &&
      !confirm('There are unsaved changes. Load another dump anyway?')) return;
  let d;
  try { d = new ex4.Dump(bytes); } catch (err) { status(`Cannot read ${name}: ${err.message}`, 'err'); return; }
  const rt = d.toBytes();
  const same = rt.length === bytes.length && rt.every((b, i) => b === bytes[i]);
  state.dump = d; state.raw = bytes; state.fileName = name;
  const mems = d.memories();
  const want = +new URLSearchParams(location.search).get('mem'); // ?mem=98 kiest meteen U098
  state.mem = mems.includes(want) ? want : (mems[0] ?? null);
  status(`${name}: ${d.records.length} messages, ${mems.length} memories, checksums OK, round trip ${same ? 'byte-identical' : 'NOT identical'}`,
    same ? 'ok' : 'err');
  $('#save').disabled = false;
  render();
}

// ---------- weergave ----------
function render() {
  if (state.live) liveSend();
  closeDrop();
  const tab = state.view === 'compare' ? 'memory' : state.view;
  for (const b of document.querySelectorAll('.tabs [data-view]')) b.setAttribute('aria-current', b.dataset.view === tab ? 'page' : 'false');
  renderMemList();
  renderEditor();
  renderChanges();
  fitMaster();
}

function memChanged(n) {
  if (!state.dump) return false;
  const lo = ex4.memBase(n), hi = lo + ex4.MEM_SIZE;
  return state.dump.changes().some((c) => c.addr >= lo && c.addr < hi);
}

const memOrder = (d) => [...new Set([...d.memories(), ...d.named()])].sort((a, b) => a - b);
function renderMemList() {
  const nav = $('#memlist');
  nav.replaceChildren();
  if (!state.dump) return;
  const d = state.dump, full = d.memories();
  // bovenaan de lijst: alle gewijzigde memories (met een stip) samen versturen
  const changed = changedMems(d);
  if (changed.length >= 2) nav.append(el('div', { class: 'memsendall' },
    el('span', { class: 'small' }, el('span', { class: 'dot', 'aria-hidden': 'true' }), `${changed.length} memories changed`),
    sendAllButton(!!state.out)));
  for (const n of memOrder(d)) {
    const b = el('button', {
      class: 'mem' + (n === state.mem ? ' active' : '') + (memChanged(n) ? ' changed' : '') + (full.includes(n) ? '' : ' notloaded'),
      'data-mem': n, title: n === ex4.TEMP ? '' : 'Click to open, drag to move the memory',
      onclick: () => { if (Date.now() - memDragEnd < 300) return; selectMemory(n); },
      onpointerdown: (e) => { if (e.button === 0 && n !== ex4.TEMP) startMemDrag(e, nav, b, n); },
    }, el('span', { class: 'num' }, ex4.memLabel(n)), ex4.getName(d, n).trimEnd());
    nav.append(b);
  }
}

/** Memory in de lijst verslepen: de andere schuiven opzij; loslaten verplaatst ze (nog niet verstuurd). */
let memDragEnd = 0;
function startMemDrag(e, nav, b, from) {
  const y0 = e.clientY, x0 = e.clientX;
  let gap = null, dy = 0, scrollT = 0;
  const items = () => [...nav.querySelectorAll('.mem')].filter((x) => x !== b);
  const begin = () => {
    const r = b.getBoundingClientRect();
    dy = y0 - r.top;
    gap = el('div', { class: 'memgap', style: `height:${r.height}px` });
    b.before(gap);
    Object.assign(b.style, { position: 'fixed', left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, zIndex: 70, pointerEvents: 'none' });
    b.classList.add('lifted');
  };
  const place = (y) => {
    const next = items().find((x) => x.dataset.mem != ex4.TEMP && (() => { const r = x.getBoundingClientRect(); return y < r.top + r.height / 2; })());
    if (next ? gap.nextElementSibling !== next : gap !== nav.lastElementChild) (next ? next.before(gap) : nav.append(gap));
  };
  const onMove = (ev) => {
    if (!gap) { if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return; begin(); }
    b.style.top = `${ev.clientY - dy}px`;
    // automatisch scrollen bij de rand van de lijst
    const nr = nav.getBoundingClientRect();
    clearInterval(scrollT);
    const edge = ev.clientY < nr.top + 30 ? -12 : ev.clientY > nr.bottom - 30 ? 12 : 0;
    if (edge) scrollT = setInterval(() => { nav.scrollTop += edge; place(ev.clientY); }, 30);
    place(ev.clientY);
  };
  const onUp = async () => {
    document.removeEventListener('pointermove', onMove); document.removeEventListener('pointerup', onUp);
    clearInterval(scrollT);
    if (!gap) return; // gewone klik
    memDragEnd = Date.now();
    // nieuwe volgorde zoals op het scherm; de plaats van de lege plek wordt de nieuwe memory
    const seq = [...nav.children].filter((x) => x !== b && (x === gap || x.classList.contains('mem')))
      .map((x) => (x === gap ? from : +x.dataset.mem)).filter((k) => k !== ex4.TEMP);
    const slots = [...seq].sort((x, y) => x - y);
    const to = slots[seq.indexOf(from)];
    render();
    if (to === from) return;
    try {
      const lo = Math.min(from, to), hi = Math.max(from, to);
      for (let k = lo; k <= hi; k++) { status(`Reading memories before moving: ${ex4.memLabel(k)}…`, 'busy'); await ensureLoaded(k); }
      ex4.moveMemory(state.dump, from, to);
      track('memory_moved');
      state.mem = to;
      const [a, z] = to > from ? [from + 1, to] : [to, from - 1];
      status(`${ex4.memLabel(from)} is now at ${ex4.memLabel(to)}; ${a === z ? ex4.memLabel(a) : `${ex4.memLabel(a)}–${ex4.memLabel(z)}`} moved one place ${to > from ? 'up' : 'down'}. ` +
        `Not sent yet: use “All to EX-4…” at the top of the list.`, 'ok');
    } catch (err) { status(err.message, 'err'); }
    render();
  };
  document.addEventListener('pointermove', onMove);
  document.addEventListener('pointerup', onUp);
}

function renderEditor() {
  const sec = $('#editor');
  if (state.view === 'compare' && state.dump && state.cmp) { renderCompare(sec); return; }
  if (state.view === 'system') { renderSystem(sec); return; }
  if (!state.dump || state.mem == null) { if (EMPTY_HTML != null) sec.innerHTML = EMPTY_HTML; return; }
  const d = state.dump, n = state.mem, m = state.mapping;
  if (!d.memories().includes(n)) {
    fill(sec, el('div', { class: 'memhead' }, el('span', { class: 'num big' }, ex4.memLabel(n)),
      el('span', { class: 'muted' }, state.out ? 'Reading from the pedal…' : 'Not read yet. Connect MIDI to read this memory.')));
    return;
  }
  alignChain(d, n);
  const canSend = !!state.out && n !== ex4.TEMP;
  fill(sec, playScreen(d, n, canSend), chainRow(d, n, m), blockDetail(d, n, m), settingsBar(d, n));
}

/** Speelscherm bovenaan: memory, naam, de belangrijkste MASTER-waarden en vorige/volgende. */
function playScreen(d, n, canSend) {
  const order = memOrder(d), k = order.indexOf(n);
  const prev = order[k - 1], next = order[k + 1];
  const master = memGroups().find((g) => g.title === 'MASTER')?.specs ?? [];
  const sum = ['BPM', 'KEY', 'MEM LEVEL'].map((nm) => master.find((s) => s.name === nm)).filter(Boolean)
    .map((s) => `${s.name} ${fmtValue(s, ex4.readField(d, n, s))}`).join(' · ');
  return el('section', { class: 'play', 'aria-label': 'Play screen' },
    el('button', { class: 'pnav', 'aria-label': 'Previous memory', disabled: prev == null, onclick: () => selectMemory(prev) }, '‹'),
    el('span', { class: 'pnum' }, ex4.memLabel(n)),
    el('div', { class: 'pmid' },
      el('input', {
        class: 'name', maxlength: 16, value: ex4.getName(d, n).trimEnd(), spellcheck: 'false',
        'aria-label': 'Memory name',
        onchange: (e) => { ex4.setName(d, n, e.target.value); render(); },
      }),
      sum ? el('button', { class: 'psum', title: 'Show MASTER settings', onclick: () => openPanel('MASTER') }, sum) : null),
    el('button', { class: 'pnav', 'aria-label': 'Next memory', disabled: next == null, onclick: () => selectMemory(next) }, '›'),
    el('span', { class: 'grow' }),
    n === ex4.TEMP ? null : el('button', { class: 'btn', onclick: () => openMemTool(n),
      title: 'Copy this memory to another one, swap it with another one or compare them' }, 'Copy / compare…'),
    n === ex4.TEMP ? null : el('button', { id: 'send', class: 'btn warn', disabled: !canSend, onclick: confirmSend,
      title: canSend ? '' : 'Connect MIDI first' }, 'Send to EX-4…'));
}

/** NS1/NS2/FV PLACE: kiezen verplaatst het blok ook in de CHAIN, zoals het pedaal. */
/** STRUCTURE kiezen; vanuit SERIAL1 herschikt dit de chain en zet het NS1/NS2/FV terug, zoals het pedaal. */
function structureRow(d, n, s) {
  const cur = ex4.getStructure(d, n);
  return el('div', { class: 'param' }, el('label', { title: s.status || '' }, s.name),
    dropMenu({ cls: 'wide', label: cur == null ? 'unknown' : ex4.STRUCTURES[cur],
      title: 'Coming from SERIAL1, the pedal puts the chain in a fixed order and resets NS1/NS2/FV to their default position',
      items: ex4.STRUCTURES.map((v, k) => ({ value: k, label: v, active: k === cur })),
      pick: (k) => {
        try {
          const reset = cur === 0 && k !== 0;
          ex4.setStructure(d, n, k, state.srMode == null ? true : state.srMode === 1);
          status(`STRUCTURE: ${ex4.STRUCTURES[k]}${reset ? ' — chain and NS/FV positions rearranged the way the pedal does it' : ''} (not sent yet).`, 'ok');
        } catch (err) { status(err.message, 'err'); }
        render();
      } }));
}
/** Leesbare PLACE: „na FX3 (DELAY)”, „vooraan (INPUT)” … */
function placeLabel(d, n, p) {
  if (p >= 1 && p <= 4) {
    let t = ''; try { t = ` (${ex4.typeName(state.mapping, ex4.getFx(d, n, p - 1).type)})`; } catch { /* geen type */ }
    return `after FX${p}${t}`;
  }
  return { 0: 'first (INPUT)', 5: 'after S/R (SEND/RETURN)', 6: 'after DIV(A)', 7: 'after DIV(B)', 8: 'after MIX', 9: 'last (OUTPUT)' }[p] ?? `unknown (${p})`;
}
function placeRow(d, n, s) {
  const key = s.name.replace(' PLACE', ''), id = ex4.PLACE_IDS[key], cur = ex4.placeOf(d, n, id);
  const serial1 = structure(d, n) === 0;
  const label = el('label', { title: s.status || '' }, s.name);
  if (key === 'NS2' && serial1)
    return el('div', { class: 'param' }, label, el('span', { class: 'ro', title: 'As on the pedal: NS2 can only be set when STRUCTURE is not SERIAL1.' },
      `${placeLabel(d, n, cur)} · inactive with SERIAL1`));
  const allowed = ex4.PLACE_VALUES.map((v, k) => ({ v, k })).filter(({ k }) => !(serial1 && k >= 6 && k <= 8));
  return el('div', { class: 'param' }, label, dropMenu({ cls: 'wide', label: placeLabel(d, n, cur),
    title: 'Position in the chain; the block moves along in the chain row above',
    items: allowed.map(({ k }) => ({ value: k, label: placeLabel(d, n, k), active: k === cur })),
    pick: (v) => { try { ex4.setPlace(d, n, id, v); } catch (err) { status(err.message, 'err'); } render(); } }));
}

/** Overige instellingen als knoppen onderaan; één paneel tegelijk open. */
function settingsBar(d, n) {
  const groups = memGroups().filter((g) => !CHAIN_GROUPS.includes(g.title));
  const pick = (re) => groups.filter((g) => re.test(g.title));
  const card = (g) => el('div', { class: 'fx group' },
    el('div', { class: 'fxhead' }, el('span', { class: 'fxlabel' }, g.title)),
    el('div', { class: 'params' }, g.specs.map((s) => (s.name === 'STRUCTURE' ? structureRow(d, n, s)
      : ex4.PLACE_IDS[s.name.replace(' PLACE', '')] ? placeRow(d, n, s) : fieldRow(d, n, s, g.specs)))));
  const grid = (gs, note) => [note ? el('p', { class: 'small muted' }, note) : null, el('div', { class: 'fxgrid' }, gs.map(card))];
  const panels = [
    { key: 'MASTER', body: () => grid(pick(/^MASTER$/)) },
    { key: 'ROUTING', body: () => grid(pick(/^ROUTING$/), 'Drag the blocks in the chain to change the order. You can also set the position of NS1, NS2 and FV here; the block moves along in the chain.') },
    { key: 'ASSIGN 1–8', body: () => grid(pick(/^ASSIGN /),
      'PREF is in the SYSTEM area: when it is set to SYSTEM, the pedal uses the ASSIGN values from SYSTEM instead of these.') },
    { key: 'MEMORY MIDI', body: () => grid(pick(/^MEMORY MIDI /)) },
    { key: 'Favorites', label: `Favorites (${loadFavs().length})`, body: () => favBar() },
  ];
  const known = /^(MASTER|ROUTING|MIXER|ASSIGN |MEMORY MIDI )/;
  const rest = groups.filter((g) => !known.test(g.title));
  if (rest.length) panels.push({ key: 'Other', body: () => grid(rest) });
  const open = panels.find((p) => p.key === state.panel);
  return el('section', { class: 'settings', 'aria-label': 'Other settings' },
    el('div', { class: 'pills' }, panels.map((p) => el('button', { class: 'pill', 'aria-expanded': p === open ? 'true' : 'false',
      onclick: () => { state.panel = p === open ? null : p.key; render(); } }, p.label ?? p.key))),
    open ? el('div', { class: 'panel' }, open.body()) : null);
}

/** Sleepicoon (vier pijlen) rechtsboven in een blok; slepen aan dit icoon of aan de kop verplaatst het blok. */
const MOVE_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2v20M2 12h20M12 2l-3 3M12 2l3 3' +
  'M12 22l-3-3M12 22l3-3M2 12l3-3M2 12l3 3M22 12l-3-3M22 12l-3 3"/></svg>';
function moveHandle() {
  const h = el('span', { class: 'movehandle', title: 'Drag to move the block' });
  h.innerHTML = MOVE_SVG;
  return h;
}

// ---------- SYSTEM-instellingen (lezen en, met een verbinding, per veld schrijven) ----------
async function openSystem() {
  state.view = 'system';
  render();
  if (state.out && state.input) await readSystem();
}
async function readSystem() {
  try {
    const parts = await queue(() => readBlocks(ex4.systemRequests(), (k) => status(`Reading SYSTEM: ${k + 1}/15`, 'busy')));
    state.sys = new ex4.Dump(Uint8Array.from(parts.flat()));
    state.srMode = state.sys.get(ex4.SR_MODE_ADDR) ?? state.srMode;
    status('SYSTEM read from the pedal.', 'ok');
  } catch (err) { status(`Reading SYSTEM: ${err.message}`, 'err'); }
  render();
}
/** SYSTEM-byte: van het pedaal gelezen, anders uit een geopende volledige back-up. */
const sysGet = (a) => state.sys?.get(a) ?? state.dump?.get(a);

function renderSystem(sec) {
  const has = sysGet(ex4.SYSTEM_BLOCKS[0].addr) !== undefined;
  const live = !!(state.out && state.input && state.sys); // schrijven kan alleen met een verbinding en na het lezen
  const ro = (f) => el('div', { class: 'param' }, el('label', { title: f.status }, f.name, f.status.startsWith('confirmed') ? null : el('sup', {}, '?')),
    el('span', { class: 'ro' }, sysGet(f.addr) === undefined ? '–' : fmtValue(f, ex4.sysRead(f, sysGet))));
  const row = (g, f) => {
    const raw = sysVal(f);
    if (!live || g.readonly || f.readonly || raw === undefined) return ro(f);
    if (f.ui.kind === 'memnum') return memnumRow(f, raw);
    return paramRow(f, raw, (v) => queueSysWrite(f, v));
  };
  const knob = (g, f, name) => {
    const raw = sysVal(f), spec = { ...f, name, key: `${g.title} ${f.name}` };
    if (!live || raw === undefined) return el('div', { class: 'knob wide' }, ro(spec));
    return knobCell(spec, raw, (v) => queueSysWrite(f, v));
  };
  const head = (g) => el('div', { class: 'fxhead' }, el('span', { class: 'fxlabel' }, g.title));
  const group = (g) => {
    if (/^GLOBAL EQ SET/.test(g.title)) {
      // per band: LOW (CUT, GAIN) · MID (FREQ, Q, GAIN) · HIGH (GAIN, CUT) · LEVEL
      const F = (nm) => g.fields.find((f) => f.name === nm);
      const band = (title, list) => el('div', { class: 'kpage' }, el('div', { class: 'kpnr' }, title),
        el('div', { class: 'kprow' }, list.map(([nm, short]) => knob(g, F(nm), short))));
      return el('div', { class: 'fx group wide' }, head(g), el('div', { class: 'kpages' },
        band('LOW', [['LOW CUT', 'CUT'], ['LOW GAIN', 'GAIN']]),
        band('MID', [['MID FREQ', 'FREQ'], ['MID Q', 'Q'], ['MID GAIN', 'GAIN']]),
        band('HIGH', [['HIGH GAIN', 'GAIN'], ['HIGH CUT', 'CUT']]),
        band('LEVEL', [['LEVEL', 'LEVEL']])));
    }
    if (g.title !== 'INPUT SETTING') return el('div', { class: 'fx group sysg' }, head(g), el('div', { class: 'params' }, g.fields.map((f) => row(g, f))));
    // INPUT SETTING als tabel: per set een eigen naam (alleen in de editor), het type en de gain; de actieve set licht op
    const names = inputNames(), lab = (k) => `SET${k + 1}${names[k] ? ` · ${names[k]}` : ''}`;
    const sel0 = g.fields.find((f) => f.name === 'INPUT SET'), sel = { ...sel0, values: sel0.values.map((_, k) => lab(k)) };
    const cur = sysVal(sel);
    const sets = Array.from({ length: 10 }, (_, k) => g.fields.filter((f) => f.set === k + 1));
    return el('div', { class: 'fx group wide' }, head(g),
      el('div', { class: 'params insel' }, row(g, sel)),
      el('div', { class: 'insets' }, sets.map((fs, k) => el('div', { class: 'inset' + (cur === k ? ' on' : '') },
        el('div', { class: 'insethead' }, el('span', { class: 'insetnr' }, `SET${k + 1}`),
          el('input', { class: 'insetname', value: names[k] || '', placeholder: 'your name, e.g. Strat', maxlength: 24,
            'aria-label': `Name for SET${k + 1} (editor only)`, title: 'Stored in the editor only, not on the pedal',
            onchange: (e) => { const nm = inputNames(); nm[k] = e.target.value.trim(); localStorage.setItem('ex4inputnamen', JSON.stringify(nm)); render(); } })),
        el('div', { class: 'insetbody' }, fs.map((f) => knob(g, f, f.name.replace(/^SET\d+ /, ''))))))));
  };
  fill(sec,
    el('div', { class: 'memhead' },
      el('span', { class: 'num big' }, 'SYSTEM'),
      el('span', { class: 'muted' }, 'Settings for all memories'),
      el('span', { class: 'grow' }),
      el('button', { class: 'btn', disabled: !(state.out && state.input), onclick: readSystem }, 'Read again'),
      el('button', { class: 'btn', onclick: () => { state.view = 'memory'; render(); } }, 'Back')),
    el('p', { class: 'small muted' }, !has
      ? (state.out ? 'Reading…' : 'Connect MIDI to read the SYSTEM settings, or open a full backup (.syx with SYSTEM).')
      : live ? 'After you confirm, each change goes straight to the pedal as one message; the editor then reads the value back. A ? = assumed. MIDI and ASSIGN PREF are read-only.'
        : 'Read-only (from a backup). Connect MIDI to change these settings. A ? = assumed.'),
    has ? el('div', { class: 'fxgrid' },
      el('div', { class: 'fx group' }, el('div', { class: 'fxhead' }, el('span', { class: 'fxlabel' }, 'SEND/RETURN')), srModeRow()),
      ex4.SYSTEM_GROUPS.map(group)) : null,
  );
}
/** MEM EXTENT: U001-U128 of P001-P128. */
function memnumRow(f, raw) {
  const bank = raw >= 128 ? 1 : 0, nr = bank ? raw - 127 : raw + 1;
  const set = (b, k) => confirmSysWrite(f, b ? 127 + k : k - 1);
  const num = el('input', { type: 'text', inputmode: 'numeric', class: 'memnum', maxlength: 3, value: String(nr).padStart(3, '0'), 'aria-label': `${f.name} number`,
    onchange: (e) => set(bank, Math.min(128, Math.max(1, parseInt(e.target.value, 10) || 1))) });
  return el('div', { class: 'param' }, el('label', { title: f.status }, f.name),
    el('span', { class: 'numctl' }, el('span', { class: 'kkeuzes row', role: 'radiogroup', 'aria-label': `${f.name} bank` },
      [['U', 'User'], ['P', 'Preset']].map(([k, t], b) => el('button', { class: 'kopt' + (b === bank ? ' aan' : ''), role: 'radio', 'aria-checked': b === bank ? 'true' : 'false',
        title: t, onclick: () => set(b, nr) }, el('span', { class: 'klamp' }), k))), num));
}
/** Eigen namen voor INPUT SET 1-10 (alleen in deze browser). */
function inputNames() {
  try { const a = JSON.parse(localStorage.getItem('ex4inputnamen') || '[]'); return Array.isArray(a) ? a : []; } catch { return []; }
}
/** Een SYSTEM-wijziging die nog op bevestiging wacht: de editor toont ze al, het pedaal nog niet. */
let sysPend = null, sysTimer = 0;
const sysVal = (f) => (sysPend && sysPend.f.addr === f.addr ? sysPend.v : ex4.sysRead(f, sysGet));
/** Wijziging klaarzetten; na een korte pauze (draaien, scrollen) volgt één bevestiging met de laatste waarde. */
function queueSysWrite(f, v) {
  sysPend = { f, v };
  clearTimeout(sysTimer);
  const wait = f.ui.kind === 'num' || f.ui.table ? 700 : 0;
  sysTimer = setTimeout(() => confirmSysWrite(f, v), wait);
}
/** Eén SYSTEM-veld naar het pedaal: eerst de bytes tonen en laten bevestigen, dan sturen en teruglezen. */
function confirmSysWrite(f, v) {
  const old = ex4.sysRead(f, sysGet);
  if (old === v || $('#confirm').open) { if (old === v) sysPend = null; render(); return; }
  let m;
  try { m = ex4.sysWriteMessage(f, v); } catch (err) { status(err.message, 'err'); return; }
  const guess = !f.status.startsWith('confirmed');
  fill($('#confirm-body'),
    el('p', {}, el('b', {}, f.name), ': ', fmtValue(f, old), ' → ', el('b', {}, fmtValue(f, v))),
    el('p', { class: 'small' }, 'This is a system setting: it applies at once to ', el('b', {}, 'all memories'), '.'),
    guess ? el('p', { class: 'small warntext' }, 'The address of this setting is still assumed. After sending, check on the pedal that the right setting changed.') : null,
    el('p', { class: 'small' }, 'One message to ', state.out.name, ', then the editor reads the value back:'),
    el('code', { class: 'hex' }, ex4.hex(m.msg).toUpperCase()));
  const dlg = $('#confirm'), h = dlg.querySelector('h2'), titel = h.textContent;
  h.textContent = 'Change SYSTEM setting on the pedal?';
  dlg.returnValue = '';
  dlg.showModal();
  dlg.addEventListener('close', async () => {
    h.textContent = titel;
    sysPend = null;
    if (dlg.returnValue !== 'ok') { status(`${f.name}: cancelled. Nothing was sent.`); render(); return; }
    track('system_changed', { field: f.name });
    try {
      state.out.send(m.msg);
      await new Promise((r) => setTimeout(r, 300));
      const len = m.data.length, back = await queue(() => request({ addr: f.addr, len, msg: ex4.buildRQ1(f.addr, len) }));
      back.slice(11, 11 + len).forEach((b, k) => state.sys.set(f.addr + k, b));
      const now = ex4.sysRead(f, sysGet);
      status(now === v ? `${f.name} is now ${fmtValue(f, v)}.` : `${f.name}: the pedal did not take the change (reads ${fmtValue(f, now)}).`, now === v ? 'ok' : 'err');
    } catch (err) { status(`${f.name}: ${err.message}`, 'err'); }
    render();
  }, { once: true });
}

// ---------- memories kopiëren, wisselen, vergelijken ----------
const CMP_ACTIONS = {
  copy: { label: 'Copy to', ok: 'Copy', help: 'Writes this whole memory (name included) over the chosen memory.' },
  swap: { label: 'Swap with', ok: 'Swap', help: 'The two memories trade places.' },
  compare: { label: 'Compare with', ok: 'Compare', help: 'Shows every setting that differs. Nothing changes.' },
};
function openMemTool(n) {
  let action = 'compare';
  const target = el('input', { type: 'number', min: 1, max: 128, value: n === 128 ? 127 : n + 1, class: 'memnum', id: 'memtool-target' });
  const help = el('p', { class: 'small muted' });
  const okBtn = $('#memtool-ok');
  const sync = () => { help.textContent = CMP_ACTIONS[action].help; okBtn.textContent = CMP_ACTIONS[action].ok; };
  fill($('#memtool-body'),
    el('div', { class: 'row left' },
      el('span', {}, el('b', {}, ex4.memLabel(n)), ` („${ex4.getName(state.dump, n).trimEnd()}”)`)),
    el('div', { class: 'row left' }, Object.entries(CMP_ACTIONS).map(([k, a]) => el('label', {},
      el('input', { type: 'radio', name: 'memtool-act', value: k, checked: k === action,
        onchange: () => { action = k; sync(); } }), ' ', a.label))),
    el('div', { class: 'row left' }, el('label', {}, 'U', target)),
    help,
    el('p', { class: 'small' }, 'Copy and swap only change the editor. Then send each changed memory ',
      'yourself with “Send to EX-4”.'),
  );
  sync();
  const dlg = $('#memtool');
  dlg.returnValue = '';
  dlg.showModal();
  dlg.addEventListener('close', async () => {
    if (dlg.returnValue !== 'ok') return;
    const t = +target.value;
    if (!(t >= 1 && t <= 128) || t === n) { status('Pick another memory (U001–U128).', 'err'); return; }
    try {
      await ensureLoaded(n); await ensureLoaded(t); // beide vers van het pedaal
      const d = state.dump;
      if (action === 'compare') track('memories_compared');
      if (action === 'compare') { state.cmp = { a: n, b: t }; state.view = 'compare'; render(); return; }
      if (action === 'copy') {
        if (memChanged(t) && !confirm(`${ex4.memLabel(t)} has unsent changes. Overwrite anyway?`)) return;
        ex4.copyMemory(d, n, t);
        track('memory_copied');
        state.mem = t;
        status(`${ex4.memLabel(n)} copied to ${ex4.memLabel(t)} (not sent yet: click “Send to EX-4”).`, 'ok');
      } else {
        ex4.swapMemories(d, n, t);
        track('memory_swapped');
        status(`${ex4.memLabel(n)} and ${ex4.memLabel(t)} swapped (not sent yet: send both with “Send to EX-4”).`, 'ok');
      }
      render();
    } catch (err) { status(err.message, 'err'); }
  }, { once: true });
}

/** Memory t volledig in de dump. Met een verbinding en zonder niet-verstuurde wijzigingen wordt ze altijd opnieuw
 *  van het pedaal gelezen (alleen leesverzoeken), zodat kopiëren/wisselen nooit met een verouderde inhoud of naam werkt. */
async function ensureLoaded(t) {
  const connected = state.out && state.input;
  if (state.dump.memories().includes(t) && (!connected || memChanged(t))) return;
  if (!state.out || !state.input) throw new Error(`${ex4.memLabel(t)} is not loaded. Connect MIDI or open a .syx with that memory.`);
  await queue(async () => {
    const parts = await readBlocks(ex4.memoryRequests(t, t), (k) => { if (k === 0) status(`Reading ${ex4.memLabel(t)}…`, 'busy'); });
    state.dump.merge(Uint8Array.from(parts.flat()));
  });
}

/** Waarde zoals de editor ze toont. */
function fmtValue(s, raw) {
  if (raw === undefined) return '–';
  const u = s.ui || {};
  if (u.kind === 'bool') return raw ? 'ON' : 'OFF';
  if (u.kind === 'memnum') return raw < 128 ? ex4.memLabel(raw + 1) : `P${String(raw - 127).padStart(3, '0')}`;
  if (u.kind === 'cc') return raw === 0 ? 'OFF' : `CC#${raw}`;
  if (u.kind === 'raw') return String(raw);
  if (u.kind === 'list') return ex4.listChoices(s, state.mapping).find((c) => c.index === raw)?.label ?? `? (${raw})`;
  if (u.kind === 'num') {
    if (u.off !== undefined && raw === u.off) return 'OFF';
    const note = ex4.noteChoices(s, state.mapping).find((c) => c.raw === raw);
    if (note) return `BPM ${note.label}`;
    return `${ex4.rawToDisplay(s, raw)}${u.unit ? ' ' + u.unit : ''}`;
  }
  return String(raw);
}

const CHAIN_NAMES = ['', 'FX1', 'FX2', 'FX3', 'FX4', 'NS1', 'NS2', 'FV', 'S/R', 'DIV', 'DIV', 'MIX'];
/** Verschillen tussen memories a en b: [{group, name, va, vb}] en het aantal bytes dat verschilt. */
function compareRows(d, a, b) {
  const rows = [], m = state.mapping;
  const push = (group, name, va, vb) => { if (va !== vb) rows.push({ group, name, va, vb }); };
  push('', 'Name', ex4.getName(d, a).trimEnd(), ex4.getName(d, b).trimEnd());
  const chain = (n) => { try { return ex4.chainList(d, n).map((x) => CHAIN_NAMES[x] || x).join(' → '); } catch { return '?'; } };
  push('', 'Order (chain)', chain(a), chain(b));
  for (let i = 0; i < 4; i++) {
    const fa = ex4.getFx(d, a, i), fb = ex4.getFx(d, b, i), g = FX_LABEL[i];
    push(g, 'ON/OFF', fa.on ? 'ON' : 'OFF', fb.on ? 'ON' : 'OFF');
    if (fa.type !== fb.type) { push(g, 'type', ex4.typeName(m, fa.type), ex4.typeName(m, fb.type)); continue; }
    const specs = ex4.visibleSpecs(d, a, i, ex4.paramSpecs(m, fa.type)) || [];
    for (const s of specs) push(`${g} ${ex4.typeName(m, fa.type)}`, s.name, fmtValue(s, ex4.readRaw(d, a, i, s)), fmtValue(s, ex4.readRaw(d, b, i, s)));
  }
  for (const grp of memGroups())
    for (const s of grp.specs) push(grp.title, s.name, fmtValue(s, ex4.readField(d, a, s)), fmtValue(s, ex4.readField(d, b, s)));
  return { rows, bytes: ex4.memDiffOffsets(d, a, b).length };
}

function renderCompare(sec) {
  const d = state.dump, { a, b } = state.cmp;
  const back = () => { state.view = 'memory'; render(); };
  let res;
  try { res = compareRows(d, a, b); } catch (err) { fill(sec, el('p', { class: 'err' }, err.message), el('button', { class: 'btn', onclick: back }, 'Back')); return; }
  const name = (n) => `${ex4.memLabel(n)} ${ex4.getName(d, n).trimEnd()}`;
  let last = null;
  fill(sec,
    el('div', { class: 'memhead' },
      el('span', { class: 'num big' }, 'Comparison'),
      el('span', {}, el('b', {}, name(a)), '  ↔  ', el('b', {}, name(b))),
      el('span', { class: 'grow' }),
      el('button', { class: 'btn', onclick: () => { state.cmp = { a: b, b: a }; render(); } }, 'Swap sides'),
      el('button', { class: 'btn', onclick: back }, `Back to ${ex4.memLabel(state.mem)}`)),
    el('p', { class: 'small muted' }, res.rows.length
      ? `${res.rows.length} settings differ (${res.bytes} bytes). When the effect type differs, that effect's parameters are not compared.`
      : res.bytes ? `No visible differences; ${res.bytes} bytes differ in parts the editor does not show (yet).` : 'The memories are identical.'),
    res.rows.length ? el('table', { class: 'cmp' },
      el('thead', {}, el('tr', {}, el('th', {}, ''), el('th', {}, ''), el('th', {}, ex4.memLabel(a)), el('th', {}, ex4.memLabel(b)))),
      el('tbody', {}, res.rows.map((r) => {
        const head = r.group !== last; last = r.group;
        return el('tr', { class: head ? 'first' : '' }, el('td', { class: 'muted' }, head ? r.group : ''), el('td', {}, r.name),
          el('td', {}, r.va), el('td', {}, r.vb));
      }))) : null,
  );
}

// ---------- SEND/RETURN als blok in de effectrij ----------
const srGroup = () => memGroups().find((g) => g.title === 'S/R');
const srSpec = (name) => srGroup()?.specs.find((x) => x.name === name);
const srOn = (d, n) => { const sw = srSpec('SW'); return !!(sw && ex4.readField(d, n, sw)); };

/** FX1-FX4 in volgorde; staat S/R aan, dan zit het S/R-blok ertussen op zijn plaats in de chain. */
// ---------- CHAIN als rij tegels (zoals het CHAIN-scherm van het pedaal) + het gekozen blok groot ----------
const CHAIN_GROUPS = ['NS1', 'NS2', 'FV', 'S/R'];
const TILE_OF = { 5: 'NS1', 6: 'NS2', 7: 'FV', 8: 'S/R' };
const grpOn = (d, n, title) => {
  const sw = memGroups().find((g) => g.title === title)?.specs.find((x) => x.name === 'SW');
  return sw ? !!ex4.readField(d, n, sw) : true;
};
/** Aan/uit-zetter voor een blok in de chain (FX1-4, NS1, NS2, S/R); null als het blok geen schakelaar heeft (FV). */
function blockSetter(d, n, key) {
  const fx = FX_LABEL.indexOf(key);
  if (fx >= 0) return (v) => ex4.setFxOn(d, n, fx, v);
  const sw = memGroups().find((g) => g.title === key)?.specs.find((x) => x.name === 'SW');
  return sw ? (v) => { try { ex4.writeField(d, n, sw, v ? 1 : 0); } catch (err) { status(err.message, 'err'); } } : null;
}
/** Schakelaar AAN/UIT (pil met bolletje); aan licht op in de kleur van het blok. */
function onSwitch(on, set, extra = {}) {
  return el('button', { class: 'toggle', role: 'switch', 'aria-checked': on ? 'true' : 'false', 'aria-pressed': on ? 'true' : 'false',
    onclick: () => set(!on), ...extra }, el('span', { class: 'tlabel' }, on ? 'ON' : 'OFF'));
}
/** Gekozen subtype van een effect (TYPE / WAH TYPE / MODE), bv. DELAY → ANALOG; null als het effect er geen heeft. */
function subtypeOf(d, n, i, m, type) {
  const specs = ex4.paramSpecs(m, type);
  const sp = specs?.find((x) => ['TYPE', 'WAH TYPE', 'MODE'].includes(x.name) && Array.isArray(x.values));
  if (!sp) return null;
  try { return sp.values[ex4.readRaw(d, n, i, sp)] ?? null; } catch { return null; }
}
function chainRow(d, n, m) {
  let ids;
  try { ids = ex4.chainList(d, n).filter((x) => x >= 1 && x <= 8); } catch { ids = [5, 1, 2, 3, 4, 6, 7, 8]; }
  if (structure(d, n) === 0) ids = ids.filter((x) => x !== 6); // NS2 werkt (en staat op het pedaal) alleen buiten SERIAL1
  const sel = state.block ?? 'FX1';
  const tile = (id) => {
    const fx = id <= 4 ? id - 1 : null, key = fx != null ? FX_LABEL[fx] : TILE_OF[id];
    const info = fx != null ? ex4.getFx(d, n, fx) : null;
    const on = info ? info.on : grpOn(d, n, key);
    const rgb = fx != null ? fxRgb(m, info.type) : key === 'S/R' ? 'var(--accent)' : null;
    const setOn = blockSetter(d, n, key);
    const name = info ? ex4.typeName(m, info.type) : { NS1: 'NOISE SUPP.', NS2: 'NOISE SUPP.', FV: 'VOLUME', 'S/R': 'FX LOOP' }[key];
    const sub = info ? subtypeOf(d, n, fx, m, info.type) : null;
    const kind = fx != null ? 'fxp' : key === 'FV' ? 'fv' : 'util';
    const t = el('div', {
      class: `tile ${kind}` + (on ? ' on' : '') + (sel === key ? ' sel' : '') + (rgb ? ' tinted' : ''),
      style: rgb ? `--fxc: ${rgb}` : null, role: 'button', tabindex: 0, 'aria-pressed': sel === key ? 'true' : 'false',
      'data-id': id, 'data-fx': fx ?? undefined, 'data-sr': key === 'S/R' ? '' : undefined, 'data-place': id >= 5 && id <= 7 ? id : undefined,
      title: fx != null ? 'Click to edit, drag to change the order' : 'Click to edit, drag to choose its position in the chain',
      onclick: () => { if (Date.now() - dragEnd < 300) return; state.block = key; render(); },
      onkeydown: (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === t) { e.preventDefault(); state.block = key; render(); } },
      onpointerdown: (e) => { if (e.button === 0 && !e.target.closest('.pedal')) startTileDrag(e, d, n, t, id); },
    },
      // FX = compact pedaaltje (LED, naamplaatje met subtype, voetschakelaar); NS/S/R = klein hulpblokje met ronde schakelaar;
      // FV = volumepedaal (wipplaat, geen aan/uit)
      el('span', { class: 'tiletop' }, el('span', { class: 'grip', 'aria-hidden': 'true' }), el('span', { class: 'slot' }, key),
        kind !== 'fv' ? el('span', { class: 'led', 'aria-hidden': 'true' }) : null),
      kind === 'fxp' ? el('span', { class: 'plate', title: sub ? `${name} · ${sub}` : name },
        el('span', { class: 'tname' }, name), sub ? el('span', { class: 'tsub' }, sub) : null)
        : el('span', { class: 'tname' }, name),
      kind === 'fv' ? el('span', { class: 'treadle', title: 'Foot volume: no on/off, the treadle sets the volume' })
        : setOn ? el('button', { class: 'pedal', role: 'switch', 'aria-checked': on ? 'true' : 'false', 'aria-label': `${key} on/off`,
          title: on ? `Turn ${key} off` : `Turn ${key} on`, onclick: (e) => { e.stopPropagation(); setOn(!on); render(); } }) : null);
    return t;
  };
  const st = ex4.getStructure(d, n);
  let segs = null;
  if (st != null && st !== 0) { try { segs = ex4.chainSegments(d, n); } catch { segs = null; } }
  const vis = (l) => l.filter((x) => x >= 1 && x <= 8);
  const seg = (list, anchor, cls) => el('div', { class: `seg ${cls}`, 'data-anchor': anchor }, list.map(tile));
  let body;
  if (!segs) body = [seg(ids, 'head', 'main')];
  else {
    const shape = ex4.structureShape(st);
    body = [
      seg(vis(segs.pre), 'head', 'pre'),
      el('span', { class: 'node', title: 'Divider: the signal splits into A and B here' }, 'DIV'),
      el('div', { class: 'branches' + (shape.merge ? '' : ' open') },
        el('div', { class: 'brrows' },
          el('div', { class: 'branch' }, levelBlock(d, n, 'A'), seg(vis(segs.A), 9, 'brA')),
          el('div', { class: 'branch' }, levelBlock(d, n, 'B'), seg(vis(segs.B), 10, 'brB'))),
        balanceCol(d, n)),
      el('div', { class: 'node mixnode', title: shape.merge ? 'Mixer: A and B are combined again here' : 'No mixer: A goes to OUTPUT L, B to OUTPUT R' },
        el('span', {}, shape.merge ? 'MIX' : 'A→L · B→R'), spreadCtl(d, n)),
      seg(vis(segs.post), 11, 'post'),
    ];
  }
  return el('div', { class: 'chainwrap' },
    el('button', { class: 'structchip', title: 'Change STRUCTURE (ROUTING)', onclick: () => openPanel('ROUTING') },
      st == null ? 'STRUCTURE ?' : ex4.STRUCTURES[st]),
    el('div', { class: 'chainrow' },
      el('div', { class: 'chainstrip' + (segs ? ' branched' : ''), role: 'group', 'aria-label': 'CHAIN' },
        el('span', { class: 'io' }, 'IN'), body, el('span', { class: 'io' }, 'OUT')),
      masterTile(d, n)));
}
// ---------- MIXER in de chain: niveau per tak, balans A/B, SPREAD ----------
const mixSpec = (name) => memGroups().find((g) => g.title === 'MIXER')?.specs.find((x) => x.name === name);
/** Schuifje dat tijdens het slepen live schrijft en pas bij loslaten opnieuw tekent. */
function mixRange(d, n, spec, cls, label, show, extra = {}, center = null) {
  if (!spec) return null;
  const v = ex4.readField(d, n, spec), out = el('span', { class: 'mixval' }, show(v));
  const put = (x) => { r.value = x; ex4.writeField(d, n, spec, x); out.textContent = show(x); r.setAttribute('aria-valuetext', show(x)); };
  const r = el('input', { type: 'range', class: cls, min: spec.ui.min, max: spec.ui.max, step: 1, value: v, 'aria-label': label,
    'aria-valuetext': show(v), title: spec.status || '', ...extra,
    // middenstand: klikt vast binnen 3 stappen van het midden; dubbelklik zet hem terug in het midden
    oninput: (e) => { let x = +e.target.value; if (center != null && Math.abs(x - center) <= 3) x = center; put(x); },
    ondblclick: center == null ? undefined : () => { put(center); render(); },
    onchange: () => render() });
  if (extra.disabled) out.textContent = show(v);
  return [r, out];
}
/** Blokje A of B vooraan een tak, met het niveau van die tak. */
function levelBlock(d, n, ab) {
  const parts = mixRange(d, n, mixSpec(`${ab} LEVEL`), 'lvl', `${ab} LEVEL`, (v) => String(v));
  return el('div', { class: 'abblk', title: `Level of branch ${ab} (MIXER ${ab} LEVEL)` },
    el('span', { class: 'abtop' }, el('span', { class: 'abname' }, ab), parts?.[1]), el('span', { class: 'abcap' }, 'LEVEL'), parts?.[0]);
}
/** Verticale schuif voor A/B BALANCE: boven = alleen A, onder = alleen B. */
function balanceCol(d, n) {
  const ratio = (v) => `${100 - v}:${v}`;
  const parts = mixRange(d, n, mixSpec('A/B BALANCE'), 'bal', 'A/B BALANCE (top A, bottom B)', ratio, {}, 50);
  if (!parts) return null;
  return el('div', { class: 'balcol', title: 'A/B BALANCE: slide up for more A, down for more B. It snaps to 50:50 near the centre; double-click to reset it to 50:50.' },
    el('span', { class: 'balend' }, 'A'), el('span', { class: 'baltrack' }, parts[0], el('span', { class: 'balmid', 'aria-hidden': 'true' })),
    el('span', { class: 'balend' }, 'B'), el('span', { class: 'balval' }, 'BAL ', parts[1]));
}
/** SPREAD bij de mixer: vertraagt B een klein beetje voor een breder stereobeeld. */
function spreadCtl(d, n) {
  const sp = (v) => (v === 100 ? '0:0' : v < 100 ? `${100 - v}:0` : `0:${v - 100}`);
  const mono = state.srMode === 1; // S/R MODE = SEND/RETURN: OUTPUT R is de send, de uitgang is mono
  if (mono) return null; // in mono heeft SPREAD geen zin: niet tonen
  const parts = mixRange(d, n, mixSpec('SPREAD'), 'spr', 'SPREAD', sp, {}, 100);
  if (!parts) return null;
  return el('span', { class: 'sprctl' + (mono ? ' dim' : ''), title: mono
    ? 'SPREAD makes little sense now: S/R MODE is SEND/RETURN, so OUTPUT R is the send and the output is mono. In mono, SPREAD sounds hollow rather than wide.'
    : 'SPREAD: delays branch B slightly so the sound is wider in stereo. 0:0 = off.' },
    el('span', { class: 'abcap' }, 'SPREAD ', parts[1]), parts[0]);
}

/** Paneel onderaan openen en ernaartoe scrollen. */
function openPanel(key) {
  state.panel = key; render();
  document.querySelector('.settings .panel')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
/** Past de chain niet naast het MASTER-blokje, dan gaat MASTER als kleine knop rechts bovenaan (geen overlap). */
function fitMaster() {
  for (const w of document.querySelectorAll('.chainwrap')) {
    const strip = w.querySelector('.chainstrip'), kids = strip?.children, ms = w.querySelector('.mstile');
    if (!kids?.length || !ms) continue;
    const content = kids[kids.length - 1].getBoundingClientRect().right - kids[0].getBoundingClientRect().left + 8;
    w.classList.toggle('narrow', content + 120 > w.clientWidth);
  }
}
window.addEventListener('resize', fitMaster);
/** Blokje MASTER achter OUT: de belangrijkste waarden; klik opent de MASTER-instellingen. */
function masterTile(d, n) {
  const specs = memGroups().find((g) => g.title === 'MASTER')?.specs ?? [];
  const get = (nm) => { const sp = specs.find((x) => x.name === nm); return sp ? fmtValue(sp, ex4.readField(d, n, sp)) : '–'; };
  return el('button', { class: 'mstile' + (state.panel === 'MASTER' ? ' sel' : ''), title: 'Show MASTER settings (MEM LEVEL, BPM, KEY …)',
    onclick: () => openPanel('MASTER') },
    el('span', { class: 'slot' }, 'MASTER'), el('span', { class: 'msum' }, `LEVEL ${get('MEM LEVEL')}`), el('span', { class: 'msum' }, `BPM ${get('BPM')}`));
}

/** Het gekozen blok uit de chain, groot. */
function blockDetail(d, n, m) {
  const key = state.block ?? 'FX1', fx = FX_LABEL.indexOf(key);
  if (fx >= 0) return fxCard(d, n, fx, m, true);
  if (key === 'S/R') return srCard(d, n);
  const g = memGroups().find((x) => x.title === key);
  if (!g) return null;
  const sw = g.specs.find((x) => x.name === 'SW');
  const on = sw ? !!ex4.readField(d, n, sw) : true;
  return el('div', { class: 'fx big group' + (on ? ' on' : '') },
    el('div', { class: 'fxhead' }, el('span', { class: 'fxlabel' }, key),
      sw ? onSwitch(on, (v) => { ex4.writeField(d, n, sw, v ? 1 : 0); render(); }) : null,
      el('span', { class: 'small muted' }, { NS1: 'noise suppressor 1', NS2: 'noise suppressor 2', FV: 'foot volume' }[key] || '')),
    knobPages(g.specs.filter((x) => x.name !== 'SW').map((x) => fieldKnob(d, n, x, g.specs))));
}

function srCard(d, n) {
  const sw = srSpec('SW'), on = srOn(d, n);
  return el('div', { class: 'fx big sr' + (on ? ' on' : '') },
    el('div', { class: 'fxhead' },
      el('span', { class: 'fxlabel' }, 'S/R'),
      onSwitch(on, (v) => { ex4.writeField(d, n, sw, v ? 1 : 0); render(); }),
      el('span', { class: 'small muted' }, 'effects loop · drag the S/R block in the chain to choose its place')),
    knobPages(srGroup().specs.filter((x) => x.name !== 'SW').map((x) => fieldKnob(d, n, x, srGroup().specs))),
    srModeRow(),
  );
}

const structure = (d, n) => ex4.getStructure(d, n) ?? 1; // onbekende combinatie: niet als SERIAL1 behandelen

/**
 * Een blok in de chainrij verslepen (FX1-4, S/R, NS1, NS2, FV). Na 5 px beweging komt het blok los onder de muis,
 * de andere blokken schuiven opzij en een lege plek toont waar het terechtkomt. Loslaten:
 * FX = plaats tussen de andere effecten, S/R = na zoveel effecten, NS/FV = PLACE na het blok links ervan
 * (vooraan = INPUT, helemaal achteraan = OUTPUT).
 */
let dragEnd = 0;
function startTileDrag(e, d, n, t, id) {
  const strip = t.closest('.chainstrip'), x0 = e.clientX, y0 = e.clientY;
  let gap = null, dx = 0, dy = 0;
  const tiles = () => [...strip.querySelectorAll('.tile')].filter((x) => x !== t);
  const flip = (fn) => {
    const before = new Map(tiles().map((x) => { const r = x.getBoundingClientRect(); return [x, [r.left, r.top]]; }));
    fn();
    for (const [x, [l, tp]] of before) {
      const r = x.getBoundingClientRect(), dl = l - r.left, dt = tp - r.top;
      if (!dl && !dt) continue;
      x.style.transition = 'none'; x.style.transform = `translate(${dl}px, ${dt}px)`;
      requestAnimationFrame(() => { x.style.transition = 'transform .15s ease'; x.style.transform = ''; });
    }
  };
  const begin = () => {
    const r = t.getBoundingClientRect();
    dx = x0 - r.left; dy = y0 - r.top;
    gap = el('div', { class: 'tilegap', style: `width:${r.width}px;height:${r.height}px` });
    t.before(gap);
    Object.assign(t.style, { position: 'fixed', left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, zIndex: 70, pointerEvents: 'none' });
    t.classList.add('lifted');
    document.body.classList.add('dragfx');
  };
  /** Het stuk (vóór, tak A, tak B, na) dat het dichtst bij de muis ligt. */
  const segAt = (x, y) => {
    let best = null, bd = Infinity;
    for (const sg of strip.querySelectorAll('.seg')) {
      const r = sg.getBoundingClientRect();
      const ddx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0, ddy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
      const dist = Math.hypot(ddx, ddy * 2);
      if (dist < bd) { bd = dist; best = sg; }
    }
    return best;
  };
  const onMove = (ev) => {
    if (!gap) { if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return; begin(); }
    t.style.left = `${ev.clientX - dx}px`; t.style.top = `${ev.clientY - dy}px`;
    const sg = segAt(ev.clientX, ev.clientY);
    if (!sg) return;
    // midden van elk blok zoals het zonder de lege plek zou staan (en zonder de lopende schuifanimatie)
    const kids = [...sg.children], gi = kids.indexOf(gap), shift = gi >= 0 ? gap.getBoundingClientRect().width + 8 : 0;
    const next = kids.filter((x) => x !== t && x.classList.contains('tile')).find((x) => {
      const r = x.getBoundingClientRect(), tx = new DOMMatrixReadOnly(getComputedStyle(x).transform).m41;
      const left = r.left - tx - (gi >= 0 && kids.indexOf(x) > gi ? shift : 0);
      return ev.clientX < left + r.width / 2;
    });
    if (next ? gap.nextElementSibling !== next : gap.parentNode !== sg || gap.nextElementSibling) flip(() => (next ? next.before(gap) : sg.append(gap)));
  };
  const onUp = () => {
    document.removeEventListener('pointermove', onMove); document.removeEventListener('pointerup', onUp);
    if (!gap) return; // gewone klik
    dragEnd = Date.now();
    document.body.classList.remove('dragfx');
    const sg = gap.parentNode, segsAll = [...strip.querySelectorAll('.seg')];
    let prev = gap.previousElementSibling;
    while (prev && (prev === t || !prev.classList.contains('tile'))) prev = prev.previousElementSibling;
    const anchor = prev ? +prev.dataset.id : sg.dataset.anchor === 'head' ? null : +sg.dataset.anchor;
    const atEnd = sg === segsAll.at(-1) && ![...sg.children].some((x, k, all) => k > all.indexOf(gap) && x.classList.contains('tile') && x !== t);
    try {
      if (id <= 4 || id === ex4.SR_ID) {
        ex4.moveAfter(d, n, id, anchor);
        if (id <= 4) {
          const newOf = ex4.renumberFx(d, n), si = FX_LABEL.indexOf(state.block ?? 'FX1');
          if (newOf && si >= 0) state.block = FX_LABEL[newOf[si]]; // de selectie gaat mee met het effect
        }
      } else {
        const p = atEnd ? 9 : anchor == null ? 0 : anchor <= 4 ? anchor
          : { 8: 5, 9: 6, 10: 7, 11: 8 }[anchor] ?? ex4.placeOf(d, n, anchor);
        ex4.setPlace(d, n, id, p);
        status(`${TILE_OF[id]}: ${placeLabel(d, n, p)} (not sent yet).`, 'ok');
      }
    } catch (err) { status(err.message, 'err'); }
    render();
  };
  document.addEventListener('pointermove', onMove);
  document.addEventListener('pointerup', onUp);
}

// ---------- S/R MODE op het pedaal (SYSTEM, geldt voor alle memories) ----------
async function readSrMode() {
  if (!state.out || !state.input) return;
  try {
    const m = await queue(() => request(ex4.srModeRequest()));
    state.srMode = m[11];
  } catch (err) { state.srMode = null; status(`Reading S/R MODE: ${err.message}`, 'err'); }
  render();
}

/** Schakelaar STEREO I/O | SEND/RETURN; omzetten vraagt eerst bevestiging. */
function srModeRow() {
  const cur = state.srMode;
  const btn = (v) => el('button', { class: 'btn small' + (cur === v ? ' primary' : ''), 'aria-pressed': cur === v ? 'true' : 'false',
    disabled: !state.out || cur == null || cur === v, onclick: () => confirmSrMode(v) }, ex4.SR_MODES[v]);
  return el('div', { class: 'srmode' },
    el('div', { class: 'small' }, el('b', {}, 'S/R MODE on the pedal'), ' (for all memories)'),
    el('div', { class: 'srbtns' }, btn(0), btn(1)),
    cur == null ? el('p', { class: 'small muted' }, state.out ? 'Not read yet.' : 'Connect MIDI to read the setting.')
      : cur === 0 ? el('p', { class: 'small warntext' }, 'Set to STEREO I/O: the effects loop does nothing now.') : null);
}

function confirmSrMode(v) {
  const msg = ex4.srModeMessage(v);
  fill($('#confirm-body'),
    el('p', {}, 'Set S/R MODE on the pedal to ', el('b', {}, ex4.SR_MODES[v]), ' (MENU → HARDWARE SETTING).'),
    el('p', { class: 'small' }, 'This is a system setting: it applies at once to ', el('b', {}, 'all memories'), '. ',
      v === 1 ? 'INPUT R becomes the return and OUTPUT R the send; there is no stereo then.' : 'INPUT R and OUTPUT R become normal stereo jacks again.'),
    el('p', { class: 'small warntext' }, 'First unplug the cables from INPUT R and OUTPUT R and reconnect them correctly afterwards, or a feedback loop can occur (manual).'),
    el('p', { class: 'small' }, 'One message to ', state.out.name, ', then the editor reads the setting back:'),
    el('code', { class: 'hex' }, ex4.hex(msg).toUpperCase()),
  );
  const dlg = $('#confirm'), h = dlg.querySelector('h2'), titel = h.textContent;
  h.textContent = 'Change S/R MODE on the pedal?';
  dlg.returnValue = '';
  dlg.showModal();
  dlg.addEventListener('close', async () => {
    h.textContent = titel;
    if (dlg.returnValue !== 'ok') { status('S/R MODE: cancelled. Nothing was sent.'); return; }
    track('sr_mode_changed');
    state.out.send(msg);
    await new Promise((r) => setTimeout(r, 400));
    await readSrMode();
    status(state.srMode === v ? `S/R MODE is now ${ex4.SR_MODES[v]}.` : 'S/R MODE: the pedal did not take the change.',
      state.srMode === v ? 'ok' : 'err');
  }, { once: true });
}

/** SEND/RETURN: plaats in de chain (na welk effect) en uitleg. */
const SR_PLACE = { name: 'PLACE', values: ['before FX1', 'after FX1', 'after FX2', 'after FX3', 'after FX4'], ui: { kind: 'list', values: 'self' },
  status: 'confirmed: S/R = block 8 in the CHAIN (2026-12-11)' };
function srExtra(d, n) {
  let place = null;
  try { place = ex4.srPlace(d, n); } catch { /* CHAIN onleesbaar: geen keuze tonen */ }
  return [
    place == null ? null : paramRow(SR_PLACE, place, (v) => { ex4.setSrPlace(d, n, v); render(); }),
    srModeRow(),
  ];
}

let groupsCache = null;
const memGroups = () => (groupsCache ??= ex4.memGroups(state.mapping));

function fieldRow(d, n, s, siblings) {
  if (s.ui.kind === 'readonly') {
    const raw = ex4.readField(d, n, s);
    let text = String(raw);
    const tgt = siblings.find((x) => x.name === 'TARGET');
    const tRaw = tgt ? ex4.readField(d, n, tgt) : null;
    if (s.name === 'TARGET') text = `${ex4.describeTarget(raw)} (${raw})`;
    else if (tgt && /FX TYPE$/.test(ex4.describeTarget(tRaw))) text = `${ex4.typeName(state.mapping, raw)} (${raw})`;
    return el('div', { class: 'param' }, el('label', { title: s.status || '' }, s.name), el('span', { class: 'ro' }, text));
  }
  return paramRow(s, ex4.readField(d, n, s), (v) => ex4.writeField(d, n, s, v));
}

// ---------- volgorde: FX1-FX4 = volgorde in de CHAIN ----------
/** De editor is de baas: FX1-FX4 zoals getoond (= weergave op het pedaal) is ook de klankvolgorde. Wijkt de CHAIN
 *  op het pedaal daarvan af, dan wordt de CHAIN gelijkgezet aan FX1 → FX2 → FX3 → FX4 (de effecten zelf blijven staan). */
function alignChain(d, n) {
  try {
    if (ex4.fxOrder(d, n).some((x, k) => x !== k)) {
      ex4.setFxOrder(d, n, [0, 1, 2, 3]);
      status(`${ex4.memLabel(n)}: signal order (chain) set to FX1 → FX4 as shown below (not sent yet).`, 'ok');
    }
  } catch (err) { status(`Order: ${err.message}`, 'err'); }
}

/** Slepen aan de kop van een effectblok; loslaten boven een ander blok verplaatst het. */
/** Effectblok i naar plaats to (0-3); de andere schuiven op. */
function moveBlock(d, n, from, to) {
  if (from === to) return;
  try {
    alignChain(d, n); ex4.moveFx(d, n, from, to);
    const newOf = ex4.renumberFx(d, n), si = FX_LABEL.indexOf(state.block ?? 'FX1');
    if (newOf && si >= 0) state.block = FX_LABEL[newOf[si]]; // de selectie gaat mee met het effect
  } catch (err) { status(err.message, 'err'); }
  render();
}

// ---------- favorieten: instellingen per effecttype, bewaard in deze browser ----------
const loadFavs = () => { try { return JSON.parse(localStorage.getItem('fxfavs')) || []; } catch { return []; } };
const saveFavs = (f) => localStorage.setItem('fxfavs', JSON.stringify(f));

function favSelect(d, n, i, m) {
  const favs = loadFavs();
  const type = ex4.getFx(d, n, i).type;
  const same = favs.filter((f) => f.type === type), other = favs.filter((f) => f.type !== type);
  const item = (f) => ({ value: favs.indexOf(f), label: f.type === type ? f.name : `${f.name} (${f.typeName})` });
  return dropMenu({ cls: 'favdd', label: '★', title: 'Pick a favorite setting or save the current one', align: 'right',
    items: [
      { value: 'save', label: 'Save as favorite…' },
      ...(same.length ? [{ head: ex4.typeName(m, type) }, ...same.map(item)] : []),
      ...(other.length ? [{ head: 'Other type (type changes too)' }, ...other.map(item)] : []),
      ...(favs.length ? [{ sep: true }, { value: 'manage', label: 'Manage favorites…' }] : []),
    ],
    pick: (v) => {
      if (v === 'save') return saveFav(d, n, i, m);
      if (v === 'manage') { state.panel = 'Favorites'; render(); return; }
      const f = favs[v];
      if (!f) return;
      track('favorite_applied');
      try { ex4.applyFx(d, n, i, f); status(`${FX_LABEL[i]}: favorite “${f.name}” applied (not sent yet).`, 'ok'); }
      catch (err) { status(err.message, 'err'); }
      render();
    } });
}

/** Keuzemenu in de stijl van de editor (i.p.v. de browser-select): knop + lijst met lampjes boven alles.
 *  items: { value, label, active } · { head } (tussenkop) · { sep } (lijn). */
function dropMenu({ label, title, cls = '', items, pick, align = 'left' }) {
  const btn = el('button', { class: 'dd ' + cls, title, 'aria-haspopup': 'listbox', 'aria-expanded': 'false',
    onclick: () => (document.querySelector('body > .ddpop') ? closeDrop() : openDrop()) }, el('span', { class: 'ddl' }, label), el('span', { class: 'ddv' }, '▾'));
  const openDrop = () => {
    closeDrop();
    const pop = el('div', { class: 'ddpop', role: 'listbox' }, items.map((x) => x.sep ? el('div', { class: 'ddsep' })
      : x.head ? el('div', { class: 'ddhead' }, x.head)
      : el('button', { class: 'kopt' + (x.active ? ' aan' : ''), role: 'option', 'aria-selected': x.active ? 'true' : 'false', tabindex: -1,
          onclick: () => { closeDrop(); pick(x.value); } }, el('span', { class: 'klamp' }), x.label)));
    const kc = getComputedStyle(btn).getPropertyValue('--fxc');
    if (kc) pop.style.setProperty('--kc', kc);
    document.body.append(pop);
    const r = btn.getBoundingClientRect(), w = pop.offsetWidth, h = pop.offsetHeight;
    let x = align === 'right' ? r.right - w : r.left, y = r.bottom + 4;
    if (y + h > innerHeight - 6 && r.top - h - 4 > 6) y = r.top - h - 4;
    pop.style.left = `${Math.min(innerWidth - w - 6, Math.max(6, x))}px`; pop.style.top = `${Math.max(6, y)}px`;
    btn.setAttribute('aria-expanded', 'true');
    const buttons = [...pop.querySelectorAll('.kopt')];
    (buttons.find((b) => b.classList.contains('aan')) ?? buttons[0])?.focus();
    pop.addEventListener('keydown', (e) => {
      const k = buttons.indexOf(document.activeElement), dl = { ArrowDown: 1, ArrowUp: -1 }[e.key];
      if (dl) { e.preventDefault(); buttons[Math.min(buttons.length - 1, Math.max(0, k + dl))]?.focus(); }
      if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); closeDrop(); btn.focus(); }
    });
    const off = (e) => { if (!pop.contains(e.target) && !btn.contains(e.target)) closeDrop(); };
    const scr = (e) => { if (!pop.contains(e.target)) closeDrop(); };
    document.addEventListener('pointerdown', off, true); addEventListener('scroll', scr, true);
    pop.cleanup = () => { document.removeEventListener('pointerdown', off, true); removeEventListener('scroll', scr, true); btn.setAttribute('aria-expanded', 'false'); };
  };
  return btn;
}
function closeDrop() { for (const p of document.querySelectorAll('body > .ddpop')) { p.cleanup?.(); p.remove(); } }

function saveFav(d, n, i, m) {
  let fav;
  try { fav = ex4.captureFx(d, n, i, m); } catch (err) { status(err.message, 'err'); return; }
  const name = (prompt(`Name for this ${fav.typeName} setting:`, '') || '').trim();
  if (!name) return;
  const favs = loadFavs();
  const k = favs.findIndex((f) => f.name === name && f.type === fav.type);
  if (k >= 0 && !confirm(`“${name}” already exists for ${fav.typeName}. Overwrite?`)) return;
  const entry = { name, ...fav, saved: new Date().toISOString(), source: `${ex4.memLabel(n)} ${FX_LABEL[i]}` };
  if (k >= 0) favs[k] = entry; else favs.push(entry);
  favs.sort((a, b) => a.typeName.localeCompare(b.typeName) || a.name.localeCompare(b.name));
  saveFavs(favs);
  status(`Favorite “${name}” (${fav.typeName}) saved.`, 'ok');
  render();
}

function favBar() {
  const favs = loadFavs();
  const exp = () => {
    const a = el('a', { href: URL.createObjectURL(new Blob([JSON.stringify(favs, null, 1)], { type: 'application/json' })),
      download: `ex4-favorites-${localStamp()}.json` });
    a.click();
  };
  const imp = async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try {
      const list = JSON.parse(await f.text());
      if (!Array.isArray(list) || list.some((x) => !x.name || !Number.isInteger(x.type) || !Array.isArray(x.bytes))) throw new Error('not a favorites file');
      const cur = loadFavs();
      for (const x of list) { const k = cur.findIndex((c) => c.name === x.name && c.type === x.type); if (k >= 0) cur[k] = x; else cur.push(x); }
      saveFavs(cur);
      status(`${list.length} favorites imported.`, 'ok');
    } catch (err) { status(`Import failed: ${err.message}`, 'err'); }
    render();
  };
  return el('div', { class: 'favs' },
    el('p', { class: 'small muted' }, 'Save and pick them with ★ on each effect. Stored in this browser; export them as a backup.'),
    favs.length ? el('ul', { class: 'small' }, favs.map((f, k) => el('li', {}, el('b', {}, f.name), ` · ${f.typeName}`,
      f.source ? el('span', { class: 'muted' }, ` · from ${f.source}`) : null, ' ',
      el('button', { class: 'btn small', onclick: () => {
        const nm = (prompt('New name:', f.name) || '').trim();
        if (nm) { favs[k].name = nm; saveFavs(favs); render(); }
      } }, 'Rename'),
      el('button', { class: 'btn small', onclick: () => { if (confirm(`Delete “${f.name}”?`)) { favs.splice(k, 1); saveFavs(favs); render(); } } }, 'Delete'))))
      : null,
    el('div', { class: 'row left' },
      el('button', { class: 'btn small', disabled: !favs.length, onclick: exp }, 'Export…'),
      el('label', { class: 'btn small' }, 'Import…', el('input', { type: 'file', accept: '.json', hidden: true, onchange: imp }))));
}

/** Kleur van het effecttype zoals het pedaal ze toont (ex4-kleuren.json, paletwaarden), alleen met „Effectkleuren”. */
/** Kleur per effecttype, zoals op het pedaal. */
const FX_RGB = {"COMPRESSOR":"#0000FF","LIMITER":"#0000FF","SLOW GEAR":"#7B68EE","BASS SLOW GEAR":"#7B68EE","PITCH SHIFT":"#4682B4","HARMONIST":"#4682B4","OCTAVE":"#BDB76B","BASS OCTAVE":"#BDB76B","HEAVY OCT":"#BDB76B","S-BEND":"#7B68EE","PEDAL BEND":"#7B68EE","TUNE DOWN":"#7B68EE","DEFRETTER":"#7B68EE","BASS DEFRETTER":"#7B68EE","AC. GTR SIM":"#BDB76B","AC RESO":"#BDB76B","AC BASS":"#BDB76B","SITAR SIM":"#7B68EE","GUITAR SYNTH":"#7B68EE","BASS SYNTH":"#7B68EE","OD/DS":"#FFFF00","PARA EQ":"#00FF00","GEQ":"#00FF00","ENHANCER":"#0000FF","TOUCH WAH":"#BDB76B","BASS TOUCH WAH":"#BDB76B","AUTO WAH":"#BDB76B","WAH":"#7B68EE","ENV FILTER":"#7B68EE","FEEDBACKER":"#7B68EE","HUMANIZER":"#BDB76B","CHORUS":"#87CEEB","FLANGER":"#8A2BE2","BASS FLANGER":"#8A2BE2","PHASER":"#00FF00","BASS PHASER":"#00FF00","SCRIPT PH":"#00FF00","CLASSIC-VIBE":"#228B22","ROTARY":"#BDB76B","VIBRATO":"#87CEEB","TREMOLO":"#228B22","PAN":"#00FF00","RING MOD":"#228B22","SLICER":"#228B22","DELAY":"#FFFFFF","REVERB":"#FF69B4"};
function fxRgb(m, type) {
  return FX_RGB[ex4.typeName(m, type)] ?? null;
}
function fxCard(d, n, i, m, big = false) {
  const fx = ex4.getFx(d, n, i);
  const types = Object.entries(m.fx_types).filter(([k]) => k.startsWith('0x'))
    .map(([k, v]) => ({ code: parseInt(k, 16), name: v.name }));
  const order = m.fx_type_display_order.names;
  types.sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
  const specs = ex4.visibleSpecs(d, n, i, ex4.paramSpecs(m, fx.type));
  const rgb = fxRgb(m, fx.type);
  const pickKey = `${n}:${i}`, open = state.picker === pickKey;
  const card = el('div', { class: 'fx big' + (fx.on ? ' on' : '') + (rgb ? ' tinted' : ''), style: rgb ? `--fxc: ${rgb}` : null },
    el('div', { class: 'fxhead' },
      el('span', { class: 'fxlabel' }, FX_LABEL[i]),
      onSwitch(fx.on, (v) => { ex4.setFxOn(d, n, i, v); render(); }),
      el('button', { class: 'typebtn', 'aria-expanded': open ? 'true' : 'false', 'aria-label': `Choose ${FX_LABEL[i]} type`,
        onclick: () => { state.picker = open ? null : pickKey; render(); } },
        el('span', { class: 'tlbl' }, 'EFFECT'), types.find((t) => t.code === fx.type)?.name ?? '?', el('span', { class: 'muted' }, ' ▾')),
      el('span', { class: 'grow' }),
      favSelect(d, n, i, m)),
    open ? typePicker(m, types, fx.type, (code) => { ex4.setFxType(d, n, i, code); track('fx_type_changed', { type: ex4.typeName(m, code) }); state.picker = null; render(); }) : null,
    specs
      ? knobPages(specs.map((s) => knobCell(s, ex4.readRaw(d, n, i, s), (v) => ex4.writeRaw(d, n, i, s, v))))
      : el('p', { class: 'small muted' }, 'The parameters of this type have not been mapped yet.'),
  );
  return card;
}

/** Effecttypes per categorie (in de volgorde van het pedaal), elk met een lampje in de kleur van het type. */
const TYPE_CATS = [
  ['DYNAMICS', 'COMPRESSOR'], ['PITCH', 'PITCH SHIFT'], ['SIMULATION / SYNTH', 'DEFRETTER'], ['DRIVE / EQ', 'OD/DS'],
  ['FILTER / WAH', 'TOUCH WAH'], ['MODULATION', 'CHORUS'], ['DELAY / REVERB', 'DELAY'],
];
function typePicker(m, types, cur, pick) {
  const cols = [];
  for (const t of types) {
    const cat = TYPE_CATS.find(([, first]) => first === t.name);
    if (cat || !cols.length) cols.push({ name: cat ? cat[0] : '', types: [] });
    cols.at(-1).types.push(t);
  }
  const close = () => { state.picker = null; render(); };
  const panel = el('div', { class: 'typepick', role: 'listbox', 'aria-label': 'Effect type',
    onkeydown: (e) => {
      if (e.key === 'Escape') return close();
      const all = [...panel.querySelectorAll('.tpick')], k = all.indexOf(document.activeElement);
      const dl = { ArrowDown: 1, ArrowUp: -1 }[e.key];
      if (dl && k >= 0) { e.preventDefault(); all[Math.min(all.length - 1, Math.max(0, k + dl))].focus(); }
    } },
    cols.map((c) => el('div', { class: 'tpcol' }, el('div', { class: 'tpcat' }, c.name),
      c.types.map((t) => {
        const rgb = fxRgb(m, t.code);
        return el('button', { class: 'tpick' + (t.code === cur ? ' aan' : ''), role: 'option', 'aria-selected': t.code === cur ? 'true' : 'false',
          style: rgb ? `--tc: ${rgb}` : null, onclick: () => pick(t.code) }, el('span', { class: 'klamp' }), t.name);
      }))));
  requestAnimationFrame(() => panel.querySelector('.tpick.aan')?.focus());
  return [el('div', { class: 'tpveil', onclick: close }), panel];
}

// ---------- Draaiknoppen (12/12): getallen = knop met boog; keuzes = zelfde knop met een stip per stand ----------
const SVGNS = 'http://www.w3.org/2000/svg';
const sv = (tag, attrs = {}) => { const e = document.createElementNS(SVGNS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
const ARC = 113.1; // 270° van een cirkel met r = 24
const angle = (f) => ((135 + 270 * f) * Math.PI) / 180;
const onCircle = (f, r, c = 32) => [c + r * Math.cos(angle(f)), c + r * Math.sin(angle(f))];
/** De knop zelf (64 px): ring, gekleurde boog tot f (0–1), kap en wijzer; ticks = aantal standen (stippen). */
function knobSvg(f, ticks = 0, active = -1) {
  const svg = sv('svg', { width: 64, height: 64, viewBox: '0 0 64 64', 'aria-hidden': 'true' });
  svg.append(sv('circle', { cx: 32, cy: 32, r: 24, class: 'kring', 'stroke-dasharray': `${ARC} 200`, transform: 'rotate(135 32 32)' }));
  const arc = sv('circle', { cx: 32, cy: 32, r: 24, class: 'kboog', 'stroke-dasharray': `${(f * ARC).toFixed(1)} 200`, transform: 'rotate(135 32 32)' });
  svg.append(arc);
  for (let k = 0; k < ticks; k++) {
    const [x, y] = onCircle(ticks > 1 ? k / (ticks - 1) : 0, 30.5);
    svg.append(sv('circle', { cx: x.toFixed(1), cy: y.toFixed(1), r: 1.6, class: k === active ? 'kstip aan' : 'kstip' }));
  }
  svg.append(sv('circle', { cx: 32, cy: 32, r: 15, class: 'kkap' }));
  const [px, py] = onCircle(f, 13);
  const ptr = sv('line', { x1: 32, y1: 32, x2: px.toFixed(1), y2: py.toFixed(1), class: 'kwijzer' });
  svg.append(ptr);
  svg.set = (g) => { arc.setAttribute('stroke-dasharray', `${(g * ARC).toFixed(1)} 200`); const [qx, qy] = onCircle(g, 13); ptr.setAttribute('x2', qx.toFixed(1)); ptr.setAttribute('y2', qy.toFixed(1)); };
  return svg;
}
const knobId = (s) => `k-${s.key ?? s.name}`;
function refocus(id) { document.querySelector(`[data-knob="${CSS.escape(id)}"]`)?.focus(); }
function knobLabel(s) {
  const confirmed = (s.status || '').startsWith('confirmed');
  return el('div', { class: 'kname', title: s.status || '' }, s.name, confirmed ? null : el('sup', {}, '?'));
}
/** Een parameter als knop. Valt terug op de gewone rij voor alleen-lezen en onbekende waarden. */
function knobCell(s, raw, store) {
  const id = knobId(s);
  const write = (v, focus = true) => {
    try { store(v); } catch (err) { status(err.message, 'err'); }
    render();
    if (focus) refocus(id);
  };
  if (s.ui.kind === 'bool') {
    return el('div', { class: 'knob' },
      onSwitch(!!raw, (v) => write(v ? 1 : 0), { class: 'toggle kswitch', 'data-knob': id }),
      knobLabel(s));
  }
  if (s.ui.kind === 'list' && !s.ui.readonly) {
    const choices = ex4.listChoices(s, state.mapping);
    const idx = choices.findIndex((c) => c.index === raw);
    if (idx < 0 || choices.length < 2) return el('div', { class: 'knob wide' }, paramRow(s, raw, store));
    // frequenties en lange getallenreeksen (zoals S/R ADJUST: OFF, 0-100) als draaiknop; benoemde keuzes (DELAY-types) blijven een lijst
    const share = (re) => choices.filter((c) => re.test(c.label)).length / choices.length;
    if (share(/Hz$/) >= 0.5 || (choices.length > 12 && share(/^(OFF|[-+]?\d+)$/) >= 0.9)) return stepKnob(s, id, choices, idx, write);
    const n = choices.length;
    const step = (dlt) => write(choices[Math.min(n - 1, Math.max(0, idx + dlt))].index);
    const keys = (e) => {
      const dl = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
      if (dl) { e.preventDefault(); step(dl); } else if (e.key === 'Home') { e.preventDefault(); step(-n); } else if (e.key === 'End') { e.preventDefault(); step(n); }
    };
    const list = el('div', { class: 'kkeuzes', role: 'radiogroup', 'aria-label': s.name },
      choices.map((c, k) => el('button', { class: 'kopt' + (k === idx ? ' aan' : ''), role: 'radio', tabindex: k === idx ? 0 : -1,
        'data-knob': k === idx ? id : undefined, 'aria-checked': k === idx ? 'true' : 'false', onkeydown: keys,
        onclick: () => write(c.index) }, el('span', { class: 'klamp' }), c.label)));
    return el('div', { class: 'knob keuze' }, list, knobLabel(s));
  }
  if (s.ui.kind === 'list') return el('div', { class: 'knob wide' }, paramRow(s, raw, store));
  // getal
  const disp = ex4.rawToDisplay(s, raw);
  const notes = ex4.noteChoices(s, state.mapping);
  if (s.ui.off !== undefined) notes.unshift({ raw: s.ui.off, label: 'OFF', plain: true });
  const note = notes.find((c) => c.raw === raw);
  const inRange = disp >= s.ui.min && disp <= s.ui.max;
  if (!note && !inRange) return el('div', { class: 'knob wide' }, paramRow(s, raw, store));
  const lo = s.ui.min, hi = s.ui.max, stp = s.ui.scale || 1;
  const frac = (v) => (hi > lo ? (v - lo) / (hi - lo) : 0);
  const clamp = (v) => Math.min(hi, Math.max(lo, Math.round(v / stp) * stp));
  const fmt = (v) => `${+v.toFixed(3)}${s.ui.unit ? ` ${s.ui.unit}` : ''}`;
  const cur = note ? hi : disp;
  const commit = (v) => write(ex4.displayToRaw(s, clamp(v)));
  const svg = knobSvg(note ? 1 : frac(disp));
  const val = el('button', { class: 'kval', title: 'Click to type a number' }, note ? (note.plain ? note.label : `♩ ${note.label}`) : fmt(disp));
  val.addEventListener('click', () => {
    const inp = el('input', { type: 'number', class: 'kinput', min: lo, max: hi, step: stp, value: note ? '' : disp });
    const done = (ok) => { if (ok && inp.value !== '') commit(+inp.value); else render(); };
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); });
    inp.addEventListener('blur', () => done(true));
    val.replaceWith(inp); inp.focus(); inp.select();
  });
  const dial = el('button', { class: 'kdial', 'data-knob': id, role: 'slider', 'aria-label': s.name,
    'aria-valuemin': lo, 'aria-valuemax': hi, 'aria-valuenow': cur, title: 'Drag up/down (Shift = fine) · scroll · arrow keys',
    onkeydown: (e) => {
      const big = Math.max(stp, (hi - lo) / 10);
      const dl = { ArrowUp: stp, ArrowRight: stp, ArrowDown: -stp, ArrowLeft: -stp, PageUp: big, PageDown: -big }[e.key];
      if (dl) { e.preventDefault(); commit(cur + dl * (e.shiftKey ? 10 : 1)); }
      if (e.key === 'Home') commit(lo); if (e.key === 'End') commit(hi);
    },
    onwheel: (e) => { e.preventDefault(); const k = Math.max(stp, (hi - lo) / 100); commit(cur + (e.deltaY < 0 ? k : -k)); },
    onpointerdown: (e) => {
      if (e.button !== 0) return;
      e.preventDefault(); dial.focus(); dial.setPointerCapture(e.pointerId);
      const y0 = e.clientY; let v = cur, moved = false;
      const mv = (ev) => {
        const range = ev.shiftKey ? 1000 : 200; // pixels voor het hele bereik
        const px = y0 - ev.clientY;
        if (lo < 0 && hi > 0) {
          // middenstand: bij 0 (bv. GAIN ±dB) blijft de knop 10 px staan voor hij verder draait
          const pz = ((0 - cur) / (hi - lo)) * range, D = 10;
          v = Math.abs(px - pz) <= D ? 0 : clamp(cur + ((px - Math.sign(px - pz) * D) / range) * (hi - lo));
        } else v = clamp(cur + (px / range) * (hi - lo));
        moved = true; svg.set(frac(v)); val.textContent = fmt(v);
      };
      const up = () => { dial.removeEventListener('pointermove', mv); dial.removeEventListener('pointerup', up); if (moved && v !== cur) commit(v); };
      dial.addEventListener('pointermove', mv); dial.addEventListener('pointerup', up);
    } }, svg);
  const noteSel = notes.length
    ? dropMenu({ cls: 'knotes', title: 'Number or BPM note', label: note ? (note.plain ? note.label : `BPM ${note.label}`) : 'number',
        items: [{ value: '', label: 'number', active: !note },
          ...notes.map((c) => ({ value: c.raw, label: c.plain ? c.label : `BPM ${c.label}`, active: c.raw === raw }))],
        pick: (v) => write(v === '' ? ex4.displayToRaw(s, s.ui.max) : v) })
    : null;
  return el('div', { class: 'knob' }, dial, val, knobLabel(s), noteSel);
}
/** Draaiknop door de standen van een lijst (frequenties zoals LOW/HIGH CUT): slepen, scroll, pijltjes. */
function stepKnob(s, id, choices, idx, write) {
  const n = choices.length, frac = (k) => k / (n - 1);
  const go = (k) => write(choices[Math.min(n - 1, Math.max(0, k))].index);
  const svg = knobSvg(frac(idx), n <= 16 ? n : 0, idx);
  const val = el('div', { class: 'kval' }, choices[idx].label);
  const dial = el('button', { class: 'kdial', 'data-knob': id, role: 'slider', 'aria-label': s.name, 'aria-valuetext': choices[idx].label,
    'aria-valuemin': 0, 'aria-valuemax': n - 1, 'aria-valuenow': idx, title: 'Drag up/down (Shift = fine) · scroll · arrow keys',
    onkeydown: (e) => {
      const dl = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 5, PageDown: -5 }[e.key];
      if (dl) { e.preventDefault(); go(idx + dl); }
      if (e.key === 'Home') go(0); if (e.key === 'End') go(n - 1);
    },
    onwheel: (e) => { e.preventDefault(); go(idx + (e.deltaY < 0 ? 1 : -1)); },
    onpointerdown: (e) => {
      if (e.button !== 0) return;
      e.preventDefault(); dial.focus(); dial.setPointerCapture(e.pointerId);
      const y0 = e.clientY; let k = idx;
      const mv = (ev) => {
        k = Math.min(n - 1, Math.max(0, Math.round(idx + ((y0 - ev.clientY) / (ev.shiftKey ? 1000 : 200)) * (n - 1))));
        svg.set(frac(k)); val.textContent = choices[k].label;
      };
      const up = () => { dial.removeEventListener('pointermove', mv); dial.removeEventListener('pointerup', up); if (k !== idx) go(k); };
      dial.addEventListener('pointermove', mv); dial.addEventListener('pointerup', up);
    } }, svg);
  return el('div', { class: 'knob' }, dial, val, knobLabel(s));
}
/** Knoppen in groepjes van drie, zoals de [1][2][3]-pagina's van het pedaal. */
function knobPages(cells) {
  const pages = [];
  for (let k = 0; k < cells.length; k += 3) pages.push(cells.slice(k, k + 3));
  return el('div', { class: 'kpages' }, pages.map((p, k) =>
    el('div', { class: 'kpage' }, el('div', { class: 'kpnr' }, `${k + 1}/${pages.length}`), el('div', { class: 'kprow' }, p))));
}
function fieldKnob(d, n, s, siblings) {
  return s.ui.kind === 'readonly' ? el('div', { class: 'knob wide' }, fieldRow(d, n, s, siblings))
    : knobCell(s, ex4.readField(d, n, s), (v) => ex4.writeField(d, n, s, v));
}
function fxParamRow(d, n, i, s) {
  return paramRow(s, ex4.readRaw(d, n, i, s), (v) => ex4.writeRaw(d, n, i, s, v));
}

function paramRow(s, raw, store) {
  const confirmed = (s.status || '').startsWith('confirmed');
  const label = el('label', { title: s.status || '' }, s.name, confirmed ? null : el('sup', {}, '?'));
  let control;
  const write = (v) => {
    try { store(v); } catch (err) { status(err.message, 'err'); }
    render();
  };

  if (s.ui.kind === 'bool') {
    control = onSwitch(!!raw, (v) => write(v ? 1 : 0), { class: 'toggle small' });
  } else if (s.ui.kind === 'list' && s.ui.readonly) {
    const c = ex4.listChoices(s, state.mapping).find((c) => c.index === raw);
    control = el('span', { class: 'ro', title: 'Read-only: change this on the pedal.' }, c ? c.label : `unknown (${raw})`);
  } else if (s.ui.kind === 'list') {
    const choices = ex4.listChoices(s, state.mapping);
    control = dropMenu({ cls: 'wide', label: choices.find((c) => c.index === raw)?.label ?? `unknown (${raw})`,
      title: s.ui.known ? 'Only confirmed values can be selected.' : undefined,
      items: choices.map((c) => ({ value: c.index, label: c.label, active: c.index === raw })), pick: write });
  } else {
    const disp = ex4.rawToDisplay(s, raw);
    const inRange = disp >= s.ui.min && disp <= s.ui.max;
    const step = s.ui.scale || 1;
    const notes = ex4.noteChoices(s, state.mapping);
    if (s.ui.off !== undefined) notes.unshift({ raw: s.ui.off, label: 'OFF', plain: true }); // bv. STEP RATE
    const note = notes.find((c) => c.raw === raw);
    const noteSel = notes.length
      ? dropMenu({ cls: 'notes', title: 'Number or BPM note', label: note ? (note.plain ? note.label : `BPM ${note.label}`) : 'number',
          items: [{ value: '', label: 'number', active: !note },
            ...notes.map((c) => ({ value: c.raw, label: c.plain ? c.label : `BPM ${c.label}`, active: c.raw === raw }))],
          pick: (v) => write(v === '' ? ex4.displayToRaw(s, s.ui.max) : v) })
      : null;
    if (note) {
      control = el('span', { class: 'numctl' }, noteSel);
    } else if (!inRange) {
      control = el('span', { class: 'muted' }, `unknown value (${raw})`);
    } else {
      const num = el('input', { type: 'number', min: s.ui.min, max: s.ui.max, step, value: disp });
      const range = el('input', { type: 'range', min: s.ui.min, max: s.ui.max, step, value: disp });
      const commit = (v) => {
        v = Math.min(s.ui.max, Math.max(s.ui.min, +v));
        write(ex4.displayToRaw(s, v));
      };
      range.addEventListener('input', () => { num.value = range.value; });
      range.addEventListener('change', () => commit(range.value));
      num.addEventListener('change', () => commit(num.value));
      control = el('span', { class: 'numctl' }, range, num, s.ui.unit ? el('span', { class: 'unit' }, s.ui.unit) : null, noteSel);
    }
  }
  return el('div', { class: 'param' }, label, control);
}

// Beschrijving van een adres, voor de lijst met wijzigingen
function describe(addr) {
  const d = state.dump, m = state.mapping;
  const n = Math.floor((addr - ex4.MEM_BASE) / ex4.MEM_SIZE) + 1;
  if (n < 0 || n > 128) return ex4.hex(ex4.i2a(addr));
  const rel = addr - ex4.memBase(n);
  const U = ex4.memLabel(n);
  if (rel < 16) return `${U} name[${rel}]`;
  if (rel >= ex4.CHAIN_OFF && rel < ex4.CHAIN_OFF + 16) return `${U} CHAIN (order) byte ${rel - ex4.CHAIN_OFF}`;
  for (let i = 0; i < 4; i++) {
    if (rel === ex4.FX_HEADER[i]) return `${U} ${FX_LABEL[i]} ON/OFF`;
    if (rel === ex4.FX_HEADER[i] + 1) return `${U} ${FX_LABEL[i]} type`;
    const p = rel - ex4.FX_PARAMS[i];
    if (p >= 0 && p < ex4.PARAM_LEN) {
      const specs = ex4.paramSpecs(m, ex4.getFx(d, n, i).type) || [];
      const s = specs.find((s) => p >= s.offset && p < s.offset + (s.ui?.nibbles || 1));
      return `${U} ${FX_LABEL[i]} ${s ? s.name : `byte ${p}`}`;
    }
  }
  for (const g of memGroups())
    for (const s of g.specs)
      if (rel >= s.rel && rel < s.rel + (s.ui.nibbles || 1)) return `${U} ${g.title} ${s.name}`;
  return `${U} ${ex4.hex(ex4.i2a(rel)).slice(3)}`;
}

function renderChanges() {
  const box = $('#changes');
  if (!state.dump) { box.replaceChildren(); return; }
  const ch = state.dump.changes();
  fill(box,
    el('h3', {}, `Changes (${ch.length})`),
    ch.length
      ? el('ul', {}, ch.map((c) => el('li', {},
          el('span', {}, describe(c.addr)), el('code', {}, `${c.from} → ${c.to}`))))
      : el('p', { class: 'small muted' }, 'Nothing changed yet compared to the pedal (or the loaded file).'),
    ch.length ? el('button', {
      class: 'btn small', onclick: () => {
        if (confirm('Undo all changes?')) { for (const c of state.dump.changes()) state.dump.mem.set(c.addr, c.from); render(); }
      },
    }, 'Undo all') : null,
  );
}

// ---------- bewaren ----------
/** SYSTEM-back-up: 15 leesverzoeken, de antwoorden (DT1) ongewijzigd als .syx bewaren. Schrijft niets naar het pedaal. */
async function saveSystem() {
  try {
    const parts = await queue(() => readBlocks(ex4.systemRequests(), (k, r) => status(`Reading SYSTEM: ${k + 1}/15`, 'busy')));
    const blob = new Blob([Uint8Array.from(parts.flat())], { type: 'application/octet-stream' });
    const a = el('a', { href: URL.createObjectURL(blob), download: `${localStamp()}_system.syx` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    status(`SYSTEM backup saved (${parts.length} blocks).`, 'ok');
    track('system_backup_saved');
  } catch (err) { status(`SYSTEM backup: ${err.message}`, 'err'); }
}

function saveSyx() {
  track('syx_saved');
  const stamp = localStamp();
  const base = state.fileName.replace(/\.syx$/i, '').replace(/^\d{8}-\d{6}_/, '');
  const blob = new Blob([state.dump.toBytes()], { type: 'application/octet-stream' });
  const a = el('a', { href: URL.createObjectURL(blob), download: `${stamp}_${base}${state.dump.changes().length ? '-edited' : ''}.syx` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- MIDI ----------
async function connectMidi() {
  if (!navigator.requestMIDIAccess) { track('midi_unavailable', { reason: 'no_webmidi' }); status('This browser does not support Web MIDI. Use Chrome or Edge.', 'err'); return; }
  try {
    state.midi = await navigator.requestMIDIAccess({ sysex: true });
  } catch (err) { track('midi_unavailable', { reason: 'denied' }); status(`No MIDI access: ${err.message}`, 'err'); return; }
  const find = (map) => [...map.values()].find((p) => /ex-4/i.test(p.name));
  state.out = find(state.midi.outputs) || null;
  state.input = find(state.midi.inputs) || null;
  $('#receive').disabled = !state.input;
  $('#read').disabled = !(state.input && state.out);
  $('#sysbackup').disabled = !(state.input && state.out);
  $('#live').disabled = !(state.input && state.out);
  $('#midi').textContent = state.out ? 'MIDI connected' : 'MIDI: no EX-4';
  track('midi_connected', { ex4_found: !!state.out });
  status(state.out ? `Connected: ${state.input?.name} / ${state.out.name}` : 'No EX-4 port found.', state.out ? 'ok' : 'err');
  render();
  if (state.out && state.input) { await readNames(); await readSrMode(); }
}

// ---------- automatisch lezen (alleen RQ1) ----------
let reading = Promise.resolve();
/** Leesacties na elkaar uitvoeren (één MIDI-luisteraar tegelijk). */
const queue = (fn) => (reading = reading.then(fn, fn));

/** Namen van U001–U128 lezen (128 korte leesverzoeken) en daarna de gekozen memory. */
async function readNames() {
  if (state.dump && state.dump.changes().length &&
      !confirm('The loaded file has changes that were not sent. The editor will now read the pedal and those changes will be lost. Continue?')) return;
  state.dump = new ex4.Dump(new Uint8Array()); state.raw = new Uint8Array(); state.fileName = 'pedal';
  $('#save').disabled = false;
  await queue(async () => {
    try {
      const parts = await readBlocks(ex4.nameRequests(), (k) => { if (k % 16 === 0) status(`Reading names: ${k + 1}/128…`, 'busy'); });
      state.dump.merge(Uint8Array.from(parts.flat()));
      status('Names read. Pick a memory and the editor reads it from the pedal.', 'ok');
    } catch (err) { status(err.message, 'err'); }
  });
  render();
  await selectMemory(state.mem && state.mem !== ex4.TEMP ? state.mem : 1);
}

/** Memory kiezen; met MIDI wordt ze eerst vers van het pedaal gelezen (tenzij er niet-verstuurde wijzigingen zijn). */
async function selectMemory(n) {
  state.mem = n;
  state.view = 'memory';
  const fresh = state.out && state.input && n !== ex4.TEMP && !memChanged(n) && !state.live;
  render();
  if (!fresh) return;
  await queue(async () => {
    try {
      const parts = await readBlocks(ex4.memoryRequests(n, n), (k) => { if (k === 0) status(`Reading ${ex4.memLabel(n)}…`, 'busy'); });
      state.dump.merge(Uint8Array.from(parts.flat()));
      status(`${ex4.memLabel(n)} read from the pedal.`, 'ok');
    } catch (err) { status(err.message, 'err'); }
  });
  if (state.mem === n) render();
}

function receiveDump() {
  const parts = [];
  let timer = null;
  status('Listening… Start MIDI BULK DUMP on the pedal now.', 'busy');
  $('#receive').disabled = true;
  const finish = () => {
    state.input.onmidimessage = null;
    $('#receive').disabled = false;
    const bytes = Uint8Array.from(parts.flat());
    const stamp = localStamp();
    if (bytes.length) {
      state.dump = null;
      loadBytes(bytes, `${stamp}_received.syx`);
    } else status('Nothing received.', 'err');
  };
  const giveUp = setTimeout(() => { if (!parts.length) finish(); }, 300000);
  state.input.onmidimessage = (e) => {
    if (e.data[0] !== 0xf0) return; // alleen SysEx
    parts.push(Array.from(e.data));
    status(`Received: ${parts.length} messages…`, 'busy');
    clearTimeout(timer); clearTimeout(giveUp);
    timer = setTimeout(finish, 3000);
  };
}

// ---------- lezen met RQ1 ----------
const READ_TIMEOUT_MS = 1500;

function readRange() {
  const from = Math.trunc(+$('#read-from').value), to = Math.trunc(+$('#read-to').value);
  return { from, to };
}

function fillReadBody() {
  const { from, to } = readRange();
  let reqs;
  try { reqs = ex4.memoryRequests(from, to); } catch (err) {
    fill($('#read-body'), el('p', { class: 'err' }, err.message));
    $('#readdlg button[value=ok]').disabled = true;
    return null;
  }
  $('#readdlg button[value=ok]').disabled = false;
  const U = ex4.memLabel;
  fill($('#read-body'),
    el('p', {}, el('b', {}, `${reqs.length} read requests (RQ1)`), ` for ${U(from)}–${U(to)}, 30 per memory, `,
      `one at a time: the next one only after the reply (no reply within ${READ_TIMEOUT_MS / 1000} s → stop).`),
    el('p', { class: 'small' }, 'This only reads. Nothing is written to the pedal and no memory changes. ',
      'The result becomes a new dump in the editor; keep it afterwards with “Save as .syx”.'),
    el('p', { class: 'small' }, 'First and last request:'),
    el('code', { class: 'hex' }, ex4.hex(reqs[0].msg).toUpperCase()),
    el('code', { class: 'hex' }, ex4.hex(reqs.at(-1).msg).toUpperCase()),
  );
  return reqs;
}

function confirmRead() {
  if (state.dump && state.dump.changes().length &&
      !confirm('There are unsaved changes. After reading, the new dump replaces them. Continue anyway?')) return;
  fillReadBody();
  const dlg = $('#readdlg');
  dlg.returnValue = '';
  dlg.showModal();
  dlg.addEventListener('close', () => {
    if (dlg.returnValue !== 'ok') { status('Reading cancelled. Nothing was sent.'); return; }
    track('range_read');
    const { from, to } = readRange();
    readMemories(ex4.memoryRequests(from, to), from, to); // exact de lijst uit het venster
  }, { once: true });
}

/** Eén RQ1 sturen en wachten op de DT1 met hetzelfde adres. */
function request(r) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { state.input.onmidimessage = null; reject(new Error('no reply')); }, READ_TIMEOUT_MS);
    state.input.onmidimessage = (e) => {
      const m = e.data;
      if (m[0] !== 0xf0 || m[6] !== ex4.DT1 || ex4.a2i(Array.from(m.subarray(7, 11))) !== r.addr) return;
      clearTimeout(t);
      state.input.onmidimessage = null;
      resolve(Array.from(m));
    };
    state.out.send(r.msg);
  });
}

/** Verzoeken één voor één; gooit bij het eerste uitblijvende antwoord. Geeft de ontvangen DT1-berichten terug. */
async function readBlocks(reqs, progress) {
  const parts = [];
  for (let k = 0; k < reqs.length; k++) {
    progress?.(k, reqs[k]);
    try { parts.push(await request(reqs[k])); } catch (err) {
      throw new Error(`stopped at ${reqs[k].label ?? ex4.memLabel(reqs[k].n)}, address ${ex4.hex(ex4.i2a(reqs[k].addr))}: ${err.message}; ` +
        `${k} of ${reqs.length} requests answered. Nothing was written.`);
    }
  }
  return parts;
}

async function readMemories(reqs, from, to) {
  const U = ex4.memLabel;
  let parts;
  $('#read').disabled = $('#receive').disabled = true;
  try {
    try {
      parts = await readBlocks(reqs, (k, r) => { if (k % 30 === 0) status(`Reading: ${U(r.n)} (${r.n - from + 1}/${to - from + 1})…`, 'busy'); });
    } catch (err) { status(err.message, 'err'); return; }
    const bytes = Uint8Array.from(parts.flat());
    if (state.dump) { state.dump.merge(bytes); status(`${U(from)}–${U(to)} read.`, 'ok'); render(); }
    else loadBytes(bytes, `${localStamp()}_read-${U(from).toLowerCase()}-${U(to).toLowerCase()}.syx`);
  } finally {
    $('#read').disabled = $('#receive').disabled = !(state.input && state.out);
    render();
  }
}

// ---------- live: wijzigingen meteen naar de tijdelijke klank ----------
async function toggleLive() {
  if (state.live) { state.live = false; updateLiveButton(); status(`Live off. ${state.liveCount} messages sent to the temporary sound.`); render(); return; }
  if (state.dump && state.dump.changes().length &&
      !confirm('There are unsaved changes. Live loads the temporary sound and resets the list of changes. Continue anyway?')) return;
  const reqs = ex4.tempRequests();
  fill($('#live-body'),
    el('p', {}, 'First the editor reads the temporary sound (the memory the pedal is playing now) with ',
      el('b', {}, `${reqs.length} read requests`), '. First:'),
    el('code', { class: 'hex' }, ex4.hex(reqs[0].msg).toUpperCase()),
    el('p', {}, 'After that, every change in “TEMP” immediately sends a small DT1 message (max. 16 bytes) to ',
      el('b', {}, 'only 30 00 00 00 … 30 03 7F 7F'), '. For example, a parameter set to 33:'),
    el('code', { class: 'hex' }, ex4.hex(ex4.buildDT1(ex4.memBase(0) + ex4.FX_PARAMS[0] + 1, [33])).toUpperCase()),
    el('p', { class: 'small' }, 'Your stored memories do not change; use WRITE on the pedal for that. ',
      'Every message sent is shown in the status line. Changes to other memories are not sent in live mode. ',
      'The same button turns Live off.'),
    el('p', {}, el('label', {}, 'The pedal is now on memory U',
      el('input', { type: 'number', id: 'live-from', min: 1, max: 128, value: state.liveFrom ?? 1 })),
      el('span', { class: 'small muted' }, ' (default for “Store in memory…”)')));
  const dlg = $('#livedlg');
  dlg.returnValue = '';
  dlg.showModal();
  dlg.addEventListener('close', async () => {
    if (dlg.returnValue !== 'ok') { status('Live cancelled. Nothing was sent.'); return; }
    track('live_started');
    const from = +$('#live-from').value;
    state.liveFrom = from >= 1 && from <= 128 ? from : 1;
    let parts;
    try { parts = await readBlocks(reqs, (k) => status(`Reading the temporary sound: ${k + 1}/${reqs.length}…`, 'busy')); }
    catch (err) { status(err.message, 'err'); return; }
    // bestaande dump (zonder oude TEMP) + verse TEMP
    const keep = state.dump ? state.dump.messages((a) => a >= ex4.memBase(1)).flat() : [];
    const bytes = Uint8Array.from([...parts.flat(), ...keep]);
    state.dump = null;
    loadBytes(bytes, state.fileName ? `${state.fileName} + TEMP` : `${localStamp()}_temp.syx`);
    state.mem = ex4.TEMP;
    state.liveSent = new Map([...state.dump.mem].filter(([a]) => a < ex4.memBase(1)));
    state.live = true; state.liveCount = 0;
    updateLiveButton();
    status('Live on: changes in TEMP go straight to the pedal.', 'ok');
    render();
  }, { once: true });
}

function updateLiveButton() {
  const b = $('#live');
  b.textContent = state.live ? 'Live: ON' : 'Live…';
  b.classList.toggle('liveon', state.live);
  $('#store').hidden = !state.live;
}

// ---------- bewaar tijdelijke klank in een memory ----------
function fillStoreBody() {
  const d = state.dump, n = +$('#store-to').value;
  const ok = Number.isInteger(n) && n >= 1 && n <= 128;
  const dlg = $('#storedlg');
  dlg.querySelector('button[value=ok]').disabled = !ok;
  if (!ok) { fill($('#store-body'), el('p', { class: 'err' }, 'Pick a memory from 1 to 128.')); return; }
  const msgs = ex4.storeMessages(d, n);
  const U = ex4.memLabel(n);
  const old = d.has(ex4.memBase(n)) ? ex4.getName(d, n).trimEnd() : null;
  fill($('#store-body'),
    el('p', {}, el('b', {}, `${msgs.length} DT1 messages`), ' to ', el('b', {}, U), ` via ${state.out.name}, ${SEND_PAUSE_MS} ms pause per message.`),
    el('p', {}, `New content: the temporary sound “${ex4.getName(d, ex4.TEMP).trimEnd()}”.`),
    el('p', { class: n === state.liveFrom ? 'small' : 'err' },
      old != null ? `This overwrites ${U} (“${old}”) immediately.` : `This overwrites ${U} immediately (its content is not loaded in the editor).`,
      n === state.liveFrom ? ' That is the memory the pedal was on.' : ` Note: the pedal was on ${ex4.memLabel(state.liveFrom)}.`),
    el('p', { class: 'small' }, reloadText(n)),
    el('details', {}, el('summary', {}, 'First and last message (hex)'),
      el('code', { class: 'hex' }, ex4.hex(msgs[0].msg).toUpperCase()), el('br'),
      el('code', { class: 'hex' }, ex4.hex(msgs.at(-1).msg).toUpperCase())));
}

function confirmStore() {
  if (!state.live || !state.out) return;
  $('#store-to').value = state.liveFrom ?? 1;
  try { fillStoreBody(); } catch (err) { status(err.message, 'err'); return; }
  const dlg = $('#storedlg');
  dlg.returnValue = '';
  dlg.showModal();
  dlg.addEventListener('close', async () => {
    if (dlg.returnValue !== 'ok') { status('Storing cancelled. Nothing was sent.'); return; }
    track('memory_stored');
    const n = +$('#store-to').value;
    let msgs;
    try { msgs = ex4.storeMessages(state.dump, n); } catch (err) { status(err.message, 'err'); return; }
    await sendMessages(msgs.map((m) => m.msg), ex4.memLabel(n));
    // editor bijwerken: die memory = TEMP, en geldt niet meer als wijziging
    const d = state.dump;
    for (const m of msgs) m.data.forEach((b, k) => {
      if (d.has(m.addr + k)) { d.mem.set(m.addr + k, b); d.orig.set(m.addr + k, b); }
    });
    render();
    await reloadMemory(n);
  }, { once: true });
}

function liveSend() {
  if (!state.out || !state.dump) return;
  let msgs;
  try { msgs = ex4.liveMessages(state.dump, state.liveSent); } catch (err) { status(`Live refused: ${err.message}`, 'err'); return; }
  for (const m of msgs) {
    state.out.send(m.msg);
    m.data.forEach((v, k) => state.liveSent.set(m.addr + k, v));
    state.liveCount++;
  }
  if (msgs.length) status(`Live → ${msgs.map((m) => `${describe(m.addr)} = ${m.data.length > 1 ? m.data.length + ' bytes' : m.data[0]}`).join(', ')}`, 'ok');
}

function confirmSend() {
  const d = state.dump, n = state.mem;
  render();
  const lo = ex4.memBase(n), hi = lo + ex4.MEM_SIZE;
  const inMem = (a, len) => a >= lo && a + len <= hi;
  const msgs = d.messages(inMem);
  const ch = d.changes().filter((c) => c.addr >= lo && c.addr < hi);
  const U = ex4.memLabel(n);
  fill($('#confirm-body'),
    el('p', {}, el('b', {}, `${msgs.length} DT1 messages`), ` to `, el('b', {}, U),
      ` (“${ex4.getName(d, n).trimEnd()}”) via ${state.out.name}, ${SEND_PAUSE_MS} ms pause per message.`),
    el('p', { class: 'small' }, 'This immediately overwrites the stored memory on the pedal (no WRITE needed). Use at your own risk: make a backup first. ',
      'Only addresses inside this memory are sent.'),
    el('p', { class: 'small' }, reloadText(n)),
    el('p', {}, ch.length ? `Changed compared to the pedal (${ch.length}):` : 'No changes: the memory is sent again as it is.'),
    ch.length ? el('ul', { class: 'small' }, ch.map((c) => el('li', {}, `${describe(c.addr)}: ${c.from} → ${c.to}`))) : null,
    el('details', {}, el('summary', {}, 'First message (hex)'), el('code', { class: 'hex' }, ex4.hex(msgs[0]))),
  );
  const dlg = $('#confirm');
  dlg.returnValue = '';
  dlg.showModal();
  dlg.addEventListener('close', async () => {
    if (dlg.returnValue !== 'ok') { status('Sending cancelled. Nothing was sent.'); return; }
    await sendMessages(msgs, U);
    track('memory_sent');
    for (const a of d.mem.keys()) if (a >= lo && a < hi) d.orig.set(a, d.mem.get(a)); // verstuurd = niet meer gewijzigd
    await reloadMemory(n);
    render();
  }, { once: true });
}

/** Memories (U001-U128) met wijzigingen t.o.v. het pedaal, oplopend. */
function changedMems(d) {
  const set = new Set();
  for (const c of d.changes()) {
    const k = Math.floor((c.addr - ex4.MEM_BASE) / ex4.MEM_SIZE) + 1;
    if (k >= 1 && k <= 128 && c.addr >= ex4.memBase(k) && c.addr < ex4.memBase(k) + ex4.MEM_SIZE) set.add(k);
  }
  return [...set].sort((a, b) => a - b);
}
/** Knop „Alle gewijzigde (N) naar EX-4…”: alleen als er meer dan één memory gewijzigd is. */
function sendAllButton(canSend) {
  const list = state.dump ? changedMems(state.dump) : [];
  if (list.length < 2) return null;
  return el('button', { class: 'btn warn small', disabled: !canSend, onclick: confirmSendAll,
    title: canSend ? list.map(ex4.memLabel).join(', ') : 'Connect MIDI first' }, 'All to EX-4…');
}
/** Alle gewijzigde memories in één keer naar het pedaal, na één bevestiging (eigen versie: ook hun banken naar de controller). */
function confirmSendAll() {
  const d = state.dump, list = changedMems(d);
  if (!list.length) return;
  render();
  const plan = list.map((k) => {
    const lo = ex4.memBase(k), hi = lo + ex4.MEM_SIZE;
    return { k, lo, hi, msgs: d.messages((a, len) => a >= lo && a + len <= hi), ch: d.changes().filter((c) => c.addr >= lo && c.addr < hi).length };
  });
  const total = plan.reduce((t, p) => t + p.msgs.length, 0);
  fill($('#confirm-body'),
    el('p', {}, el('b', {}, `${list.length} memories`), `, ${total} DT1 messages in total via ${state.out.name}, ${SEND_PAUSE_MS} ms pause per message:`),
    el('ul', { class: 'small' }, plan.map((p) => el('li', {}, el('b', {}, ex4.memLabel(p.k)), ` “${ex4.getName(d, p.k).trimEnd()}” · ${p.ch} change${p.ch === 1 ? '' : 's'}`))),
    el('p', { class: 'small' }, 'This overwrites those memories on the pedal at once (without WRITE). Only addresses inside these memories are sent.'),
    el('p', { class: 'small' }, `Then the editor reloads ${ex4.memLabel(state.mem)} on the pedal, so it uses the new content right away.`),
    null);
  const dlg = $('#confirm');
  dlg.returnValue = '';
  dlg.showModal();
  dlg.addEventListener('close', async () => {
    if (dlg.returnValue !== 'ok') { status('Sending cancelled. Nothing was sent.'); return; }
    track('memories_sent_all', { count: plan.length });
    for (const [i, p] of plan.entries()) {
      await sendMessages(p.msgs, `${ex4.memLabel(p.k)} (${i + 1}/${plan.length})`);
      for (const a of d.mem.keys()) if (a >= p.lo && a < p.hi) d.orig.set(a, d.mem.get(a)); // verstuurd = niet meer gewijzigd
      render();
    }
    await reloadMemory(state.mem);
    status(`${plan.length} memories sent: ${list.map(ex4.memLabel).join(', ')}.`, 'ok');
    render();
  }, { once: true });
}

/** Na schrijven naar memory n: 1,5 s wachten, even een andere memory kiezen en n opnieuw, zodat de EX-4 de nieuwe inhoud gebruikt. */
const reloadPcs = (n) => { const ch = state.ex4ch - 1; const other = n === 1 ? 2 : n - 1; return [[0xC0 | ch, other - 1], [0xC0 | ch, n - 1]]; };
const reloadText = (n) => `Then the editor selects ${ex4.memLabel(n === 1 ? 2 : n - 1)} and ${ex4.memLabel(n)} again (Program Change on channel ${state.ex4ch}, set under More: ` +
  reloadPcs(n).map((m) => ex4.hex(m).toUpperCase()).join(', ') + '), so the pedal uses the new content right away.';
async function reloadMemory(n) {
  for (const m of reloadPcs(n)) { await new Promise((r) => setTimeout(r, 1500)); state.out.send(m); }
  status(`${ex4.memLabel(n)} sent and reloaded on the pedal.`, 'ok');
}

async function sendMessages(msgs, U) {
  for (let i = 0; i < msgs.length; i++) {
    state.out.send(msgs[i]);
    status(`Sending to ${U}: ${i + 1}/${msgs.length}`, 'busy');
    await new Promise((r) => setTimeout(r, SEND_PAUSE_MS));
  }
  status(`${msgs.length} messages sent to ${U}.`, 'ok');
}

init().catch((err) => status(`Start-up failed: ${err.message}`, 'err'));
