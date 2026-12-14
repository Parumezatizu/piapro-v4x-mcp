import fs from "node:fs";
import path from "node:path";
import {
  getSongEndTick,
  tickToSec,
  type InstrumentNote,
  type InstrumentPatch,
  type SongInstrumentTrack,
  type SongManifest,
} from "./song-manifest.js";

export const STUDIO_SAMPLE_RATE = 48000;

export interface StereoBuffer {
  sampleRate: number;
  left: Float64Array;
  right: Float64Array;
}

export function writeStereoPcm24Wav(filePath: string, buf: StereoBuffer): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const frames = buf.left.length;
  const bytesPerSample = 3; // 24-bit PCM
  const channels = 2;
  const blockAlign = channels * bytesPerSample;
  const dataSize = frames * blockAlign;

  const out = Buffer.allocUnsafe(44 + dataSize);
  out.write("RIFF", 0, "ascii");
  out.writeUInt32LE(36 + dataSize, 4);
  out.write("WAVE", 8, "ascii");
  out.write("fmt ", 12, "ascii");
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20); // PCM
  out.writeUInt16LE(channels, 22);
  out.writeUInt32LE(buf.sampleRate, 24);
  out.writeUInt32LE(buf.sampleRate * blockAlign, 28);
  out.writeUInt16LE(blockAlign, 32);
  out.writeUInt16LE(24, 34);
  out.write("data", 36, "ascii");
  out.writeUInt32LE(dataSize, 40);

  let off = 44;
  for (let i = 0; i < frames; i++) {
    const l = Math.max(-1, Math.min(1, buf.left[i]!));
    const r = Math.max(-1, Math.min(1, buf.right[i]!));
    let il = Math.round(l * 8388607);
    let ir = Math.round(r * 8388607);
    if (il < 0) il += 0x1000000;
    if (ir < 0) ir += 0x1000000;
    out[off] = il & 0xff;
    out[off + 1] = (il >> 8) & 0xff;
    out[off + 2] = (il >> 16) & 0xff;
    out[off + 3] = ir & 0xff;
    out[off + 4] = (ir >> 8) & 0xff;
    out[off + 5] = (ir >> 16) & 0xff;
    off += 6;
  }

  fs.writeFileSync(filePath, out);
}

function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

function polyBlep(t: number, dt: number): number {
  if (t < dt) {
    const x = t / dt;
    return x + x - x * x - 1;
  }
  if (t > 1 - dt) {
    const x = (t - 1) / dt;
    return x * x + x + x + 1;
  }
  return 0;
}

function bandlimitedSaw(phase: number, dt: number): number {
  return 2 * phase - 1 - polyBlep(phase, dt);
}

class DeterministicRng {
  private state: number;
  constructor(seed = 0x51a72026) {
    this.state = seed >>> 0 || 1;
  }
  nextSigned(): number {
    let x = this.state;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.state = x >>> 0;
    return (this.state / 0x80000000) - 1;
  }
}

