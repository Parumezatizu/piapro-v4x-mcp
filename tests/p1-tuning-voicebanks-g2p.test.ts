import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { VocalMcpService } from "../src/mcp/service.js";
import type { RenderBackend } from "../src/types.js";
import { generateVsqxFromResolved, parseVsqx, validateAndResolveScore } from "../src/vsqx/converter.js";
import { VALID_ENGLISH_V4_PHONEMES } from "../src/vsqx/english-phonemes.js";
import { listInstalledVoicebanks } from "../src/vsqx/voicebanks.js";

const noopBackend: RenderBackend = {
  name: "noop",
  async render() {
    return { status: "failed", reasonCode: "noop", reason: "noop" };
  },
};

test("All 6 installed Miku V4X / V4 English voicebanks resolve accurately with verified compID and bs/pc", () => {
  const vbs = listInstalledVoicebanks();
  assert.equal(vbs.length, 6);

  const expected = [
    { singer: "Original", id: "BCNFCY43LB2LZCD4", name: "MIKU_V4X_Original_EVEC", bs: 0 },
    { singer: "Soft", id: "BFPL93T7GE3RWFC9", name: "MIKU_V4X_Soft_EVEC", bs: 0 },
    { singer: "Solid", id: "BKGHF6Y5PHTN4KD6", name: "MIKU_V4X_Solid_EVEC", bs: 0 },
    { singer: "Dark", id: "BHNME578NG2S3HD8", name: "MIKU_V4X_Dark", bs: 0 },
    { singer: "Sweet", id: "BDGE8ZB2FCTKTDBA", name: "MIKU_V4X_Sweet", bs: 0 },
    { singer: "English", id: "BMLTD846MLYP2MEK", name: "MIKU_V4_English", bs: 1 },
  ];

  for (const exp of expected) {
    const lyric = exp.singer === "English" ? "sing" : "ら";
    const v = validateAndResolveScore({
      bpm: 128,
      singer: exp.singer,
      notes: [{ start: 0, duration: 480, pitch: 62, lyric }],
    });
    assert.equal(v.valid, true, `Expected ${exp.singer} to validate`);
    const gen = generateVsqxFromResolved(v.bpm, v.notes, { explicitSinger: v.explicitSinger });
    assert.equal(gen.summary.singer.id, exp.id);
    assert.equal(gen.summary.singer.name, exp.name);
    assert.equal(gen.summary.singer.bs, exp.bs);
  }

  const badSinger = validateAndResolveScore({
    bpm: 120,
    singer: "GUMI_V4",
    notes: [{ start: 0, duration: 480, pitch: 60, lyric: "あ" }],
  });
  assert.equal(badSinger.valid, false);
  assert.equal(badSinger.issues[0]?.code, "unknown_singer");
});

