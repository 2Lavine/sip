/**
 * [INPUT]: book-engine/build.mjs, book-engine/src/sip-book-engine.js, src/components/MediaWorkspace.tsx, GlobalMiniPlayer.tsx, BookReadAlongBar.tsx, AiAudioArtifactCard.tsx
 * [OUTPUT]: Regression tests locking tight inline TTS highlight wrapping, memoized YouTube embed URL/HTML (no reload on progress sync after speed change), and zero remaining cycle-rate buttons.
 * [POS]: Fast Node regression suite protecting all three fixes from regressions.
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");

test("book-engine uses tight inline .sip-tts-inline wrapper and skips it in CFI", () => {
  const buildSrc = read("book-engine/build.mjs");
  const engineSrc = read("book-engine/src/sip-book-engine.js");
  assert.match(buildSrc, /sip-tts-inline/);
  assert.match(engineSrc, /\.sip-tts-inline\s*\{[\s\S]*?padding:\s*2px 3px !important;[\s\S]*?margin:\s*0 -3px !important;[\s\S]*?box-decoration-break:\s*clone !important;/);
  assert.match(engineSrc, /wrapTtsRange\(/);
  assert.match(engineSrc, /unwrapTtsSpans\(/);
  assert.doesNotMatch(engineSrc, /::highlight\(sip-tts\)/);
  assert.doesNotMatch(engineSrc, /CSS\.highlights\.set\("sip-tts"/);
  assert.match(engineSrc, /Math\.min\(3\.0,\s*Number\(msg\.rate\)/);
});

test("MediaWorkspace memoizes YouTube embed URL/HTML so progress updates never reload on speed change", () => {
  const src = read("src/components/MediaWorkspace.tsx");
  assert.match(src, /const embedInitialRate = signal\(1\);/);
  assert.match(src, /const embedUrl = computed\(\(\) => \{/);
  assert.match(src, /const embedHtml = computed\(\(\) => \{/);
  assert.match(src, /src=\{embedUrl\(\)\}/);
  assert.match(src, /html=\{embedHtml\(\)\}/);
  assert.doesNotMatch(src, /html=\{buildYoutubeEmbedHtml\(/);
  assert.doesNotMatch(src, /src=\{`\$\{buildYoutubeEmbedUrl\(/);
});

test("Desktop speed controls use RateMenu popover with zero click-cycling buttons remaining", () => {
  for (const file of [
    "src/components/GlobalMiniPlayer.tsx",
    "src/components/BookReadAlongBar.tsx",
    "src/components/AiAudioArtifactCard.tsx",
  ]) {
    const src = read(file);
    assert.doesNotMatch(src, /function cycleRate|const cycleEpisodeRate|onPress=\{cycleRate\}|onPress=\{cycleEpisodeRate\}/, `${file} should not cycle speed`);
    assert.match(src, /<RateMenu/, `${file} should render RateMenu`);
  }
});