function renderDrumNote(
  left: Float64Array,
  right: Float64Array,
  sr: number,
  startFrame: number,
  pitch: number,
  velNorm: number,
  rng: DeterministicRng
): void {
  const totalFrames = left.length;
  if (startFrame >= totalFrames) return;

  if (pitch === 35 || pitch === 36) {
    // Punchy Electropop Kick: pitch envelope 150Hz -> 47Hz + click transient + soft clip
    const durFrames = Math.min(Math.round(sr * 0.42), totalFrames - startFrame);
    let phase = 0;
    for (let i = 0; i < durFrames; i++) {
      const t = i / sr;
      const freq = 47 + 115 * Math.exp(-t * 36) + 220 * Math.exp(-t * 190);
      phase += (2 * Math.PI * freq) / sr;
      const amp = Math.exp(-t * 7.8) * (1 - Math.exp(-t * 1200));
      const click = rng.nextSigned() * 0.16 * Math.exp(-t * 320);
      const s = Math.tanh((Math.sin(phase) * 1.25 + click) * velNorm) * amp * 0.78;
      left[startFrame + i]! += s;
      right[startFrame + i]! += s;
    }
    return;
  }

  if (pitch === 38 || pitch === 40 || pitch === 39) {
    // Crisp Pop Snare / Layered Clap (39 = Clap)
    const isClap = pitch === 39;
    const durFrames = Math.min(Math.round(sr * 0.30), totalFrames - startFrame);
    let p1 = 0;
    let p2 = 0;
    let bpL = 0;
    let bpR = 0;
    for (let i = 0; i < durFrames; i++) {
      const t = i / sr;
      p1 += (2 * Math.PI * (182 + 80 * Math.exp(-t * 55))) / sr;
      p2 += (2 * Math.PI * (268 + 60 * Math.exp(-t * 55))) / sr;
      const body = isClap ? 0 : (Math.sin(p1) * 0.55 + Math.sin(p2) * 0.35) * Math.exp(-t * 24);

      // Multi-burst clap transient or snare wire envelope
      let noiseEnv = Math.exp(-t * (isClap ? 15 : 17));
      if (isClap && t < 0.028) {
        noiseEnv *= 0.45 + 0.55 * Math.abs(Math.sin(t * Math.PI * 110));
      }
      const nL = rng.nextSigned();
      const nR = rng.nextSigned();
      bpL = 0.72 * bpL + 0.28 * nL;
      bpR = 0.72 * bpR + 0.28 * nR;
      const hpL = nL - bpL;
      const hpR = nR - bpR;

      const sL = (body + hpL * noiseEnv * 0.68) * velNorm * 0.62;
      const sR = (body + hpR * noiseEnv * 0.68) * velNorm * 0.62;
      left[startFrame + i]! += sL;
      right[startFrame + i]! += sR;
    }
    return;
  }

  // Hi-hats (42 closed, 44 pedal, 46 open) & Cymbals (49 crash, 51 ride)
  const isOpen = pitch === 46;
  const isCrash = pitch === 49 || pitch === 51 || pitch === 57;
  const durSec = isCrash ? 1.35 : isOpen ? 0.36 : 0.085;
  const decayRate = isCrash ? 2.6 : isOpen ? 8.5 : 42.0;
  const pan = isCrash ? -0.22 : isOpen ? 0.20 : 0.14;
  const gL = Math.cos(((pan + 1) * Math.PI) / 4);
  const gR = Math.sin(((pan + 1) * Math.PI) / 4);

  const durFrames = Math.min(Math.round(sr * durSec), totalFrames - startFrame);
  const ratios = [263.4, 389.1, 517.8, 691.3, 843.7, 1089.2];
  const phases = new Float64Array(ratios.length);
  let lp = 0;

  for (let i = 0; i < durFrames; i++) {
    const t = i / sr;
    let metal = 0;
    for (let k = 0; k < ratios.length; k++) {
      phases[k]! += ratios[k]! / sr;
      if (phases[k]! >= 1) phases[k]! -= 1;
      metal += phases[k]! < 0.5 ? 1 : -1;
    }
    const raw = (metal / ratios.length) * 0.55 + rng.nextSigned() * 0.45;
    lp += 0.22 * (raw - lp);
    const hp = raw - lp;
    const env = Math.exp(-t * decayRate) * (1 - Math.exp(-t * 1800));
    const sig = hp * env * velNorm * (isCrash ? 0.36 : 0.28);
    left[startFrame + i]! += sig * gL;
    right[startFrame + i]! += sig * gR;
  }
}

