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
