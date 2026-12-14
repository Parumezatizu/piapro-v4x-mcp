import fs from "node:fs";
import type {
  DecodedWavMono,
  DecodedWavStereo,
  TerminalPitchOptions,
  WavInspection,
  WavTerminalPitchAnalysis,
} from "../types.js";

export const DEFAULT_SILENCE_PEAK_THRESHOLD = 0.001; // ~ -60 dBFS

export class WavValidationError extends Error {
  readonly code:
    | "wav_not_found"
    | "wav_empty"
    | "wav_invalid_header"
    | "wav_truncated"
    | "wav_unsupported_format"
    | "wav_silent"
    | "wav_duration_too_short"
    | "wav_pitch_undetected"
    | "corrupt_job_score"
    | "unrendered_vocal_track"
    | "missing_instrument_stem"
    | "no_active_tracks_to_mix";

  constructor(code: WavValidationError["code"], message: string) {
    super(message);
    this.name = "WavValidationError";
    this.code = code;
  }
}

export interface InspectWavOptions {
  minDurationSec?: number;
  silencePeakThreshold?: number;
}

interface ParsedWavLayout {
  formatTag: number;
  effectiveFormat: "PCM" | "IEEE_FLOAT" | "EXTENSIBLE_PCM" | "EXTENSIBLE_FLOAT";
  isFloat: boolean;
  channels: number;
  sampleRate: number;
  blockAlign: number;
  bitsPerSample: number;
  bytesPerSample: number;
  dataOffset: number;
  dataSize: number;
  frameCount: number;
}

function toDbfs(linear: number): number {
  if (linear <= 0) return -120;
  return Number((20 * Math.log10(linear)).toFixed(2));
}