function renderPitchedNote(
  left: Float64Array,
  right: Float64Array,
  sr: number,
  startFrame: number,
  durFrames: number,
  note: InstrumentNote,
  patch: InstrumentPatch
): void {
  const totalFrames = left.length;
  if (startFrame >= totalFrames || durFrames <= 0) return;
  const f0 = midiToHz(note.pitch);
  const vel = Math.max(0.05, Math.min(1, note.velocity / 127));

  const releaseSec =
    patch === "warm_pad" || patch === "strings"
      ? 0.45
      : patch === "electric_piano"
        ? 0.22
        : patch === "pluck_arp"
          ? 0.16
          : 0.08;
  const relFrames = Math.round(sr * releaseSec);
  const maxFrames = Math.min(durFrames + relFrames, totalFrames - startFrame);
  const noteEndSec = durFrames / sr;

  if (patch === "synth_bass") {
    let phSaw = 0;
    let phSub = 0;
    const dt = f0 / sr;
    let ic1 = 0;
    let ic2 = 0;
    for (let i = 0; i < maxFrames; i++) {
      const t = i / sr;
      let env = 1;
      if (t < 0.005) env = t / 0.005;
      else if (t < noteEndSec) env = 0.72 + 0.28 * Math.exp(-(t - 0.005) * 9);
      else env = 0.72 * Math.exp(-(t - noteEndSec) * 26);

      phSaw += dt;
      if (phSaw >= 1) phSaw -= 1;
      phSub += (dt * 0.5);
      if (phSub >= 1) phSub -= 1;

      const osc = bandlimitedSaw(phSaw, dt) * 0.62 + Math.sin(2 * Math.PI * phSub) * 0.58;
      // 2-pole ZDF low-pass filter sweep
      const cutoffHz = Math.min(sr * 0.42, f0 * (1.8 + 4.8 * vel * Math.exp(-t * 11)));
      const g = Math.tan((Math.PI * cutoffHz) / sr);
      const k = 1.35; // gentle resonance
      const a1 = 1 / (1 + g * (g + k));
      const a2 = g * a1;
      const a3 = g * a2;
      const v3 = osc - ic2;
      const v1 = a1 * ic1 + a2 * v3;
      const v2 = ic2 + a2 * ic1 + a3 * v3;
      ic1 = 2 * v1 - ic1;
      ic2 = 2 * v2 - ic2;

      const s = Math.tanh(v2 * 1.3) * env * vel * 0.48;
      left[startFrame + i]! += s;
      right[startFrame + i]! += s;
    }
    return;
  }

  if (patch === "electric_piano") {
    let phC = 0;
    let phM1 = 0;
    let phM2 = 0;
    const wC = (2 * Math.PI * f0) / sr;
    const wM1 = wC * 1.0;
    const wM2 = wC * 7.0; // classic DX7 tine harmonic
    for (let i = 0; i < maxFrames; i++) {
      const t = i / sr;
      let amp = 1;
      if (t < 0.004) amp = t / 0.004;
      else if (t < noteEndSec) amp = Math.exp(-(t - 0.004) * 1.65);
      else amp = Math.exp(-(noteEndSec - 0.004) * 1.65) * Math.exp(-(t - noteEndSec) * 11);

      const idx1 = 1.45 * vel * Math.exp(-t * 2.8);
      const idx2 = 0.55 * vel * Math.exp(-t * 14.0);
      phC += wC;
      phM1 += wM1;
      phM2 += wM2;
      const sig = Math.sin(phC + idx1 * Math.sin(phM1) + idx2 * Math.sin(phM2)) * amp * vel * 0.26;
      // Subtle stereo tremolo/chorus spread
      const panMod = 0.14 * Math.sin(2 * Math.PI * 3.2 * t);
      left[startFrame + i]! += sig * (1 - panMod);
      right[startFrame + i]! += sig * (1 + panMod);
    }
    return;
  }

  // Polyphonic Stereo Unison Voices: warm_pad, strings, pluck_arp, supersaw_lead
  const detunesCents =
    patch === "pluck_arp"
      ? [-7, 0, 7]
      : [-16, -7, 0, 7, 16];
  const pans =
    patch === "pluck_arp"
      ? [-0.45, 0, 0.45]
      : [-0.75, -0.35, 0, 0.35, 0.75];

  const vCount = detunesCents.length;
  const dts = detunesCents.map((c) => (f0 * Math.pow(2, c / 1200)) / sr);
  const phases = detunesCents.map((_, idx) => (idx * 0.23) % 1);
  const gLs = pans.map((p) => Math.cos(((p + 1) * Math.PI) / 4) / Math.sqrt(vCount));
  const gRs = pans.map((p) => Math.sin(((p + 1) * Math.PI) / 4) / Math.sqrt(vCount));

  const attackSec = patch === "warm_pad" ? 0.18 : patch === "strings" ? 0.12 : 0.005;
  let lpL = 0;
  let lpR = 0;

  for (let i = 0; i < maxFrames; i++) {
    const t = i / sr;
    let env = 1;
    if (t < attackSec) {
      env = t / attackSec;
    } else if (t < noteEndSec) {
      if (patch === "pluck_arp") {
        env = 0.18 + 0.82 * Math.exp(-(t - attackSec) * 7.5);
      } else {
        env = 0.86 + 0.14 * Math.exp(-(t - attackSec) * 2.5);
      }
    } else {
      const endEnv =
        patch === "pluck_arp"
          ? 0.18 + 0.82 * Math.exp(-Math.max(0, noteEndSec - attackSec) * 7.5)
          : 0.88;
      env = endEnv * Math.exp(-(t - noteEndSec) * (1 / Math.max(0.03, releaseSec * 0.45)));
    }

    let sumL = 0;
    let sumR = 0;
    for (let v = 0; v < vCount; v++) {
      let ph = phases[v]! + dts[v]!;
      if (ph >= 1) ph -= 1;
      phases[v] = ph;
      const osc = bandlimitedSaw(ph, dts[v]!);
      sumL += osc * gLs[v]!;
      sumR += osc * gRs[v]!;
    }

    const cutoffHz =
      patch === "warm_pad"
        ? Math.min(sr * 0.4, f0 * 3.4 + 900)
        : patch === "strings"
          ? Math.min(sr * 0.42, f0 * 5.2 + 1600)
          : patch === "pluck_arp"
            ? Math.min(sr * 0.44, f0 * (1.8 + 7.5 * Math.exp(-t * 10)))
            : Math.min(sr * 0.45, f0 * 8.0 + 2800);

    const alpha = 1 - Math.exp((-2 * Math.PI * cutoffHz) / sr);
    lpL += alpha * (sumL - lpL);
    lpR += alpha * (sumR - lpR);

    const gain =
      patch === "warm_pad"
        ? 0.22
        : patch === "strings"
          ? 0.24
          : patch === "pluck_arp"
            ? 0.30
            : 0.28;

    left[startFrame + i]! += lpL * env * vel * gain;
    right[startFrame + i]! += lpR * env * vel * gain;
  }
}

