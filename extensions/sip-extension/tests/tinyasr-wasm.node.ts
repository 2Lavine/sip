import assert from "node:assert/strict";
import test from "node:test";
import {
  WASM_MODELS,
  isWasmModelId,
  looksLikeTzfBytes,
  trimLeadingSilence,
  wordsToCues,
} from "../src/lib/tinyasrWasm.ts";

test("WASM model catalog includes zh and en packs", () => {
  assert.deepEqual(
    WASM_MODELS.map((m) => m.id),
    ["tinyasr-zh", "tinyasr-en"],
  );
  assert.equal(isWasmModelId("tinyasr-zh"), true);
  assert.equal(isWasmModelId("tinyasr-en"), true);
  assert.equal(isWasmModelId("qwen3-asr"), false);
});

test("trimLeadingSilence caps leading silence at 120ms", () => {
  const noSil = new Float32Array(1600).fill(0.1);
  const r0 = trimLeadingSilence(noSil);
  assert.equal(r0.offsetSec, 0);
  assert.equal(r0.audio.length, noSil.length);

  // 500ms silence + 200ms speech -> trimmed to 120ms lead + 200ms speech
  const padded = new Float32Array(8000 + 3200);
  padded.fill(0.1, 8000);
  const r1 = trimLeadingSilence(padded);
  assert.equal(r1.offsetSec, 0.38);
  assert.equal(r1.audio.length, 1920 + 3200);

  // All silence stays untouched
  const allSil = new Float32Array(16000);
  const r2 = trimLeadingSilence(allSil);
  assert.equal(r2.offsetSec, 0);
  assert.equal(r2.audio.length, allSil.length);
});

test("wordsToCues respects join flag and applies lead offset", () => {
  const en = wordsToCues(
    [
      { text: "Hello", start: 0.1, end: 0.4 },
      { text: "world.", start: 0.45, end: 0.8 },
    ],
    0.38,
  );
  assert.equal(en.length, 1);
  assert.equal(en[0].text, "Hello world.");
  assert.ok(Math.abs(en[0].start - 0.48) < 1e-6);
  assert.ok(Math.abs(en[0].end - 1.18) < 1e-6);

  const zh = wordsToCues(
    [
      { text: "你", start: 0, end: 0.1 },
      { text: "好", start: 0.1, end: 0.2, join: true },
      { text: "Rust", start: 0.2, end: 0.5 },
    ],
    0,
  );
  assert.equal(zh[0].text, "你好 Rust");
});

test("looksLikeTzfBytes verifies magic header and minimum size", () => {
  assert.equal(looksLikeTzfBytes(new Uint8Array([0x54, 0x5a, 0x46, 0x37])), false);
  const bigBad = new Uint8Array(20 * 1_048_576);
  bigBad.set([0x4e, 0x4f, 0x54, 0x21]);
  assert.equal(looksLikeTzfBytes(bigBad), false);
  bigBad.set([0x54, 0x5a, 0x46, 0x37]);
  assert.equal(looksLikeTzfBytes(bigBad), true);
});