test("Full V4X vsq4 tuning parameters (VEL, DYN, BRE, BRI, CLE, GEN, POR, PIT, PBS, GWL, XSY + <id2>, Vibrato, E.V.E.C.) round-trip cleanly", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "piapro-p1-tune-"));
  try {
    const svc = new VocalMcpService({ dataDir: tmpDir, backend: noopBackend });
    const prep = svc.prepareVocal({
      bpm: 132,
      singer: "Solid",
      xsy_singer: "Sweet",
      time_signature: { numerator: 3, denominator: 4 },
      tempo_map: [
        { tick: 0, bpm: 132 },
        { tick: 1440, bpm: 144 },
      ],
      control_curves: {
        dynamics: [{ tick: 0, value: 72 }, { tick: 480, value: 98 }],
        breathiness: [{ tick: 0, value: 18 }],
        brightness: [{ tick: 0, value: 84 }],
        clearness: [{ tick: 0, value: 30 }],
        gender: [{ tick: 0, value: 58 }],
        portamento: [{ tick: 0, value: 64 }],
        pitch_bend: [{ tick: 0, value: -320 }, { tick: 120, value: 0 }],
        pitch_bend_sens: [{ tick: 0, value: 4 }],
        growl: [{ tick: 480, value: 55 }],
        cross_synthesis: [{ tick: 0, value: 40 }, { tick: 960, value: 90 }],
      },
      notes: [
        {
          start: 0,
          duration: 480,
          pitch: 64,
          lyric: "め",
          velocity: 88,
          accent: 75,
          decay: 45,
          bend_depth: 18,
          bend_length: 12,
          opening: 118,
          rise_portamento: true,
          evec: { color: "power", consonant: "strong" },
        },
        {
          start: 480,
          duration: 960,
          pitch: 67,
          lyric: "ざ",
          velocity: 76,
          fall_portamento: true,
          vibrato: {
            type: 1,
            length: 66,
            depth: [{ pos: 0, value: 32 }, { pos: 32768, value: 72 }],
            rate: 54,
          },
          evec: { color: "soft" },
        },
        {
          start: 1440,
          duration: 480,
          pitch: 69,
          lyric: "br1",
        },
      ],
    });

    assert.equal(prep.isError, false);
    assert.equal(prep.payload.status, "prepared");
    const xml = fs.readFileSync(prep.payload.vsqx_path!, "utf8");
    const parsed = parseVsqx(xml);

    assert.equal(parsed.singer.id, "BKGHF6Y5PHTN4KD6");
    assert.equal(parsed.singer.id2, "BDGE8ZB2FCTKTDBA");
    assert.deepEqual(parsed.timeSignature, { numerator: 3, denominator: 4 });
    assert.equal(parsed.tempoMap?.length, 2);
    assert.equal(parsed.tempoMap?.[1]?.bpm, 144);

    // Verify all 10 control curves parsed back accurately
    assert.deepEqual(parsed.controlCurves?.dynamics, [{ tick: 0, value: 72 }, { tick: 480, value: 98 }]);
    assert.deepEqual(parsed.controlCurves?.breathiness, [{ tick: 0, value: 18 }]);
    assert.deepEqual(parsed.controlCurves?.brightness, [{ tick: 0, value: 84 }]);
    assert.deepEqual(parsed.controlCurves?.clearness, [{ tick: 0, value: 30 }]);
    assert.deepEqual(parsed.controlCurves?.gender, [{ tick: 0, value: 58 }]);
    assert.deepEqual(parsed.controlCurves?.portamento, [{ tick: 0, value: 64 }]);
    assert.deepEqual(parsed.controlCurves?.pitch_bend, [{ tick: 0, value: -320 }, { tick: 120, value: 0 }]);
    assert.deepEqual(parsed.controlCurves?.pitch_bend_sens, [{ tick: 0, value: 4 }]);
    assert.deepEqual(parsed.controlCurves?.growl, [{ tick: 480, value: 55 }]);
    assert.deepEqual(parsed.controlCurves?.cross_synthesis, [{ tick: 0, value: 40 }, { tick: 960, value: 90 }]);

    // Verify E.V.E.C. maps to vsq4-native shaping while keeping standard VOCALOID4 X-SAMPA (no .ppsf-only #2/#6 mute in .vsqx)
    assert.ok(prep.payload.warnings?.some((w) => w.code === "evec_mapped_to_vsq4_controls"));
    const n0 = parsed.notes[0]!;
    assert.equal(n0.velocity, 88);
    assert.equal(n0.phoneme, "m e");
    assert.equal(n0.phonemeLocked, false);
    assert.equal(n0.style?.accent, 75);
    assert.equal(n0.style?.opening, 118);
    assert.equal(n0.style?.risePort, 1);

    const n1 = parsed.notes[1]!;
    assert.equal(n1.phoneme, "dz a");
    assert.equal(n1.phonemeLocked, false);
    assert.equal(n1.style?.opening, 92);
    assert.equal(n1.style?.accent, 35);
    assert.equal(n1.style?.vibType, 1);
    assert.equal(n1.style?.vibLen, 66);
    assert.deepEqual(n1.style?.vibDep, [{ pos: 0, value: 32 }, { pos: 32768, value: 72 }]);
    assert.deepEqual(n1.style?.vibRate, [{ pos: 0, value: 54 }]);
    assert.equal(n1.style?.fallPort, 1);

    const n2 = parsed.notes[2]!;
    assert.equal(n2.phoneme, "br1");
    assert.equal(n2.phonemeLocked, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Japanese contextual Hatsuon (ん) assimilation, trailing Sokuon (っ), loanword morae, and non-EVEC warning work accurately", () => {
  const v = validateAndResolveScore({
    bpm: 120,
    singer: "Dark", // non-EVEC voicebank
    notes: [
      // さんぽ -> n before p -> "m"
      { start: 0, duration: 240, pitch: 60, lyric: "さ", evec: { color: "soft" } },
      { start: 240, duration: 240, pitch: 60, lyric: "ん" },
      { start: 480, duration: 240, pitch: 62, lyric: "ぽ" },
      // げんき -> n before k' -> "N'"
      { start: 960, duration: 240, pitch: 64, lyric: "げ" },
      { start: 1200, duration: 240, pitch: 64, lyric: "ん" },
      { start: 1440, duration: 240, pitch: 65, lyric: "き" },
      // あんてい -> n before t -> "n"
      { start: 1920, duration: 240, pitch: 67, lyric: "あ" },
      { start: 2160, duration: 240, pitch: 67, lyric: "ん" },
      { start: 2400, duration: 240, pitch: 67, lyric: "て" },
      { start: 2640, duration: 240, pitch: 67, lyric: "い" },
      // trailing sokuon "ふぁっ" + phrase-final "ん"
      { start: 3120, duration: 240, pitch: 65, lyric: "ふぁっ" },
      { start: 3600, duration: 480, pitch: 60, lyric: "ん" },
    ],
  });

  assert.equal(v.valid, true);
  assert.equal(v.notes[1]?.phoneme, "m");
  assert.equal(v.notes[1]?.phonemeLocked, true);
  assert.equal(v.notes[4]?.phoneme, "N'");
  assert.equal(v.notes[7]?.phoneme, "n");
  assert.equal(v.notes[10]?.phoneme, "p\\ a");
  assert.equal(v.notes[10]?.resolvedStyle.decay, 85);
  assert.equal(v.notes[11]?.phoneme, "N\\");
  assert.ok(v.warnings.some((w) => w.code === "evec_ignored_non_evec_voicebank"));
  assert.ok(v.warnings.some((w) => w.code === "sokuon_applied"));
  assert.ok(v.warnings.some((w) => w.code === "hatsuon_assimilated"));
});

