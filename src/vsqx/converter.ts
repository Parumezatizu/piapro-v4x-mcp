import type {
  ControlPointInput,
  NoteVibratoInput,
  ParsedVsqxNote,
  ParsedVsqxSummary,
  ResolvedNoteStyle,
  ResolvedVocalNote,
  ScoreWarning,
  TempoEventInput,
  TimeSignatureInput,
  ValidationIssue,
  VibratoCurvePoint,
  VocalControlCurvesInput,
  VocalScoreInput,
} from "../types.js";
import { resolveEnglishLyric } from "./english-phonemes.js";
import {
  applyEvecToJapanesePhoneme,
  assimilateHatsuonPhoneme,
  resolveJapaneseLyric,
  type LyricConversionOutcome,
} from "./phonemes.js";
import { BUILTIN_VSQ4_TEMPLATE } from "./template.js";
import { INSTALLED_MIKU_VOICEBANKS, resolveVoicebank, type InstalledMikuVoicebank } from "./voicebanks.js";

export const TICKS_PER_QUARTER = 480;
export const MIN_BPM = 20;
export const MAX_BPM = 300;
export const DEFAULT_TAIL_MARGIN_MEASURES = 1;

const VALID_DENOMINATORS = new Set([2, 4, 8, 16]);

export const CONTROL_CURVE_SPECS: ReadonlyArray<{
  field: keyof VocalControlCurvesInput;
  code: string;
  min: number;
  max: number;
  v4Only?: boolean;
}> = [
  { field: "dynamics", code: "D", min: 0, max: 127 },
  { field: "breathiness", code: "B", min: 0, max: 127 },
  { field: "brightness", code: "R", min: 0, max: 127 },
  { field: "clearness", code: "C", min: 0, max: 127 },
  { field: "gender", code: "G", min: 0, max: 127 },
  { field: "portamento", code: "T", min: 0, max: 127 },
  { field: "pitch_bend", code: "P", min: -8192, max: 8191 },
  { field: "pitch_bend_sens", code: "S", min: 0, max: 24 },
  { field: "growl", code: "W", min: 0, max: 127, v4Only: true },
  { field: "cross_synthesis", code: "X", min: 0, max: 127, v4Only: true },
];

const CODE_TO_CURVE_FIELD: Readonly<Record<string, keyof VocalControlCurvesInput>> = Object.fromEntries(
  CONTROL_CURVE_SPECS.map((s) => [s.code, s.field])
) as Record<string, keyof VocalControlCurvesInput>;

export interface ValidatedScoreResult {
  valid: boolean;
  bpm: number;
  timeSignature: TimeSignatureInput;
  tempoMap: TempoEventInput[];
  explicitSinger?: InstalledMikuVoicebank;
  xsySinger?: InstalledMikuVoicebank;
  controlCurves: VocalControlCurvesInput;
  notes: ResolvedVocalNote[];
  issues: ValidationIssue[];
  warnings: ScoreWarning[];
}

function checkIntRange(val: unknown, min: number, max: number): val is number {
  return typeof val === "number" && Number.isInteger(val) && val >= min && val <= max;
}

function resolveVibratoCurve(
  input: number | VibratoCurvePoint[] | undefined,
  defaultVal: number,
  noteIndex: number,
  label: string,
  issues: ValidationIssue[]
): VibratoCurvePoint[] {
  if (input === undefined) {
    return [{ pos: 0, value: defaultVal }];
  }
  if (typeof input === "number") {
    if (!checkIntRange(input, 0, 127)) {
      issues.push({
        code: "invalid_tuning_parameter",
        message: `notes[${noteIndex}]: vibrato.${label} (${String(input)}) は 0〜127 の整数で指定してください。`,
        note_index: noteIndex,
      });
      return [{ pos: 0, value: defaultVal }];
    }
    return [{ pos: 0, value: input }];
  }
  if (!Array.isArray(input) || input.length === 0) {
    issues.push({
      code: "invalid_tuning_parameter",
      message: `notes[${noteIndex}]: vibrato.${label} の配列が空です。`,
      note_index: noteIndex,
    });
    return [{ pos: 0, value: defaultVal }];
  }
  const out: VibratoCurvePoint[] = [];
  for (const pt of input) {
    if (!checkIntRange(pt?.pos, 0, 65536) || !checkIntRange(pt?.value, 0, 127)) {
      issues.push({
        code: "invalid_tuning_parameter",
        message: `notes[${noteIndex}]: vibrato.${label} のポイントは pos(0〜65536), value(0〜127) の整数である必要があります。`,
        note_index: noteIndex,
      });
    } else {
      out.push({ pos: pt.pos, value: pt.value });
    }
  }
  out.sort((a, b) => a.pos - b.pos);
  return out;
}

function resolveNoteStyle(
  n: VocalScoreInput["notes"][number],
  noteIndex: number,
  hasTrailingSokuon: boolean,
  issues: ValidationIssue[]
): ResolvedNoteStyle {
  const accent = n.accent ?? 50;
  const bendDep = n.bend_depth ?? 8;
  const bendLen = n.bend_length ?? 0;
  const decay = n.decay ?? (hasTrailingSokuon ? 85 : 50);
  const opening = n.opening ?? 127;
  const risePort: 0 | 1 = n.rise_portamento ? 1 : 0;
  const fallPort: 0 | 1 = n.fall_portamento ? 1 : 0;

  if (!checkIntRange(accent, 0, 100)) {
    issues.push({ code: "invalid_tuning_parameter", message: `notes[${noteIndex}]: accent (${String(accent)}) は 0〜100 の整数である必要があります。`, note_index: noteIndex });
  }
  if (!checkIntRange(bendDep, 0, 100)) {
    issues.push({ code: "invalid_tuning_parameter", message: `notes[${noteIndex}]: bend_depth (${String(bendDep)}) は 0〜100 の整数である必要があります。`, note_index: noteIndex });
  }
  if (!checkIntRange(bendLen, 0, 100)) {
    issues.push({ code: "invalid_tuning_parameter", message: `notes[${noteIndex}]: bend_length (${String(bendLen)}) は 0〜100 の整数である必要があります。`, note_index: noteIndex });
  }
  if (!checkIntRange(decay, 0, 100)) {
    issues.push({ code: "invalid_tuning_parameter", message: `notes[${noteIndex}]: decay (${String(decay)}) は 0〜100 の整数である必要があります。`, note_index: noteIndex });
  }
  if (!checkIntRange(opening, 0, 127)) {
    issues.push({ code: "invalid_tuning_parameter", message: `notes[${noteIndex}]: opening (${String(opening)}) は 0〜127 の整数である必要があります。`, note_index: noteIndex });
  }

  let vibLen = 0;
  let vibType = 0;
  let vibDep: VibratoCurvePoint[] = [];
  let vibRate: VibratoCurvePoint[] = [];

  if (n.vibrato) {
    const vib: NoteVibratoInput = n.vibrato;
    vibType = vib.type ?? 1;
    vibLen = vib.length ?? (vibType > 0 ? 66 : 0);
    if (!checkIntRange(vibType, 0, 16)) {
      issues.push({ code: "invalid_tuning_parameter", message: `notes[${noteIndex}]: vibrato.type (${String(vibType)}) は 0〜16 の整数である必要があります。`, note_index: noteIndex });
    }
    if (!checkIntRange(vibLen, 0, 100)) {
      issues.push({ code: "invalid_tuning_parameter", message: `notes[${noteIndex}]: vibrato.length (${String(vibLen)}) は 0〜100 の整数である必要があります。`, note_index: noteIndex });
    }
    if (vibType > 0 && vibLen > 0) {
      vibDep = resolveVibratoCurve(vib.depth, 64, noteIndex, "depth", issues);
      vibRate = resolveVibratoCurve(vib.rate, 50, noteIndex, "rate", issues);
    } else {
      vibLen = 0;
      vibType = 0;
    }
  }

  return {
    accent,
    bendDep,
    bendLen,
    decay,
    fallPort,
    opening,
    risePort,
    vibLen,
    vibType,
    vibDep,
    vibRate,
  };
}

