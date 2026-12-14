import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { evaluateVocalAudio, retuneScoreFromEvaluation } from "../src/audio/vocal-evaluator.js";
import { inspectWavFile } from "../src/audio/wav.js";
import { VocalMcpService } from "../src/mcp/service.js";
import {
  renderAllAccompanimentStems,
  STUDIO_SAMPLE_RATE,
  writeStereoPcm24Wav,
  type StereoBuffer,
} from "../src/studio/accompaniment.js";
import { buildSongMidiBuffer, inspectSmfBuffer } from "../src/studio/midi.js";
import {
  applyLookaheadTruePeakLimiter,
  decodeWavToStereo,
  measureLoudnessAndTruePeak,
} from "../src/studio/mixer.js";
import {
  commitManifestRevision,
  createSongManifest,
  measureToTick,
  secToTick,
  tickToSec,
} from "../src/studio/song-manifest.js";
import type { RenderBackend, VocalScoreInput } from "../src/types.js";

function synthMonoVocalWav(
  sr: number,
  segments: Array<{
    startSec: number;
    endSec: number;
    midi: number;
    centsOffset?: number;
    amp?: number;
    vibHz?: number;
    vibDepthCents?: number;
  }>,
  totalSec: number
): Buffer {
  const frames = Math.ceil(totalSec * sr);
  const mono = new Float64Array(frames);
  for (const seg of segments) {
    const s0 = Math.max(0, Math.round(seg.startSec * sr));
    const s1 = Math.min(frames, Math.round(seg.endSec * sr));
    let phase = 0;
    const amp = seg.amp ?? 0.35;
    for (let i = s0; i < s1; i++) {
      const t = (i - s0) / sr;
      const dur = Math.max(0.01, seg.endSec - seg.startSec);
      const env = Math.min(1, t / 0.012) * Math.min(1, (dur - t) / 0.015);
      const vib = seg.vibHz && seg.vibDepthCents ? seg.vibDepthCents * Math.sin(2 * Math.PI * seg.vibHz * t) : 0;
      const pitchMidi = seg.midi + ((seg.centsOffset ?? 0) + vib) / 100;
      const f0 = 440 * Math.pow(2, (pitchMidi - 69) / 12);
      phase += (2 * Math.PI * f0) / sr;
      // Rich harmonic vocal-like waveform for reliable YIN F0 & 2.6kHz presence energy
      const sig =
        0.65 * Math.sin(phase) +
        0.22 * Math.sin(2 * phase) +
        0.10 * Math.sin(3 * phase) +
        0.06 * Math.sin(6 * phase);
      mono[i]! += sig * amp * Math.max(0, env);
    }
  }
  const tmpFile = path.join(os.tmpdir(), `vocal-synth-test-${process.pid}-${Date.now()}-${Math.random()}.wav`);
  writeStereoPcm24Wav(tmpFile, { sampleRate: sr, left: mono, right: mono });
  const buf = fs.readFileSync(tmpFile);
  fs.rmSync(tmpFile, { force: true });
  return buf;
}

test("SongManifest: multi-tempo tick/sec round-trip, measureToTick, and SHA-256 revision history", () => {
  const manifest = createSongManifest({
    title: "Tempo & Revision Test",
    bpm: 120,
    tempo_map: [
      { tick: 0, bpm: 120 },
      { tick: 1920, bpm: 150 },
    ],
    time_signature: { numerator: 3, denominator: 4 },
    key: { tonic: "F", scale: "major" },
  });

  // 1920 ticks at 120 BPM = 2.0s; next 960 ticks at 150 BPM = 0.8s -> total 2.8s
  const t2880 = tickToSec(2880, manifest);
  assert.ok(Math.abs(t2880 - 2.8) < 1e-6);
  assert.equal(secToTick(2.8, manifest), 2880);
  // 3/4 time signature -> 1440 ticks per measure
  assert.equal(measureToTick(4, manifest), 5760);

  const sha1 = manifest.content_sha256;
  assert.equal(manifest.revision, 1);
  manifest.sections.push({ id: "intro", name: "Intro", start_tick: 0, end_tick: 2880, energy: 0.4 });
  commitManifestRevision(manifest, "added_intro");
  assert.equal(manifest.revision, 2);
  assert.notEqual(manifest.content_sha256, sha1);
  assert.equal(manifest.history.length, 2);
});

