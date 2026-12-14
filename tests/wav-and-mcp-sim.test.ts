import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  analyzeTerminalPitchBuffer,
  analyzeTerminalPitchFile,
  decodeWavMonoSamples,
  inspectWavBuffer,
  WavValidationError,
} from "../src/audio/wav.js";
import { VocalMcpService } from "../src/mcp/service.js";
import type { BackendRenderRequest, BackendRenderResult, RenderBackend, VocalScoreInput } from "../src/types.js";
import { generateVsqxFromResolved, parseVsqx, TICKS_PER_QUARTER, validateAndResolveScore } from "../src/vsqx/converter.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXAMPLES_DIR = path.resolve(__dirname, "..", "..", "examples");
const caseA = JSON.parse(fs.readFileSync(path.join(EXAMPLES_DIR, "case-a.json"), "utf8")) as VocalScoreInput;
const caseB = JSON.parse(fs.readFileSync(path.join(EXAMPLES_DIR, "case-b.json"), "utf8")) as VocalScoreInput;

/**
 * Synthesizes a genuine RIFF/WAVE PCM16 buffer directly from parsed VSQX notes
 * (converting each note's MIDI pitch to its fundamental frequency and applying phoneme-dependent harmonics)
 * so simulated A -> B -> A renders produce distinct, pitch-verifiable audio without fixed-file reuse.
 */
function synthesizeWavFromVsqxXml(xml: string, sampleRate = 24000, amplitude = 0.45): Buffer {
  const parsed = parseVsqx(xml);
  const secPerTick = 60 / (parsed.bpm * TICKS_PER_QUARTER);
  const totalSec = parsed.partPlayTimeTicks * secPerTick;
  const totalFrames = Math.max(1, Math.round(totalSec * sampleRate));
  const samples = new Int16Array(totalFrames);

  for (const note of parsed.notes) {
    const startFrame = Math.max(0, Math.round(note.start * secPerTick * sampleRate));
    const endFrame = Math.min(totalFrames, Math.round((note.start + note.duration) * secPerTick * sampleRate));
    const freq = 440 * Math.pow(2, (note.pitch - 69) / 12);
    // Slight harmonic signature derived from phoneme string so different lyrics also change waveform timbre
    const phonemeHash = [...note.phoneme].reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
    const h2Weight = 0.15 + ((phonemeHash % 7) * 0.03);

    for (let f = startFrame; f < endFrame; f++) {
      const t = (f - startFrame) / sampleRate;
      const durSec = (endFrame - startFrame) / sampleRate;
      const attack = Math.min(1, t / 0.015);
      const release = Math.min(1, Math.max(0, (durSec - t) / 0.025));
      const env = attack * release;
      const wave = Math.sin(2 * Math.PI * freq * t) + h2Weight * Math.sin(2 * Math.PI * freq * 2 * t);
      const norm = (wave / (1 + h2Weight)) * amplitude * env;
      samples[f] = Math.max(-32767, Math.min(32767, Math.round(norm * 32767)));
    }
  }

  const dataBytes = samples.byteLength;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // Mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(dataBytes, 40);

  return Buffer.concat([header, Buffer.from(samples.buffer)]);
}