export function validateAndResolveScore(input: VocalScoreInput): ValidatedScoreResult {
  const issues: ValidationIssue[] = [];
  const warnings: ScoreWarning[] = [];
  const resolvedNotes: ResolvedVocalNote[] = [];

  if (typeof input.bpm !== "number" || !Number.isFinite(input.bpm) || input.bpm < MIN_BPM || input.bpm > MAX_BPM) {
    issues.push({
      code: "invalid_bpm",
      message: `bpm (${String(input.bpm)}) が範囲外です。VOCALOID対応範囲の ${MIN_BPM}〜${MAX_BPM} BPM を指定してください。`,
    });
  }

  const timeSignature: TimeSignatureInput = input.time_signature ?? { numerator: 4, denominator: 4 };
  if (
    !checkIntRange(timeSignature.numerator, 1, 16) ||
    typeof timeSignature.denominator !== "number" ||
    !VALID_DENOMINATORS.has(timeSignature.denominator)
  ) {
    issues.push({
      code: "invalid_time_signature",
      message: `time_signature (${String(timeSignature.numerator)}/${String(timeSignature.denominator)}) が不正です。分子 1〜16、分母 2/4/8/16 を指定してください。`,
    });
  }

  const tempoMap: TempoEventInput[] = [];
  if (input.tempo_map && input.tempo_map.length > 0) {
    for (const te of input.tempo_map) {
      if (
        typeof te.tick !== "number" ||
        !Number.isInteger(te.tick) ||
        te.tick < 0 ||
        typeof te.bpm !== "number" ||
        !Number.isFinite(te.bpm) ||
        te.bpm < MIN_BPM ||
        te.bpm > MAX_BPM
      ) {
        issues.push({
          code: "invalid_tempo_map",
          message: `tempo_map のイベント (tick=${String(te?.tick)}, bpm=${String(te?.bpm)}) が不正です (tick>=0 整数, BPM ${MIN_BPM}〜${MAX_BPM})。`,
        });
      } else {
        tempoMap.push({ tick: te.tick, bpm: te.bpm });
      }
    }
    tempoMap.sort((a, b) => a.tick - b.tick);
    const dedupTempoByTick = new Map<number, number>();
    for (const te of tempoMap) {
      dedupTempoByTick.set(te.tick, te.bpm);
    }
    tempoMap.length = 0;
    for (const [tick, bpmVal] of [...dedupTempoByTick.entries()].sort((a, b) => a[0] - b[0])) {
      tempoMap.push({ tick, bpm: bpmVal });
    }
    if (tempoMap.length === 0 || tempoMap[0]!.tick !== 0) {
      tempoMap.unshift({ tick: 0, bpm: input.bpm });
    }
  } else {
    tempoMap.push({ tick: 0, bpm: input.bpm });
  }

  let explicitSinger: InstalledMikuVoicebank | undefined;
  if (input.singer !== undefined) {
    const vb = resolveVoicebank(input.singer);
    if (!vb) {
      issues.push({
        code: "unknown_singer",
        message: `未対応の singer "${input.singer}" です。Original / Soft / Solid / Dark / Sweet / English のいずれかを指定してください。`,
      });
    } else {
      explicitSinger = vb;
    }
  }
  const effectiveVoicebank = explicitSinger ?? INSTALLED_MIKU_VOICEBANKS.Original;

  let xsySinger: InstalledMikuVoicebank | undefined;
  if (input.xsy_singer !== undefined) {
    const xvb = resolveVoicebank(input.xsy_singer);
    if (!xvb) {
      issues.push({
        code: "invalid_xsy_singer",
        message: `未対応の xsy_singer "${input.xsy_singer}" です。Original / Soft / Solid / Dark / Sweet / English のいずれかを指定してください。`,
      });
    } else if (xvb.language !== effectiveVoicebank.language) {
      issues.push({
        code: "invalid_xsy_singer",
        message: `クロスシンセシス副歌手 (${xvb.name}) は主歌手 (${effectiveVoicebank.name}) と同一言語である必要があります。`,
      });
    } else {
      xsySinger = xvb;
    }
  } else if (input.control_curves?.cross_synthesis && input.control_curves.cross_synthesis.length > 0) {
    if (effectiveVoicebank.defaultXsyPartner) {
      xsySinger = INSTALLED_MIKU_VOICEBANKS[effectiveVoicebank.defaultXsyPartner];
    } else {
      issues.push({
        code: "invalid_xsy_singer",
        message: `${effectiveVoicebank.name} にはクロスシンセシス可能な同一言語ペア音源がありません。`,
      });
    }
  }

  const resolvedCurves: VocalControlCurvesInput = {};
  if (input.control_curves) {
    for (const spec of CONTROL_CURVE_SPECS) {
      const pts = input.control_curves[spec.field];
      if (!pts || pts.length === 0) continue;
      const cleanPts: ControlPointInput[] = [];
      for (const pt of pts) {
        if (
          typeof pt?.tick !== "number" ||
          !Number.isInteger(pt.tick) ||
          pt.tick < 0 ||
          !checkIntRange(pt?.value, spec.min, spec.max)
        ) {
          issues.push({
            code: "invalid_tuning_parameter",
            message: `control_curves.${spec.field} のポイント (tick=${String(pt?.tick)}, value=${String(pt?.value)}) が範囲外です (tick>=0 整数, value ${spec.min}〜${spec.max})。`,
          });
        } else {
          cleanPts.push({ tick: pt.tick, value: pt.value });
        }
      }
      cleanPts.sort((a, b) => a.tick - b.tick);
      const dedupByTick = new Map<number, number>();
      for (const pt of cleanPts) {
        dedupByTick.set(pt.tick, pt.value);
      }
      const uniquePts = [...dedupByTick.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([tick, value]) => ({ tick, value }));
      if (uniquePts.length > 0) {
        resolvedCurves[spec.field] = uniquePts;
      }
    }
  }

  if (!Array.isArray(input.notes) || input.notes.length === 0) {
    issues.push({
      code: "empty_notes",
      message: "notes が空です。1つ以上の音符を指定してください。",
    });
    return {
      valid: false,
      bpm: input.bpm,
      timeSignature,
      tempoMap,
      explicitSinger,
      xsySinger,
      controlCurves: resolvedCurves,
      notes: [],
      issues,
      warnings,
    };
  }

  const indexedNotes = input.notes.map((n, index) => ({ n, index }));

  for (const { n, index: i } of indexedNotes) {
    if (typeof n.start !== "number" || !Number.isInteger(n.start)) {
      issues.push({
        code: "non_integer_tick",
        message: `notes[${i}]: start (${String(n.start)}) は整数tickである必要があります。`,
        note_index: i,
      });
    } else if (n.start < 0) {
      issues.push({
        code: "negative_start",
        message: `notes[${i}] (start=${n.start}): 負の開始位置は指定できません（歌い始めを 0 以上としてください）。`,
        note_index: i,
        start: n.start,
      });
    }

    if (typeof n.duration !== "number" || !Number.isInteger(n.duration)) {
      issues.push({
        code: "non_integer_tick",
        message: `notes[${i}] (start=${String(n.start)}): duration (${String(n.duration)}) は正の整数tickである必要があります。`,
        note_index: i,
        start: typeof n.start === "number" ? n.start : undefined,
      });
    } else if (n.duration <= 0) {
      issues.push({
        code: "invalid_duration",
        message: `notes[${i}] (start=${String(n.start)}): 長さ 0 以下の音符 (duration=${n.duration}) は指定できません。`,
        note_index: i,
        start: typeof n.start === "number" ? n.start : undefined,
      });
    }

    if (typeof n.pitch !== "number" || !Number.isInteger(n.pitch) || n.pitch < 0 || n.pitch > 127) {
      issues.push({
        code: "invalid_midi_pitch",
        message: `notes[${i}] (start=${String(n.start)}): MIDI音高 (${String(n.pitch)}) が範囲外です（0〜127の整数）。`,
        note_index: i,
        start: typeof n.start === "number" ? n.start : undefined,
      });
    } else if (n.pitch < 36 || n.pitch > 96) {
      warnings.push({
        code: "pitch_extreme_range",
        message: `notes[${i}] (start=${String(n.start)}, pitch=${n.pitch}): 初音ミク V4Xの実用音域外（MIDI 36〜96 / Yamaha表記 C1〜C6 外）の音高です。`,
        note_index: i,
        start: typeof n.start === "number" ? n.start : undefined,
      });
    }

    if (n.velocity !== undefined && !checkIntRange(n.velocity, 0, 127)) {
      issues.push({
        code: "invalid_tuning_parameter",
        message: `notes[${i}] (start=${String(n.start)}): velocity (${String(n.velocity)}) は 0〜127 の整数である必要があります。`,
        note_index: i,
        start: typeof n.start === "number" ? n.start : undefined,
      });
    }
  }

  const ordered = [...indexedNotes].sort((a, b) => {
    const sa = typeof a.n.start === "number" && Number.isFinite(a.n.start) ? a.n.start : 0;
    const sb = typeof b.n.start === "number" && Number.isFinite(b.n.start) ? b.n.start : 0;
    return sa - sb || a.index - b.index;
  });

  const userHasBri = Boolean(input.control_curves?.brightness && input.control_curves.brightness.length > 0);
  const userHasBre = Boolean(input.control_curves?.breathiness && input.control_curves.breathiness.length > 0);
  const userHasDyn = Boolean(input.control_curves?.dynamics && input.control_curves.dynamics.length > 0);
  const autoBriPts: ControlPointInput[] = [];
  const autoBrePts: ControlPointInput[] = [];
  const autoDynPts: ControlPointInput[] = [];

  let prevNoteHasVowel = false;
  let prevNoteEndTick: number | null = null;

  for (const { n, index: i } of ordered) {
    const lyricStr = typeof n.lyric === "string" ? n.lyric : "";
    const startVal = typeof n.start === "number" ? n.start : -1;
    const isContiguous = prevNoteEndTick !== null && Number.isInteger(n.start) && n.start === prevNoteEndTick;
    const canExtendVowel: boolean = prevNoteHasVowel && isContiguous;

    const lyricRes: LyricConversionOutcome =
      effectiveVoicebank.language === "en"
        ? {
            ...resolveEnglishLyric(lyricStr, i, startVal, canExtendVowel, n.phoneme),
            hasTrailingSokuon: false,
          }
        : resolveJapaneseLyric(lyricStr, i, startVal, canExtendVowel, n.phoneme);

    warnings.push(...lyricRes.warnings);

    const geomOk =
      typeof n.start === "number" &&
      Number.isInteger(n.start) &&
      n.start >= 0 &&
      typeof n.duration === "number" &&
      Number.isInteger(n.duration) &&
      n.duration > 0 &&
      typeof n.pitch === "number" &&
      Number.isInteger(n.pitch) &&
      n.pitch >= 0 &&
      n.pitch <= 127;

    const resolvedStyle = resolveNoteStyle(n, i, Boolean(lyricRes.hasTrailingSokuon), issues);
    let resolvedVelocity = n.velocity ?? 64;

    if (!lyricRes.ok && lyricRes.issue) {
      issues.push(lyricRes.issue);
      prevNoteHasVowel = false;
      prevNoteEndTick = geomOk ? n.start + n.duration : null;
    } else if (lyricRes.ok && lyricRes.normalizedLyric && lyricRes.phoneme) {
      prevNoteHasVowel = Boolean(lyricRes.continuesVowel);
      prevNoteEndTick = geomOk ? n.start + n.duration : null;

      let finalPhoneme = lyricRes.phoneme;
      let finalLocked = Boolean(lyricRes.phonemeLocked);

      // Map E.V.E.C. intent onto safe vsq4-native note/control parameters (avoiding .ppsf-only #2/#6 mute in .vsqx)
      if (n.evec && (n.evec.color || n.evec.consonant || n.evec.release)) {
        if (!effectiveVoicebank.supportsEvec) {
          warnings.push({
            code: "evec_ignored_non_evec_voicebank",
            message: `notes[${i}] (start=${startVal}): ボイスバンク ${effectiveVoicebank.name} は E.V.E.C. 非対応のため E.V.E.C. 指定を無視しました。`,
            note_index: i,
            start: startVal,
            lyric: n.lyric,
          });
        } else {
          const evRes = applyEvecToJapanesePhoneme(finalPhoneme, n.evec, true);
          if (!n.phoneme) {
            finalPhoneme = evRes.phoneme;
            if (evRes.locked) finalLocked = true;
          }
          if (evRes.applied) {
            if (n.velocity === undefined && evRes.velocityDefault !== undefined) {
              resolvedVelocity = evRes.velocityDefault;
            }
            if (n.accent === undefined && evRes.accentDefault !== undefined) {
              resolvedStyle.accent = evRes.accentDefault;
            }
            if (n.opening === undefined && evRes.openingDefault !== undefined) {
              resolvedStyle.opening = evRes.openingDefault;
            }
            if (n.decay === undefined && !lyricRes.hasTrailingSokuon && evRes.decayDefault !== undefined) {
              resolvedStyle.decay = evRes.decayDefault;
            }
            if (geomOk) {
              const endTick = n.start + n.duration;
              if (!userHasBri && evRes.brightnessHint !== undefined) {
                autoBriPts.push({ tick: n.start, value: evRes.brightnessHint }, { tick: endTick, value: 64 });
              }
              if (!userHasBre && evRes.breathinessHint !== undefined) {
                autoBrePts.push({ tick: n.start, value: evRes.breathinessHint }, { tick: endTick, value: 0 });
              }
              if (!userHasDyn && evRes.dynamicsHint !== undefined) {
                autoDynPts.push({ tick: n.start, value: evRes.dynamicsHint }, { tick: endTick, value: 64 });
              }
            }
            warnings.push({
              code: "evec_mapped_to_vsq4_controls",
              message: `notes[${i}] (start=${startVal}): VSQX標準インポート(0x0160)では .ppsf 固有の #2/#6 発音記号が無音化される実機検証結果に基づき、E.V.E.C. 指定 (${evRes.summaryLabel}) を vsq4 ネイティブ表現へマッピングしました。`,
              note_index: i,
              start: startVal,
              lyric: n.lyric,
            });
          }
        }
      }

      if (geomOk) {
        resolvedNotes.push({
          ...n,
          index: i,
          normalizedLyric: lyricRes.normalizedLyric,
          phoneme: finalPhoneme,
          phonemeLocked: finalLocked,
          resolvedVelocity,
          resolvedStyle,
        });
      }
    }
  }

  const dedupCurve = (pts: ControlPointInput[]): ControlPointInput[] => {
    const byTick = new Map<number, number>();
    for (const p of pts) {
      byTick.set(p.tick, p.value);
    }
    return [...byTick.entries()].sort((a, b) => a[0] - b[0]).map(([tick, value]) => ({ tick, value }));
  };
  if (!userHasBri && autoBriPts.length > 0) resolvedCurves.brightness = dedupCurve(autoBriPts);
  if (!userHasBre && autoBrePts.length > 0) resolvedCurves.breathiness = dedupCurve(autoBrePts);
  if (!userHasDyn && autoDynPts.length > 0) resolvedCurves.dynamics = dedupCurve(autoDynPts);

  // Second pass for Japanese contextual Hatsuon ("ん") assimilation across contiguous notes
  if (effectiveVoicebank.language === "ja") {
    for (let k = 0; k < resolvedNotes.length; k++) {
      const cur = resolvedNotes[k]!;
      if (cur.normalizedLyric === "ん" && !cur.phoneme) {
        continue;
      }
      const rawTrim = (cur.lyric ?? "").trim();
      const hadTrailingSokuon = rawTrim.endsWith("っ") || rawTrim.endsWith("ッ");
      if (cur.normalizedLyric === "ん" && !hadTrailingSokuon && input.notes[cur.index]?.phoneme === undefined) {
        const next = resolvedNotes[k + 1];
        const contiguous = Boolean(next && next.start === cur.start + cur.duration);
        const assimilated = assimilateHatsuonPhoneme(next?.phoneme, contiguous);
        if (assimilated !== "N\\") {
          cur.phoneme = assimilated;
          cur.phonemeLocked = true;
          warnings.push({
            code: "hatsuon_assimilated",
            message: `notes[${cur.index}] (start=${cur.start}): 後続子音に合わせて撥音「ん」を [${assimilated}] へ文脈同化しました。`,
            note_index: cur.index,
            start: cur.start,
            lyric: cur.lyric,
          });
        }
      }
    }
  }

  const geoNotes = ordered.filter(
    ({ n }) => Number.isInteger(n.start) && n.start >= 0 && Number.isInteger(n.duration) && n.duration > 0
  );
  for (let k = 1; k < geoNotes.length; k++) {
    const prev = geoNotes[k - 1]!;
    const curr = geoNotes[k]!;
    const prevEnd = prev.n.start + prev.n.duration;
    if (curr.n.start < prevEnd) {
      issues.push({
        code: "note_overlap",
        message: `notes[${prev.index}] ([${prev.n.start}, ${prevEnd})) と notes[${curr.index}] ([${curr.n.start}, ${curr.n.start + curr.n.duration})) が重複しています。単旋律のみ対応しています。`,
        note_index: curr.index,
        start: curr.n.start,
        lyric: curr.n.lyric,
      });
    }
  }

  return {
    valid: issues.length === 0,
    bpm: input.bpm,
    timeSignature,
    tempoMap,
    explicitSinger,
    xsySinger,
    controlCurves: resolvedCurves,
    notes: resolvedNotes,
    issues,
    warnings,
  };
}

