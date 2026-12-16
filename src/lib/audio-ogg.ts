// Voice messages recorded in the CRM, made into what WhatsApp plays as a
// voice message: Ogg/Opus, mono. Browsers record Opus too, but Chrome and
// Edge (and Safari since 18.4) put it in a WebM file, which WhatsApp doesn't
// take. Opus doesn't need re-encoding — the same packets are moved from the
// WebM container into an Ogg one (RFC 7845), here, with no extra library.
// Firefox records Ogg/Opus already; it's only checked.

const OPUS_RATE = 48_000;

export class VoiceFormatError extends Error {}

// ─── WebM (EBML) reading ─────────────────────────────────────────────────────

const ID = {
  ebml: 0x1a45dfa3,
  segment: 0x18538067,
  tracks: 0x1654ae6b,
  trackEntry: 0xae,
  trackNumber: 0xd7,
  codecId: 0x86,
  codecPrivate: 0x63a2,
  codecDelay: 0x56aa,
  audio: 0xe1,
  channels: 0x9f,
  cluster: 0x1f43b675,
  blockGroup: 0xa0,
  block: 0xa1,
  simpleBlock: 0xa3,
} as const;

/** Containers whose children are read in place (their size may be "unknown": a recording streamed as it was made). */
const MASTERS = new Set<number>([ID.segment, ID.tracks, ID.trackEntry, ID.audio, ID.cluster, ID.blockGroup]);

/** An EBML variable-length number at `pos`: its length in bytes and value (without the length marker); null if cut off. `unknown` = all ones (size not written). */
function readVint(buf: Uint8Array, pos: number, keepMarker: boolean): { len: number; value: number; unknown: boolean } | null {
  if (pos >= buf.length) return null;
  const first = buf[pos];
  if (first === 0) return null;
  let len = 1;
  while (len <= 8 && !(first & (0x80 >> (len - 1)))) len++;
  if (len > 8 || pos + len > buf.length) return null;
  let value = keepMarker ? first : first & (0xff >> len);
  let allOnes = (first & (0xff >> len)) === 0xff >> len;
  for (let i = 1; i < len; i++) {
    value = value * 256 + buf[pos + i];
    if (buf[pos + i] !== 0xff) allOnes = false;
  }
  return { len, value, unknown: !keepMarker && allOnes };
}

function readUint(buf: Uint8Array, start: number, size: number): number {
  let v = 0;
  for (let i = 0; i < size; i++) v = v * 256 + buf[start + i];
  return v;
}

type WebmOpus = { head: Uint8Array | null; channels: number | null; codecDelayNs: number | null; packets: Uint8Array[] };

function readWebm(buf: Uint8Array): WebmOpus {
  if (readUint(buf, 0, 4) !== ID.ebml) throw new VoiceFormatError("A gravação não veio no formato esperado (WebM).");
  const out: WebmOpus = { head: null, channels: null, codecDelayNs: null, packets: [] };
  let codec: string | null = null;
  let opusTrack: number | null = null;
  let entryTrack: number | null = null;
  const blocks: { track: number; data: Uint8Array }[] = [];
  let pos = 0;
  while (pos < buf.length) {
    const id = readVint(buf, pos, true);
    if (!id) break;
    const size = readVint(buf, pos + id.len, false);
    if (!size) break;
    const start = pos + id.len + size.len;
    if (MASTERS.has(id.value)) {
      if (id.value === ID.trackEntry) entryTrack = null;
      pos = start; // read its children in place
      continue;
    }
    if (size.unknown) throw new VoiceFormatError("Gravação em um formato que o CRM não reconhece.");
    const end = start + size.value;
    if (end > buf.length) break; // the recording's last piece was cut off: keep what came before it
    switch (id.value) {
      case ID.trackNumber:
        entryTrack = readUint(buf, start, size.value);
        if (codec === "A_OPUS" && opusTrack === null) opusTrack = entryTrack;
        break;
      case ID.codecId:
        codec = Buffer.from(buf.subarray(start, end)).toString("latin1").replace(/\0+$/, "");
        if (codec !== "A_OPUS") throw new VoiceFormatError("A gravação não está em Opus, o formato de voz do WhatsApp.");
        if (entryTrack !== null && opusTrack === null) opusTrack = entryTrack;
        break;
      case ID.codecPrivate:
        out.head = buf.slice(start, end);
        break;
      case ID.codecDelay:
        out.codecDelayNs = readUint(buf, start, size.value);
        break;
      case ID.channels:
        out.channels = readUint(buf, start, size.value);
        break;
      case ID.simpleBlock:
      case ID.block: {
        const track = readVint(buf, start, false);
        if (!track) break;
        const flags = buf[start + track.len + 2];
        if (flags & 0x06) throw new VoiceFormatError("Gravação em um formato que o CRM não reconhece (blocos agrupados).");
        blocks.push({ track: track.value, data: buf.slice(start + track.len + 3, end) });
        break;
      }
    }
    pos = end;
  }
  if (codec !== "A_OPUS") throw new VoiceFormatError("A gravação não está em Opus, o formato de voz do WhatsApp.");
  out.packets = blocks.filter((b) => opusTrack === null || b.track === opusTrack).map((b) => b.data).filter((d) => d.length > 0);
  return out;
}