function applyDcBlockerStereoInPlace(left: Float64Array, right: Float64Array, sampleRate: number, cutoffHz = 20): void {
  const r = Math.exp((-2 * Math.PI * cutoffHz) / Math.max(1, sampleRate));
  let prevXL = 0;
  let prevYL = 0;
  let prevXR = 0;
  let prevYR = 0;
  for (let i = 0; i < left.length; i++) {
    const xL = left[i]!;
    const yL = xL - prevXL + r * prevYL;
    prevXL = xL;
    prevYL = yL;
    left[i] = yL;

    const xR = right[i]!;
    const yR = xR - prevXR + r * prevYR;
    prevXR = xR;
    prevYR = yR;
    right[i] = yR;
  }
}

export function renderInstrumentTrackBuffer(
  track: SongInstrumentTrack,
  manifest: SongManifest,
  totalFrames: number,
  sampleRate = STUDIO_SAMPLE_RATE
): StereoBuffer {
  const left = new Float64Array(totalFrames);
  const right = new Float64Array(totalFrames);
  const rng = new DeterministicRng(0x13579bdf ^ track.midi_channel);

  for (const n of track.notes) {
    const startSec = tickToSec(n.start, manifest);
    const endSec = tickToSec(n.start + n.duration, manifest);
    const startFrame = Math.max(0, Math.round(startSec * sampleRate));
    const durFrames = Math.max(1, Math.round((endSec - startSec) * sampleRate));
    if (track.patch === "drums" || track.midi_channel === 9) {
      renderDrumNote(left, right, sampleRate, startFrame, n.pitch, Math.max(0.05, Math.min(1, n.velocity / 127)), rng);
    } else {
      renderPitchedNote(left, right, sampleRate, startFrame, durFrames, n, track.patch);
    }
  }

  applyDcBlockerStereoInPlace(left, right, sampleRate, 20);
  return { sampleRate, left, right };
}

