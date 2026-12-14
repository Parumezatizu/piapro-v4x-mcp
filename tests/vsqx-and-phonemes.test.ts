import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { VocalScoreInput } from "../src/types.js";
import { diffVsqx, generateVsqxFromResolved, parseVsqx, validateAndResolveScore } from "../src/vsqx/converter.js";
import { BUILTIN_VSQ4_TEMPLATE } from "../src/vsqx/template.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXAMPLES_DIR = path.resolve(__dirname, "..", "..", "examples");

const caseA = JSON.parse(fs.readFileSync(path.join(EXAMPLES_DIR, "case-a.json"), "utf8")) as VocalScoreInput;
const caseB = JSON.parse(fs.readFileSync(path.join(EXAMPLES_DIR, "case-b.json"), "utf8")) as VocalScoreInput;

test("Case A (みくがうたうよ) validates and generates accurate VSQX with pre-measure offset and X-SAMPA phonemes", () => {
  const res = validateAndResolveScore(caseA);
  assert.equal(res.valid, true);
  assert.equal(res.issues.length, 0);

  const gen = generateVsqxFromResolved(res.bpm, res.notes);
  assert.equal(gen.singingTicks, 3840);
  assert.equal(gen.singingDurationSec, 4.0);
  assert.equal(gen.summary.bpm, 120);
  assert.equal(gen.summary.resolution, 480);
  assert.equal(gen.summary.preMeasure, 4);
  assert.equal(gen.summary.preMeasureTicks, 7680);
  assert.equal(gen.summary.partStartTick, 7680);
  assert.equal(gen.summary.partPlayTimeTicks, 5760);

  assert.deepEqual(
    gen.summary.notes.map((n) => ({
      start: n.start,
      duration: n.duration,
      pitch: n.pitch,
      lyric: n.lyric,
      phoneme: n.phoneme,
    })),
    [
      { start: 0, duration: 480, pitch: 60, lyric: "み", phoneme: "m' i" },
      { start: 480, duration: 480, pitch: 62, lyric: "く", phoneme: "k M" },
      { start: 960, duration: 480, pitch: 64, lyric: "が", phoneme: "g a" },
      { start: 1440, duration: 480, pitch: 67, lyric: "う", phoneme: "M" },
      { start: 1920, duration: 480, pitch: 64, lyric: "た", phoneme: "t a" },
      { start: 2400, duration: 480, pitch: 62, lyric: "う", phoneme: "M" },
      { start: 2880, duration: 960, pitch: 60, lyric: "よ", phoneme: "j o" },
    ]
  );
});

test("Case B (みくとおどろう) changes both lyrics/phonemes and melody relative to Case A", () => {
  const resA = validateAndResolveScore(caseA);
  const resB = validateAndResolveScore(caseB);
  assert.equal(resB.valid, true);

  const genA = generateVsqxFromResolved(resA.bpm, resA.notes);
  const genB = generateVsqxFromResolved(resB.bpm, resB.notes);

  assert.deepEqual(
    genB.summary.notes.map((n) => ({
      start: n.start,
      duration: n.duration,
      pitch: n.pitch,
      lyric: n.lyric,
      phoneme: n.phoneme,
    })),
    [
      { start: 0, duration: 480, pitch: 60, lyric: "み", phoneme: "m' i" },
      { start: 480, duration: 480, pitch: 62, lyric: "く", phoneme: "k M" },
      { start: 960, duration: 480, pitch: 64, lyric: "と", phoneme: "t o" },
      { start: 1440, duration: 480, pitch: 67, lyric: "お", phoneme: "o" },
      { start: 1920, duration: 480, pitch: 69, lyric: "ど", phoneme: "d o" },
      { start: 2400, duration: 480, pitch: 67, lyric: "ろ", phoneme: "4 o" },
      { start: 2880, duration: 960, pitch: 65, lyric: "う", phoneme: "M" },
    ]
  );

  const diff = diffVsqx(genA.xml, genB.xml);
  assert.equal(diff.schemaMatch, true);
  assert.equal(diff.singerMatch, true);
  // Notes 0 and 1 ("み", "く") are identical; notes 2..6 differ
  assert.deepEqual(
    diff.noteDifferences.map((d) => d.index),
    [2, 3, 4, 5, 6]
  );
  // Final note differs in both pitch (60 -> 65) and lyric/phoneme ("よ"[j o] -> "う"[M])
  const finalDiff = diff.noteDifferences.find((d) => d.index === 6)!;
  assert.deepEqual(finalDiff.changedFields, ["pitch", "lyric", "phoneme"]);
});