export function computeDurationSecFromTempoMap(totalTicks: number, tempoMap: TempoEventInput[], fallbackBpm: number): number {
  if (totalTicks <= 0) return 0;
  const events = tempoMap.length > 0 ? [...tempoMap].sort((a, b) => a.tick - b.tick) : [{ tick: 0, bpm: fallbackBpm }];
  if (events[0]!.tick > 0) {
    events.unshift({ tick: 0, bpm: fallbackBpm });
  }
  let sec = 0;
  for (let i = 0; i < events.length; i++) {
    const segStart = events[i]!.tick;
    if (segStart >= totalTicks) break;
    const segEnd = i + 1 < events.length ? Math.min(totalTicks, events[i + 1]!.tick) : totalTicks;
    if (segEnd > segStart) {
      sec += ((segEnd - segStart) / TICKS_PER_QUARTER) * (60 / events[i]!.bpm);
    }
  }
  return Number(sec.toFixed(4));
}

interface SchemaTags {
  version: "vsq4" | "vsq3";
  posMes: string;
  nume: string;
  denomi: string;
  posTick: string;
  bpm: string;
  trackNum: string;
  trackName: string;
  part: string;
  duration: string;
  noteNum: string;
  velocity: string;
  lyric: string;
  phoneme: string;
  nStyle: string;
  styleAttr: string;
  vibPos: string;
  vibVal: string;
}

