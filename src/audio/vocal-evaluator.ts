import { decodeWavMonoSamples } from "./wav.js";
import type { ControlPointInput, VocalControlCurvesInput, VocalNoteInput, VocalScoreInput } from "../types.js";
import { computeDurationSecFromTempoMap, TICKS_PER_QUARTER } from "../vsqx/converter.js";

export interface EvaluatedNoteMetrics {
  index: number;
  lyric: string;
  targetMidi: number;
  expectedStartSec: number;
  expectedEndSec: number;
  detectedOnsetSec: number | null;
  onsetOffsetMs: number | null;
  voicedFrameRatio: number;
  medianF0Hz: number | null;
  medianCentsOffset: number | null;
  rmsDbfs: number;
  vibratoDepthCents: number;
  vibratoRateHz: number | null;
  flags: string[];
}

export interface VocalEvaluationReport {
  sampleRate: number;
  durationSec: number;
  peakDbfs: number;
  rmsDbfs: number;
  clippedSamples: number;
  alignmentOffsetSec: number;
  overallVoicedRatio: number;
  meanAbsCentsError: number;
  maxAbsCentsError: number;
  meanAbsOnsetOffsetMs: number;
  dropoutNoteCount: number;
  vocalToBackingPresenceDb?: number;
  qualityScore: number; // 0..100 composite objective score
  recommendations: string[];
  notes: EvaluatedNoteMetrics[];
}

function linearToDb(x: number): number {
  return x <= 1e-12 ? -120 : 20 * Math.log10(x);
}

function hzToMidi(hz: number): number {
  return 69 + 12 * Math.log2(hz / 440);
}

function median(vals: number[]): number {
  if (vals.length === 0) return 0;
  const s = [...vals].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 !== 0 ? s[mid]! : 0.5 * (s[mid - 1]! + s[mid]!);
}

/**
 * YIN CMND F0 estimator on a single frame with parabolic interpolation.
 */
function estimateYinFrameF0(
  samples: Float64Array,
  startSample: number,
  windowSize: number,
  sr: number,
  minHz = 75,
  maxHz = 1100,
  threshold = 0.16
): { f0Hz: number | null; cmnd: number; rms: number } {
  const half = Math.floor(windowSize / 2);
  if (startSample < 0 || startSample + windowSize > samples.length) {
    return { f0Hz: null, cmnd: 1, rms: 0 };
  }

  let sumSq = 0;
  for (let i = 0; i < windowSize; i++) {
    const v = samples[startSample + i]!;
    sumSq += v * v;
  }
  const rms = Math.sqrt(sumSq / windowSize);
  if (rms < 0.0018) {
    return { f0Hz: null, cmnd: 1, rms };
  }

  const tauMin = Math.max(2, Math.floor(sr / maxHz));
  const tauMax = Math.min(half - 1, Math.ceil(sr / minHz));
  if (tauMin >= tauMax) return { f0Hz: null, cmnd: 1, rms };

  const diff = new Float64Array(tauMax + 1);
  const cmnd = new Float64Array(tauMax + 1);
  cmnd[0] = 1;

  let runningSum = 0;
  for (let tau = 1; tau <= tauMax; tau++) {
    let d = 0;
    for (let j = 0; j < half; j++) {
      const delta = samples[startSample + j]! - samples[startSample + j + tau]!;
      d += delta * delta;
    }
    diff[tau] = d;
    runningSum += d;
    cmnd[tau] = runningSum > 1e-12 ? (d * tau) / runningSum : 1;
  }

  let bestTau = -1;
  for (let tau = tauMin; tau <= tauMax; tau++) {
    if (cmnd[tau]! < threshold) {
      while (tau + 1 <= tauMax && cmnd[tau + 1]! < cmnd[tau]!) {
        tau++;
      }
      bestTau = tau;
      break;
    }
  }

  if (bestTau < 0) {
    let minVal = Infinity;
    for (let tau = tauMin; tau <= tauMax; tau++) {
      if (cmnd[tau]! < minVal) {
        minVal = cmnd[tau]!;
        bestTau = tau;
      }
    }
    if (minVal > 0.32) return { f0Hz: null, cmnd: minVal, rms };
  }

  let refinedTau = bestTau;
  if (bestTau > 1 && bestTau < tauMax) {
    const s0 = cmnd[bestTau - 1]!;
    const s1 = cmnd[bestTau]!;
    const s2 = cmnd[bestTau + 1]!;
    const denom = 2 * (2 * s1 - s2 - s0);
    if (Math.abs(denom) > 1e-12) {
      const shift = (s2 - s0) / denom;
      if (Math.abs(shift) < 1) refinedTau = bestTau + shift;
    }
  }

  return {
    f0Hz: sr / refinedTau,
    cmnd: cmnd[bestTau]!,
    rms,
  };
}