// ─── Opus ────────────────────────────────────────────────────────────────────

/** How many 48 kHz samples an Opus packet decodes to (RFC 6716, 3.1: the TOC byte). */
export function opusPacketSamples(p: Uint8Array): number {
  if (p.length === 0) return 0;
  const toc = p[0];
  const config = toc >> 3;
  const frame = config < 12 ? [480, 960, 1920, 2880][config & 3] : config < 16 ? [480, 960][config & 1] : [120, 240, 480, 960][config & 3];
  const code = toc & 3;
  const frames = code === 0 ? 1 : code === 3 ? (p.length > 1 ? p[1] & 0x3f : 0) : 2;
  return frame * frames;
}

function opusHead(channels: number, preSkip: number): Uint8Array {
  const h = Buffer.alloc(19);
  h.write("OpusHead", 0, "latin1");
  h[8] = 1; // version
  h[9] = channels;
  h.writeUInt16LE(preSkip, 10);
  h.writeUInt32LE(OPUS_RATE, 12);
  h.writeInt16LE(0, 16); // output gain
  h[18] = 0; // channel mapping family: mono/stereo
  return h;
}

function opusTags(): Uint8Array {
  const vendor = Buffer.from("Legado CRM", "latin1");
  const t = Buffer.alloc(8 + 4 + vendor.length + 4);
  t.write("OpusTags", 0, "latin1");
  t.writeUInt32LE(vendor.length, 8);
  vendor.copy(t, 12);
  t.writeUInt32LE(0, 12 + vendor.length); // no user comments
  return t;
}

// ─── Ogg writing ─────────────────────────────────────────────────────────────

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let r = i << 24;
    for (let j = 0; j < 8; j++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
    table[i] = r >>> 0;
  }
  return table;
})();

/** Ogg's CRC-32 (polynomial 0x04c11db7, not reflected, starting at 0). */
export function oggCrc(bytes: Uint8Array): number {
  let crc = 0;
  for (let i = 0; i < bytes.length; i++) crc = ((crc << 8) ^ CRC_TABLE[((crc >>> 24) & 0xff) ^ bytes[i]]) >>> 0;
  return crc;
}

const FLAG_BOS = 0x02;
const FLAG_EOS = 0x04;

function lacing(length: number): number[] {
  const out: number[] = new Array(Math.floor(length / 255)).fill(255);
  out.push(length % 255);
  return out;
}

function oggPage(packets: Uint8Array[], granule: bigint, serial: number, seq: number, flags: number): Buffer {
  const segments = packets.flatMap((p) => lacing(p.length));
  const dataLength = packets.reduce((n, p) => n + p.length, 0);
  const page = Buffer.alloc(27 + segments.length + dataLength);
  page.write("OggS", 0, "latin1");
  page[4] = 0; // version
  page[5] = flags;
  page.writeBigInt64LE(granule, 6);
  page.writeUInt32LE(serial, 14);
  page.writeUInt32LE(seq, 18);
  page.writeUInt32LE(0, 22); // CRC, filled below
  page[26] = segments.length;
  Buffer.from(segments).copy(page, 27);
  let at = 27 + segments.length;
  for (const p of packets) {
    Buffer.from(p.buffer, p.byteOffset, p.byteLength).copy(page, at);
    at += p.length;
  }
  page.writeUInt32LE(oggCrc(page), 22);
  return page;
}