const VSQ4_TAGS: SchemaTags = {
  version: "vsq4",
  posMes: "m",
  nume: "nu",
  denomi: "de",
  posTick: "t",
  bpm: "v",
  trackNum: "tNo",
  trackName: "name",
  part: "vsPart",
  duration: "dur",
  noteNum: "n",
  velocity: "v",
  lyric: "y",
  phoneme: "p",
  nStyle: "nStyle",
  styleAttr: "v",
  vibPos: "p",
  vibVal: "v",
};

const VSQ3_TAGS: SchemaTags = {
  version: "vsq3",
  posMes: "posMes",
  nume: "nume",
  denomi: "denomi",
  posTick: "posTick",
  bpm: "bpm",
  trackNum: "vsTrackNo",
  trackName: "trackName",
  part: "musicalPart",
  duration: "durTick",
  noteNum: "noteNum",
  velocity: "velocity",
  lyric: "lyric",
  phoneme: "phnms",
  nStyle: "noteStyle",
  styleAttr: "attr",
  vibPos: "posNrm",
  vibVal: "elv",
};

function detectSchemaTags(xml: string): SchemaTags {
  if (xml.includes("http://www.yamaha.co.jp/vocaloid/schema/vsq4/")) {
    return VSQ4_TAGS;
  }
  if (xml.includes("http://www.yamaha.co.jp/vocaloid/schema/vsq3/")) {
    return VSQ3_TAGS;
  }
  throw new Error("Unsupported VSQX XML schema: expected vsq4 or vsq3 namespace.");
}

function unwrapXmlValue(raw: string): string {
  const trimmed = raw.trim();
  const cdataMatch = /^<!\[CDATA\[([\s\S]*?)\]\]>$/.exec(trimmed);
  if (cdataMatch) {
    return cdataMatch[1] ?? "";
  }
  return trimmed
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function extractFirstTagBody(xml: string, tag: string): string | null {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`);
  const m = re.exec(xml);
  return m ? (m[1] ?? "") : null;
}

function extractAllTagBlocks(xml: string, tag: string): Array<{ attrs: string; body: string; full: string }> {
  const re = new RegExp(`<${tag}(\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "g");
  const out: Array<{ attrs: string; body: string; full: string }> = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    out.push({ attrs: m[1] ?? "", body: m[2] ?? "", full: m[0] });
  }
  return out;
}

function safeCdata(text: string): string {
  const sanitized = text.replace(/\]\]>/g, "");
  return `<![CDATA[${sanitized}]]>`;
}

