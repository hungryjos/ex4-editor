// EX-4 editor: UI. Logica zit in ex4.js, de mapping in mapping.json.
import * as ex4 from './ex4.js';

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

const state = { srMode: null, mapping: null, dump: null, raw: null, fileName: '', mem: 1, midi: null, out: null, input: null,
  live: false, liveSent: null, liveCount: 0, view: 'memory',
  ex4ch: +(localStorage.getItem('ex4ch') || 1) };
const SEND_PAUSE_MS = 50;
const VERSIE = '11 Dec 2026'; // zichtbaar in de kop: oude pagina = niet herladen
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
    if (f) loadBytes(new Uint8Array(await f.arrayBuffer()), f.name);
    e.target.value = '';
  });
  $('#midi').addEventListener('click', connectMidi);
  $('#receive').addEventListener('click', receiveDump);
  $('#read').addEventListener('click', confirmRead);
  $('#live').addEventListener('click', toggleLive);
  $('#store').addEventListener('click', confirmStore);
  $('#store-to').addEventListener('input', fillStoreBody);
  $('#ex4ch').value = state.ex4ch;
  $('#ex4ch').addEventListener('change', (e) => { state.ex4ch = Math.min(16, Math.max(1, +e.target.value || 1)); e.target.value = state.ex4ch; localStorage.setItem('ex4ch', state.ex4ch); });
  for (const id of ['#save', '#read', '#receive', '#live']) $(id).addEventListener('click', () => { $('details.meer').open = false; });
  $('#read-from').addEventListener('input', fillReadBody);
  $('#read-to').addEventListener('input', fillReadBody);
  $('#save').addEventListener('click', saveSyx);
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
  renderMemList();
  renderEditor();
  renderChanges();
}

function memChanged(n) {
  if (!state.dump) return false;
  const lo = ex4.memBase(n), hi = lo + ex4.MEM_SIZE;
  return state.dump.changes().some((c) => c.addr >= lo && c.addr < hi);
}

function renderMemList() {
  const nav = $('#memlist');
  nav.replaceChildren();
  if (!state.dump) return;
  const d = state.dump, full = d.memories();
  for (const n of [...new Set([...full, ...d.named()])].sort((a, b) => a - b)) {
    nav.append(el('button', {
      class: 'mem' + (n === state.mem ? ' active' : '') + (memChanged(n) ? ' changed' : '') + (full.includes(n) ? '' : ' notloaded'),
      onclick: () => selectMemory(n),
    }, el('span', { class: 'num' }, ex4.memLabel(n)), ex4.getName(d, n).trimEnd()));
  }
}