/** About a second of audio per page, never more than Ogg's 255 segments. */
const SAMPLES_PER_PAGE = OPUS_RATE;

function writeOggOpus(head: Uint8Array, packets: Uint8Array[], serial: number): Buffer {
  const pages: Buffer[] = [oggPage([head], BigInt(0), serial, 0, FLAG_BOS), oggPage([opusTags()], BigInt(0), serial, 1, 0)];
  let seq = 2;
  let granule = 0;
  let current: Uint8Array[] = [];
  let segs = 0;
  let pageSamples = 0;
  const flush = (last: boolean) => {
    pages.push(oggPage(current, BigInt(granule), serial, seq++, last ? FLAG_EOS : 0));
    current = [];
    segs = 0;
    pageSamples = 0;
  };
  packets.forEach((p, i) => {
    const need = Math.floor(p.length / 255) + 1;
    if (current.length > 0 && (segs + need > 255 || pageSamples >= SAMPLES_PER_PAGE)) flush(false);
    current.push(p);
    segs += need;
    const n = opusPacketSamples(p);
    granule += n;
    pageSamples += n;
    if (i === packets.length - 1) flush(true);
  });
  return Buffer.concat(pages);
}

// ─── What the route uses ─────────────────────────────────────────────────────

export type VoiceMessage = { ogg: Buffer; channels: number; durationMs: number };

function headInfo(head: Uint8Array): { channels: number; preSkip: number } {
  return { channels: head[9], preSkip: head[10] | (head[11] << 8) };
}

/** A WebM/Opus recording (Chrome, Edge, Safari 18.4+) as an Ogg/Opus file, the same audio. */
export function webmToOggOpus(webm: Uint8Array, serial = 0x4c454741): VoiceMessage {
  const w = readWebm(webm);
  if (w.packets.length === 0) throw new VoiceFormatError("A gravação está vazia.");
  const validHead = w.head && w.head.length >= 19 && Buffer.from(w.head.subarray(0, 8)).toString("latin1") === "OpusHead";
  const head = validHead
    ? w.head!
    : opusHead(w.channels ?? 1, w.codecDelayNs !== null ? Math.round((w.codecDelayNs * OPUS_RATE) / 1e9) : 312);
  const { channels, preSkip } = headInfo(head);
  const total = w.packets.reduce((n, p) => n + opusPacketSamples(p), 0);
  return { ogg: writeOggOpus(head, w.packets, serial), channels, durationMs: Math.max(0, Math.round(((total - preSkip) / OPUS_RATE) * 1000)) };
}

/** An Ogg/Opus recording (Firefox) as it is, once checked. */
export function checkOggOpus(ogg: Uint8Array): VoiceMessage {
  const b = Buffer.from(ogg.buffer, ogg.byteOffset, ogg.byteLength);
  if (b.subarray(0, 4).toString("latin1") !== "OggS") throw new VoiceFormatError("A gravação não veio no formato esperado (Ogg).");
  const at = b.indexOf("OpusHead", 0, "latin1");
  if (at < 0 || at > 200 || at + 19 > b.length) throw new VoiceFormatError("A gravação não está em Opus, o formato de voz do WhatsApp.");
  const { channels, preSkip } = headInfo(b.subarray(at));
  const last = b.lastIndexOf("OggS", b.length - 1, "latin1");
  const granule = last >= 0 && last + 14 <= b.length ? Number(b.readBigInt64LE(last + 6)) : 0;
  return { ogg: Buffer.from(b), channels, durationMs: Math.max(0, Math.round(((granule - preSkip) / OPUS_RATE) * 1000)) };
}

/** A recording from the browser, by its first bytes: WebM or Ogg, both Opus. Null for anything else. */
export function voiceFromRecording(bytes: Uint8Array): VoiceMessage | null {
  if (bytes.length >= 4 && readUint(bytes, 0, 4) === ID.ebml) return webmToOggOpus(bytes);
  if (bytes.length >= 4 && Buffer.from(bytes.subarray(0, 4)).toString("latin1") === "OggS") return checkOggOpus(bytes);
  return null;
}