export interface RenderedAccompanimentResult {
  sampleRate: number;
  durationSec: number;
  stemPaths: Record<string, string>;
  accompanimentWavPath: string;
}

export function renderAllAccompanimentStems(
  manifest: SongManifest,
  outputDir: string,
  tailSec = 2.0,
  sampleRate = STUDIO_SAMPLE_RATE
): RenderedAccompanimentResult {
  const endTick = getSongEndTick(manifest);
  const durationSec = Number((tickToSec(endTick, manifest) + tailSec).toFixed(4));
  const totalFrames = Math.max(sampleRate, Math.ceil(durationSec * sampleRate));

  const stemsDir = path.join(outputDir, "stems");
  fs.mkdirSync(stemsDir, { recursive: true });

  const accL = new Float64Array(totalFrames);
  const accR = new Float64Array(totalFrames);
  const stemPaths: Record<string, string> = {};

  for (const trk of manifest.instrument_tracks) {
    const buf = renderInstrumentTrackBuffer(trk, manifest, totalFrames, sampleRate);
    const stemPath = path.join(stemsDir, `${trk.id}.wav`);
    writeStereoPcm24Wav(stemPath, buf);
    trk.stem_wav_path = stemPath;
    stemPaths[trk.id] = stemPath;

    const cfg = manifest.mix_settings.tracks[trk.id];
    if (cfg?.mute) continue;
    const linGain = Math.pow(10, (cfg?.gain_db ?? -3) / 20);
    const pan = Math.max(-1, Math.min(1, cfg?.pan ?? 0));
    const pL = Math.cos(((pan + 1) * Math.PI) / 4);
    const pR = Math.sin(((pan + 1) * Math.PI) / 4);

    for (let i = 0; i < totalFrames; i++) {
      const mL = buf.left[i]! * linGain;
      const mR = buf.right[i]! * linGain;
      accL[i]! += mL * pL;
      accR[i]! += mR * pR;
    }
  }

  applyDcBlockerStereoInPlace(accL, accR, sampleRate, 20);

  // Soft ceiling protection on unmastered accompaniment preview bus
  let maxPeak = 0;
  for (let i = 0; i < totalFrames; i++) {
    const a = Math.max(Math.abs(accL[i]!), Math.abs(accR[i]!));
    if (a > maxPeak) maxPeak = a;
  }
  if (maxPeak > 0.89) {
    const scale = 0.89 / maxPeak;
    for (let i = 0; i < totalFrames; i++) {
      accL[i]! *= scale;
      accR[i]! *= scale;
    }
  }

  const accompanimentWavPath = path.join(outputDir, "accompaniment.wav");
  writeStereoPcm24Wav(accompanimentWavPath, { sampleRate, left: accL, right: accR });
  manifest.artifacts.accompaniment_wav_path = accompanimentWavPath;

  return {
    sampleRate,
    durationSec,
    stemPaths,
    accompanimentWavPath,
  };
}