function renderEditor() {
  const sec = $('#editor');
  if (!state.dump || state.mem == null) { if (EMPTY_HTML != null) sec.innerHTML = EMPTY_HTML; return; }
  const d = state.dump, n = state.mem, m = state.mapping;
  if (!d.memories().includes(n)) {
    fill(sec, el('div', { class: 'memhead' }, el('span', { class: 'num big' }, ex4.memLabel(n)),
      el('span', { class: 'muted' }, state.out ? 'Reading from the pedal…' : 'Not read yet. Connect MIDI to read this memory.')));
    return;
  }
  alignChain(d, n);
  const canSend = !!state.out && n !== ex4.TEMP;
  fill(sec,
    el('div', { class: 'memhead' },
      el('span', { class: 'num big' }, ex4.memLabel(n)),
      el('input', {
        class: 'name', maxlength: 16, value: ex4.getName(d, n).trimEnd(), spellcheck: 'false',
        'aria-label': 'Memory name',
        onchange: (e) => { ex4.setName(d, n, e.target.value); render(); },
      }),
      el('span', { class: 'grow' }),
      n === ex4.TEMP ? null : el('button', { id: 'send', class: 'btn warn', disabled: !canSend, onclick: confirmSend,
        title: canSend ? '' : 'Connect MIDI first' }, 'Send to EX-4…')),
    chainRow(d, n, m),
    favBar(),
    el('h2', { class: 'section' }, 'Memory settings'),
    el('p', { class: 'small muted' }, 'Change the order of the effects by dragging the blocks above. ',
      'For ASSIGN, PREF lives in the SYSTEM area: if it is set to SYSTEM, the pedal uses the ASSIGN values from SYSTEM, not these.'),
    el('div', { class: 'fxgrid' }, memGroups().filter((g) => !(g.title === 'S/R' && srOn(d, n))).map((g) => el('div', { class: 'fx group' },
      el('div', { class: 'fxhead' }, el('span', { class: 'fxlabel' }, g.title === 'S/R' ? 'SEND/RETURN (effects loop)' : g.title)),
      el('div', { class: 'params' }, g.specs.map((s) => fieldRow(d, n, s, g.specs)), g.title === 'S/R' ? srExtra(d, n) : null)))),
  );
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

// ---------- SEND/RETURN als blok in de effectrij ----------
const srGroup = () => memGroups().find((g) => g.title === 'S/R');
const srSpec = (name) => srGroup()?.specs.find((x) => x.name === name);
const srOn = (d, n) => { const sw = srSpec('SW'); return !!(sw && ex4.readField(d, n, sw)); };

/** FX1-FX4 in volgorde; staat S/R aan, dan zit het S/R-blok ertussen op zijn plaats in de chain. */
function chainRow(d, n, m) {
  const cards = [0, 1, 2, 3].map((i) => fxCard(d, n, i, m));
  let place = null;
  if (srOn(d, n)) { try { place = ex4.srPlace(d, n); } catch { /* CHAIN onleesbaar */ } }
  if (place != null) cards.splice(place, 0, srCard(d, n, place));
  const cols = cards.map((c) => (c.dataset.sr != null ? 'minmax(0, .85fr)' : 'minmax(0, 1fr)')).join(' ');
  return el('div', { class: 'fxgrid chain' + (place != null ? ' withsr' : ''), style: place != null ? `--cols: ${cols}` : '' }, cards);
}

function srCard(d, n, place) {
  const sw = srSpec('SW');
  const card = el('div', { class: 'fx on sr', 'data-sr': place },
    el('div', { class: 'fxhead', title: 'Drag the block (by its header) to another place between the effects',
      onpointerdown: (e) => { if (e.button === 0 && !e.target.closest('button, select, input')) startDragSr(e, d, n, card); } },
      el('span', { class: 'fxlabel' }, 'S/R'),
      el('button', { class: 'toggle', 'aria-pressed': 'true', title: 'Turn the effects loop off',
        onclick: () => { ex4.writeField(d, n, sw, 0); render(); } }, 'ON'),
      el('span', { class: 'small muted' }, 'effects loop'), moveHandle()),
    el('div', { class: 'params' }, srGroup().specs.filter((x) => x.name !== 'SW').map((x) => fieldRow(d, n, x, srGroup().specs))),
    srModeRow(),
  );
  return card;
}

/** S/R-blok slepen: loslaten op de linkerhelft van een effect = ervoor, rechterhelft = erna. */
function startDragSr(e, d, n, card) {
  e.preventDefault();
  card.classList.add('dragging');
  document.body.classList.add('dragfx');
  let over = null;
  const target = (ev) => document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.fxgrid.chain .fx[data-fx]');
  const side = (t, ev) => { const r = t.getBoundingClientRect(); return ev.clientX < r.left + r.width / 2 ? 'before' : 'after'; };
  const mark = (t, ev) => {
    over?.classList.remove('over', 'before', 'after');
    over = t || null;
    over?.classList.add('over', side(over, ev));
  };
  const onMove = (ev) => mark(target(ev), ev);
  const onUp = (ev) => {
    document.removeEventListener('pointermove', onMove); document.removeEventListener('pointerup', onUp);
    document.body.classList.remove('dragfx'); card.classList.remove('dragging');
    const t = target(ev);
    over?.classList.remove('over', 'before', 'after');
    if (!t) return;
    const pos = [...t.parentNode.querySelectorAll('.fx[data-fx]')].indexOf(t); // plaats van dat effect in de rij (0-3)
    try { ex4.setSrPlace(d, n, side(t, ev) === 'before' ? pos : pos + 1); } catch (err) { status(err.message, 'err'); }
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
function startDrag(e, d, n, i, card) {
  e.preventDefault();
  card.classList.add('dragging');
  document.body.classList.add('dragfx');
  let over = null;
  const target = (ev) => document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.fxgrid.chain .fx[data-fx]');
  const onMove = (ev) => { const t = target(ev); if (over && over !== t) over.classList.remove('over'); over = t && t !== card ? t : null; over?.classList.add('over'); };
  const onUp = (ev) => {
    document.removeEventListener('pointermove', onMove); document.removeEventListener('pointerup', onUp);
    document.body.classList.remove('dragfx'); card.classList.remove('dragging'); over?.classList.remove('over');
    const t = target(ev);
    if (t && t !== card) moveBlock(d, n, i, +t.dataset.fx);
  };
  document.addEventListener('pointermove', onMove);
  document.addEventListener('pointerup', onUp);
}

/** Effectblok i naar plaats to (0-3); de andere schuiven op. */
function moveBlock(d, n, from, to) {
  if (from === to) return;
  try { alignChain(d, n); ex4.moveFx(d, n, from, to); ex4.renumberFx(d, n); } catch (err) { status(err.message, 'err'); }
  render();
}

// ---------- favorieten: instellingen per effecttype, bewaard in deze browser ----------
const loadFavs = () => { try { return JSON.parse(localStorage.getItem('fxfavs')) || []; } catch { return []; } };
const saveFavs = (f) => localStorage.setItem('fxfavs', JSON.stringify(f));

function favSelect(d, n, i, m) {
  const favs = loadFavs();
  const type = ex4.getFx(d, n, i).type;
  const same = favs.filter((f) => f.type === type), other = favs.filter((f) => f.type !== type);
  const opt = (f) => el('option', { value: favs.indexOf(f) }, f.type === type ? f.name : `${f.name} (${f.typeName})`);
  return el('select', { class: 'fav', title: 'Pick a favorite setting or save the current one',
    onchange: (e) => {
      const v = e.target.value;
      e.target.value = '';
      if (v === 'save') return saveFav(d, n, i, m);
      if (v === 'manage') { state.favOpen = true; render(); return; }
      const f = favs[+v];
      if (!f) return;
      try { ex4.applyFx(d, n, i, f); status(`${FX_LABEL[i]}: favorite “${f.name}” applied (not sent yet).`, 'ok'); }
      catch (err) { status(err.message, 'err'); }
      render();
    } },
    el('option', { value: '' }, '★'),
    el('option', { value: 'save' }, 'Save as favorite…'),
    same.length ? el('optgroup', { label: ex4.typeName(m, type) }, same.map(opt)) : null,
    other.length ? el('optgroup', { label: 'Other type (type changes too)' }, other.map(opt)) : null,
    favs.length ? el('option', { value: 'manage' }, 'Manage favorites…') : null);
}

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
  return el('details', { class: 'favs', open: !!state.favOpen, ontoggle: (e) => { state.favOpen = e.target.open; } },
    el('summary', { class: 'small' }, `Favorite effect settings (${favs.length})`),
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

function fxCard(d, n, i, m) {
  const fx = ex4.getFx(d, n, i);
  const types = Object.entries(m.fx_types).filter(([k]) => k.startsWith('0x'))
    .map(([k, v]) => ({ code: parseInt(k, 16), name: v.name }));
  const order = m.fx_type_display_order.names;
  types.sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
  const specs = ex4.visibleSpecs(d, n, i, ex4.paramSpecs(m, fx.type));
  const card = el('div', { class: 'fx' + (fx.on ? ' on' : ''), 'data-fx': i },
    el('div', { class: 'fxhead', title: 'Drag the block (by its header) to another place',
      onpointerdown: (e) => { if (e.button === 0 && !e.target.closest('button, select, input')) startDrag(e, d, n, i, card); } },
      el('span', { class: 'fxlabel' }, FX_LABEL[i]),
      el('button', {
        class: 'toggle', 'aria-pressed': fx.on ? 'true' : 'false',
        onclick: () => { ex4.setFxOn(d, n, i, !fx.on); render(); },
      }, fx.on ? 'ON' : 'OFF'),
      el('select', {
        class: 'type', 'aria-label': `${FX_LABEL[i]} type`, title: types.find((t) => t.code === fx.type)?.name ?? '',
        onchange: (e) => { ex4.setFxType(d, n, i, +e.target.value); render(); },
      }, types.map((t) => el('option', { value: t.code, selected: t.code === fx.type }, t.name))),
      favSelect(d, n, i, m), moveHandle()),
    specs
      ? el('div', { class: 'params' }, specs.map((s) => fxParamRow(d, n, i, s)))
      : el('p', { class: 'small muted' }, 'The parameters of this type have not been mapped yet.'),
  );
  return card;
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
    control = el('button', { class: 'toggle small', 'aria-pressed': raw ? 'true' : 'false', onclick: () => write(raw ? 0 : 1) },
      raw ? 'ON' : 'OFF');
  } else if (s.ui.kind === 'list' && s.ui.readonly) {
    const c = ex4.listChoices(s, state.mapping).find((c) => c.index === raw);
    control = el('span', { class: 'ro', title: 'Read-only: change this on the pedal.' }, c ? c.label : `unknown (${raw})`);
  } else if (s.ui.kind === 'list') {
    const choices = ex4.listChoices(s, state.mapping);
    const known = choices.some((c) => c.index === raw);
    control = el('select', { onchange: (e) => write(+e.target.value) },
      known ? null : el('option', { value: raw, selected: true, disabled: true }, `unknown (${raw})`),
      choices.map((c) => el('option', { value: c.index, selected: c.index === raw }, c.label)));
    if (s.ui.known) control.title = 'Only confirmed values can be selected.';
  } else {
    const disp = ex4.rawToDisplay(s, raw);
    const inRange = disp >= s.ui.min && disp <= s.ui.max;
    const step = s.ui.scale || 1;
    const notes = ex4.noteChoices(s, state.mapping);
    if (s.ui.off !== undefined) notes.unshift({ raw: s.ui.off, label: 'OFF', plain: true }); // bv. STEP RATE
    const note = notes.find((c) => c.raw === raw);
    const noteSel = notes.length
      ? el('select', { class: 'notes', title: 'Number or BPM note',
          onchange: (e) => write(e.target.value === '' ? ex4.displayToRaw(s, s.ui.max) : +e.target.value) },
          el('option', { value: '', selected: !note }, 'number'),
          notes.map((c) => el('option', { value: c.raw, selected: c.raw === raw }, c.plain ? c.label : `BPM ${c.label}`)))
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
function saveSyx() {
  const stamp = localStamp();
  const base = state.fileName.replace(/\.syx$/i, '').replace(/^\d{8}-\d{6}_/, '');
  const blob = new Blob([state.dump.toBytes()], { type: 'application/octet-stream' });
  const a = el('a', { href: URL.createObjectURL(blob), download: `${stamp}_${base}${state.dump.changes().length ? '-edited' : ''}.syx` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- MIDI ----------
async function connectMidi() {
  if (!navigator.requestMIDIAccess) { status('This browser does not support Web MIDI. Use Chrome or Edge.', 'err'); return; }
  try {
    state.midi = await navigator.requestMIDIAccess({ sysex: true });
  } catch (err) { status(`No MIDI access: ${err.message}`, 'err'); return; }
  const find = (map) => [...map.values()].find((p) => /ex-4/i.test(p.name));
  state.out = find(state.midi.outputs) || null;
  state.input = find(state.midi.inputs) || null;
  $('#receive').disabled = !state.input;
  $('#read').disabled = !(state.input && state.out);
  $('#live').disabled = !(state.input && state.out);
  $('#midi').textContent = state.out ? 'MIDI connected' : 'MIDI: no EX-4';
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
      throw new Error(`stopped at ${ex4.memLabel(reqs[k].n)}, address ${ex4.hex(ex4.i2a(reqs[k].addr))}: ${err.message}; ` +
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
    for (const a of d.mem.keys()) if (a >= lo && a < hi) d.orig.set(a, d.mem.get(a)); // verstuurd = niet meer gewijzigd
    await reloadMemory(n);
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