/** Goertzel magnitude helper to verify dominant terminal note pitch in [3.0s, 3.8s]. */
function goertzelPower(wavBuf: Buffer, targetFreq: number, startSec: number, endSec: number): number {
  const sampleRate = wavBuf.readUInt32LE(24);
  const dataStart = 44;
  const sFrame = Math.floor(startSec * sampleRate);
  const eFrame = Math.floor(endSec * sampleRate);
  const N = eFrame - sFrame;
  const k = Math.round((N * targetFreq) / sampleRate);
  const omega = (2 * Math.PI * k) / N;
  const coeff = 2 * Math.cos(omega);
  let s1 = 0;
  let s2 = 0;
  for (let i = sFrame; i < eFrame; i++) {
    const x = wavBuf.readInt16LE(dataStart + i * 2) / 32768;
    const s0 = x + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return s1 * s1 + s2 * s2 - coeff * s1 * s2;
}

test("WAV decoder supports 24-bit PCM with JUNK chunk and rejects silent, truncated, or under-length files", () => {
  const sr = 48000;
  const frames = sr * 1; // 1.0 sec
  const junkChunk = Buffer.alloc(16);
  junkChunk.write("JUNK", 0, "ascii");
  junkChunk.writeUInt32LE(8, 4);

  const fmtChunk = Buffer.alloc(24);
  fmtChunk.write("fmt ", 0, "ascii");
  fmtChunk.writeUInt32LE(16, 4);
  fmtChunk.writeUInt16LE(1, 8); // PCM
  fmtChunk.writeUInt16LE(1, 10); // Mono
  fmtChunk.writeUInt32LE(sr, 12);
  fmtChunk.writeUInt32LE(sr * 3, 16);
  fmtChunk.writeUInt16LE(3, 20);
  fmtChunk.writeUInt16LE(24, 22);

  const dataSize = frames * 3;
  const dataHeader = Buffer.alloc(8);
  dataHeader.write("data", 0, "ascii");
  dataHeader.writeUInt32LE(dataSize, 4);
  const pcm24 = Buffer.alloc(dataSize);
  for (let i = 0; i < frames; i++) {
    const v = Math.round(Math.sin((2 * Math.PI * 440 * i) / sr) * 0.5 * 8388607);
    pcm24[i * 3] = v & 0xff;
    pcm24[i * 3 + 1] = (v >> 8) & 0xff;
    pcm24[i * 3 + 2] = (v >> 16) & 0xff;
  }

  const bodySize = 4 + junkChunk.length + fmtChunk.length + dataHeader.length + pcm24.length;
  const riffHeader = Buffer.alloc(12);
  riffHeader.write("RIFF", 0, "ascii");
  riffHeader.writeUInt32LE(bodySize, 4);
  riffHeader.write("WAVE", 8, "ascii");

  const valid24 = Buffer.concat([riffHeader, junkChunk, fmtChunk, dataHeader, pcm24]);
  const info = inspectWavBuffer(valid24, { minDurationSec: 0.9 });
  assert.equal(info.bitsPerSample, 24);
  assert.equal(info.durationSec, 1.0);
  assert.ok(info.peak > 0.49 && info.peak < 0.51);

  // Truncated WAV (simulating aborted export mid-write)
  const truncated = valid24.subarray(0, valid24.length - 500);
  assert.throws(
    () => inspectWavBuffer(truncated),
    (err: unknown) => err instanceof WavValidationError && err.code === "wav_truncated"
  );

  // Under-length WAV
  assert.throws(
    () => inspectWavBuffer(valid24, { minDurationSec: 3.5 }),
    (err: unknown) => err instanceof WavValidationError && err.code === "wav_duration_too_short"
  );

  // Silent WAV
  const silentBuf = synthesizeWavFromVsqxXml(
    [
      '<?xml version="1.0" encoding="UTF-8" standalone="no"?>',
      '<vsq4 xmlns="http://www.yamaha.co.jp/vocaloid/schema/vsq4/"><vender>Y</vender><version>4</version>',
      "<vVoiceTable><vVoice><bs>0</bs><pc>0</pc><id>X</id><name>M</name></vVoice></vVoiceTable>",
      "<masterTrack><resolution>480</resolution><preMeasure>4</preMeasure><timeSig><m>0</m><nu>4</nu><de>4</de></timeSig><tempo><t>0</t><v>12000</v></tempo></masterTrack>",
      "<vsTrack><tNo>0</tNo><name>T</name><vsPart><t>7680</t><playTime>3840</playTime><note><t>0</t><dur>480</dur><n>60</n><v>64</v><y>あ</y><p>a</p></note></vsPart></vsTrack></vsq4>",
    ].join(""),
    24000,
    0.0
  );
  assert.throws(
    () => inspectWavBuffer(silentBuf),
    (err: unknown) => err instanceof WavValidationError && err.code === "wav_silent"
  );
});

test("Simulated MCP A -> B -> A continuous execution produces distinct verified WAVs and serializes concurrent GUI renders", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "piapro-mcp-aba-"));
  try {
    let activeRenders = 0;
    let maxObservedConcurrency = 0;

    const synthBackend: RenderBackend = {
      name: "simulated-vsqx-synth",
      async render(req: BackendRenderRequest): Promise<BackendRenderResult> {
        activeRenders++;
        if (activeRenders > maxObservedConcurrency) {
          maxObservedConcurrency = activeRenders;
        }
        try {
          await new Promise((r) => setTimeout(r, 25));
          const xml = fs.readFileSync(req.localVsqxPath, "utf8");
          const wav = synthesizeWavFromVsqxXml(xml);
          fs.writeFileSync(req.localOutputWavPath, wav);
          return {
            status: "completed",
            localWavPath: req.localOutputWavPath,
          };
        } finally {
          activeRenders--;
        }
      },
    };

    const service = new VocalMcpService({ dataDir: tmpDir, backend: synthBackend });

    // Prepare A1, B, A2
    const prepA1 = service.prepareVocal(caseA);
    const prepB = service.prepareVocal(caseB);
    const prepA2 = service.prepareVocal(caseA);
    assert.equal(prepA1.isError, false);
    assert.equal(prepB.isError, false);
    assert.equal(prepA2.isError, false);

    const idA1 = prepA1.payload.job_id!;
    const idB = prepB.payload.job_id!;
    const idA2 = prepA2.payload.job_id!;
    assert.notEqual(idA1, idB);
    assert.notEqual(idA1, idA2);

    // Run A1 -> B -> A2 (fire concurrently to ALSO prove strict GUI serialization!)
    const [renA1, renB, renA2] = await Promise.all([
      service.renderVocal({ job_id: idA1 }),
      service.renderVocal({ job_id: idB }),
      service.renderVocal({ job_id: idA2 }),
    ]);

    assert.equal(maxObservedConcurrency, 1, "GUI renders must be strictly serialized");
    assert.equal(renA1.payload.status, "completed");
    assert.equal(renB.payload.status, "completed");
    assert.equal(renA2.payload.status, "completed");

    assert.notEqual(renA1.payload.wav_path, renB.payload.wav_path);
    assert.notEqual(renA1.payload.wav_path, renA2.payload.wav_path);

    // Check duration (6.0s region = 4.0s singing + 2.0s tail margin) & non-silence
    assert.equal(renA1.payload.duration_sec, 6.0);
    assert.equal(renB.payload.duration_sec, 6.0);
    assert.equal(renA2.payload.duration_sec, 6.0);
    assert.ok((renA1.payload.peak ?? 0) > 0.3);
    assert.ok((renB.payload.peak ?? 0) > 0.3);

    // Verify terminal note frequency difference in [3.0s, 3.8s]:
    // Case A ends on MIDI 60 (C4 = 261.63 Hz, "よ"), Case B ends on MIDI 65 (F4 = 349.23 Hz, "う")
    const bufA1 = fs.readFileSync(renA1.payload.wav_path!);
    const bufB = fs.readFileSync(renB.payload.wav_path!);
    const c4Hz = 261.63;
    const f4Hz = 349.23;

    const aPowerC4 = goertzelPower(bufA1, c4Hz, 3.0, 3.8);
    const aPowerF4 = goertzelPower(bufA1, f4Hz, 3.0, 3.8);
    assert.ok(aPowerC4 > aPowerF4 * 20, "Case A terminal note must be C4 (pitch 60)");

    const bPowerF4 = goertzelPower(bufB, f4Hz, 3.0, 3.8);
    const bPowerC4 = goertzelPower(bufB, c4Hz, 3.0, 3.8);
    assert.ok(bPowerF4 > bPowerC4 * 20, "Case B terminal note must be F4 (pitch 65)");

    // Also verify YIN CMND terminal pitch analyzer on A1, B, A2
    const pitchA1 = analyzeTerminalPitchFile(renA1.payload.wav_path!);
    const pitchB = analyzeTerminalPitchFile(renB.payload.wav_path!);
    const pitchA2 = analyzeTerminalPitchFile(renA2.payload.wav_path!);
    assert.ok(Math.abs(pitchA1.midiNote - 60) <= 0.3);
    assert.ok(Math.abs(pitchA2.midiNote - 60) <= 0.3);
    assert.ok(Math.abs(pitchB.midiNote - 65) <= 0.3);
    assert.ok(pitchB.midiNote - pitchA1.midiNote >= 4.5);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Simulated MCP error & security handling: unknown job, arbitrary paths/commands, DAW not running, aborted export, stale WAV, and manual resume", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "piapro-mcp-err-"));
  try {
    let mode: "daw_not_running" | "export_stalled" | "stale_file" | "manual_ready" = "daw_not_running";

    const controllableBackend: RenderBackend = {
      name: "controllable-mock",
      async render(req: BackendRenderRequest): Promise<BackendRenderResult> {
        if (mode === "daw_not_running") {
          return {
            status: "needs_user_action",
            reasonCode: "daw_not_running",
            reason: "Cubase 15 が起動していません。",
            requiredAction: ["Cubase 15 を起動して検証プロジェクトを開いてください。"],
          };
        }
        if (mode === "export_stalled") {
          // Simulate mid-export crash leaving truncated WAV
          const full = synthesizeWavFromVsqxXml(fs.readFileSync(req.localVsqxPath, "utf8"));
          fs.writeFileSync(req.localOutputWavPath, full.subarray(0, 200));
          return {
            status: "completed",
            localWavPath: req.localOutputWavPath,
          };
        }
        if (mode === "stale_file") {
          const full = synthesizeWavFromVsqxXml(fs.readFileSync(req.localVsqxPath, "utf8"));
          fs.writeFileSync(req.localOutputWavPath, full);
          // Backdate mtime by 60 seconds to simulate leftover stale file
          const past = new Date(Date.now() - 60_000);
          fs.utimesSync(req.localOutputWavPath, past, past);
          return {
            status: "completed",
            localWavPath: req.localOutputWavPath,
          };
        }
        // manual_ready
        const full = synthesizeWavFromVsqxXml(fs.readFileSync(req.localVsqxPath, "utf8"));
        fs.writeFileSync(req.localOutputWavPath, full);
        return {
          status: "completed",
          localWavPath: req.localOutputWavPath,
        };
      },
    };

    const service = new VocalMcpService({ dataDir: tmpDir, backend: controllableBackend });

    // 1. Reject arbitrary extra fields (arbitrary path / arbitrary command)
    const arbitraryPrep = service.prepareVocal({
      ...caseA,
      output_path: "/tmp/pwn.vsqx",
    });
    assert.equal(arbitraryPrep.isError, true);
    assert.equal(arbitraryPrep.payload.status, "invalid_input");

    const arbitraryRender = await service.renderVocal({
      job_id: "550e8400-e29b-41d4-a716-446655440000",
      command: "calc.exe",
    });
    assert.equal(arbitraryRender.isError, true);
    assert.equal(arbitraryRender.payload.reason_code, "invalid_arguments");

    // 2. Reject path traversal job_id
    const traversal = await service.renderVocal({ job_id: "../../etc/passwd" });
    assert.equal(traversal.isError, true);
    assert.equal(traversal.payload.reason_code, "invalid_job_id");

    // 3. Reject unknown UUIDv4 job_id
    const unknown = await service.renderVocal({ job_id: "550e8400-e29b-41d4-a716-446655440000" });
    assert.equal(unknown.isError, true);
    assert.equal(unknown.payload.reason_code, "unknown_job");

    // 4. DAW not running -> needs_user_action, followed by resume_manual_export=true inspection
    const prep = service.prepareVocal(caseA);
    const jobId = prep.payload.job_id!;
    mode = "daw_not_running";
    const dawDown = await service.renderVocal({ job_id: jobId });
    assert.equal(dawDown.isError, false);
    assert.equal(dawDown.payload.status, "needs_user_action");
    assert.equal(dawDown.payload.reason_code, "daw_not_running");

    mode = "manual_ready";
    const resumed = await service.renderVocal({ job_id: jobId, resume_manual_export: true });
    assert.equal(resumed.isError, false);
    assert.equal(resumed.payload.status, "completed");
    assert.equal(resumed.payload.duration_sec, 6.0);

    // 5. Mid-write aborted/truncated WAV (書き出し停止) is caught and rejected
    const prep2 = service.prepareVocal(caseB);
    mode = "export_stalled";
    const stalled = await service.renderVocal({ job_id: prep2.payload.job_id! });
    assert.equal(stalled.isError, true);
    assert.equal(stalled.payload.status, "failed");
    assert.equal(stalled.payload.reason_code, "wav_truncated");

    // 6. Stale old WAV file is rejected
    const prep3 = service.prepareVocal(caseA);
    mode = "stale_file";
    const stale = await service.renderVocal({ job_id: prep3.payload.job_id! });
    assert.equal(stale.isError, true);
    assert.equal(stale.payload.status, "failed");
    assert.equal(stale.payload.reason_code, "stale_output_file");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test("Malformed WAV blockAlign throws WavValidationError, and resume_manual_export remains retryable after validation failure or timeout", async () => {
  // 1. Malformed blockAlign=1 for 16-bit mono (requires >=2) throws WavValidationError("wav_invalid_header"), not RangeError
  const badWav = Buffer.alloc(64);
  badWav.write("RIFF", 0, "ascii");
  badWav.writeUInt32LE(56, 4);
  badWav.write("WAVE", 8, "ascii");
  badWav.write("fmt ", 12, "ascii");
  badWav.writeUInt32LE(16, 16);
  badWav.writeUInt16LE(1, 20); // PCM
  badWav.writeUInt16LE(1, 22); // 1 ch
  badWav.writeUInt32LE(24000, 24);
  badWav.writeUInt32LE(48000, 28);
  badWav.writeUInt16LE(1, 32); // INVALID blockAlign=1 (< 2)
  badWav.writeUInt16LE(16, 34);
  badWav.write("data", 36, "ascii");
  badWav.writeUInt32LE(20, 40);

  assert.throws(
    () => inspectWavBuffer(badWav),
    (err: unknown) => err instanceof WavValidationError && err.code === "wav_invalid_header"
  );

  // 2. Retryable resume_manual_export + export_timeout_or_stalled failure test
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "piapro-mcp-retry-"));
  try {
    let phase: "needs_action" | "silent_manual" | "good_manual" | "worker_timeout" = "needs_action";

    const backend: RenderBackend = {
      name: "retry-and-timeout-mock",
      async render(req: BackendRenderRequest): Promise<BackendRenderResult> {
        if (phase === "needs_action") {
          return {
            status: "needs_user_action",
            reasonCode: "uia_menu_not_exposed",
            reason: "手動WAV書き出しが必要です。",
            requiredAction: ["手動でWAVを書き出してください。"],
          };
        }
        if (phase === "silent_manual") {
          const xml = fs.readFileSync(req.localVsqxPath, "utf8");
          fs.writeFileSync(req.localOutputWavPath, synthesizeWavFromVsqxXml(xml, 24000, 0.0));
          return { status: "completed", localWavPath: req.localOutputWavPath };
        }
        if (phase === "good_manual") {
          const xml = fs.readFileSync(req.localVsqxPath, "utf8");
          fs.writeFileSync(req.localOutputWavPath, synthesizeWavFromVsqxXml(xml, 24000, 0.5));
          return { status: "completed", localWavPath: req.localOutputWavPath };
        }
        return {
          status: "failed",
          reasonCode: "export_timeout_or_stalled",
          reason: "WAV書き出しがタイムアウトまたは途中で停止しました。",
        };
      },
    };

    const service = new VocalMcpService({ dataDir: tmpDir, backend });
    const prep = service.prepareVocal(caseA);
    const jobId = prep.payload.job_id!;

    const r1 = await service.renderVocal({ job_id: jobId });
    assert.equal(r1.payload.status, "needs_user_action");

    // First manual export accidentally silent -> rejected with wav_silent
    phase = "silent_manual";
    const r2 = await service.renderVocal({ job_id: jobId, resume_manual_export: true });
    assert.equal(r2.isError, true);
    assert.equal(r2.payload.reason_code, "wav_silent");

    // User fixes mute and re-exports -> retrying resume_manual_export=true on the SAME jobId succeeds!
    phase = "good_manual";
    const r3 = await service.renderVocal({ job_id: jobId, resume_manual_export: true });
    assert.equal(r3.isError, false);
    assert.equal(r3.payload.status, "completed");
    assert.equal(r3.payload.duration_sec, 6.0);

    // Worker timeout / stalled export failure path
    const prepTimeout = service.prepareVocal(caseB);
    phase = "worker_timeout";
    const r4 = await service.renderVocal({ job_id: prepTimeout.payload.job_id! });
    assert.equal(r4.isError, true);
    assert.equal(r4.payload.status, "failed");
    assert.equal(r4.payload.reason_code, "export_timeout_or_stalled");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

/**
 * Synthesizes a realistic Piapro/Cubase-like 48 kHz, 24-bit, Stereo WAV with a JUNK chunk,
 * 2.0s leading silence + 2.0s trailing silence, formant-heavy harmonics (H2 & H3 stronger than H1),
 * and ±35 cents vibrato to test YIN CMND terminal pitch extraction against octave/margin pitfalls.
 */
function synthesizeRealisticFormantStereo24Wav(
  score: VocalScoreInput,
  opts: {
    sampleRate?: number;
    leadSilenceSec?: number;
    tailSilenceSec?: number;
    harmonics?: number[];
    vibratoCents?: number;
    vibratoRateHz?: number;
  } = {}
): Buffer {
  const sr = opts.sampleRate ?? 48000;
  const leadSec = opts.leadSilenceSec ?? 2.0;
  const tailSec = opts.tailSilenceSec ?? 2.0;
  // Default vowel /o/ & /M/ style formants: H2 (1.00) and H3 (0.85) are much stronger than fundamental H1 (0.25)
  const harmonics = opts.harmonics ?? [0.25, 1.0, 0.85, 0.35, 0.15];
  const vibratoCents = opts.vibratoCents ?? 35;
  const vibratoRateHz = opts.vibratoRateHz ?? 5.6;

  const validated = validateAndResolveScore(score);
  const gen = generateVsqxFromResolved(validated.bpm, validated.notes, { tailMarginMeasures: 0 });
  const secPerTick = 60 / (gen.summary.bpm * TICKS_PER_QUARTER);
  const singingSec = gen.singingTicks * secPerTick;
  const totalSec = leadSec + singingSec + tailSec;
  const totalFrames = Math.round(totalSec * sr);

  const left = new Float64Array(totalFrames);
  const right = new Float64Array(totalFrames);
  const normDenom = harmonics.reduce((acc, w) => acc + Math.abs(w), 0);

  for (const note of gen.summary.notes) {
    const startFrame = Math.max(0, Math.round((leadSec + note.start * secPerTick) * sr));
    const endFrame = Math.min(totalFrames, Math.round((leadSec + (note.start + note.duration) * secPerTick) * sr));
    const baseFreq = 440 * Math.pow(2, (note.pitch - 69) / 12);
    const durSec = (endFrame - startFrame) / sr;

    let phase = 0;
    for (let f = startFrame; f < endFrame; f++) {
      const t = (f - startFrame) / sr;
      // Smooth attack/release envelope + vibrato fade-in after 0.12s
      const attack = Math.min(1, t / 0.02);
      const release = Math.min(1, Math.max(0, (durSec - t) / 0.04));
      const env = attack * release;

      const vibRamp = Math.min(1, Math.max(0, (t - 0.12) / 0.15));
      const centsNow = vibratoCents * vibRamp * Math.sin(2 * Math.PI * vibratoRateHz * t);
      const instFreq = baseFreq * Math.pow(2, centsNow / 1200);
      phase += (2 * Math.PI * instFreq) / sr;

      let sample = 0;
      for (let h = 0; h < harmonics.length; h++) {
        sample += harmonics[h]! * Math.sin((h + 1) * phase + h * 0.25);
      }
      const mono = (sample / normDenom) * 0.48 * env;
      left[f] = mono * 1.0;
      right[f] = mono * 0.84;
    }
  }

  // JUNK chunk (odd size 11 -> padded to 12 bytes to also test RIFF word alignment)
  const junkBodySize = 11;
  const junkChunk = Buffer.alloc(8 + junkBodySize + (junkBodySize % 2));
  junkChunk.write("JUNK", 0, "ascii");
  junkChunk.writeUInt32LE(junkBodySize, 4);

  const channels = 2;
  const bytesPerSample = 3;
  const blockAlign = channels * bytesPerSample;
  const fmtChunk = Buffer.alloc(24);
  fmtChunk.write("fmt ", 0, "ascii");
  fmtChunk.writeUInt32LE(16, 4);
  fmtChunk.writeUInt16LE(1, 8); // PCM
  fmtChunk.writeUInt16LE(channels, 10);
  fmtChunk.writeUInt32LE(sr, 12);
  fmtChunk.writeUInt32LE(sr * blockAlign, 16);
  fmtChunk.writeUInt16LE(blockAlign, 20);
  fmtChunk.writeUInt16LE(24, 22);

  const dataSize = totalFrames * blockAlign;
  const dataHeader = Buffer.alloc(8);
  dataHeader.write("data", 0, "ascii");
  dataHeader.writeUInt32LE(dataSize, 4);

  const pcmData = Buffer.alloc(dataSize);
  for (let f = 0; f < totalFrames; f++) {
    const lInt = Math.max(-8388607, Math.min(8388607, Math.round(left[f]! * 8388607)));
    const rInt = Math.max(-8388607, Math.min(8388607, Math.round(right[f]! * 8388607)));
    const base = f * blockAlign;
    pcmData[base] = lInt & 0xff;
    pcmData[base + 1] = (lInt >> 8) & 0xff;
    pcmData[base + 2] = (lInt >> 16) & 0xff;
    pcmData[base + 3] = rInt & 0xff;
    pcmData[base + 4] = (rInt >> 8) & 0xff;
    pcmData[base + 5] = (rInt >> 16) & 0xff;
  }

  const riffSize = 4 + junkChunk.length + fmtChunk.length + dataHeader.length + pcmData.length;
  const riffHeader = Buffer.alloc(12);
  riffHeader.write("RIFF", 0, "ascii");
  riffHeader.writeUInt32LE(riffSize, 4);
  riffHeader.write("WAVE", 8, "ascii");

  return Buffer.concat([riffHeader, junkChunk, fmtChunk, dataHeader, pcmData]);
}

test("decodeWavMonoSamples & analyzeTerminalPitchBuffer accurately identify Case A (MIDI 60) and Case B (MIDI 65) on 48kHz/24-bit/Stereo/JUNK/formant/vibrato/padded WAVs", () => {
  const wavA = synthesizeRealisticFormantStereo24Wav(caseA);
  const wavB = synthesizeRealisticFormantStereo24Wav(caseB);

  // Verify mono decoder
  const decodedA = decodeWavMonoSamples(wavA);
  assert.equal(decodedA.sampleRate, 48000);
  assert.equal(decodedA.channels, 2);
  assert.equal(decodedA.bitsPerSample, 24);
  assert.equal(decodedA.durationSec, 8.0);
  assert.equal(decodedA.samples.length, 48000 * 8);

  // Verify YIN CMND terminal pitch extraction despite 2s front/back silence, H2/H3 > H1 formants, and ±35 cents vibrato
  const pitchA = analyzeTerminalPitchBuffer(wavA);
  const pitchB = analyzeTerminalPitchBuffer(wavB);

  assert.ok(pitchA.voicedStartSec >= 1.98 && pitchA.voicedStartSec <= 2.06, `Unexpected voicedStartSec: ${pitchA.voicedStartSec}`);
  assert.ok(pitchA.voicedEndSec >= 5.94 && pitchA.voicedEndSec <= 6.03, `Unexpected voicedEndSec: ${pitchA.voicedEndSec}`);

  assert.equal(pitchA.nearestMidiNote, 60);
  assert.ok(Math.abs(pitchA.midiNote - 60) <= 0.2, `Expected Case A MIDI ~60, got ${pitchA.midiNote} (${pitchA.medianF0Hz} Hz)`);
  assert.ok(pitchA.voicedFrameRatio >= 0.9);
  assert.ok(pitchA.meanCmndMin < 0.08);

  assert.equal(pitchB.nearestMidiNote, 65);
  assert.ok(Math.abs(pitchB.midiNote - 65) <= 0.2, `Expected Case B MIDI ~65, got ${pitchB.midiNote} (${pitchB.medianF0Hz} Hz)`);
  assert.ok(pitchB.voicedFrameRatio >= 0.9);
  assert.ok(pitchB.meanCmndMin < 0.08);
  assert.ok(pitchB.midiNote - pitchA.midiNote >= 4.7);

  // Extreme octave-trap check: weak H1 (0.20), huge H2 (1.00), nearly missing H3 (0.02), + 32-bit IEEE Float stereo
  const trapWavA = synthesizeRealisticFormantStereo24Wav(caseA, {
    harmonics: [0.2, 1.0, 0.02],
    vibratoCents: 45,
  });
  const trapPitchA = analyzeTerminalPitchBuffer(trapWavA);
  assert.equal(trapPitchA.nearestMidiNote, 60, `Expected MIDI 60 (no octave-up error to 72), got ${trapPitchA.midiNote}`);
  assert.ok(Math.abs(trapPitchA.midiNote - 60) <= 0.25);

  // Also test 32-bit IEEE Float WAV decoding
  const sr = 44100;
  const frames = Math.round(sr * 1.2);
  const floatFmt = Buffer.alloc(24);
  floatFmt.write("fmt ", 0, "ascii");
  floatFmt.writeUInt32LE(16, 4);
  floatFmt.writeUInt16LE(3, 8); // IEEE_FLOAT
  floatFmt.writeUInt16LE(2, 10); // Stereo
  floatFmt.writeUInt32LE(sr, 12);
  floatFmt.writeUInt32LE(sr * 8, 16);
  floatFmt.writeUInt16LE(8, 20);
  floatFmt.writeUInt16LE(32, 22);

  const floatDataHeader = Buffer.alloc(8);
  floatDataHeader.write("data", 0, "ascii");
  floatDataHeader.writeUInt32LE(frames * 8, 4);
  const floatBody = Buffer.alloc(frames * 8);
  for (let i = 0; i < frames; i++) {
    const t = i / sr;
    const s = 0.4 * Math.sin(2 * Math.PI * 349.228 * t);
    floatBody.writeFloatLE(s, i * 8);
    floatBody.writeFloatLE(s * 0.5, i * 8 + 4);
  }
  const floatRiff = Buffer.alloc(12);
  floatRiff.write("RIFF", 0, "ascii");
  floatRiff.writeUInt32LE(4 + floatFmt.length + floatDataHeader.length + floatBody.length, 4);
  floatRiff.write("WAVE", 8, "ascii");
  const floatWav = Buffer.concat([floatRiff, floatFmt, floatDataHeader, floatBody]);

  const floatPitch = analyzeTerminalPitchBuffer(floatWav);
  assert.equal(floatPitch.nearestMidiNote, 65);
  assert.ok(Math.abs(floatPitch.midiNote - 65) <= 0.1);
});