test("MIDI & Multi-Stem Accompaniment + True-Peak Limiter guarantee <= -1.0 dBTP", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "piapro-p2-test-"));
  try {
    const manifest = createSongManifest({
      title: "Accompaniment Test",
      bpm: 128,
      sections: [{ id: "s1", name: "Main", start_tick: 0, end_tick: 1920, energy: 0.8 }],
      vocal_tracks: [
        {
          id: "lead",
          name: "Miku Lead",
          role: "lead",
          singer: "Original",
          notes: [
            { start: 0, duration: 480, pitch: 65, lyric: "み" },
            { start: 480, duration: 480, pitch: 67, lyric: "く" },
          ],
        },
      ],
      instrument_tracks: [
        {
          id: "drums",
          name: "Drums",
          patch: "drums",
          midi_channel: 9,
          gm_program: 0,
          notes: [
            { start: 0, duration: 240, pitch: 36, velocity: 112 },
            { start: 240, duration: 120, pitch: 42, velocity: 84 },
            { start: 480, duration: 240, pitch: 38, velocity: 108 },
            { start: 960, duration: 240, pitch: 49, velocity: 98 },
          ],
        },
        {
          id: "bass",
          name: "Synth Bass",
          patch: "synth_bass",
          midi_channel: 1,
          gm_program: 38,
          notes: [{ start: 0, duration: 960, pitch: 41, velocity: 105 }],
        },
        {
          id: "epiano",
          name: "Electric Piano",
          patch: "electric_piano",
          midi_channel: 2,
          gm_program: 4,
          notes: [
            { start: 0, duration: 960, pitch: 65, velocity: 90 },
            { start: 0, duration: 960, pitch: 69, velocity: 88 },
            { start: 0, duration: 960, pitch: 72, velocity: 86 },
          ],
        },
      ],
    });

    const midiBuf = buildSongMidiBuffer(manifest);
    const smf = inspectSmfBuffer(midiBuf);
    assert.equal(smf.format, 1);
    assert.equal(smf.trackCount, 5); // Conductor + 1 Vocal + 3 Instruments
    assert.equal(smf.ppq, 480);
    assert.equal(smf.noteOnCount, 2 + 4 + 1 + 3);

    const acc = renderAllAccompanimentStems(manifest, tmpDir, 0.5);
    assert.equal(acc.sampleRate, STUDIO_SAMPLE_RATE);
    for (const id of ["drums", "bass", "epiano"]) {
      const info = inspectWavFile(acc.stemPaths[id]!, { minDurationSec: 1.5, silencePeakThreshold: 0.01 });
      assert.equal(info.bitsPerSample, 24);
      assert.equal(info.channels, 2);
    }

    // Stress True-Peak limiter with hot inter-sample high-frequency cosine (+3.5 dBFS)
    const hotN = STUDIO_SAMPLE_RATE;
    const hotL = new Float64Array(hotN);
    const hotR = new Float64Array(hotN);
    for (let i = 0; i < hotN; i++) {
      hotL[i] = 1.5 * Math.cos((2 * Math.PI * 11025 * i) / STUDIO_SAMPLE_RATE + 0.37);
      hotR[i] = 1.5 * Math.sin((2 * Math.PI * 9600 * i) / STUDIO_SAMPLE_RATE + 0.19);
    }
    const hotBuf: StereoBuffer = { sampleRate: STUDIO_SAMPLE_RATE, left: hotL, right: hotR };
    applyLookaheadTruePeakLimiter(hotBuf, -1.0);
    const rep = measureLoudnessAndTruePeak(hotBuf);
    assert.ok(rep.truePeakDbtp <= -1.0, `Expected truePeakDbtp <= -1.0, got ${rep.truePeakDbtp}`);
    assert.equal(rep.clippedSamples, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("VocalEvaluator & Retuner: preserves natural vibrato while correcting sharp pitch and weak dynamics", () => {
  const score: VocalScoreInput = {
    bpm: 120,
    singer: "Original",
    notes: [
      { start: 0, duration: 960, pitch: 69, lyric: "あ" },    // 0.0..1.0s: clean A4 with 5.6Hz +-32c vibrato
      { start: 960, duration: 960, pitch: 72, lyric: "さ" },  // 1.0..2.0s: +44c sharp & flat-lined (no vibrato)
      { start: 1920, duration: 960, pitch: 74, lyric: "ひ" }, // 2.0..3.0s: -8.5 dB quiet note
    ],
  };

  const wavBuf = synthMonoVocalWav(
    STUDIO_SAMPLE_RATE,
    [
      { startSec: 0.0, endSec: 1.0, midi: 69, centsOffset: 0, amp: 0.36, vibHz: 5.6, vibDepthCents: 32 },
      { startSec: 1.0, endSec: 2.0, midi: 72, centsOffset: 44, amp: 0.36 },
      { startSec: 2.0, endSec: 3.0, midi: 74, centsOffset: -2, amp: 0.09 },
    ],
    3.2
  );

  const report = evaluateVocalAudio(wavBuf, score);
  assert.equal(report.dropoutNoteCount, 0);

  // Note 0 has 32c vibrato around 0c center -> medianCentsOffset stays near 0 (not penalized!) and vibrato detected
  const n0 = report.notes[0]!;
  assert.ok(n0.medianCentsOffset !== null && Math.abs(n0.medianCentsOffset) < 8, `n0 cents=${n0.medianCentsOffset}`);
  assert.ok(!n0.flags.includes("sharp_center_pitch") && !n0.flags.includes("flat_center_pitch"));
  assert.ok(n0.vibratoDepthCents >= 15, `expected vibrato depth >= 15c, got ${n0.vibratoDepthCents}`);

  // Note 1 (+44c sharp) IS flagged and receives negative PIT compensation + progressive vibrato
  const n1 = report.notes[1]!;
  assert.ok(n1.flags.includes("sharp_center_pitch"), `expected sharp_center_pitch on n1, flags=${n1.flags}`);

  const retuned = retuneScoreFromEvaluation(score, report);
  assert.ok(retuned.adjustments.length >= 3, `expected >= 3 retune adjustments, got ${retuned.adjustments.join("; ")}`);
  const pitCurve = retuned.retunedScore.control_curves?.pitch_bend ?? [];
  assert.ok(pitCurve.some((pt) => pt.value < -500), "expected negative PIT compensation for +44c sharp note");
  assert.ok(retuned.retunedScore.notes[1]!.vibrato !== undefined, "expected progressive vibrato added to sustained note 1");
});

test("End-to-end MCP Studio Pipeline: list_voicebanks -> build_song_project -> evaluate_vocal(auto_retune) -> mix_song_project", async () => {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), "piapro-mcp-e2e-"));
  try {
    const simBackend: RenderBackend = {
      name: "sim-vocal-backend",
      async render(req) {
        const score = JSON.parse(fs.readFileSync(path.join(req.localJobDir, "score.json"), "utf8")) as VocalScoreInput;
        const hasNegPit = (score.control_curves?.pitch_bend ?? []).some((p) => p.value < -300);
        const segs = score.notes.map((n, idx) => ({
          startSec: (n.start / 480) * (60 / score.bpm),
          endSec: ((n.start + n.duration) / 480) * (60 / score.bpm),
          midi: n.pitch,
          centsOffset: idx === 1 && !hasNegPit ? 38 : 2,
          amp: 0.38,
          vibHz: 5.5,
          vibDepthCents: 20,
        }));
        const totalSec = Math.max(2.5, (segs[segs.length - 1]?.endSec ?? 2.0) + 0.3);
        const wav = synthMonoVocalWav(STUDIO_SAMPLE_RATE, segs, totalSec);
        fs.writeFileSync(req.localOutputWavPath, wav);
        return { status: "completed", localWavPath: req.localOutputWavPath, cleanupVerified: true, nextJobReady: true };
      },
    };

    const svc = new VocalMcpService({ dataDir: tmpData, backend: simBackend });
    const vbs = svc.listVoicebanks();
    assert.equal(vbs.payload.voicebanks.length, 6);

    const built = svc.buildSongProject({
      title: "E2E Studio Song",
      theme: "Awakening test",
      bpm: 120,
      key: { tonic: "F", scale: "major" },
      sections: [{ id: "chorus", name: "Chorus", start_tick: 0, end_tick: 3840, energy: 0.9 }],
      vocal_tracks: [
        {
          id: "lead",
          name: "Miku Solid Lead",
          role: "lead",
          singer: "Solid",
          notes: [
            { start: 0, duration: 960, pitch: 65, lyric: "う", evec: { color: "power" } },
            { start: 960, duration: 960, pitch: 69, lyric: "た" },
            { start: 1920, duration: 1440, pitch: 72, lyric: "う" },
          ],
        },
      ],
      instrument_tracks: [
        {
          id: "drums",
          name: "Drums",
          patch: "drums",
          midi_channel: 9,
          gm_program: 0,
          notes: [
            { start: 0, duration: 240, pitch: 36, velocity: 112 },
            { start: 480, duration: 240, pitch: 38, velocity: 106 },
            { start: 960, duration: 240, pitch: 36, velocity: 112 },
            { start: 1440, duration: 240, pitch: 38, velocity: 106 },
            { start: 1920, duration: 240, pitch: 36, velocity: 112 },
            { start: 2400, duration: 240, pitch: 38, velocity: 106 },
          ],
        },
        {
          id: "pad",
          name: "Warm Pad",
          patch: "warm_pad",
          midi_channel: 2,
          gm_program: 89,
          notes: [
            { start: 0, duration: 3360, pitch: 65, velocity: 86 },
            { start: 0, duration: 3360, pitch: 69, velocity: 84 },
            { start: 0, duration: 3360, pitch: 72, velocity: 82 },
          ],
        },
      ],
      target_lufs: -14.0,
      true_peak_ceiling_dbtp: -1.0,
    });
    assert.equal(built.isError, false);
    const songId = built.payload.song_id!;
    const leadJobId = built.payload.vocal_jobs![0]!.job_id;

    const r1 = await svc.renderVocal({ job_id: leadJobId });
    assert.equal(r1.payload.status, "completed");

    const ev1 = svc.evaluateVocal({ job_id: leadJobId, auto_retune: true, song_id: songId });
    assert.equal(ev1.isError, false);
    const retunedJobId = ev1.payload.retuned_job_id!;
    assert.ok(retunedJobId && retunedJobId !== leadJobId);

    const r2 = await svc.renderVocal({ job_id: retunedJobId });
    assert.equal(r2.payload.status, "completed");
    const ev2 = svc.evaluateVocal({ job_id: retunedJobId, song_id: songId });
    assert.ok(ev2.payload.evaluation!.meanAbsCentsError < ev1.payload.evaluation!.meanAbsCentsError);

    const mixed = svc.mixSongProject({
      song_id: songId,
      target_lufs: -14.0,
      true_peak_ceiling_dbtp: -1.0,
      vocal_job_overrides: { lead: retunedJobId },
    });
    assert.equal(mixed.isError, false);
    assert.deepEqual(mixed.payload.included_tracks, ["lead", "drums", "pad"]);
    const after = mixed.payload.loudness_after_master!;
    assert.ok(after.truePeakDbtp <= -1.0, `Expected <= -1.0 dBTP, got ${after.truePeakDbtp}`);
    assert.ok(Math.abs(after.integratedLufs - -14.0) <= 0.8, `Expected ~-14.0 LUFS, got ${after.integratedLufs}`);
    const decodedMaster = decodeWavToStereo(mixed.payload.master_wav_path!);
    assert.equal(decodedMaster.sampleRate, STUDIO_SAMPLE_RATE);
  } finally {
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});