function bandpassPresenceEnergy(samples: Float64Array, sr: number): Float64Array {
  // 2-pole RBJ bandpass centered at 2650 Hz (Q = 0.85) for vocal intelligibility vs backing masking analysis
  const w0 = (2 * Math.PI * 2650) / sr;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * 0.85);
  const a0 = 1 + alpha;
  const b0 = alpha / a0;
  const b1 = 0;
  const b2 = -alpha / a0;
  const a1 = (-2 * cos) / a0;
  const a2 = (1 - alpha) / a0;

  const out = new Float64Array(samples.length);
  let z1 = 0;
  let z2 = 0;
  for (let i = 0; i < samples.length; i++) {
    const x = samples[i]!;
    const y = b0 * x + z1;
    z1 = b1 * x - a1 * y + z2;
    z2 = b2 * x - a2 * y;
    out[i] = y;
  }
  return out;
}

export function evaluateVocalAudio(
  vocalWavBuf: Buffer,
  score: VocalScoreInput,
  accompanimentWavBuf?: Buffer
): VocalEvaluationReport {
  const decoded = decodeWavMonoSamples(vocalWavBuf);
  const sr = decoded.sampleRate;
  const samples = decoded.samples;

  let clippedSamples = decoded.clippedSamples ?? 0;
  if (clippedSamples === 0) {
    for (let i = 0; i < samples.length; i++) {
      if (Math.abs(samples[i]!) >= 0.999) clippedSamples++;
    }
  }

  const hopSec = 0.010;
  const winSec = 0.042;
  const hopFrames = Math.max(1, Math.round(sr * hopSec));
  const winFrames = Math.max(64, Math.round(sr * winSec));

  const frameTimes: number[] = [];
  const frameF0: Array<number | null> = [];
  const frameRms: number[] = [];

  for (let pos = 0; pos + winFrames <= samples.length; pos += hopFrames) {
    const est = estimateYinFrameF0(samples, pos, winFrames, sr);
    frameTimes.push((pos + winFrames * 0.5) / sr);
    frameF0.push(est.f0Hz);
    frameRms.push(est.rms);
  }

  const tempoMap = score.tempo_map && score.tempo_map.length > 0 ? score.tempo_map : [{ tick: 0, bpm: score.bpm }];
  const tickSec = (t: number) => computeDurationSecFromTempoMap(t, tempoMap, score.bpm);

  const sortedNotes = score.notes
    .map((n, idx) => ({ n, idx }))
    .sort((a, b) => a.n.start - b.n.start || a.idx - b.idx);

  // Detect whether exported WAV trimmed leading silence before first note
  let alignmentOffsetSec = 0;
  if (sortedNotes.length > 0) {
    const firstSec = tickSec(sortedNotes[0]!.n.start);
    const lastN = sortedNotes[sortedNotes.length - 1]!.n;
    const lastEndSec = tickSec(lastN.start + lastN.duration);
    const spanSec = lastEndSec - firstSec;
    if (firstSec > 0.5 && Math.abs(decoded.durationSec - spanSec) + 0.4 < Math.abs(decoded.durationSec - lastEndSec)) {
      alignmentOffsetSec = -firstSec;
    }
  }

  const noteReports: EvaluatedNoteMetrics[] = [];
  const absCentsErrors: number[] = [];
  const absOnsetErrors: number[] = [];
  let dropoutNoteCount = 0;
  let totalNoteFrames = 0;
  let totalVoicedNoteFrames = 0;

  for (const { n, idx } of sortedNotes) {
    const isBreath = /^br[1-5]$/i.test(n.lyric.trim());
    const expStart = Math.max(0, tickSec(n.start) + alignmentOffsetSec);
    const expEnd = Math.max(expStart + 0.02, tickSec(n.start + n.duration) + alignmentOffsetSec);
    const dur = expEnd - expStart;

    // Exclude attack/release portamento transitions so expressive pitch bends aren't penalized as tuning errors!
    const trimLead = Math.min(0.075, dur * 0.22);
    const trimTail = Math.min(0.065, dur * 0.20);
    const coreStart = expStart + trimLead;
    const coreEnd = Math.max(coreStart + 0.015, expEnd - trimTail);

    const coreF0s: number[] = [];
    const allNoteRms: number[] = [];
    let coreTotal = 0;

    for (let f = 0; f < frameTimes.length; f++) {
      const t = frameTimes[f]!;
      if (t >= expStart && t <= expEnd) {
        allNoteRms.push(frameRms[f]!);
      }
      if (t >= coreStart && t <= coreEnd) {
        coreTotal++;
        if (frameF0[f] !== null) {
          coreF0s.push(frameF0[f]!);
        }
      }
    }

    totalNoteFrames += coreTotal;
    totalVoicedNoteFrames += coreF0s.length;
    const voicedRatio = coreTotal > 0 ? coreF0s.length / coreTotal : 0;

    const noteRmsVal =
      allNoteRms.length > 0
        ? Math.sqrt(allNoteRms.reduce((a, b) => a + b * b, 0) / allNoteRms.length)
        : 0;
    const noteRmsDb = Number(linearToDb(noteRmsVal).toFixed(2));

    // Detect onset in [expStart - 0.08, expStart + 0.14]
    let detectedOnsetSec: number | null = null;
    let onsetOffsetMs: number | null = null;
    if (!isBreath && n.lyric.trim() !== "ー" && n.lyric.trim() !== "-") {
      const thresh = Math.max(0.004, noteRmsVal * 0.28);
      for (let f = 0; f < frameTimes.length; f++) {
        const t = frameTimes[f]!;
        if (t >= Math.max(0, expStart - 0.08) && t <= expStart + 0.16) {
          if (frameRms[f]! >= thresh) {
            detectedOnsetSec = Number(t.toFixed(4));
            onsetOffsetMs = Number(((t - expStart) * 1000).toFixed(1));
            absOnsetErrors.push(Math.abs(onsetOffsetMs));
            break;
          }
        }
      }
    }

    let medF0: number | null = null;
    let medCents: number | null = null;
    let vibDepthCents = 0;
    let vibRateHz: number | null = null;
    const flags: string[] = [];

    if (!isBreath && (noteRmsDb < -54 || voicedRatio < 0.2)) {
      dropoutNoteCount++;
      flags.push("unvoiced_or_dropout");
    }

    if (coreF0s.length >= 3) {
      // Filter octave glitches (> 700 cents from target) before computing center pitch & vibrato
      const centsSeries = coreF0s
        .map((hz) => (hzToMidi(hz) - n.pitch) * 100)
        .filter((c) => Math.abs(c) < 650);

      if (centsSeries.length >= 3) {
        medCents = Number(median(centsSeries).toFixed(2));
        medF0 = Number((440 * Math.pow(2, (n.pitch + medCents / 100 - 69) / 12)).toFixed(3));
        absCentsErrors.push(Math.abs(medCents));

        if (Math.abs(medCents) > 25) {
          flags.push(medCents > 0 ? "sharp_center_pitch" : "flat_center_pitch");
        }

        // Measure periodic vibrato around center pitch (4..8.5 Hz)
        if (centsSeries.length >= 16) {
          const centered = centsSeries.map((c) => c - medCents!);
          let zeroCrossings = 0;
          for (let k = 1; k < centered.length; k++) {
            if ((centered[k - 1]! <= 0 && centered[k]! > 0) || (centered[k - 1]! >= 0 && centered[k]! < 0)) {
              zeroCrossings++;
            }
          }
          const spanSec = centsSeries.length * hopSec;
          const estRate = zeroCrossings / (2 * spanSec);
          const sortedAbs = centered.map((c) => Math.abs(c)).sort((a, b) => a - b);
          const p85 = sortedAbs[Math.floor(sortedAbs.length * 0.85)] ?? 0;
          if (estRate >= 3.8 && estRate <= 8.8 && p85 >= 8) {
            vibDepthCents = Number(p85.toFixed(1));
            vibRateHz = Number(estRate.toFixed(2));
          }
        }
      }
    }

    if (!isBreath && !flags.includes("unvoiced_or_dropout") && medCents === null) {
      flags.push("pitch_unmeasurable_or_octave_error");
    }

    if (onsetOffsetMs !== null && Math.abs(onsetOffsetMs) > 65) {
      flags.push("onset_timing_drift");
    }

    noteReports.push({
      index: idx,
      lyric: n.lyric,
      targetMidi: n.pitch,
      expectedStartSec: Number(expStart.toFixed(4)),
      expectedEndSec: Number(expEnd.toFixed(4)),
      detectedOnsetSec,
      onsetOffsetMs,
      voicedFrameRatio: Number(voicedRatio.toFixed(3)),
      medianF0Hz: medF0,
      medianCentsOffset: medCents,
      rmsDbfs: noteRmsDb,
      vibratoDepthCents: vibDepthCents,
      vibratoRateHz: vibRateHz,
      flags,
    });
  }

  // Optional Vocal-to-Backing Presence Band (1.5..4 kHz) Masking Ratio (auto-resamples if sample rates differ)
  let vocalToBackingPresenceDb: number | undefined;
  if (accompanimentWavBuf) {
    const accDec = decodeWavMonoSamples(accompanimentWavBuf);
    let accSamplesAtSr = accDec.samples;
    if (accDec.sampleRate !== sr && accDec.samples.length > 1) {
      const targetLen = Math.max(1, Math.round((accDec.samples.length * sr) / accDec.sampleRate));
      accSamplesAtSr = new Float64Array(targetLen);
      const ratio = accDec.sampleRate / sr;
      for (let i = 0; i < targetLen; i++) {
        const pos = i * ratio;
        const idx0 = Math.min(accDec.samples.length - 1, Math.floor(pos));
        const idx1 = Math.min(accDec.samples.length - 1, idx0 + 1);
        const frac = pos - idx0;
        accSamplesAtSr[i] = accDec.samples[idx0]! * (1 - frac) + accDec.samples[idx1]! * frac;
      }
    }
    const vocPres = bandpassPresenceEnergy(samples, sr);
    const accPres = bandpassPresenceEnergy(accSamplesAtSr, sr);
    let vocSumSq = 0;
    let accSumSq = 0;
    let count = 0;
    const lim = Math.min(vocPres.length, accPres.length);
    for (const nr of noteReports) {
      if (nr.flags.includes("unvoiced_or_dropout")) continue;
      const sIdx = Math.max(0, Math.floor(nr.expectedStartSec * sr));
      const eIdx = Math.min(lim, Math.ceil(nr.expectedEndSec * sr));
      for (let i = sIdx; i < eIdx; i += 2) {
        vocSumSq += vocPres[i]! * vocPres[i]!;
        accSumSq += accPres[i]! * accPres[i]!;
        count++;
      }
    }
    if (count > 0 && accSumSq > 1e-12) {
      vocalToBackingPresenceDb = Number((10 * Math.log10(Math.max(1e-12, vocSumSq) / accSumSq)).toFixed(2));
    }
  }

  const unmeasurablePitchCount = noteReports.filter((nr) =>
    nr.flags.includes("pitch_unmeasurable_or_octave_error")
  ).length;

  const meanAbsCents =
    absCentsErrors.length > 0
      ? Number((absCentsErrors.reduce((a, b) => a + b, 0) / absCentsErrors.length).toFixed(2))
      : 0;
  const maxAbsCents = absCentsErrors.length > 0 ? Number(Math.max(...absCentsErrors).toFixed(2)) : 0;
  const meanOnsetMs =
    absOnsetErrors.length > 0
      ? Number((absOnsetErrors.reduce((a, b) => a + b, 0) / absOnsetErrors.length).toFixed(1))
      : 0;
  const overallVoicedRatio =
    totalNoteFrames > 0 ? Number((totalVoicedNoteFrames / totalNoteFrames).toFixed(3)) : 0;

  // Composite quality score (0..100) — fail-closed penalty when target-octave F0 is unmeasurable
  let scorePts = 100;
  scorePts -= Math.min(30, meanAbsCents * 0.45);
  scorePts -= Math.min(24, dropoutNoteCount * 12);
  scorePts -= Math.min(36, unmeasurablePitchCount * 18);
  scorePts -= clippedSamples > 0 ? 15 : 0;
  scorePts -= Math.min(12, Math.max(0, meanOnsetMs - 25) * 0.2);
  if (vocalToBackingPresenceDb !== undefined && vocalToBackingPresenceDb < -4.0) {
    scorePts -= Math.min(15, (-4.0 - vocalToBackingPresenceDb) * 2.5);
  }
  const qualityScore = Number(Math.max(0, Math.min(100, scorePts)).toFixed(1));

  const recommendations: string[] = [];
  if (clippedSamples > 0) {
    recommendations.push(`クリッピング検出 (${clippedSamples} samples): ゲインを下げ True-Peak リミッタ (-1.0 dBTP) を適用してください。`);
  }
  if (unmeasurablePitchCount > 0) {
    recommendations.push(`オクターブ逸脱またはF0計測不能ノートが ${unmeasurablePitchCount} 件あります: 音域設定・音素割当を確認してください。`);
  }
  if (dropoutNoteCount > 0) {
    recommendations.push(`無音/発音欠落ノートが ${dropoutNoteCount} 件あります: 音節割り当てまたは VEL/DYN を確認してください。`);
  }
  if (meanAbsCents > 20) {
    recommendations.push(`中心ピッチ偏差 (平均 ${meanAbsCents} cents): ビブラートを維持したまま対象ノートへ緩やかな PIT 補正を推奨します。`);
  }
  if (vocalToBackingPresenceDb !== undefined && vocalToBackingPresenceDb < -3.5) {
    recommendations.push(`伴奏によるボーカル帯域マスキング傾向 (2.6kHz比 ${vocalToBackingPresenceDb} dB): ボーカルBRI/2.8kHzブーストまたは伴奏ダイナミックカットを推奨します。`);
  }
  if (recommendations.length === 0) {
    recommendations.push("ピッチ安定性・発音タイミング・ダイナミクスともに良好な基準内です。");
  }

  return {
    sampleRate: sr,
    durationSec: decoded.durationSec,
    peakDbfs: Number(linearToDb(decoded.peak).toFixed(2)),
    rmsDbfs: Number(linearToDb(decoded.rms).toFixed(2)),
    clippedSamples,
    alignmentOffsetSec: Number(alignmentOffsetSec.toFixed(4)),
    overallVoicedRatio,
    meanAbsCentsError: meanAbsCents,
    maxAbsCentsError: maxAbsCents,
    meanAbsOnsetOffsetMs: meanOnsetMs,
    dropoutNoteCount,
    ...(vocalToBackingPresenceDb !== undefined ? { vocalToBackingPresenceDb } : {}),
    qualityScore,
    recommendations,
    notes: noteReports,
  };
}

