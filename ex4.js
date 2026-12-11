// EX-4 SysEx-logica zonder DOM: bruikbaar in de browser en in Node (tests).
// Bron van de mapping: mapping.json (veld status: bevestigd of vermoed).

export const HEADER = [0xf0, 0x41, 0x10, 0x01, 0x06, 0x14];
export const DT1 = 0x12;
export const MEM_BASE = (0x30 << 21) | (0x04 << 14); // U001
export const MEM_SIZE = 4 << 14;                       // afstand tussen memories
export const PARAM_LEN = 355;
const off3 = (a, b, c) => (a << 14) | (b << 7) | c;
export const FX_HEADER = [off3(0, 0x20, 0), off3(0, 0x40, 0), off3(0, 0x60, 0), off3(1, 0x00, 0)];
export const FX_PARAMS = [off3(0, 0x30, 0), off3(0, 0x50, 0), off3(0, 0x70, 0), off3(1, 0x10, 0)];

export const a2i = (a) => (a[0] << 21) | (a[1] << 14) | (a[2] << 7) | a[3];
export const i2a = (n) => [(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f];
export const hex = (arr) => Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join(' ');
export const checksum = (body) => (128 - (body.reduce((s, b) => s + b, 0) % 128)) % 128;
export const memBase = (n) => MEM_BASE + (n - 1) * MEM_SIZE; // n = 0 → 30 00 00 00 = tijdelijke klank
export const TEMP = 0;
export const memLabel = (n) => (n === TEMP ? 'TEMP' : `U${String(n).padStart(3, '0')}`);

/** Bytes → lijst {addr, len}. Gooit een fout bij een onverwachte kop of checksum. */
export function parseSyx(bytes) {
  const recs = [];
  let i = 0, k = 0;
  while (i < bytes.length) {
    if (bytes[i] !== 0xf0) throw new Error(`expected F0 at offset ${i}`);
    let j = i + 1;
    while (j < bytes.length && bytes[j] !== 0xf7) j++;
    if (j >= bytes.length) throw new Error(`message ${k} without F7`);
    const m = bytes.subarray(i, j + 1);
    for (let h = 0; h < HEADER.length; h++)
      if (m[h] !== HEADER[h]) throw new Error(`message ${k}: unexpected header ${hex(m.subarray(0, 7))}`);
    if (m[6] !== DT1) throw new Error(`message ${k}: not DT1 (${m[6].toString(16)})`);
    const body = Array.from(m.subarray(7, m.length - 2));
    if (checksum(body) !== m[m.length - 2]) throw new Error(`message ${k}: checksum mismatch`);
    recs.push({ addr: a2i(body.slice(0, 4)), data: body.slice(4) });
    i = j + 1; k++;
  }
  return recs;
}

/** De 30 blokken van één memory (offset, aantal bytes), zoals de bulk dump ze indeelt. */
export const MEM_BLOCKS = [
  [off3(0, 0x00, 0), 16], [off3(0, 0x10, 0), 16],
  [off3(0, 0x20, 0), 2], [off3(0, 0x30, 0), 243], [off3(0, 0x31, 0x73), 112],
  [off3(0, 0x40, 0), 2], [off3(0, 0x50, 0), 243], [off3(0, 0x51, 0x73), 112],
  [off3(0, 0x60, 0), 2], [off3(0, 0x70, 0), 243], [off3(0, 0x71, 0x73), 112],
  [off3(1, 0x00, 0), 2], [off3(1, 0x10, 0), 243], [off3(1, 0x11, 0x73), 112],
  [off3(1, 0x20, 0), 4], [off3(1, 0x30, 0), 4], [off3(1, 0x40, 0), 4], [off3(1, 0x50, 0), 4],
  [off3(1, 0x60, 0), 6], [off3(1, 0x70, 0), 8],
  [off3(2, 0x00, 0), 13], [off3(2, 0x10, 0), 52],
  ...[0x20, 0x30, 0x40, 0x50, 0x60, 0x70].map((b) => [off3(2, b, 0), 22]),
  [off3(3, 0x00, 0), 22], [off3(3, 0x10, 0), 22],
];
export const RQ1 = 0x11;
/** Leesverzoek: F0 41 10 01 06 14 11 <adres> <aantal> <cs> F7. */
export function buildRQ1(addr, size) {
  if (size < 1 || size > 512) throw new Error(`invalid size ${size}`);
  const body = [...i2a(addr), ...i2a(size)];
  return [...HEADER, RQ1, ...body, checksum(body), 0xf7];
}
/** Alle leesverzoeken voor memories van..tot (alleen binnen U001-U128). */
export function memoryRequests(from, to) {
  if (!(from >= 1 && to <= 128 && from <= to)) throw new Error(`invalid range U${from}-U${to}`);
  const out = [];
  for (let n = from; n <= to; n++)
    for (const [o, len] of MEM_BLOCKS) out.push({ n, addr: memBase(n) + o, len, msg: buildRQ1(memBase(n) + o, len) });
  return out;
}

/** Eén leesverzoek per memory voor alleen de naam (16 bytes). */
export function nameRequests(from = 1, to = 128) {
  const out = [];
  for (let n = from; n <= to; n++) out.push({ n, addr: memBase(n), len: 16, msg: buildRQ1(memBase(n), 16) });
  return out;
}

/** De 30 leesverzoeken voor de tijdelijke klank (30 00 00 00). */
export function tempRequests() {
  return MEM_BLOCKS.map(([o, len]) => ({ n: TEMP, addr: memBase(TEMP) + o, len, msg: buildRQ1(memBase(TEMP) + o, len) }));
}

/**
 * Live: bytes van de tijdelijke klank die verschillen van wat het pedaal al heeft (sent: adres → byte)
 * → DT1-berichten van max. 16 aaneengesloten bytes. Weigert alles buiten 30 00 00 00 … vóór U001.
 */
export const LIVE_MAX = 16;
export function liveMessages(d, sent) {
  const lo = memBase(TEMP), hi = memBase(1);
  const addrs = [];
  for (const [a, v] of d.mem) if (a >= lo && a < hi && sent.get(a) !== v) addrs.push(a);
  addrs.sort((x, y) => x - y);
  const out = [];
  for (const a of addrs) {
    const last = out.at(-1);
    if (last && a === last.addr + last.data.length && last.data.length < LIVE_MAX) last.data.push(d.get(a));
    else out.push({ addr: a, data: [d.get(a)] });
  }
  return out.map((r) => {
    if (r.addr < lo || r.addr + r.data.length > hi) throw new Error('outside the temporary sound');
    return { ...r, msg: buildDT1(r.addr, r.data) };
  });
}

/**
 * „Bewaar in memory”: de tijdelijke klank als bewaarde memory n (1-128), in dezelfde 30 blokken als een memory-dump.
 * DT1 naar 30 04 … schrijft rechtstreeks in de bewaarde memory, zonder WRITE (bevestigd met BULK LOAD op U001).
 */
export function storeMessages(d, n) {
  if (!Number.isInteger(n) || n < 1 || n > 128) throw new Error(`invalid memory ${n}`);
  const src = memBase(TEMP), dst = memBase(n);
  return MEM_BLOCKS.map(([o, len]) => {
    const data = Array.from({ length: len }, (_, k) => d.get(src + o + k));
    if (data.some((b) => b === undefined)) throw new Error('the temporary sound has not been read completely');
    if (dst + o + len > memBase(n + 1)) throw new Error('outside the memory');
    return { addr: dst + o, data, msg: buildDT1(dst + o, data) };
  });
}

export function buildDT1(addr, data) {
  const body = [...i2a(addr), ...data];
  return [...HEADER, DT1, ...body, checksum(body), 0xf7];
}

/** Een geladen dump: originele berichtindeling + bewerkbaar geheugen (adres → byte). */
export class Dump {
  constructor(bytes) {
    this.records = parseSyx(bytes);
    this.orig = new Map();
    for (const r of this.records) r.data.forEach((b, k) => this.orig.set(r.addr + k, b));
    this.mem = new Map(this.orig);
  }
  get(addr) { return this.mem.get(addr); }
  has(addr) { return this.mem.has(addr); }
  set(addr, v) {
    if (!this.mem.has(addr)) throw new Error(`address ${hex(i2a(addr))} is not in this dump`);
    if (!Number.isInteger(v) || v < 0 || v > 127) throw new Error(`invalid byte value ${v}`);
    this.mem.set(addr, v);
  }
  /** Berichten in dezelfde indeling als het origineel, met huidige data (optioneel gefilterd). */
  messages(filter = () => true) {
    return this.records.filter((r) => filter(r.addr, r.data.length))
      .map((r) => buildDT1(r.addr, r.data.map((_, k) => this.mem.get(r.addr + k))));
  }
  toBytes(filter) { return Uint8Array.from(this.messages(filter).flat()); }
  changes() {
    const out = [];
    for (const [a, v] of this.mem) if (this.orig.get(a) !== v) out.push({ addr: a, from: this.orig.get(a), to: v });
    return out.sort((x, y) => x.addr - y.addr);
  }
  /** Gelezen DT1-berichten invoegen: die adressen gelden daarna als vers (geen wijziging). */
  merge(bytes) {
    const recs = parseSyx(bytes);
    for (const r of recs) {
      this.records = this.records.filter((x) => x.addr !== r.addr);
      this.records.push(r);
      r.data.forEach((b, k) => { this.orig.set(r.addr + k, b); this.mem.set(r.addr + k, b); });
    }
    this.records.sort((a, b) => a.addr - b.addr);
    return recs.length;
  }
  /** Memories waarvan minstens de naam gekend is. */
  named() {
    const out = [];
    for (let n = 1; n <= 128; n++) if (this.mem.has(memBase(n)) && this.mem.has(memBase(n) + 15)) out.push(n);
    return out;
  }
  memories() {
    const out = [];
    // aanwezig = naam én laatste byte van het FX4-parameterblok zitten in de dump
    for (let n = 0; n <= 128; n++) // 0 = tijdelijke klank (alleen na „Live”)
      if (this.mem.has(memBase(n)) && this.mem.has(memBase(n) + FX_PARAMS[3] + PARAM_LEN - 1)) out.push(n);
    return out;
  }
}

// ---------- memory-velden ----------
export function getName(d, n) {
  const b = memBase(n);
  return String.fromCharCode(...Array.from({ length: 16 }, (_, k) => d.get(b + k)));
}
export function setName(d, n, s) {
  const clean = Array.from(s.slice(0, 16)).map((c) => {
    const x = c.charCodeAt(0);
    return x >= 32 && x <= 126 ? x : 0x3f; // '?'
  });
  while (clean.length < 16) clean.push(0x20);
  clean.forEach((x, k) => d.set(memBase(n) + k, x));
}
export function getFx(d, n, i) {
  const h = memBase(n) + FX_HEADER[i];
  return { on: d.get(h) === 1, type: d.get(h + 1) };
}
export function setFxOn(d, n, i, on) { d.set(memBase(n) + FX_HEADER[i], on ? 1 : 0); }
export function setFxType(d, n, i, code) {
  if (code < 0 || code > 0x2d) throw new Error(`type code ${code} out of range`);
  d.set(memBase(n) + FX_HEADER[i] + 1, code);
}

// ---------- parameters volgens mapping.json ----------
function nibbles(spec) { return spec.ui?.nibbles || 0; }

/** "02 00 04" → offset binnen een memory. */
export const parseOff = (str) => { const [a, b, c] = str.split(' ').map((x) => parseInt(x, 16)); return off3(a, b, c); };

/** Ruwe waarde op een absoluut adres (u8 of nibbles volgens spec.ui.nibbles). */
export function readAt(d, a, spec) {
  const nb = nibbles(spec);
  if (!nb) return d.get(a);
  let v = 0;
  for (let k = 0; k < nb; k++) v = (v << 4) | (d.get(a + k) & 0x0f);
  return v;
}
export function writeAt(d, a, spec, v) {
  const nb = nibbles(spec);
  if (!nb) return d.set(a, v);
  if (v < 0 || v >= 1 << (4 * nb)) throw new Error(`value ${v} does not fit in ${nb} nibbles`);
  for (let k = nb - 1; k >= 0; k--) { d.set(a + k, v & 0x0f); v >>= 4; }
}
/** FX-parameter i (0-3) van memory n. */
export const readRaw = (d, n, i, spec) => readAt(d, memBase(n) + FX_PARAMS[i] + spec.offset, spec);
export const writeRaw = (d, n, i, spec, v) => writeAt(d, memBase(n) + FX_PARAMS[i] + spec.offset, spec, v);
/** Memoryveld (spec.rel = offset binnen de memory, uit memGroups). */
export const readField = (d, n, spec) => readAt(d, memBase(n) + spec.rel, spec);
export const writeField = (d, n, spec, v) => {
  if (spec.ui.readonly || spec.ui.kind === 'readonly') throw new Error(`${spec.name} is read-only`);
  writeAt(d, memBase(n) + spec.rel, spec, v);
};

const ASSIGN_BASE = ['02 20 00', '02 30 00', '02 40 00', '02 50 00', '02 60 00', '02 70 00', '03 00 00', '03 10 00'];
const MEMORY_MIDI_BASE = '02 10 00', MEMORY_MIDI_LEN = 13;

/**
 * Memoryvelden met een ui-spec, in groepen: [{title, specs:[{name, rel, ui, status, …}]}].
 * STRUCTURE en de PLACE-velden zijn alleen-lezen: het pedaal herschikt bij een wijziging zelf de CHAIN.
 */
export function memGroups(m) {
  const groups = new Map();
  const add = (g, spec) => { if (!groups.has(g)) groups.set(g, []); groups.get(g).push(spec); };
  for (const [name, f] of Object.entries(m.memory.fields)) {
    if (!f.ui) continue;
    const ro = name === 'STRUCTURE' || name.endsWith(' PLACE');
    const g = ro ? 'ROUTING' : name.split(' ')[0];
    add(g, { ...f, name: ro ? name : name.slice(g.length + 1), rel: parseOff(f.offset),
      ui: ro ? { ...f.ui, readonly: true } : f.ui });
  }
  const order = ['STRUCTURE', 'NS1 PLACE', 'NS2 PLACE', 'FV PLACE'];
  groups.get('ROUTING')?.sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
  for (let k = 0; k < 4; k++)
    for (const [name, f] of Object.entries(m.memory.memory_midi.fields))
      if (f.ui) add(`MEMORY MIDI ${k + 1}`, { ...f, name, rel: parseOff(MEMORY_MIDI_BASE) + k * MEMORY_MIDI_LEN + f.offset,
        status: k ? 'assumed' : f.status });
  ASSIGN_BASE.forEach((b, k) => {
    for (const [name, f] of Object.entries(m.memory.assign.fields))
      if (f.ui) add(`ASSIGN ${k + 1}`, { ...f, name, rel: parseOff(b) + f.offset });
  });
  return [...groups].map(([title, specs]) => ({ title, specs }));
}

/** TARGET-volgnummer (TARGET list van de gids) → leesbare tekst. 337 plaatsen per FX, FX1 begint op 4. */
export function describeTarget(t) {
  if (t < 4) return `FUNCTION ${t}`;
  if (t < 4 + 4 * 337) {
    const fx = Math.floor((t - 4) / 337), k = (t - 4) % 337;
    if (k === 0) return `FX${fx + 1} ON/OFF`;
    if (k === 1) return `FX${fx + 1} FX TYPE`;
    return `FX${fx + 1} parameter ${k - 1}`;
  }
  return `other (${t})`;
}

/** Opgeslagen → weergave (getal) voor kind=num. */
export function rawToDisplay(spec, raw) {
  const u = spec.ui, scale = u.scale || 1;
  return +(((raw - (u.add || 0)) * scale).toFixed(scale < 1 ? 1 : 0));
}
export function displayToRaw(spec, disp) {
  const u = spec.ui, scale = u.scale || 1;
  if (disp < u.min || disp > u.max) throw new Error(`value ${disp} out of range ${u.min}–${u.max}`);
  return Math.round(disp / scale) + (u.add || 0);
}

/** Lijst van keuzes [{index, label, known}] voor kind=list. */
export function listChoices(spec, mapping) {
  const u = spec.ui;
  if (u.known) return Object.entries(u.known).map(([k, v]) => ({ index: +k, label: v }));
  const values = u.values === 'self' ? spec.values : mapping.value_tables[u.table].values;
  return values.map((label, index) => ({ index, label })).filter((c) => c.index >= (u.min_index || 0));
}

/** BPM-noten na het getalbereik (ui.notes = {from, table}): [{raw, label}]. */
export function noteChoices(spec, mapping) {
  const nt = spec.ui && spec.ui.notes;
  if (!nt) return [];
  const vals = mapping.value_tables[nt.table].values;
  const list = nt.reverse ? [...vals].reverse() : vals; // reverse: kort → lang (bv. DELAY TIME)
  return list.map((label, i) => ({ raw: nt.from + i, label }));
}

/** Alleen de parameters die bij het gekozen subtype horen (spec.only_for = lijst van TYPE-labels). */
export function visibleSpecs(dump, n, i, specs) {
  if (!specs) return specs;
  const typeSpec = specs.find((s) => s.name === 'TYPE' && Array.isArray(s.values));
  if (!typeSpec) return specs;
  const sub = typeSpec.values[readRaw(dump, n, i, typeSpec)];
  return specs.filter((s) => !Array.isArray(s.only_for) || s.only_for.includes(sub));
}

export function typeName(mapping, code) {
  const e = mapping.fx_types[`0x${code.toString(16).toUpperCase().padStart(2, '0')}`];
  return e ? e.name : `? (${code})`;
}
export function paramSpecs(mapping, typeCode) {
  const t = mapping.fx_params[typeName(mapping, typeCode)];
  if (!t) return null;
  // Alleen parameters met een ui-spec: onbekende bytes (zonder ui) staan wel in mapping.json, niet in de editor.
  return Object.entries(t)
    .filter(([, spec]) => spec && typeof spec === 'object' && spec.ui)
    .map(([name, spec]) => ({ name, ...spec }));
}

// ---------- CHAIN (volgorde van de blokken) ----------
// 00 10 00, 16 bytes: gelinkte lijst, byte i = ID van het blok na blok i; 0 = begin/einde. Bevestigd (watch 2026-12-07):
// 1-4 = FX1-FX4 (FV PLACE FX3 zette 7 direct na 3), 5 = NS1, 6 = NS2, 7 = FV, 8 = S/R (bevestigd 2026-12-11).
// 9-11 = DIV/MIX (vermoed).
export const CHAIN_OFF = off3(0, 0x10, 0);
export const CHAIN_LEN = 12;
const PLACE_OF = { 5: off3(2, 0, 1), 6: off3(2, 0, 2), 7: off3(2, 0, 3) }; // NS1, NS2, FV → PLACE (1-4 = FX1-FX4)

/** De blokken in volgorde (zonder 0). Gooit een fout als de lijst geen volledige kring over 0-11 is. */
export function chainList(d, n) {
  const b = memBase(n) + CHAIN_OFF;
  const next = Array.from({ length: CHAIN_LEN }, (_, k) => d.get(b + k));
  const out = [];
  for (let x = next[0], g = 0; x !== 0; x = next[x], g++) {
    if (!(x >= 1 && x < CHAIN_LEN) || g >= CHAIN_LEN) throw new Error('CHAIN unreadable');
    out.push(x);
  }
  if (out.length !== CHAIN_LEN - 1 || new Set(out).size !== out.length) throw new Error('CHAIN incomplete');
  return out;
}

/** FX-volgorde zoals het pedaal ze in CHAIN toont: lijst van FX-indexen 0-3. */
export function fxOrder(d, n) {
  return chainList(d, n).filter((x) => x <= 4).map((x) => x - 1);
}

/**
 * Nieuwe FX-volgorde (lijst van FX-indexen 0-3). Een NS1/NS2/FV die vlak na een FX staat en daar volgens zijn PLACE
 * hoort, verhuist mee; al de rest (S/R, DIV, MIX, NS/FV elders) blijft op zijn plaats.
 */
export function setFxOrder(d, n, order) {
  if (order.length !== 4 || [...order].sort().join() !== '0,1,2,3') throw new Error(`invalid order ${order}`);
  const list = chainList(d, n);
  const units = new Map(), slots = [];
  for (let k = 0; k < list.length; k++) {
    const x = list[k];
    if (x > 4) { slots.push(x); continue; }
    const u = [x];
    while (k + 1 < list.length && PLACE_OF[list[k + 1]] !== undefined && d.get(memBase(n) + PLACE_OF[list[k + 1]]) === x)
      u.push(list[++k]);
    units.set(x, u);
    slots.push(null); // hier komt een FX
  }
  const queue = order.map((i) => units.get(i + 1));
  const flat = slots.flatMap((s) => (s === null ? queue.shift() : [s]));
  const seq = [0, ...flat];
  const b = memBase(n) + CHAIN_OFF;
  seq.forEach((x, k) => d.set(b + x, seq[(k + 1) % seq.length]));
}

export const SR_ID = 8;

/** SYSTEM → HARDWARE SETTING → S/R MODE (0 = STEREO I/O, 1 = SEND/RETURN); geldt voor alle memories.
 *  Bevestigd 2026-12-11: lezen met RQ1 en schrijven met één DT1 werken, het pedaal toont de nieuwe stand meteen. */
export const SR_MODE_ADDR = (0x10 << 21) | 5;
export const SR_MODES = ['STEREO I/O', 'SEND/RETURN'];
export const srModeRequest = () => ({ n: null, addr: SR_MODE_ADDR, len: 1, msg: buildRQ1(SR_MODE_ADDR, 1) });
export function srModeMessage(v) {
  if (v !== 0 && v !== 1) throw new Error(`invalid S/R MODE ${v}`);
  return buildDT1(SR_MODE_ADDR, [v]);
}

/** Plaats van SEND/RETURN: aantal effecten (FX1-FX4) vóór het S/R-blok in de CHAIN (0 = vóór FX1, 4 = na FX4). */
export function srPlace(d, n) {
  const list = chainList(d, n);
  return list.slice(0, list.indexOf(SR_ID)).filter((x) => x <= 4).length;
}

/**
 * Zet SEND/RETURN na het k-de effect in de CHAIN (0 = vóór FX1). NS1/NS2/FV die bij dat effect horen (PLACE),
 * blijven er direct achter; S/R komt daarna.
 */
export function setSrPlace(d, n, k) {
  if (!(k >= 0 && k <= 4)) throw new Error(`invalid S/R place ${k}`);
  if (srPlace(d, n) === k) return; // al goed: niets verschuiven (bv. fabrieksplaats tussen DIV en MIX)
  const list = chainList(d, n).filter((x) => x !== SR_ID);
  let at;
  if (k === 0) at = list.findIndex((x) => x <= 4);
  else {
    let seen = 0;
    at = list.findIndex((x) => x <= 4 && ++seen === k) + 1;
    const fx = list[at - 1];
    while (at < list.length && PLACE_OF[list[at]] !== undefined && d.get(memBase(n) + PLACE_OF[list[at]]) === fx) at++;
  }
  list.splice(at, 0, SR_ID);
  const seq = [0, ...list];
  const b = memBase(n) + CHAIN_OFF;
  seq.forEach((x, i) => d.set(b + x, seq[(i + 1) % seq.length]));
}

/** FX op positie from (0-3) naar positie to; de andere schuiven op. */
export function moveFx(d, n, from, to) {
  const o = fxOrder(d, n);
  const [x] = o.splice(from, 1);
  o.splice(to, 0, x);
  setFxOrder(d, n, o);
}

// ---------- favorieten: instellingen van één effecttype ----------
/** Bytebereik [van, tot) van een type in het parameterblok (alle gemapte offsets van dat type). */
export function typeRange(mapping, typeCode) {
  const t = mapping.fx_params[typeName(mapping, typeCode)];
  if (!t) return null;
  let lo = Infinity, hi = -Infinity;
  for (const s of Object.values(t)) {
    if (!s || typeof s !== 'object' || !Number.isInteger(s.offset)) continue;
    lo = Math.min(lo, s.offset);
    hi = Math.max(hi, s.offset + (s.ui?.nibbles || 1));
  }
  return lo < hi ? [lo, hi] : null;
}

/** Favoriet uit FX i van memory n: {type, typeName, bytes} (alleen de bytes van dat type). */
export function captureFx(d, n, i, mapping) {
  const { type } = getFx(d, n, i);
  const r = typeRange(mapping, type);
  if (!r) throw new Error(`${typeName(mapping, type)}: parameters not mapped`);
  const base = memBase(n) + FX_PARAMS[i];
  return { type, typeName: typeName(mapping, type), from: r[0],
    bytes: Array.from({ length: r[1] - r[0] }, (_, k) => d.get(base + r[0] + k)) };
}

/** Favoriet op FX i van memory n zetten: type + die bytes. ON/OFF blijft zoals het was. */
export function applyFx(d, n, i, fav) {
  if (!Array.isArray(fav.bytes) || !Number.isInteger(fav.from) || fav.from < 0 || fav.from + fav.bytes.length > PARAM_LEN)
    throw new Error('invalid favorite');
  setFxType(d, n, i, fav.type);
  const base = memBase(n) + FX_PARAMS[i];
  fav.bytes.forEach((v, k) => d.set(base + fav.from + k, v));
}

// ---------- FX-nummers gelijk aan de CHAIN ----------
const PRESET_FX = [5, 10, 18, 22]; // FX1 OFF/ON, FX1 TRIGGER, FX1 WAH, FX1 PEDALBEND (telkens FX1-FX4 na elkaar)
const nibGet = (d, a, k) => { let v = 0; for (let j = 0; j < k; j++) v = (v << 4) | (d.get(a + j) & 15); return v; };
const nibSet = (d, a, k, v) => { for (let j = k - 1; j >= 0; j--) { d.set(a + j, v & 15); v >>= 4; } };

/**
 * Hernummert FX1-FX4 zodat FX1 het eerste effect in de CHAIN is, FX2 het tweede, …: ON/OFF, type en parameters
 * verhuizen naar het nieuwe slot; CHAIN, NS/FV PLACE en ASSIGN-verwijzingen naar een effect gaan mee.
 * Geeft de oude → nieuwe index terug (of null als er niets te doen was).
 */
export function renumberFx(d, n) {
  const order = fxOrder(d, n); // order[k] = oude index op chainpositie k
  if (order.every((x, k) => x === k)) return null;
  const newOf = []; order.forEach((old, k) => { newOf[old] = k; });
  const base = memBase(n);
  // 1. inhoud van de slots
  const take = (i) => ({ h: [0, 1].map((k) => d.get(base + FX_HEADER[i] + k)),
    p: Array.from({ length: PARAM_LEN }, (_, k) => d.get(base + FX_PARAMS[i] + k)) });
  const slots = [0, 1, 2, 3].map(take);
  slots.forEach((s, old) => {
    const i = newOf[old];
    s.h.forEach((v, k) => d.set(base + FX_HEADER[i] + k, v));
    s.p.forEach((v, k) => d.set(base + FX_PARAMS[i] + k, v));
  });
  // 2. CHAIN: ID's 1-4 hernoemen
  const id = (x) => (x >= 1 && x <= 4 ? newOf[x - 1] + 1 : x);
  const cb = base + CHAIN_OFF;
  const next = Array.from({ length: CHAIN_LEN }, (_, k) => d.get(cb + k));
  next.forEach((nx, a) => d.set(cb + id(a), id(nx)));
  // 3. NS1/NS2/FV PLACE (1-4 = FX1-FX4)
  for (const o of Object.values(PLACE_OF)) { const v = d.get(base + o); if (v >= 1 && v <= 4) d.set(base + o, id(v)); }
  // 4. ASSIGN 1-8: PRESET en TARGET die naar een effect wijzen
  ASSIGN_BASE.forEach((b, k) => {
    const a = base + parseOff(b);
    const preset = d.get(a + 2), target = nibGet(d, a + 6, 3);
    for (const p0 of PRESET_FX) if (preset >= p0 && preset < p0 + 4) d.set(a + 2, p0 + newOf[preset - p0]);
    if (target >= 4 && target < 4 + 4 * 337) {
      const fx = Math.floor((target - 4) / 337);
      nibSet(d, a + 6, 3, target + (newOf[fx] - fx) * 337);
    }
  });
  return newOf;
}