test("Baseline VSQX cloning preserves custom compID, preMeasure, and supports both vsq4 and vsq3 schemas", () => {
  const customVsq3Baseline = [
    '<?xml version="1.0" encoding="UTF-8" standalone="no"?>',
    '<vsq3 xmlns="http://www.yamaha.co.jp/vocaloid/schema/vsq3/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.yamaha.co.jp/vocaloid/schema/vsq3/ vsq3.xsd">',
    "\t<vender><![CDATA[Yamaha corporation]]></vender>",
    "\t<version><![CDATA[3.0.0.11]]></version>",
    "\t<vVoiceTable>",
    "\t\t<vVoice>",
    "\t\t\t<vBS>0</vBS>",
    "\t\t\t<vPC>0</vPC>",
    "\t\t\t<compID><![CDATA[CUSTOM_REAL_MIKU_V4X_ID]]></compID>",
    "\t\t\t<vVoiceName><![CDATA[Hatsune_Miku_V4X_Original]]></vVoiceName>",
    "\t\t</vVoice>",
    "\t</vVoiceTable>",
    "\t<masterTrack>",
    "\t\t<seqName><![CDATA[RealPiaproExport]]></seqName>",
    "\t\t<comment><![CDATA[Exported]]></comment>",
    "\t\t<resolution>480</resolution>",
    "\t\t<preMeasure>2</preMeasure>",
    "\t\t<timeSig><posMes>0</posMes><nume>4</nume><denomi>4</denomi></timeSig>",
    "\t\t<tempo><posTick>0</posTick><bpm>10000</bpm></tempo>",
    "\t</masterTrack>",
    "\t<vsTrack>",
    "\t\t<vsTrackNo>0</vsTrackNo>",
    "\t\t<trackName><![CDATA[MikuTrack]]></trackName>",
    "\t\t<comment><![CDATA[Track]]></comment>",
    "\t\t<musicalPart>",
    "\t\t\t<posTick>3840</posTick>",
    "\t\t\t<playTime>3840</playTime>",
    "\t\t\t<partName><![CDATA[Part1]]></partName>",
    "\t\t\t<comment><![CDATA[]]></comment>",
    "\t\t\t<singer><posTick>0</posTick><vBS>0</vBS><vPC>0</vPC></singer>",
    "\t\t\t<note><posTick>0</posTick><durTick>480</durTick><noteNum>60</noteNum><velocity>64</velocity><lyric><![CDATA[あ]]></lyric><phnms><![CDATA[a]]></phnms></note>",
    "\t\t</musicalPart>",
    "\t</vsTrack>",
    "</vsq3>",
  ].join("\n");

  const resB = validateAndResolveScore(caseB);
  const gen = generateVsqxFromResolved(resB.bpm, resB.notes, { templateXml: customVsq3Baseline });
  const parsed = parseVsqx(gen.xml);

  assert.equal(parsed.schemaVersion, "vsq3");
  assert.equal(parsed.singer.id, "CUSTOM_REAL_MIKU_V4X_ID");
  assert.equal(parsed.singer.name, "Hatsune_Miku_V4X_Original");
  assert.equal(parsed.preMeasure, 2);
  assert.equal(parsed.preMeasureTicks, 3840);
  assert.equal(parsed.partStartTick, 3840);
  assert.equal(parsed.bpm, 120);
  assert.equal(parsed.notes[5]?.lyric, "ろ");
  assert.equal(parsed.notes[5]?.phoneme, "4 o");
});