function parseWavLayout(buf: Buffer): ParsedWavLayout {
  if (buf.length === 0) {
    throw new WavValidationError("wav_empty", "WAVファイルが空 (0 bytes) です。");
  }
  if (buf.length < 44) {
    throw new WavValidationError("wav_invalid_header", `WAVヘッダ長不足 (${buf.length} bytes) です。`);
  }

  const riff = buf.toString("ascii", 0, 4);
  const riffChunkSize = buf.readUInt32LE(4);
  const wave = buf.toString("ascii", 8, 12);
  if (riff !== "RIFF" || wave !== "WAVE") {
    throw new WavValidationError("wav_invalid_header", "RIFF/WAVE ヘッダが不正です。");
  }

  if (buf.length < riffChunkSize + 8) {
    throw new WavValidationError(
      "wav_truncated",
      `WAV書き出しが途中で停止しています (実サイズ ${buf.length} bytes < RIFF宣言サイズ ${riffChunkSize + 8} bytes)。`
    );
  }

  let fmtFound = false;
  let formatTag = 0;
  let effectiveFormat: ParsedWavLayout["effectiveFormat"] | null = null;
  let channels = 0;
  let sampleRate = 0;
  let blockAlign = 0;
  let bitsPerSample = 0;

  let dataOffset = -1;
  let dataSize = 0;

  let offset = 12;
  while (offset + 8 <= buf.length) {
    const chunkId = buf.toString("ascii", offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    const chunkBodyStart = offset + 8;
    const chunkBodyEnd = chunkBodyStart + chunkSize;

    if (chunkBodyEnd > buf.length) {
      throw new WavValidationError(
        "wav_truncated",
        `WAVチャンク "${chunkId}" が途中で切断されています (必要 ${chunkBodyEnd} bytes, 実サイズ ${buf.length} bytes)。`
      );
    }

    if (chunkId === "fmt ") {
      if (chunkSize < 16) {
        throw new WavValidationError("wav_invalid_header", "fmt チャンクが 16 bytes 未満です。");
      }
      formatTag = buf.readUInt16LE(chunkBodyStart);
      channels = buf.readUInt16LE(chunkBodyStart + 2);
      sampleRate = buf.readUInt32LE(chunkBodyStart + 4);
      blockAlign = buf.readUInt16LE(chunkBodyStart + 12);
      bitsPerSample = buf.readUInt16LE(chunkBodyStart + 14);

      if (formatTag === 1) {
        effectiveFormat = "PCM";
      } else if (formatTag === 3) {
        effectiveFormat = "IEEE_FLOAT";
      } else if (formatTag === 0xfffe && chunkSize >= 40) {
        const subFormatTag = buf.readUInt16LE(chunkBodyStart + 24);
        if (subFormatTag === 1) effectiveFormat = "EXTENSIBLE_PCM";
        else if (subFormatTag === 3) effectiveFormat = "EXTENSIBLE_FLOAT";
      }
      fmtFound = true;
    } else if (chunkId === "data") {
      dataOffset = chunkBodyStart;
      dataSize = chunkSize;
      break;
    }

    offset = chunkBodyEnd + (chunkSize % 2);
  }

  if (!fmtFound || !effectiveFormat) {
    throw new WavValidationError(
      "wav_unsupported_format",
      `未対応または不正なWAVフォーマットです (formatTag=${formatTag})。`
    );
  }
  if (channels <= 0 || sampleRate <= 0 || bitsPerSample <= 0 || blockAlign <= 0) {
    throw new WavValidationError("wav_invalid_header", "チャンネル数・サンプルレート・ビット深度が不正です。");
  }
  if (dataOffset < 0 || dataSize <= 0) {
    throw new WavValidationError("wav_empty", "WAVの data チャンクが空または存在しません。");
  }

  const bytesPerSample = bitsPerSample / 8;
  if (![16, 24, 32, 64].includes(bitsPerSample)) {
    throw new WavValidationError("wav_unsupported_format", `未対応のビット深度 (${bitsPerSample}-bit) です。`);
  }
  if (blockAlign < channels * bytesPerSample) {
    throw new WavValidationError(
      "wav_invalid_header",
      `blockAlign (${blockAlign}) が channels*bytesPerSample (${channels * bytesPerSample}) 未満です。`
    );
  }

  const isFloat = effectiveFormat === "IEEE_FLOAT" || effectiveFormat === "EXTENSIBLE_FLOAT";
  if (isFloat && bitsPerSample !== 32 && bitsPerSample !== 64) {
    throw new WavValidationError("wav_unsupported_format", `IEEE Float で未対応のビット深度 (${bitsPerSample}-bit) です。`);
  }
  if (!isFloat && bitsPerSample === 64) {
    throw new WavValidationError("wav_unsupported_format", "64-bit 整数PCMは未対応です。");
  }

  const frameCount = Math.floor(dataSize / blockAlign);
  if (frameCount <= 0) {
    throw new WavValidationError("wav_empty", "オーディオフレーム数が 0 です。");
  }

  return {
    formatTag,
    effectiveFormat,
    isFloat,
    channels,
    sampleRate,
    blockAlign,
    bitsPerSample,
    bytesPerSample,
    dataOffset,
    dataSize,
    frameCount,
  };
}

function readNormalizedSample(buf: Buffer, sOff: number, isFloat: boolean, bitsPerSample: number): number {
  let val = 0;
  if (isFloat) {
    val = bitsPerSample === 32 ? buf.readFloatLE(sOff) : buf.readDoubleLE(sOff);
  } else if (bitsPerSample === 16) {
    val = buf.readInt16LE(sOff) / 32768;
  } else if (bitsPerSample === 24) {
    const b0 = buf[sOff]!;
    const b1 = buf[sOff + 1]!;
    const b2 = buf[sOff + 2]!;
    let int24 = b0 | (b1 << 8) | (b2 << 16);
    if (int24 & 0x800000) int24 |= ~0xffffff;
    val = int24 / 8388608;
  } else if (bitsPerSample === 32) {
    val = buf.readInt32LE(sOff) / 2147483648;
  }
  return Number.isFinite(val) ? val : 0;
}

export function decodeWavMonoSamples(buf: Buffer): DecodedWavMono {
  const layout = parseWavLayout(buf);
  const {
    formatTag,
    effectiveFormat,
    isFloat,
    channels,
    sampleRate,
    blockAlign,
    bitsPerSample,
    bytesPerSample,
    dataOffset,
    dataSize,
    frameCount,
  } = layout;

  const samples = new Float64Array(frameCount);
  let peak = 0;
  let sumSq = 0;
  let totalChannelSamples = 0;
  let clippedSamples = 0;

  for (let f = 0; f < frameCount; f++) {
    const frameBase = dataOffset + f * blockAlign;
    let monoSum = 0;
    let frameClipped = false;
    for (let ch = 0; ch < channels; ch++) {
      const val = readNormalizedSample(buf, frameBase + ch * bytesPerSample, isFloat, bitsPerSample);
      const abs = Math.abs(val);
      if (abs > peak) peak = abs;
      if (abs >= 0.999) frameClipped = true;
      sumSq += val * val;
      totalChannelSamples++;
      monoSum += val;
    }
    if (frameClipped) clippedSamples++;
    const mono = monoSum / channels;
    samples[f] = mono < -1 ? -1 : mono > 1 ? 1 : mono;
  }

  const rms = totalChannelSamples > 0 ? Math.sqrt(sumSq / totalChannelSamples) : 0;
  const durationSec = Number((frameCount / sampleRate).toFixed(4));

  return {
    formatTag,
    formatName: effectiveFormat,
    channels,
    sampleRate,
    bitsPerSample,
    frameCount,
    dataBytes: dataSize,
    durationSec,
    peak: Number(peak.toFixed(6)),
    rms: Number(rms.toFixed(6)),
    clippedSamples,
    samples,
  };
}

export function decodeWavStereoSamples(buf: Buffer): DecodedWavStereo {
  const layout = parseWavLayout(buf);
  const {
    formatTag,
    effectiveFormat,
    isFloat,
    channels,
    sampleRate,
    blockAlign,
    bitsPerSample,
    bytesPerSample,
    dataOffset,
    dataSize,
    frameCount,
  } = layout;

  const left = new Float64Array(frameCount);
  const right = new Float64Array(frameCount);
  let peak = 0;
  let sumSq = 0;
  let totalChannelSamples = 0;
  let clippedSamples = 0;

  for (let f = 0; f < frameCount; f++) {
    const frameBase = dataOffset + f * blockAlign;
    const s0 = readNormalizedSample(buf, frameBase, isFloat, bitsPerSample);
    const s1 = channels >= 2 ? readNormalizedSample(buf, frameBase + bytesPerSample, isFloat, bitsPerSample) : s0;
    left[f] = s0;
    right[f] = s1;

    let frameClipped = false;
    for (let ch = 0; ch < channels; ch++) {
      const val = ch === 0 ? s0 : ch === 1 ? s1 : readNormalizedSample(buf, frameBase + ch * bytesPerSample, isFloat, bitsPerSample);
      const abs = Math.abs(val);
      if (abs > peak) peak = abs;
      if (abs >= 0.9999) frameClipped = true;
      sumSq += val * val;
      totalChannelSamples++;
    }
    if (frameClipped) clippedSamples++;
  }

  const rms = totalChannelSamples > 0 ? Math.sqrt(sumSq / totalChannelSamples) : 0;
  const durationSec = Number((frameCount / sampleRate).toFixed(4));

  return {
    formatTag,
    formatName: effectiveFormat,
    channels,
    sampleRate,
    bitsPerSample,
    frameCount,
    dataBytes: dataSize,
    durationSec,
    peak: Number(peak.toFixed(6)),
    rms: Number(rms.toFixed(6)),
    clippedSamples,
    left,
    right,
  };
}

export function inspectWavBuffer(buf: Buffer, options: InspectWavOptions = {}): WavInspection {
  const layout = parseWavLayout(buf);
  const {
    formatTag,
    effectiveFormat,
    isFloat,
    channels,
    sampleRate,
    blockAlign,
    bitsPerSample,
    bytesPerSample,
    dataOffset,
    dataSize,
    frameCount,
  } = layout;

  let peak = 0;
  let sumSq = 0;
  let totalSamples = 0;

  for (let f = 0; f < frameCount; f++) {
    const frameBase = dataOffset + f * blockAlign;
    for (let ch = 0; ch < channels; ch++) {
      const val = readNormalizedSample(buf, frameBase + ch * bytesPerSample, isFloat, bitsPerSample);
      const abs = Math.abs(val);
      if (abs > peak) peak = abs;
      sumSq += val * val;
      totalSamples++;
    }
  }

  const rms = totalSamples > 0 ? Math.sqrt(sumSq / totalSamples) : 0;
  const durationSec = Number((frameCount / sampleRate).toFixed(4));

  const minDuration = options.minDurationSec ?? 0;
  if (minDuration > 0 && durationSec < minDuration) {
    throw new WavValidationError(
      "wav_duration_too_short",
      `WAVの秒数が不足しています (実測 ${durationSec}s < 最低期待値 ${minDuration.toFixed(2)}s)。書き出し途中停止の可能性があります。`
    );
  }

  const silenceThreshold = options.silencePeakThreshold ?? DEFAULT_SILENCE_PEAK_THRESHOLD;
  if (peak < silenceThreshold) {
    throw new WavValidationError(
      "wav_silent",
      `WAVが無音または閾値未満です (peak=${peak.toFixed(6)}, ${toDbfs(peak)} dBFS < threshold=${silenceThreshold})。`
    );
  }

  return {
    formatTag,
    formatName: effectiveFormat,
    channels,
    sampleRate,
    bitsPerSample,
    frameCount,
    dataBytes: dataSize,
    durationSec,
    peak: Number(peak.toFixed(6)),
    peakDbfs: toDbfs(peak),
    rms: Number(rms.toFixed(6)),
    rmsDbfs: toDbfs(rms),
  };
}

export function inspectWavFile(filePath: string, options: InspectWavOptions = {}): WavInspection {
  if (!fs.existsSync(filePath)) {
    throw new WavValidationError("wav_not_found", `WAVファイルが見つかりません: ${filePath}`);
  }
  const buf = fs.readFileSync(filePath);
  return inspectWavBuffer(buf, options);
}

/**
 * Estimates the fundamental frequency (F0) of the terminal sung note in a WAV buffer
 * using short-time RMS voiced-region boundary detection followed by YIN CMND
 * (De Cheveigné & Kawahara, 2002) with parabolic interpolation and harmonic octave guard.
 */
export function analyzeTerminalPitchBuffer(
  buf: Buffer,
  options: TerminalPitchOptions = {}
): WavTerminalPitchAnalysis {
  const decoded = decodeWavMonoSamples(buf);
  const { samples, sampleRate: sr, durationSec, peak } = decoded;

  const silencePeakThreshold = options.silencePeakThreshold ?? DEFAULT_SILENCE_PEAK_THRESHOLD;
  if (peak < silencePeakThreshold) {
    throw new WavValidationError(
      "wav_silent",
      `WAVが無音または閾値未満です (peak=${peak.toFixed(6)} < threshold=${silencePeakThreshold})。`
    );
  }

  // 1. Short-time RMS envelope (default: 20ms window, 10ms step, -35 dB relative & >= 0.002 absolute)
  const rmsWindowSec = options.rmsWindowSec ?? 0.02;
  const rmsHopSec = options.rmsHopSec ?? 0.01;
  const rmsRelativeDb = options.rmsRelativeDbThreshold ?? -35;
  const rmsAbsThreshold = options.rmsAbsoluteThreshold ?? 0.002;

  const rmsWinSamples = Math.max(1, Math.round(rmsWindowSec * sr));
  const rmsHopSamples = Math.max(1, Math.round(rmsHopSec * sr));

  const envRms: number[] = [];
  let maxEnvRms = 0;
  for (let start = 0; start < samples.length; start += rmsHopSamples) {
    const end = Math.min(samples.length, start + rmsWinSamples);
    const len = end - start;
    if (len <= 0) break;
    let sumSq = 0;
    for (let i = start; i < end; i++) {
      const s = samples[i]!;
      sumSq += s * s;
    }
    const r = Math.sqrt(sumSq / len);
    envRms.push(r);
    if (r > maxEnvRms) maxEnvRms = r;
  }

  const voicedRmsThreshold = Math.max(rmsAbsThreshold, maxEnvRms * Math.pow(10, rmsRelativeDb / 20));
  let firstVoicedIdx = -1;
  let lastVoicedIdx = -1;
  for (let idx = 0; idx < envRms.length; idx++) {
    if (envRms[idx]! >= voicedRmsThreshold) {
      if (firstVoicedIdx < 0) firstVoicedIdx = idx;
      lastVoicedIdx = idx;
    }
  }

  if (firstVoicedIdx < 0 || lastVoicedIdx < 0) {
    throw new WavValidationError(
      "wav_silent",
      `有声区間が検出されませんでした (maxRms=${maxEnvRms.toFixed(6)} < threshold=${voicedRmsThreshold.toFixed(6)})。`
    );
  }

  const voicedStartSec = (firstVoicedIdx * rmsHopSamples) / sr;
  const voicedEndSec = Math.min(durationSec, (lastVoicedIdx * rmsHopSamples + rmsWinSamples) / sr);

  // 2. Terminal note segment: [max(voicedStartSec, voicedEndSec - 0.85), max(voicedStartSec + 0.1, voicedEndSec - 0.10)]
  const releaseTrimSec = options.releaseTrimSec ?? 0.1;
  const terminalSpanSec = options.terminalSpanSec ?? 0.75;
  const lookbackSec = releaseTrimSec + terminalSpanSec;

  let terminalStartSec = Math.max(voicedStartSec, voicedEndSec - lookbackSec);
  let terminalEndSec = Math.min(durationSec, Math.max(voicedStartSec + 0.1, voicedEndSec - releaseTrimSec));
  if (terminalEndSec <= terminalStartSec) {
    terminalStartSec = voicedStartSec;
    terminalEndSec = voicedEndSec;
  }

  const segStart = Math.max(0, Math.floor(terminalStartSec * sr));
  const segEnd = Math.min(samples.length, Math.ceil(terminalEndSec * sr));
  const segLen = segEnd - segStart;

  // 3. YIN CMND pitch tracking (default: 40ms window, 15ms hop, 90..700 Hz, threshold 0.18)
  const minFreqHz = options.minFreqHz ?? 90;
  const maxFreqHz = options.maxFreqHz ?? 700;
  const yinThreshold = options.yinThreshold ?? 0.18;
  const yinWindowSec = options.yinWindowSec ?? 0.04;
  const yinHopSec = options.yinHopSec ?? 0.015;

  const tauMin = Math.max(2, Math.floor(sr / maxFreqHz));
  const tauMax = Math.max(tauMin + 2, Math.ceil(sr / minFreqHz));
  const desiredW = Math.max(tauMax + 2, Math.round(yinWindowSec * sr));
  const yinHopSamples = Math.max(1, Math.round(yinHopSec * sr));

  if (segLen < 2 * tauMax + 2) {
    throw new WavValidationError(
      "wav_duration_too_short",
      `終音有声区間が短すぎて基本周波数解析を実行できません (${((segEnd - segStart) / sr).toFixed(3)}s)。`
    );
  }
  const W = segLen >= desiredW + tauMax ? desiredW : segLen - tauMax;

  const cmnd = new Float64Array(tauMax + 1);
  const frameF0Hz: number[] = [];
  const cmndMins: number[] = [];
  let totalFrames = 0;

  for (let frameStart = segStart; frameStart + W + tauMax <= segEnd; frameStart += yinHopSamples) {
    totalFrames++;

    // Skip locally silent micro-gaps within the terminal segment
    let frameSq = 0;
    for (let j = 0; j < W; j++) {
      const s = samples[frameStart + j]!;
      frameSq += s * s;
    }
    const frameRms = Math.sqrt(frameSq / W);
    if (frameRms < voicedRmsThreshold * 0.5) {
      continue;
    }

    cmnd[0] = 1;
    let runningSum = 0;
    for (let tau = 1; tau <= tauMax; tau++) {
      let diffSum = 0;
      for (let j = 0; j < W; j++) {
        const d = samples[frameStart + j]! - samples[frameStart + j + tau]!;
        diffSum += d * d;
      }
      runningSum += diffSum;
      cmnd[tau] = runningSum > 0 ? (diffSum * tau) / runningSum : 1;
    }

    let globalMin = Infinity;
    let globalMinTau = -1;
    for (let tau = tauMin; tau < tauMax; tau++) {
      const v = cmnd[tau]!;
      if (v < globalMin) {
        globalMin = v;
        globalMinTau = tau;
      }
    }

    if (globalMinTau < 0 || globalMin > yinThreshold) {
      continue;
    }

    // Adaptive first-valley threshold prevents octave-up errors when 2nd/3rd harmonics
    // overpower H1 while still preferring T0 over subharmonic 2*T0 / 3*T0 lags.
    const effectiveThreshold = Math.min(yinThreshold, Math.max(globalMin + 0.04, globalMin * 2.5));

    let bestTau = -1;
    for (let tau = tauMin; tau < tauMax; tau++) {
      if (cmnd[tau]! <= effectiveThreshold) {
        while (tau + 1 < tauMax && cmnd[tau + 1]! <= cmnd[tau]!) {
          tau++;
        }
        bestTau = tau;
        break;
      }
    }
    if (bestTau < 0) {
      bestTau = globalMinTau;
    }

    // Parabolic interpolation around bestTau
    let refinedTau = bestTau;
    let refinedCmnd = cmnd[bestTau]!;
    if (bestTau > 1 && bestTau < tauMax) {
      const y0 = cmnd[bestTau - 1]!;
      const y1 = cmnd[bestTau]!;
      const y2 = cmnd[bestTau + 1]!;
      const denom = 2 * (y0 - 2 * y1 + y2);
      if (Math.abs(denom) > 1e-12) {
        const delta = (y0 - y2) / denom;
        if (Math.abs(delta) < 1) {
          refinedTau = bestTau + delta;
          refinedCmnd = Math.max(0, y1 - 0.25 * (y0 - y2) * delta);
        }
      }
    }

    const f0 = sr / refinedTau;
    if (f0 >= minFreqHz && f0 <= maxFreqHz) {
      frameF0Hz.push(Number(f0.toFixed(3)));
      cmndMins.push(refinedCmnd);
    }
  }

  if (totalFrames === 0 || frameF0Hz.length === 0) {
    throw new WavValidationError(
      "wav_pitch_undetected",
      `終音区間 [${terminalStartSec.toFixed(3)}s, ${terminalEndSec.toFixed(3)}s] から有効な基本周波数(F0)を検出できませんでした。`
    );
  }

  const sortedF0 = [...frameF0Hz].sort((a, b) => a - b);
  const mid = Math.floor(sortedF0.length / 2);
  const medianF0 =
    sortedF0.length % 2 === 1 ? sortedF0[mid]! : 0.5 * (sortedF0[mid - 1]! + sortedF0[mid]!);

  const midiRaw = 69 + 12 * Math.log2(medianF0 / 440);
  const nearestMidiNote = Math.round(midiRaw);
  const centsOffset = (midiRaw - nearestMidiNote) * 100;
  const voicedFrameRatio = frameF0Hz.length / totalFrames;
  const meanCmndMin = cmndMins.reduce((acc, v) => acc + v, 0) / cmndMins.length;
  const confidence = Math.max(0, Math.min(1, voicedFrameRatio * (1 - meanCmndMin)));

  return {
    sampleRate: sr,
    durationSec,
    voicedStartSec: Number(voicedStartSec.toFixed(4)),
    voicedEndSec: Number(voicedEndSec.toFixed(4)),
    terminalStartSec: Number(terminalStartSec.toFixed(4)),
    terminalEndSec: Number(terminalEndSec.toFixed(4)),
    medianF0Hz: Number(medianF0.toFixed(3)),
    midiNote: Number(midiRaw.toFixed(4)),
    nearestMidiNote,
    centsOffset: Number(centsOffset.toFixed(2)),
    totalFrames,
    voicedFrameCount: frameF0Hz.length,
    voicedFrameRatio: Number(voicedFrameRatio.toFixed(4)),
    meanCmndMin: Number(meanCmndMin.toFixed(6)),
    confidence: Number(confidence.toFixed(4)),
    frameF0Hz,
  };
}

export function analyzeTerminalPitchFile(
  filePath: string,
  options: TerminalPitchOptions = {}
): WavTerminalPitchAnalysis {
  if (!fs.existsSync(filePath)) {
    throw new WavValidationError("wav_not_found", `WAVファイルが見つかりません: ${filePath}`);
  }
  const buf = fs.readFileSync(filePath);
  return analyzeTerminalPitchBuffer(buf, options);
}