test("English G2P (MIKU_V4_English) produces verified X-SAMPA tokens, supports melisma '-', and rejects invalid phonemes", () => {
  const v = validateAndResolveScore({
    bpm: 124,
    singer: "English",
    notes: [
      { start: 0, duration: 480, pitch: 64, lyric: "wake" },
      { start: 480, duration: 480, pitch: 67, lyric: "-" },
      { start: 960, duration: 480, pitch: 69, lyric: "sleeping" },
      { start: 1440, duration: 480, pitch: 71, lyric: "voices" },
      { start: 1920, duration: 480, pitch: 72, lyric: "starlight" }, // rule fallback
    ],
  });

  assert.equal(v.valid, true);
  assert.equal(v.explicitSinger?.bs, 1);
  assert.equal(v.notes[0]?.phoneme, "w eI k");
  assert.equal(v.notes[1]?.phoneme, "-");
  assert.equal(v.notes[2]?.phoneme, "s l i: p I N");
  assert.equal(v.notes[3]?.phoneme, "v OI s I z");
  for (const n of v.notes) {
    for (const tok of n.phoneme.split(/\s+/)) {
      assert.ok(VALID_ENGLISH_V4_PHONEMES.has(tok), `Unverified English X-SAMPA token: ${tok}`);
    }
  }

  const badPh = validateAndResolveScore({
    bpm: 120,
    singer: "English",
    notes: [{ start: 0, duration: 480, pitch: 60, lyric: "test", phoneme: "INVALID_TOKEN_XYZ" }],
  });
  assert.equal(badPh.valid, false);
  assert.equal(badPh.issues[0]?.code, "invalid_phoneme");
});