test("Validation rejects all anomalous inputs with accurate codes and position metadata", () => {
  // 1. Empty lyric
  const emptyLyric = validateAndResolveScore({
    bpm: 120,
    notes: [{ start: 0, duration: 480, pitch: 60, lyric: "   " }],
  });
  assert.equal(emptyLyric.valid, false);
  assert.equal(emptyLyric.issues[0]?.code, "empty_lyric");
  assert.equal(emptyLyric.issues[0]?.note_index, 0);
  assert.equal(emptyLyric.issues[0]?.start, 0);

  // 2. Negative start
  const negStart = validateAndResolveScore({
    bpm: 120,
    notes: [{ start: -240, duration: 480, pitch: 60, lyric: "み" }],
  });
  assert.equal(negStart.valid, false);
  assert.equal(negStart.issues[0]?.code, "negative_start");
  assert.equal(negStart.issues[0]?.note_index, 0);
  assert.equal(negStart.issues[0]?.start, -240);

  // 3. Duration 0
  const zeroDur = validateAndResolveScore({
    bpm: 120,
    notes: [{ start: 480, duration: 0, pitch: 60, lyric: "み" }],
  });
  assert.equal(zeroDur.valid, false);
  assert.equal(zeroDur.issues[0]?.code, "invalid_duration");
  assert.equal(zeroDur.issues[0]?.note_index, 0);
  assert.equal(zeroDur.issues[0]?.start, 480);

  // 4. Overlapping notes
  const overlap = validateAndResolveScore({
    bpm: 120,
    notes: [
      { start: 0, duration: 480, pitch: 60, lyric: "み" },
      { start: 240, duration: 480, pitch: 62, lyric: "く" },
    ],
  });
  assert.equal(overlap.valid, false);
  assert.ok(overlap.issues.some((i) => i.code === "note_overlap" && i.note_index === 1 && i.start === 240));

  // 5. Out-of-range MIDI pitch (<0 and >127)
  const badPitch = validateAndResolveScore({
    bpm: 120,
    notes: [
      { start: 0, duration: 480, pitch: -1, lyric: "み" },
      { start: 480, duration: 480, pitch: 128, lyric: "く" },
    ],
  });
  assert.equal(badPitch.valid, false);
  assert.equal(badPitch.issues.filter((i) => i.code === "invalid_midi_pitch").length, 2);

  // 6. Unsupported readings (Kanji, multi-mora, standalone sokuon, leading long vowel) return exact positions
  const unsupported = validateAndResolveScore({
    bpm: 120,
    notes: [
      { start: 0, duration: 480, pitch: 60, lyric: "ー" },
      { start: 480, duration: 480, pitch: 62, lyric: "初音" },
      { start: 960, duration: 480, pitch: 64, lyric: "みく" },
      { start: 1440, duration: 480, pitch: 65, lyric: "っ" },
    ],
  });
  assert.equal(unsupported.valid, false);
  assert.deepEqual(
    unsupported.issues.map((i) => ({ code: i.code, idx: i.note_index, start: i.start })),
    [
      { code: "unsupported_lyric", idx: 0, start: 0 },
      { code: "unsupported_lyric", idx: 1, start: 480 },
      { code: "unsupported_lyric", idx: 2, start: 960 },
      { code: "unsupported_lyric", idx: 3, start: 1440 },
    ]
  );
});


