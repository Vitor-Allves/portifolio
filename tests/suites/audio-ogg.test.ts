// Voice messages recorded in the CRM (asked by Vitor, dez/2026): Chrome
// records Opus in WebM; WhatsApp plays a voice message only as Ogg/Opus. The
// same Opus packets are moved into an Ogg file — checked here against a real
// Chrome recording (tests/fixtures/voice-chrome.webm, 3 s, mono): valid Ogg
// pages (CRC, sequence, granule positions), the Opus header and every packet
// kept byte for byte. Pure: no database, no server.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { checkOggOpus, oggCrc, opusPacketSamples, voiceFromRecording, webmToOggOpus } from "../../src/lib/audio-ogg";

const webm = fs.readFileSync(path.join(import.meta.dirname, "../fixtures/voice-chrome.webm"));

type Page = { flags: number; granule: bigint; serial: number; seq: number; packets: Buffer[] };

/** Reads an Ogg file back, checking every page's CRC. */
function readOgg(buf: Buffer): Page[] {
  const pages: Page[] = [];
  let at = 0;
  let partial: Buffer[] = [];
  while (at < buf.length) {
    assert.equal(buf.subarray(at, at + 4).toString("latin1"), "OggS", `page at ${at}`);
    const nseg = buf[at + 26];
    const table = [...buf.subarray(at + 27, at + 27 + nseg)];
    const size = 27 + nseg + table.reduce((a, b) => a + b, 0);
    const page = Buffer.from(buf.subarray(at, at + size));
    const crc = page.readUInt32LE(22);
    page.writeUInt32LE(0, 22);
    assert.equal(oggCrc(page), crc, `CRC of page ${pages.length}`);
    const packets: Buffer[] = [];
    let p = at + 27 + nseg;
    for (const lace of table) {
      partial.push(buf.subarray(p, p + lace));
      p += lace;
      if (lace < 255) {
        packets.push(Buffer.concat(partial));
        partial = [];
      }
    }
    pages.push({ flags: buf[at + 5], granule: buf.readBigInt64LE(at + 6), serial: buf.readUInt32LE(at + 14), seq: buf.readUInt32LE(at + 18), packets });
    at += size;
  }
  assert.equal(partial.length, 0, "no packet left unfinished");
  return pages;
}

// ---- Opus frame sizes (RFC 6716) ----
assert.equal(opusPacketSamples(Buffer.from([0xfc])), 960, "CELT 20 ms, one frame");
assert.equal(opusPacketSamples(Buffer.from([0x18])), 2880, "SILK 60 ms, one frame");
assert.equal(opusPacketSamples(Buffer.from([0x79])), 1920, "hybrid 20 ms, two frames");
assert.equal(opusPacketSamples(Buffer.from([0xfb, 0x03])), 2880, "CELT 20 ms, three frames (code 3)");
console.log("ok - Opus packet durations");

// ---- the Chrome recording ----
const v = webmToOggOpus(webm);
assert.equal(v.channels, 1, "mono");
assert.ok(Math.abs(v.durationMs - 3000) <= 60, `about 3 s (${v.durationMs} ms)`);
const pages = readOgg(v.ogg);
assert.equal(pages[0].flags, 0x02, "first page opens the stream");
assert.equal(pages[0].packets[0].subarray(0, 8).toString("latin1"), "OpusHead");
assert.equal(pages[0].packets[0][9], 1, "OpusHead: one channel");
assert.equal(pages[1].packets[0].subarray(0, 8).toString("latin1"), "OpusTags");
assert.equal(pages.at(-1)!.flags, 0x04, "last page closes the stream");
pages.forEach((p, i) => {
  assert.equal(p.seq, i, "pages in sequence");
  assert.equal(p.serial, pages[0].serial, "one stream");
});
const audio = pages.slice(2);
let granule = BigInt(0);
for (const p of audio) {
  granule += BigInt(p.packets.reduce((n, k) => n + opusPacketSamples(k), 0));
  assert.equal(p.granule, granule, "each page's granule = samples up to its last packet");
}
console.log(`ok - Chrome WebM → Ogg/Opus: ${pages.length} valid pages, mono, ${v.durationMs} ms`);

// Every Opus packet of the WebM is in the Ogg, unchanged and in order.
const packets = audio.flatMap((p) => p.packets);
assert.ok(packets.length >= 40, `${packets.length} packets`);
let from = 0;
for (const k of packets) {
  const found = webm.indexOf(k, from);
  assert.ok(found >= from, "each packet is in the WebM, after the one before");
  from = found + k.length;
}
console.log("ok - packets kept as they were");

// ---- what the route accepts ----
const again = voiceFromRecording(webm)!;
assert.deepEqual(again.ogg, v.ogg, "WebM recognized by its first bytes");
const firefox = voiceFromRecording(v.ogg)!;
assert.equal(firefox.channels, 1);
assert.ok(Math.abs(firefox.durationMs - v.durationMs) <= 1, "an Ogg recording (Firefox) passes as it is");
assert.deepEqual(checkOggOpus(v.ogg).ogg, v.ogg);
assert.equal(voiceFromRecording(Buffer.from("not audio at all")), null, "anything else: null");
const firstCluster = webm.indexOf(Buffer.from([0x1f, 0x43, 0xb6, 0x75]));
assert.throws(() => webmToOggOpus(webm.subarray(0, firstCluster)), /vazia/, "a recording with no audio yet");
assert.throws(() => webmToOggOpus(webm.subarray(0, 40)), /Opus/, "a recording cut before saying its codec");
const cut = webmToOggOpus(webm.subarray(0, Math.floor(webm.length / 2)));
assert.ok(cut.durationMs > 1000 && cut.durationMs < 2000, "a recording cut midway keeps what came before the cut");
assert.throws(() => checkOggOpus(Buffer.from("OggS but no opus header here, nothing")), /Opus/, "Ogg without Opus");
console.log("ok - recognizes WebM and Ogg, refuses the rest");