export function parseVsqx(xml: string): ParsedVsqxSummary {
  const tags = detectSchemaTags(xml);

  const vender = unwrapXmlValue(extractFirstTagBody(xml, "vender") ?? "");
  const editorVersion = unwrapXmlValue(extractFirstTagBody(xml, "version") ?? "");

  const bsTag = tags.version === "vsq4" ? "bs" : "vBS";
  const pcTag = tags.version === "vsq4" ? "pc" : "vPC";
  const voiceTableBody = extractFirstTagBody(xml, "vVoiceTable") ?? "";
  const voiceEntries = extractAllTagBlocks(voiceTableBody, "vVoice").map((vb) => {
    const id2Raw = extractFirstTagBody(vb.body, tags.version === "vsq4" ? "id2" : "compID2");
    const id2Val = id2Raw ? unwrapXmlValue(id2Raw) : undefined;
    return {
      bs: Number(unwrapXmlValue(extractFirstTagBody(vb.body, bsTag) ?? "0")),
      pc: Number(unwrapXmlValue(extractFirstTagBody(vb.body, pcTag) ?? "0")),
      id: unwrapXmlValue(extractFirstTagBody(vb.body, tags.version === "vsq4" ? "id" : "compID") ?? ""),
      name: unwrapXmlValue(extractFirstTagBody(vb.body, tags.version === "vsq4" ? "name" : "vVoiceName") ?? ""),
      ...(id2Val ? { id2: id2Val } : {}),
    };
  });

  const masterBody = extractFirstTagBody(xml, "masterTrack");
  if (!masterBody) {
    throw new Error("Malformed VSQX: <masterTrack> not found.");
  }

  const resolution = Number(unwrapXmlValue(extractFirstTagBody(masterBody, "resolution") ?? "480"));
  const preMeasureRaw = Number(unwrapXmlValue(extractFirstTagBody(masterBody, "preMeasure") ?? "4"));
  const preMeasure = Number.isInteger(preMeasureRaw) && preMeasureRaw >= 0 ? preMeasureRaw : 4;

  const timeSigs = extractAllTagBlocks(masterBody, "timeSig");
  const firstTsBody = timeSigs[0]?.body ?? "";
  const numerator = Number(unwrapXmlValue(extractFirstTagBody(firstTsBody, tags.nume) ?? "4"));
  const denominator = Number(unwrapXmlValue(extractFirstTagBody(firstTsBody, tags.denomi) ?? "4"));

  const ticksPerMeasure = Math.round(resolution * 4 * (numerator / denominator));
  const preMeasureTicks = preMeasure * ticksPerMeasure;

  const tempos = extractAllTagBlocks(masterBody, "tempo");
  const parsedTempoMap: TempoEventInput[] = tempos.map((tb) => {
    const rawTick = Number(unwrapXmlValue(extractFirstTagBody(tb.body, tags.posTick) ?? "0"));
    const rawVal = Number(unwrapXmlValue(extractFirstTagBody(tb.body, tags.bpm) ?? "12000"));
    const relTick = Math.max(0, rawTick - preMeasureTicks);
    return { tick: relTick, bpm: rawVal / 100 };
  });
  const firstTempoBody = tempos[0]?.body ?? "";
  const rawBpm = Number(unwrapXmlValue(extractFirstTagBody(firstTempoBody, tags.bpm) ?? "12000"));
  const bpm = rawBpm / 100;

  const firstTrackBody = extractFirstTagBody(xml, "vsTrack");
  if (!firstTrackBody) {
    throw new Error("Malformed VSQX: <vsTrack> not found.");
  }

  const firstPartBody = extractFirstTagBody(firstTrackBody, tags.part);
  if (!firstPartBody) {
    throw new Error(`Malformed VSQX: <${tags.part}> not found in <vsTrack>.`);
  }

  const partSingerBody = extractFirstTagBody(firstPartBody, "singer");
  let activeSinger: ParsedVsqxSummary["singer"] = voiceEntries[0] ?? { bs: 0, pc: 0, id: "", name: "" };
  if (partSingerBody) {
    const pBs = Number(unwrapXmlValue(extractFirstTagBody(partSingerBody, bsTag) ?? "0"));
    const pPc = Number(unwrapXmlValue(extractFirstTagBody(partSingerBody, pcTag) ?? "0"));
    const matched = voiceEntries.find((ve) => ve.bs === pBs && ve.pc === pPc);
    if (matched) {
      activeSinger = matched;
    }
  }

  const firstNotePos = firstPartBody.indexOf("<note");
  const firstCcPos = firstPartBody.indexOf(tags.version === "vsq4" ? "<cc>" : "<mCtrl>");
  const headerCut = [firstNotePos, firstCcPos].filter((p) => p >= 0).reduce((a, b) => Math.min(a, b), firstPartBody.length);
  const partHeader = firstPartBody.slice(0, headerCut);
  const partStartTick = Number(unwrapXmlValue(extractFirstTagBody(partHeader, tags.posTick) ?? String(preMeasureTicks)));
  const partPlayTimeTicks = Number(unwrapXmlValue(extractFirstTagBody(partHeader, "playTime") ?? "0"));
  const partTickOffset = partStartTick - preMeasureTicks;

  // Parse part-level control curves (<cc> in vsq4, <mCtrl> in vsq3), excluding <cc> inside <note><nStyle><seq>
  const partPreNotes = firstNotePos >= 0 ? firstPartBody.slice(0, firstNotePos) : firstPartBody;
  const ccTag = tags.version === "vsq4" ? "cc" : "mCtrl";
  const ccBlocks = extractAllTagBlocks(partPreNotes, ccTag);
  const controlCurves: Record<string, ControlPointInput[]> = {};
  for (const cb of ccBlocks) {
    const tVal = Number(unwrapXmlValue(extractFirstTagBody(cb.body, tags.posTick) ?? "0"));
    const vBlocks = extractAllTagBlocks(cb.body, tags.styleAttr);
    const vb = vBlocks[0];
    if (!vb) continue;
    const idMatch = /\bid\s*=\s*["']([^"']+)["']/.exec(vb.attrs);
    const code = idMatch?.[1] ?? "";
    const curveField = CODE_TO_CURVE_FIELD[code];
    const key = curveField ?? code;
    const val = Number(unwrapXmlValue(vb.body));
    if (!controlCurves[key]) controlCurves[key] = [];
    controlCurves[key]!.push({ tick: tVal + partTickOffset, value: val });
  }

  const noteBlocks = extractAllTagBlocks(firstPartBody, "note");
  const notes: ParsedVsqxNote[] = noteBlocks.map((nb, idx) => {
    const rawPartTick = Number(unwrapXmlValue(extractFirstTagBody(nb.body, tags.posTick) ?? "0"));
    const duration = Number(unwrapXmlValue(extractFirstTagBody(nb.body, tags.duration) ?? "0"));
    const pitch = Number(unwrapXmlValue(extractFirstTagBody(nb.body, tags.noteNum) ?? "60"));
    const velocity = Number(unwrapXmlValue(extractFirstTagBody(nb.body, tags.velocity) ?? "64"));
    const lyric = unwrapXmlValue(extractFirstTagBody(nb.body, tags.lyric) ?? "");
    const phonemeBlocks = extractAllTagBlocks(nb.body, tags.phoneme);
    const phBlock = phonemeBlocks[0];
    const phoneme = phBlock ? unwrapXmlValue(phBlock.body) : "";
    const phonemeLocked = phBlock ? /\block\s*=\s*["']1["']/.test(phBlock.attrs) : false;

    const nsBody = extractFirstTagBody(nb.body, tags.nStyle) ?? "";
    const style: Partial<ResolvedNoteStyle> = {};
    if (nsBody) {
      for (const ab of extractAllTagBlocks(nsBody, tags.styleAttr)) {
        const idm = /\bid\s*=\s*["']([^"']+)["']/.exec(ab.attrs);
        if (!idm) continue;
        const num = Number(unwrapXmlValue(ab.body));
        const aid = idm[1];
        if (aid === "accent") style.accent = num;
        else if (aid === "bendDep") style.bendDep = num;
        else if (aid === "bendLen") style.bendLen = num;
        else if (aid === "decay") style.decay = num;
        else if (aid === "fallPort") style.fallPort = num ? 1 : 0;
        else if (aid === "opening") style.opening = num;
        else if (aid === "risePort") style.risePort = num ? 1 : 0;
        else if (aid === "vibLen") style.vibLen = num;
        else if (aid === "vibType") style.vibType = num;
      }
      for (const sb of extractAllTagBlocks(nsBody, tags.version === "vsq4" ? "seq" : "seqAttr")) {
        const sid = /\bid\s*=\s*["']([^"']+)["']/.exec(sb.attrs)?.[1];
        const elemTag = tags.version === "vsq4" ? "cc" : "elem";
        const pts: VibratoCurvePoint[] = extractAllTagBlocks(sb.body, elemTag).map((eb) => ({
          pos: Number(unwrapXmlValue(extractFirstTagBody(eb.body, tags.vibPos) ?? "0")),
          value: Number(unwrapXmlValue(extractFirstTagBody(eb.body, tags.vibVal) ?? "0")),
        }));
        if (sid === "vibDep") style.vibDep = pts;
        else if (sid === "vibRate") style.vibRate = pts;
      }
    }

    return {
      index: idx,
      start: rawPartTick + partTickOffset,
      rawPartTick,
      duration,
      pitch,
      velocity,
      lyric,
      phoneme,
      phonemeLocked,
      style,
    };
  });

  return {
    schemaVersion: tags.version,
    vender,
    editorVersion,
    singer: activeSinger,
    resolution,
    preMeasure,
    preMeasureTicks,
    timeSignature: { numerator, denominator },
    bpm,
    tempoMap: parsedTempoMap,
    partStartTick,
    partPlayTimeTicks,
    ...(Object.keys(controlCurves).length > 0 ? { controlCurves } : {}),
    notes,
  };
}

export interface GenerateVsqxOptions {
  templateXml?: string;
  tailMarginMeasures?: number;
  timeSignature?: TimeSignatureInput;
  tempoMap?: TempoEventInput[];
  explicitSinger?: InstalledMikuVoicebank;
  xsySinger?: InstalledMikuVoicebank;
  controlCurves?: VocalControlCurvesInput;
  warningsOut?: ScoreWarning[];
}

export interface GeneratedVsqxArtifact {
  xml: string;
  summary: ParsedVsqxSummary;
  singingTicks: number;
  singingDurationSec: number;
  regionDurationSec: number;
}

function parseBaselineNoteStyleDefaults(rawNStyleBody: string | null, tags: SchemaTags): Omit<ResolvedNoteStyle, "vibDep" | "vibRate"> {
  const defaults: Omit<ResolvedNoteStyle, "vibDep" | "vibRate"> = {
    accent: 50,
    bendDep: 8,
    bendLen: 0,
    decay: 50,
    fallPort: 0,
    opening: 127,
    risePort: 0,
    vibLen: 0,
    vibType: 0,
  };
  if (!rawNStyleBody) return defaults;
  for (const ab of extractAllTagBlocks(rawNStyleBody, tags.styleAttr)) {
    const idm = /\bid\s*=\s*["']([^"']+)["']/.exec(ab.attrs);
    if (!idm) continue;
    const val = Number(unwrapXmlValue(ab.body));
    if (!Number.isFinite(val)) continue;
    switch (idm[1]) {
      case "accent": defaults.accent = val; break;
      case "bendDep": defaults.bendDep = val; break;
      case "bendLen": defaults.bendLen = val; break;
      case "decay": defaults.decay = val; break;
      case "fallPort": defaults.fallPort = val ? 1 : 0; break;
      case "opening": defaults.opening = val; break;
      case "risePort": defaults.risePort = val ? 1 : 0; break;
      case "vibLen": defaults.vibLen = val; break;
      case "vibType": defaults.vibType = val; break;
    }
  }
  return defaults;
}

function renderNoteStyleXml(
  note: ResolvedVocalNote,
  baselineDefaults: Omit<ResolvedNoteStyle, "vibDep" | "vibRate">,
  tags: SchemaTags
): string {
  const st = note.resolvedStyle;
  // Inherit baseline defaults only for fields neither the caller nor E.V.E.C./sokuon shaping overrode
  const accent = (note.accent !== undefined || st.accent !== 50) ? st.accent : baselineDefaults.accent;
  const bendDep = note.bend_depth !== undefined ? st.bendDep : baselineDefaults.bendDep;
  const bendLen = note.bend_length !== undefined ? st.bendLen : baselineDefaults.bendLen;
  const decay = (note.decay !== undefined || st.decay !== 50) ? st.decay : baselineDefaults.decay;
  const fallPort = note.fall_portamento !== undefined ? st.fallPort : baselineDefaults.fallPort;
  const opening = (note.opening !== undefined || st.opening !== 127) ? st.opening : baselineDefaults.opening;
  const risePort = note.rise_portamento !== undefined ? st.risePort : baselineDefaults.risePort;
  const vibLen = note.vibrato !== undefined ? st.vibLen : baselineDefaults.vibLen;
  const vibType = note.vibrato !== undefined ? st.vibType : baselineDefaults.vibType;

  const aTag = tags.styleAttr;
  const lines = [
    `\t\t\t\t<${tags.nStyle}>`,
    `\t\t\t\t\t<${aTag} id="accent">${accent}</${aTag}>`,
    `\t\t\t\t\t<${aTag} id="bendDep">${bendDep}</${aTag}>`,
    `\t\t\t\t\t<${aTag} id="bendLen">${bendLen}</${aTag}>`,
    `\t\t\t\t\t<${aTag} id="decay">${decay}</${aTag}>`,
    `\t\t\t\t\t<${aTag} id="fallPort">${fallPort}</${aTag}>`,
    `\t\t\t\t\t<${aTag} id="opening">${opening}</${aTag}>`,
    `\t\t\t\t\t<${aTag} id="risePort">${risePort}</${aTag}>`,
    `\t\t\t\t\t<${aTag} id="vibLen">${vibLen}</${aTag}>`,
    `\t\t\t\t\t<${aTag} id="vibType">${vibType}</${aTag}>`,
  ];

  if (vibType > 0 && vibLen > 0) {
    const seqTag = tags.version === "vsq4" ? "seq" : "seqAttr";
    const elemTag = tags.version === "vsq4" ? "cc" : "elem";
    if (st.vibDep.length > 0) {
      lines.push(`\t\t\t\t\t<${seqTag} id="vibDep">`);
      for (const pt of st.vibDep) {
        lines.push(`\t\t\t\t\t\t<${elemTag}><${tags.vibPos}>${pt.pos}</${tags.vibPos}><${tags.vibVal}>${pt.value}</${tags.vibVal}></${elemTag}>`);
      }
      lines.push(`\t\t\t\t\t</${seqTag}>`);
    }
    if (st.vibRate.length > 0) {
      lines.push(`\t\t\t\t\t<${seqTag} id="vibRate">`);
      for (const pt of st.vibRate) {
        lines.push(`\t\t\t\t\t\t<${elemTag}><${tags.vibPos}>${pt.pos}</${tags.vibPos}><${tags.vibVal}>${pt.value}</${tags.vibVal}></${elemTag}>`);
      }
      lines.push(`\t\t\t\t\t</${seqTag}>`);
    }
  }

  lines.push(`\t\t\t\t</${tags.nStyle}>`);
  return lines.join("\n");
}

function buildVVoiceTableXml(
  tags: SchemaTags,
  primary: { bs: number; pc: number; id: string; name: string },
  xsy?: InstalledMikuVoicebank
): string {
  if (tags.version === "vsq4") {
    const lines = [
      "<vVoiceTable>",
      "\t\t<vVoice>",
      `\t\t\t<bs>${primary.bs}</bs>`,
      `\t\t\t<pc>${primary.pc}</pc>`,
      `\t\t\t<id>${safeCdata(primary.id)}</id>`,
      `\t\t\t<name>${safeCdata(primary.name)}</name>`,
      "\t\t\t<vPrm>",
      "\t\t\t\t<bre>0</bre>",
      "\t\t\t\t<bri>0</bri>",
      "\t\t\t\t<cle>0</cle>",
      "\t\t\t\t<gen>0</gen>",
      "\t\t\t\t<ope>0</ope>",
      "\t\t\t</vPrm>",
    ];
    if (xsy) {
      lines.push(`\t\t\t<id2>${safeCdata(xsy.id)}</id2>`);
      lines.push("\t\t\t<vPrm2>");
      lines.push("\t\t\t\t<bre>0</bre>");
      lines.push("\t\t\t\t<bri>0</bri>");
      lines.push("\t\t\t\t<cle>0</cle>");
      lines.push("\t\t\t\t<gen>0</gen>");
      lines.push("\t\t\t\t<ope>0</ope>");
      lines.push("\t\t\t\t<vol>0</vol>");
      lines.push("\t\t\t</vPrm2>");
    }
    lines.push("\t\t</vVoice>");
    lines.push("\t</vVoiceTable>");
    return lines.join("\n");
  }
  return [
    "<vVoiceTable>",
    "\t\t<vVoice>",
    `\t\t\t<vBS>${primary.bs}</vBS>`,
    `\t\t\t<vPC>${primary.pc}</vPC>`,
    `\t\t\t<compID>${safeCdata(primary.id)}</compID>`,
    `\t\t\t<vVoiceName>${safeCdata(primary.name)}</vVoiceName>`,
    "\t\t\t<vVoiceParam>",
    "\t\t\t\t<bre>0</bre>",
    "\t\t\t\t<bri>0</bri>",
    "\t\t\t\t<cle>0</cle>",
    "\t\t\t\t<gen>0</gen>",
    "\t\t\t\t<ope>0</ope>",
    "\t\t\t</vVoiceParam>",
    "\t\t</vVoice>",
    "\t</vVoiceTable>",
  ].join("\n");
}

export function generateVsqxFromResolved(
  bpm: number,
  notes: ResolvedVocalNote[],
  options: GenerateVsqxOptions = {}
): GeneratedVsqxArtifact {
  const templateXml = options.templateXml ?? BUILTIN_VSQ4_TEMPLATE;
  const tags = detectSchemaTags(templateXml);
  const baselineSummary = parseVsqx(templateXml);

  if (baselineSummary.resolution !== TICKS_PER_QUARTER) {
    throw new Error(`Baseline VSQX resolution is ${baselineSummary.resolution}; expected ${TICKS_PER_QUARTER}.`);
  }

  if (notes.length === 0) {
    throw new Error("generateVsqxFromResolved requires at least one note.");
  }
  const sortedNotes = [...notes].sort((a, b) => a.start - b.start || a.index - b.index);

  const preMeasure = Math.max(0, baselineSummary.preMeasure);
  const numerator = options.timeSignature?.numerator ?? 4;
  const denominator = options.timeSignature?.denominator ?? 4;
  const ticksPerMeasure = Math.round(TICKS_PER_QUARTER * 4 * (numerator / denominator));
  const preMeasureTicks = preMeasure * ticksPerMeasure;

  const lastNote = sortedNotes[sortedNotes.length - 1]!;
  const singingTicks = lastNote.start + lastNote.duration;
  const tailMeasures = options.tailMarginMeasures ?? DEFAULT_TAIL_MARGIN_MEASURES;
  const neededMeasures = Math.max(1, Math.ceil(singingTicks / ticksPerMeasure)) + Math.max(0, tailMeasures);
  const partPlayTimeTicks = neededMeasures * ticksPerMeasure;

  const tempoEvents: TempoEventInput[] =
    options.tempoMap && options.tempoMap.length > 0 ? options.tempoMap : [{ tick: 0, bpm }];

  const masterMatch = /<masterTrack>([\s\S]*?)<\/masterTrack>/.exec(templateXml);
  if (!masterMatch) {
    throw new Error("Baseline VSQX missing <masterTrack>.");
  }
  const origMaster = masterMatch[1] ?? "";
  const seqNameBlock = extractAllTagBlocks(origMaster, "seqName")[0]?.full ?? "<seqName><![CDATA[PiaproMcpSeq]]></seqName>";
  const commentBlock = extractAllTagBlocks(origMaster, "comment")[0]?.full ?? "<comment><![CDATA[Generated by piapro-v4x-mcp]]></comment>";

  const newTimeSig =
    tags.version === "vsq4"
      ? `<timeSig><m>0</m><nu>${numerator}</nu><de>${denominator}</de></timeSig>`
      : `<timeSig><posMes>0</posMes><nume>${numerator}</nume><denomi>${denominator}</denomi></timeSig>`;

  const renderedTempos = tempoEvents
    .map((te, idx) => {
      // Event at tick 0 goes at master tick 0; subsequent tempo changes occur at preMeasureTicks + te.tick
      const masterTick = idx === 0 && te.tick === 0 ? 0 : preMeasureTicks + te.tick;
      const scaled = Math.round(te.bpm * 100);
      return tags.version === "vsq4"
        ? `\t\t<tempo><t>${masterTick}</t><v>${scaled}</v></tempo>`
        : `\t\t<tempo><posTick>${masterTick}</posTick><bpm>${scaled}</bpm></tempo>`;
    })
    .join("\n");

  const newMasterTrack = [
    "<masterTrack>",
    `\t\t${seqNameBlock}`,
    `\t\t${commentBlock}`,
    `\t\t<resolution>${TICKS_PER_QUARTER}</resolution>`,
    `\t\t<preMeasure>${preMeasure}</preMeasure>`,
    `\t\t${newTimeSig}`,
    renderedTempos,
    "\t</masterTrack>",
  ].join("\n");

  let updatedXml = templateXml.replace(/<masterTrack>[\s\S]*?<\/masterTrack>/, () => newMasterTrack);

  // Update <vVoiceTable> ONLY when explicitSinger or xsySinger is provided (preserving custom baseline compID otherwise!)
  const activeSingerInfo = options.explicitSinger
    ? {
        bs: options.explicitSinger.bs,
        pc: options.explicitSinger.pc,
        id: options.explicitSinger.id,
        name: options.explicitSinger.name,
      }
    : baselineSummary.singer;

  if (options.xsySinger && tags.version === "vsq3") {
    options.warningsOut?.push({
      code: "vsq3_v4_curve_dropped",
      message: "テンプレートが vsq3 形式のため VOCALOID4 クロスシンセシス副歌手 (<id2>) は出力されません。",
    });
  }
  if (options.explicitSinger || options.xsySinger) {
    const newVoiceTable = buildVVoiceTableXml(tags, activeSingerInfo, options.xsySinger);
    updatedXml = updatedXml.replace(/<vVoiceTable>[\s\S]*?<\/vVoiceTable>/, () => newVoiceTable);
  }

  const mixerMatch = /<mixer>([\s\S]*?)<\/mixer>/.exec(updatedXml);
  if (mixerMatch) {
    let seenUnit = false;
    const cleanedMixer = (mixerMatch[1] ?? "").replace(/\s*<vsUnit>[\s\S]*?<\/vsUnit>/g, (m) => {
      if (!seenUnit) {
        seenUnit = true;
        return m;
      }
      return "";
    });
    updatedXml = updatedXml.replace(/<mixer>[\s\S]*?<\/mixer>/, () => `<mixer>${cleanedMixer}</mixer>`);
  }

  const trackMatch = /<vsTrack>([\s\S]*?)<\/vsTrack>/.exec(updatedXml);
  if (!trackMatch) {
    throw new Error("Baseline VSQX missing <vsTrack>.");
  }
  const origTrackBody = trackMatch[1] ?? "";
  const partRe = new RegExp(`<${tags.part}>([\\s\\S]*?)<\\/${tags.part}>`);
  const partMatch = partRe.exec(origTrackBody);
  if (!partMatch) {
    throw new Error(`Baseline VSQX missing <${tags.part}>.`);
  }
  const origPartBody = partMatch[1] ?? "";

  const partNameTag = tags.version === "vsq4" ? "name" : "partName";
  const partNameBlock =
    extractAllTagBlocks(origPartBody, partNameTag)[0]?.full ??
    `<${partNameTag}>${safeCdata("VocalPart")}</${partNameTag}>`;
  const partCommentBlock =
    extractAllTagBlocks(origPartBody, "comment")[0]?.full ??
    `<comment>${safeCdata("Generated Vocal Part")}</comment>`;
  const sPlugTag = tags.version === "vsq4" ? "sPlug" : "stylePlugin";
  const sPlugBlock = extractAllTagBlocks(origPartBody, sPlugTag)[0]?.full ?? "";
  const pStyleTag = tags.version === "vsq4" ? "pStyle" : "partStyle";
  const pStyleBlock = extractAllTagBlocks(origPartBody, pStyleTag)[0]?.full ?? "";

  const singerBlock = options.explicitSinger
    ? tags.version === "vsq4"
      ? `<singer><t>0</t><bs>${activeSingerInfo.bs}</bs><pc>${activeSingerInfo.pc}</pc></singer>`
      : `<singer><posTick>0</posTick><vBS>${activeSingerInfo.bs}</vBS><vPC>${activeSingerInfo.pc}</vPC></singer>`
    : extractAllTagBlocks(origPartBody, "singer")[0]?.full ??
      (tags.version === "vsq4"
        ? `<singer><t>0</t><bs>${baselineSummary.singer.bs}</bs><pc>${baselineSummary.singer.pc}</pc></singer>`
        : `<singer><posTick>0</posTick><vBS>${baselineSummary.singer.bs}</vBS><vPC>${baselineSummary.singer.pc}</vPC></singer>`);

  const firstOrigNoteBody = extractAllTagBlocks(origPartBody, "note")[0]?.body ?? "";
  const origNStyleBody = extractFirstTagBody(firstOrigNoteBody, tags.nStyle);
  const baselineStyleDefaults = parseBaselineNoteStyleDefaults(origNStyleBody, tags);
  const planeBlock = extractAllTagBlocks(origPartBody, "plane")[0]?.full ?? (tags.version === "vsq4" ? "<plane>0</plane>" : "");

  // Render <cc> control curves sorted chronologically by tick (PPS.dll XSLT specification)
  const ccEntries: Array<{ tick: number; order: number; code: string; value: number }> = [];
  if (options.controlCurves) {
    CONTROL_CURVE_SPECS.forEach((spec, specIdx) => {
      const pts = options.controlCurves?.[spec.field];
      if (!pts || pts.length === 0) return;
      if (spec.v4Only && tags.version === "vsq3") {
        options.warningsOut?.push({
          code: "vsq3_v4_curve_dropped",
          message: `テンプレートが vsq3 形式のため VOCALOID4 専用カーブ (${spec.field} / id="${spec.code}") をスキップしました。`,
        });
        return;
      }
      for (const pt of pts) {
        ccEntries.push({ tick: pt.tick, order: specIdx, code: spec.code, value: pt.value });
      }
    });
  }
  ccEntries.sort((a, b) => a.tick - b.tick || a.order - b.order);

  const renderedCcs = ccEntries
    .map((ce) =>
      tags.version === "vsq4"
        ? `\t\t\t<cc><t>${ce.tick}</t><v id="${ce.code}">${ce.value}</v></cc>`
        : `\t\t\t<mCtrl><posTick>${ce.tick}</posTick><attr id="${ce.code}">${ce.value}</attr></mCtrl>`
    )
    .join("\n");

  const renderedNotes = sortedNotes
    .map((n) => {
      const lockAttr = n.phonemeLocked ? ' lock="1"' : "";
      return [
        "\t\t\t<note>",
        `\t\t\t\t<${tags.posTick}>${n.start}</${tags.posTick}>`,
        `\t\t\t\t<${tags.duration}>${n.duration}</${tags.duration}>`,
        `\t\t\t\t<${tags.noteNum}>${n.pitch}</${tags.noteNum}>`,
        `\t\t\t\t<${tags.velocity}>${n.resolvedVelocity ?? 64}</${tags.velocity}>`,
        `\t\t\t\t<${tags.lyric}>${safeCdata(n.normalizedLyric)}</${tags.lyric}>`,
        `\t\t\t\t<${tags.phoneme}${lockAttr}>${safeCdata(n.phoneme)}</${tags.phoneme}>`,
        renderNoteStyleXml(n, baselineStyleDefaults, tags),
        "\t\t\t</note>",
      ].join("\n");
    })
    .join("\n");

  const newPartLines = [
    `<${tags.part}>`,
    `\t\t\t<${tags.posTick}>${preMeasureTicks}</${tags.posTick}>`,
    `\t\t\t<playTime>${partPlayTimeTicks}</playTime>`,
    `\t\t\t${partNameBlock}`,
    `\t\t\t${partCommentBlock}`,
  ];
  if (sPlugBlock) newPartLines.push(`\t\t\t${sPlugBlock}`);
  if (pStyleBlock) newPartLines.push(`\t\t\t${pStyleBlock}`);
  if (singerBlock) newPartLines.push(`\t\t\t${singerBlock}`);
  if (renderedCcs) newPartLines.push(renderedCcs);
  newPartLines.push(renderedNotes);
  if (planeBlock) newPartLines.push(`\t\t\t${planeBlock}`);
  newPartLines.push(`\t\t</${tags.part}>`);

  const trackNoBlock = `<${tags.trackNum}>0</${tags.trackNum}>`;
  const trackNameBlock = options.explicitSinger
    ? `<${tags.trackName}>${safeCdata(options.explicitSinger.name)}</${tags.trackName}>`
    : extractAllTagBlocks(origTrackBody, tags.trackName)[0]?.full ??
      `<${tags.trackName}>${safeCdata("MIKU_V4X")}</${tags.trackName}>`;
  const trackCommentBlock =
    extractAllTagBlocks(origTrackBody, "comment")[0]?.full ?? `<comment>${safeCdata("Track")}</comment>`;

  const newTrack = [
    "<vsTrack>",
    `\t\t${trackNoBlock}`,
    `\t\t${trackNameBlock}`,
    `\t\t${trackCommentBlock}`,
    `\t\t${newPartLines.join("\n")}`,
    "\t</vsTrack>",
  ].join("\n");

  let replacedFirstTrack = false;
  updatedXml = updatedXml.replace(/\s*<vsTrack>[\s\S]*?<\/vsTrack>/g, () => {
    if (!replacedFirstTrack) {
      replacedFirstTrack = true;
      return `\n\t${newTrack}`;
    }
    return "";
  });

  const summary = parseVsqx(updatedXml);
  const singingDurationSec = computeDurationSecFromTempoMap(singingTicks, tempoEvents, bpm);
  const regionDurationSec = computeDurationSecFromTempoMap(partPlayTimeTicks, tempoEvents, bpm);

  return {
    xml: updatedXml,
    summary,
    singingTicks,
    singingDurationSec,
    regionDurationSec,
  };
}

export interface VsqxDiffReport {
  schemaMatch: boolean;
  singerMatch: boolean;
  bpmA: number;
  bpmB: number;
  preMeasureA: number;
  preMeasureB: number;
  noteCountA: number;
  noteCountB: number;
  noteDifferences: Array<{
    index: number;
    a?: { start: number; duration: number; pitch: number; lyric: string; phoneme: string };
    b?: { start: number; duration: number; pitch: number; lyric: string; phoneme: string };
    changedFields: string[];
  }>;
}

export function diffVsqx(xmlA: string, xmlB: string): VsqxDiffReport {
  const a = parseVsqx(xmlA);
  const b = parseVsqx(xmlB);
  const maxLen = Math.max(a.notes.length, b.notes.length);
  const diffs: VsqxDiffReport["noteDifferences"] = [];

  for (let i = 0; i < maxLen; i++) {
    const na = a.notes[i];
    const nb = b.notes[i];
    const changed: string[] = [];
    if (!na || !nb) {
      changed.push("presence");
    } else {
      if (na.start !== nb.start) changed.push("start");
      if (na.duration !== nb.duration) changed.push("duration");
      if (na.pitch !== nb.pitch) changed.push("pitch");
      if (na.lyric !== nb.lyric) changed.push("lyric");
      if (na.phoneme !== nb.phoneme) changed.push("phoneme");
    }
    if (changed.length > 0) {
      diffs.push({
        index: i,
        a: na ? { start: na.start, duration: na.start !== undefined ? na.duration : 0, pitch: na.pitch, lyric: na.lyric, phoneme: na.phoneme } : undefined,
        b: nb ? { start: nb.start, duration: nb.duration, pitch: nb.pitch, lyric: nb.lyric, phoneme: nb.phoneme } : undefined,
        changedFields: changed,
      });
    }
  }

  return {
    schemaMatch: a.schemaVersion === b.schemaVersion,
    singerMatch: a.singer.id === b.singer.id && a.singer.name === b.singer.name,
    bpmA: a.bpm,
    bpmB: b.bpm,
    preMeasureA: a.preMeasure,
    preMeasureB: b.preMeasure,
    noteCountA: a.notes.length,
    noteCountB: b.notes.length,
    noteDifferences: diffs,
  };
}