test("Baseline cloning preserves preMeasure=0, strips extra harmony <vsTrack>, and resolves <singer> by (bs, pc)", () => {
  const multiTrackPreZeroBaseline = [
    '<?xml version="1.0" encoding="UTF-8" standalone="no"?>',
    '<vsq4 xmlns="http://www.yamaha.co.jp/vocaloid/schema/vsq4/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.yamaha.co.jp/vocaloid/schema/vsq4/ vsq4.xsd">',
    "\t<vender><![CDATA[Yamaha corporation]]></vender>",
    "\t<version><![CDATA[4.0.0.3]]></version>",
    "\t<vVoiceTable>",
    "\t\t<vVoice><bs>0</bs><pc>0</pc><id><![CDATA[OTHER_VOICE]]></id><name><![CDATA[OtherVoice]]></name></vVoice>",
    "\t\t<vVoice><bs>0</bs><pc>2</pc><id><![CDATA[REAL_MIKU_V4X_SOFT]]></id><name><![CDATA[MIKU_V4X_Soft]]></name></vVoice>",
    "\t</vVoiceTable>",
    "\t<mixer>",
    "\t\t<masterUnit><oDev>0</oDev><rLvl>0</rLvl><vol>0</vol></masterUnit>",
    "\t\t<vsUnit><tNo>0</tNo><iGin>0</iGin><sLvl>-898</sLvl><sEnable>0</sEnable><m>0</m><s>0</s><pan>64</pan><vol>0</vol></vsUnit>",
    "\t\t<vsUnit><tNo>1</tNo><iGin>0</iGin><sLvl>-898</sLvl><sEnable>0</sEnable><m>0</m><s>0</s><pan>64</pan><vol>0</vol></vsUnit>",
    "\t</mixer>",
    "\t<masterTrack>",
    "\t\t<seqName><![CDATA[ZeroPre]]></seqName><comment><![CDATA[]]></comment>",
    "\t\t<resolution>480</resolution><preMeasure>0</preMeasure>",
    "\t\t<timeSig><m>0</m><nu>4</nu><de>4</de></timeSig><tempo><t>0</t><v>12000</v></tempo>",
    "\t</masterTrack>",
    "\t<vsTrack>",
    "\t\t<tNo>0</tNo><name><![CDATA[Lead]]></name><comment><![CDATA[]]></comment>",
    "\t\t<vsPart><t>0</t><playTime>3840</playTime><name><![CDATA[LeadPart]]></name><comment><![CDATA[]]></comment>",
    "\t\t\t<singer><t>0</t><bs>0</bs><pc>2</pc></singer>",
    "\t\t\t<note><t>0</t><dur>480</dur><n>60</n><v>64</v><y><![CDATA[あ]]></y><p><![CDATA[a]]></p></note>",
    "\t\t</vsPart>",
    "\t</vsTrack>",
    "\t<vsTrack>",
    "\t\t<tNo>1</tNo><name><![CDATA[Harmony]]></name><comment><![CDATA[]]></comment>",
    "\t\t<vsPart><t>0</t><playTime>3840</playTime><name><![CDATA[HarmPart]]></name><comment><![CDATA[]]></comment>",
    "\t\t\t<note><t>0</t><dur>480</dur><n>64</n><v>64</v><y><![CDATA[い]]></y><p><![CDATA[i]]></p></note>",
    "\t\t</vsPart>",
    "\t</vsTrack>",
    "</vsq4>",
  ].join("\n");

  const resA = validateAndResolveScore(caseA);
  const gen = generateVsqxFromResolved(resA.bpm, resA.notes, { templateXml: multiTrackPreZeroBaseline });
  const parsed = parseVsqx(gen.xml);

  assert.equal(parsed.preMeasure, 0);
  assert.equal(parsed.preMeasureTicks, 0);
  assert.equal(parsed.partStartTick, 0);
  assert.equal(parsed.singer.id, "REAL_MIKU_V4X_SOFT");
  assert.equal(parsed.singer.pc, 2);
  assert.equal((gen.xml.match(/<vsTrack>/g) ?? []).length, 1, "Extra <vsTrack> must be stripped");
  assert.equal((gen.xml.match(/<vsUnit>/g) ?? []).length, 1, "Extra <vsUnit> must be stripped");
});

test("NFD dakuten kana is normalized to NFC, while long-vowel mark after a rest gap is rejected with position", () => {
  // "か" + combining voiced sound mark U+3099 -> NFC "が"
  const nfdScore = validateAndResolveScore({
    bpm: 120,
    notes: [
      { start: 0, duration: 480, pitch: 60, lyric: "\u304b\u3099" },
      { start: 480, duration: 480, pitch: 60, lyric: "ー" },
    ],
  });
  assert.equal(nfdScore.valid, true);
  assert.equal(nfdScore.notes[0]?.normalizedLyric, "が");
  assert.equal(nfdScore.notes[0]?.phoneme, "g a");
  assert.equal(nfdScore.notes[1]?.phoneme, "-");

  // Rest gap [480..960) before "ー" at start=960 -> must reject!
  const restBeforeDash = validateAndResolveScore({
    bpm: 120,
    notes: [
      { start: 0, duration: 480, pitch: 60, lyric: "あ" },
      { start: 960, duration: 480, pitch: 60, lyric: "ー" },
    ],
  });
  assert.equal(restBeforeDash.valid, false);
  assert.equal(restBeforeDash.issues[0]?.code, "unsupported_lyric");
  assert.equal(restBeforeDash.issues[0]?.note_index, 1);
  assert.equal(restBeforeDash.issues[0]?.start, 960);
});