export interface RetuneOutcome {
  retunedScore: VocalScoreInput;
  adjustments: string[];
}

/**
 * Musically retunes a VocalScoreInput from an objective VocalEvaluationReport
 * WITHOUT flattening natural vibrato or portamento transitions.
 */
function sortAndDedupControlPoints(pts: ControlPointInput[]): ControlPointInput[] {
  const byTick = new Map<number, number>();
  for (const p of pts) {
    byTick.set(Math.max(0, Math.round(p.tick)), Math.round(p.value));
  }
  return [...byTick.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([tick, value]) => ({ tick, value }));
}

function lookupStepCurveValue(points: ControlPointInput[] | undefined, tick: number, defaultValue: number): number {
  if (!points || points.length === 0) return defaultValue;
  let val = defaultValue;
  for (const pt of points) {
    if (pt.tick <= tick) val = pt.value;
    else break;
  }
  return val;
}

export function retuneScoreFromEvaluation(
  score: VocalScoreInput,
  report: VocalEvaluationReport
): RetuneOutcome {
  const adjustments: string[] = [];
  const defaultPbs = 2;
  const existingCurves: VocalControlCurvesInput = {
    ...(score.control_curves ?? {}),
  };
  const sortedOrigPbs = existingCurves.pitch_bend_sens ? sortAndDedupControlPoints(existingCurves.pitch_bend_sens) : undefined;
  const sortedOrigDyn = existingCurves.dynamics ? sortAndDedupControlPoints(existingCurves.dynamics) : undefined;
  const sortedOrigPit = existingCurves.pitch_bend ? sortAndDedupControlPoints(existingCurves.pitch_bend) : [];

  const pitPoints: ControlPointInput[] = [...sortedOrigPit];
  const dynPoints: ControlPointInput[] = [...(sortedOrigDyn ?? [])];

  const validNoteRms = report.notes
    .filter((nr) => !nr.flags.includes("unvoiced_or_dropout") && nr.rmsDbfs > -55)
    .map((nr) => nr.rmsDbfs);
  const phraseMedianRms = validNoteRms.length > 0 ? median(validNoteRms) : -24;

  const newNotes: VocalNoteInput[] = score.notes.map((origNote, idx) => {
    const nr = report.notes.find((r) => r.index === idx);
    if (!nr) return { ...origNote };
    const updated: VocalNoteInput = { ...origNote };

    // 1. Center-pitch PIT micro-compensation ONLY on sustained notes (>= 360 ticks) when |medianCentsOffset| > 18 cents,
    // respecting active PBS (pitch_bend_sens) and preserving existing explicit PIT gestures inside the note.
    const activePbs = Math.max(1, lookupStepCurveValue(sortedOrigPbs, origNote.start, defaultPbs));
    const hasCustomPitInNote = sortedOrigPit.some(
      (p) => p.tick > origNote.start && p.tick < origNote.start + origNote.duration && p.value !== 0
    );
    if (
      !hasCustomPitInNote &&
      origNote.duration >= 360 &&
      nr.medianCentsOffset !== null &&
      Math.abs(nr.medianCentsOffset) > 18 &&
      nr.voicedFrameRatio >= 0.35
    ) {
      const compCents = -nr.medianCentsOffset * 0.7; // gentle 70% convergence preserving natural portamento
      const maxPitClamp = Math.round((100 / (100 * activePbs)) * 8192); // cap compensation to <= +-100 cents
      const rawPit = Math.round((compCents / (100 * activePbs)) * 8192);
      const pitVal = Math.max(-Math.min(1600, maxPitClamp), Math.min(Math.min(1600, maxPitClamp), rawPit));
      if (Math.abs(pitVal) >= 12) {
        const coreIn = origNote.start + Math.min(96, Math.floor(origNote.duration * 0.22));
        const coreOut = origNote.start + origNote.duration - Math.min(72, Math.floor(origNote.duration * 0.18));
        const baselinePitStart = lookupStepCurveValue(sortedOrigPit, origNote.start, 0);
        const baselinePitEnd = lookupStepCurveValue(sortedOrigPit, origNote.start + origNote.duration, 0);
        pitPoints.push({ tick: origNote.start, value: baselinePitStart });
        pitPoints.push({ tick: coreIn, value: Math.max(-8192, Math.min(8191, baselinePitStart + pitVal)) });
        pitPoints.push({ tick: coreOut, value: baselinePitEnd });
        adjustments.push(
          `notes[${idx}]("${origNote.lyric}"): 中心ピッチ偏差 ${nr.medianCentsOffset}c に対し PBS=${activePbs} 基準で PIT=${pitVal} 補正を追加`
        );
      }
    }

    // 2. Dynamic balance leveling relative to existing DYN curve (capped <= 96 to prevent Piapro internal VST bus clipping)
    if (!nr.flags.includes("unvoiced_or_dropout") && nr.rmsDbfs > -55) {
      const diffDb = nr.rmsDbfs - phraseMedianRms;
      const baseDynStart = lookupStepCurveValue(sortedOrigDyn, origNote.start, 64);
      const baseDynEnd = lookupStepCurveValue(sortedOrigDyn, origNote.start + origNote.duration, 64);
      if (diffDb < -5.5) {
        const curOpen = updated.opening ?? 120;
        updated.opening = Math.min(127, curOpen + 7);
        const boostedDyn = Math.min(96, Math.max(baseDynStart + 10, 78));
        dynPoints.push({ tick: origNote.start, value: boostedDyn });
        dynPoints.push({ tick: origNote.start + origNote.duration, value: baseDynEnd });
        adjustments.push(`notes[${idx}]("${origNote.lyric}"): 音量不足 (${nr.rmsDbfs} dBFS) を DYN=${boostedDyn} / OPE=${updated.opening} で補強`);
      } else if (diffDb > 5.5) {
        const curVel = updated.velocity ?? 64;
        updated.velocity = Math.max(42, curVel - 10);
        const tamedDyn = Math.max(44, Math.min(baseDynStart - 10, 60));
        dynPoints.push({ tick: origNote.start, value: tamedDyn });
        dynPoints.push({ tick: origNote.start + origNote.duration, value: baseDynEnd });
        adjustments.push(`notes[${idx}]("${origNote.lyric}"): 突出音量 (${nr.rmsDbfs} dBFS) を VEL=${updated.velocity} / DYN=${tamedDyn} で整音`);
      }
    }

    // 3. Add tasteful sustained-note vibrato if long note (>= 720 ticks) has none
    if (
      origNote.duration >= 720 &&
      updated.vibrato === undefined &&
      nr.vibratoDepthCents < 8 &&
      !/^br[1-5]$/i.test(origNote.lyric)
    ) {
      updated.vibrato = {
        type: 1,
        length: 58,
        depth: [
          { pos: 0, value: 18 },
          { pos: 32768, value: 52 },
        ],
        rate: 50,
      };
      adjustments.push(`notes[${idx}]("${origNote.lyric}"): 長音 (${origNote.duration} ticks) に自然な漸増ビブラートを付与`);
    }

    return updated;
  });

  if (pitPoints.length > 0) {
    existingCurves.pitch_bend = sortAndDedupControlPoints(pitPoints);
    if (!existingCurves.pitch_bend_sens) {
      existingCurves.pitch_bend_sens = [{ tick: 0, value: defaultPbs }];
    }
  }
  if (dynPoints.length > 0) {
    existingCurves.dynamics = sortAndDedupControlPoints(dynPoints);
  }

  return {
    retunedScore: {
      ...score,
      notes: newNotes,
      ...(Object.keys(existingCurves).length > 0 ? { control_curves: existingCurves } : {}),
    },
    adjustments,
  };
}