test("BUILTIN_VSQ4_TEMPLATE uses real Windows MIKU_V4X_Original_EVEC compID (BCNFCY43LB2LZCD4) without dummy <aux>, while real baseline <aux> and non-<seq> <nStyle> are cleanly inherited", () => {
  const builtinParsed = parseVsqx(BUILTIN_VSQ4_TEMPLATE);
  assert.equal(builtinParsed.singer.id, "BCNFCY43LB2LZCD4");
  assert.equal(builtinParsed.singer.bs, 0);
  assert.equal(builtinParsed.singer.pc, 0);
  assert.equal(builtinParsed.singer.name, "MIKU_V4X_Original_EVEC");
  assert.equal(BUILTIN_VSQ4_TEMPLATE.includes("<aux>"), false, "Built-in template must not include dummy <aux>");

  const resA = validateAndResolveScore(caseA);
  const builtinGen = generateVsqxFromResolved(resA.bpm, resA.notes);
  assert.equal(builtinGen.summary.singer.id, "BCNFCY43LB2LZCD4");
  assert.equal(builtinGen.xml.includes("<aux>"), false);

  // Baseline with real <aux> chunk and <nStyle> containing duration-dependent <seq> curves
  const realBaselineWithAuxAndSeq = [
    '<?xml version="1.0" encoding="UTF-8" standalone="no"?>',
    '<vsq4 xmlns="http://www.yamaha.co.jp/vocaloid/schema/vsq4/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.yamaha.co.jp/vocaloid/schema/vsq4/ vsq4.xsd">',
    "\t<vender><![CDATA[Yamaha corporation]]></vender>",
    "\t<version><![CDATA[4.0.0.3]]></version>",
    "\t<vVoiceTable>",
    "\t\t<vVoice><bs>0</bs><pc>0</pc><id><![CDATA[BCNFCY43LB2LZCD4]]></id><name><![CDATA[MIKU_V4X_Original_EVEC]]></name></vVoice>",
    "\t</vVoiceTable>",
    "\t<masterTrack>",
    "\t\t<seqName><![CDATA[RealPiaproV4X]]></seqName><comment><![CDATA[Exported]]></comment>",
    "\t\t<resolution>480</resolution><preMeasure>4</preMeasure>",
    "\t\t<timeSig><m>0</m><nu>4</nu><de>4</de></timeSig><tempo><t>0</t><v>12000</v></tempo>",
    "\t</masterTrack>",
    "\t<vsTrack>",
    "\t\t<tNo>0</tNo><name><![CDATA[MIKU_V4X]]></name><comment><![CDATA[Track]]></comment>",
    "\t\t<vsPart><t>7680</t><playTime>5760</playTime><name><![CDATA[Part]]></name><comment><![CDATA[]]></comment>",
    "\t\t\t<singer><t>0</t><bs>0</bs><pc>0</pc></singer>",
    "\t\t\t<note>",
    "\t\t\t\t<t>0</t><dur>960</dur><n>60</n><v>64</v><y><![CDATA[あ]]></y><p><![CDATA[a]]></p>",
    "\t\t\t\t<nStyle>",
    '\t\t\t\t\t<v id="accent">58</v>',
    '\t\t\t\t\t<v id="opening">120</v>',
    '\t\t\t\t\t<v id="vibLen">66</v>',
    '\t\t\t\t\t<v id="vibType">1</v>',
    '\t\t\t\t\t<seq id="vibDep">',
    "\t\t\t\t\t\t<cc><p>22000</p><v>64</v></cc>",
    "\t\t\t\t\t</seq>",
    '\t\t\t\t\t<seq id="vibRate">',
    "\t\t\t\t\t\t<cc><p>22000</p><v>50</v></cc>",
    "\t\t\t\t\t</seq>",
    "\t\t\t\t</nStyle>",
    "\t\t\t</note>",
    "\t\t\t<plane>0</plane>",
    "\t\t</vsPart>",
    "\t</vsTrack>",
    "\t<aux>",
    "\t\t<id><![CDATA[AUX_VST_HOST_CHUNK_INFO]]></id>",
    "\t\t<content><![CDATA[REAL_PIAPRO_STUDIO_HOST_CHUNK_DATA==]]></content>",
    "\t</aux>",
    "</vsq4>",
  ].join("\n");

  const cloned = generateVsqxFromResolved(resA.bpm, resA.notes, { templateXml: realBaselineWithAuxAndSeq });
  assert.ok(
    cloned.xml.includes("REAL_PIAPRO_STUDIO_HOST_CHUNK_DATA=="),
    "Real baseline <aux> chunk must be preserved verbatim"
  );
  assert.equal(/<seq\b/.test(cloned.xml), false, "Note-duration-dependent <seq> blocks inside <nStyle> must be stripped");
  assert.ok(cloned.xml.includes("<seqName>"), "<seqName> inside <masterTrack> must remain intact");
  assert.ok(cloned.xml.includes('<v id="accent">58</v>'), "Scalar <v> attributes in <nStyle> must be inherited");
  assert.ok(cloned.xml.includes('<v id="opening">120</v>'), "Scalar <v> attributes in <nStyle> must be inherited");
  assert.ok(cloned.xml.includes('<v id="vibType">1</v>'), "Scalar <v> attributes in <nStyle> must be inherited");
});
