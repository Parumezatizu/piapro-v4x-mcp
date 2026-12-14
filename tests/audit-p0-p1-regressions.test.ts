import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { evaluateVocalAudio, retuneScoreFromEvaluation } from "../src/audio/vocal-evaluator.js";
import { WavValidationError } from "../src/audio/wav.js";
import { createPiaproMcpServer } from "../src/mcp/server.js";
import { VocalMcpService } from "../src/mcp/service.js";
import { SerialExecutionLock } from "../src/render/lock.js";
import { computeEffectiveRenderTimeoutSec } from "../src/render/windows-backend.js";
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
import { createSongManifest } from "../src/studio/song-manifest.js";
import type { BackendRenderRequest, BackendRenderResult, RenderBackend, VocalScoreInput } from "../src/types.js";
import { generateVsqxFromResolved, parseVsqx, validateAndResolveScore } from "../src/vsqx/converter.js";
import { VALID_ENGLISH_V4_PHONEMES, resolveEnglishLyric } from "../src/vsqx/english-phonemes.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..", "..");

/**
 * Independent 8x windowed-sinc reference True-Peak measurement for regression verification
 * (64-tap per phase Kaiser-like Blackman-Harris / sinc oversampler, independent of src/studio/mixer.ts).
 */
function reference8xSincTruePeakDbtp(arr: Float64Array): number {
  const L = 8;
  const tapsPerPhase = 32;
  const half = tapsPerPhase / 2;
  let maxAbs = 0;
  for (let i = 0; i < arr.length; i++) {
    const a = Math.abs(arr[i]!);
    if (a > maxAbs) maxAbs = a;
  }
  // Precompute polyphase kernel
  const phases: Float64Array[] = [];
  for (let p = 1; p < L; p++) {
    const frac = p / L;
    const h = new Float64Array(tapsPerPhase);
    let sum = 0;
    for (let k = 0; k < tapsPerPhase; k++) {
      const m = k - half + 1 - frac;
      const sinc = Math.abs(m) < 1e-12 ? 1.0 : Math.sin(Math.PI * m) / (Math.PI * m);
      // 4-term Blackman-Harris window (>92 dB sidelobe rejection)
      const wPos = (k + 1 - frac) / tapsPerPhase;
      const win =
        0.35875 -
        0.48829 * Math.cos(2 * Math.PI * wPos) +
        0.14128 * Math.cos(4 * Math.PI * wPos) -
        0.01168 * Math.cos(6 * Math.PI * wPos);
      h[k] = sinc * win;
      sum += h[k]!;
    }
    for (let k = 0; k < tapsPerPhase; k++) h[k]! /= sum;
    phases.push(h);
  }

  const n = arr.length;
  for (let i = 0; i < n; i++) {
    for (let p = 0; p < phases.length; p++) {
      const h = phases[p]!;
      let acc = 0;
      for (let k = 0; k < tapsPerPhase; k++) {
        const idx = i + k - half + 1;
        if (idx >= 0 && idx < n) {
          acc += arr[idx]! * h[k]!;
        }
      }
      const a = Math.abs(acc);
      if (a > maxAbs) maxAbs = a;
    }
  }
  return maxAbs <= 1e-12 ? -120 : 20 * Math.log10(maxAbs);
}

test("P0-01a: measureLoudnessAndTruePeak detects ITU-R BS.1770 Fs/4 +3.01 dB inter-sample peaks at both high and low levels", () => {
  const sr = 48000;
  const n = 4800;
  // 12 kHz (Fs/4) cosine at 45 deg phase: samples are +-cos(pi/4) = +-0.70710678 (-3.01 dBFS), true peak = 1.0 (0.00 dBTP)
  const highL = new Float64Array(n);
  const lowR = new Float64Array(n);
  const fade = 240;
  for (let i = 100; i < n - 100; i++) {
    let env = 1.0;
    if (i - 100 < fade) env = 0.5 * (1 - Math.cos((Math.PI * (i - 100)) / fade));
    else if (n - 100 - 1 - i < fade) env = 0.5 * (1 - Math.cos((Math.PI * (n - 100 - 1 - i)) / fade));
    const val = env * Math.cos(Math.PI * 0.5 * i + Math.PI * 0.25);
    highL[i] = val; // steady-state sample peak = -3.01 dBFS, true peak = 0.00 dBTP
    lowR[i] = val * 0.2; // sample peak = 0.1414 (<= 0.25 threshold bug!), true peak = 0.20 (-13.98 dBTP)
  }

  const repHigh = measureLoudnessAndTruePeak({ sampleRate: sr, left: highL, right: new Float64Array(n) });
  assert.ok(
    Math.abs(repHigh.truePeakDbtp - 0.0) <= 0.08,
    `Expected ~0.00 dBTP on Fs/4 45-deg cosine, got ${repHigh.truePeakDbtp} dBTP`
  );

  const repLow = measureLoudnessAndTruePeak({ sampleRate: sr, left: new Float64Array(n), right: lowR });
  assert.ok(
    Math.abs(repLow.truePeakDbtp - -13.98) <= 0.1,
    `Expected ~-13.98 dBTP on low-amplitude Fs/4 cosine (sample peak 0.1414), got ${repLow.truePeakDbtp} dBTP`
  );
});

test("P0-01b: applyLookaheadTruePeakLimiter guarantees <= -1.0 dBTP after 24-bit PCM quantization on Fs/4 bursts and off-grid spikes", () => {
  const sr = 48000;
  const n = 24000;
  const left = new Float64Array(n);
  const right = new Float64Array(n);

  // Combine Fs/4 inter-sample overshoot bursts + narrow 1..3-sample transients at non-multiple-of-4 offsets
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    left[i] = 0.75 * Math.sin(2 * Math.PI * 220 * t) + 0.85 * Math.cos(Math.PI * 0.5 * i + Math.PI * 0.25);
    right[i] = 0.65 * Math.sin(2 * Math.PI * 330 * t) + 0.9 * Math.cos(Math.PI * 0.65 * i + 0.4);
  }
  // Inject off-grid single-sample and adjacent-opposition spikes (j % 4 !== 0)
  left[1001] = 2.4;
  left[1002] = -2.3;
  right[3333] = -1.95;
  right[3334] = -1.98;
  right[7778] = 2.8;

  const buf: StereoBuffer = { sampleRate: sr, left, right };
  applyLookaheadTruePeakLimiter(buf, -1.0);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "piapro-tp-reg-"));
  try {
    const wavPath = path.join(tmpDir, "limited.wav");
    writeStereoPcm24Wav(wavPath, buf);
    const decoded = decodeWavToStereo(wavPath, sr);
    const rep = measureLoudnessAndTruePeak(decoded);
    const refTpL = reference8xSincTruePeakDbtp(decoded.left);
    const refTpR = reference8xSincTruePeakDbtp(decoded.right);
    const refTp = Math.max(refTpL, refTpR);

    assert.ok(rep.truePeakDbtp <= -0.98, `Meter reported True Peak ${rep.truePeakDbtp} dBTP > -1.0 dBTP ceiling`);
    assert.ok(refTp <= -0.98, `Independent 8x sinc True Peak ${refTp.toFixed(3)} dBTP exceeded -1.0 dBTP ceiling!`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("P0-02: Windows host-bridge disables implicit DAW WinSta0\\Default fallback by default and disables user DAW dialog cloaking in CLI mode", () => {
  const bridgeText = fs.readFileSync(path.join(ROOT_DIR, "windows", "host-bridge.ps1"), "utf8");
  assert.ok(
    bridgeText.includes("[bool]$AllowUnsafeDawFallback = $false"),
    "host-bridge.ps1 must default $AllowUnsafeDawFallback to $false"
  );
  assert.ok(
    bridgeText.includes("daw_running_e11_conflict"),
    "host-bridge.ps1 must safely stop with daw_running_e11_conflict when a DAW is running and fallback is not explicitly opted in"
  );
  assert.ok(
    bridgeText.includes("--no-cloak"),
    "host-bridge.ps1 must pass --no-cloak to piapro-job-runner.exe in isolated CLI mode so user DAW #32770 dialogs are never moved"
  );
});

test("P0-03 & P0-04: PiaproCli.cs supports multi-tempo maps, preserves initial 120.0 BPM, uses InvariantCulture, writes 24-bit PCM, and accepts --vst-dll", () => {
  const cliText = fs.readFileSync(path.join(ROOT_DIR, "vst-cli", "PiaproCli.cs"), "utf8");
  assert.equal(
    cliText.includes("info.Bpm == 120.0"),
    false,
    "PiaproCli.cs must not overwrite initial 120.0 BPM when a second <tempo> tag exists"
  );
  assert.ok(
    cliText.includes("CultureInfo.InvariantCulture"),
    "PiaproCli.cs must use CultureInfo.InvariantCulture for float parsing and JSON formatting"
  );
  assert.ok(
    cliText.includes("WriteStereoPcm24Wav"),
    "PiaproCli.cs must write 24-bit PCM WAV to prevent 16-bit quantization loss"
  );
  assert.ok(
    cliText.includes("--vst-dll"),
    "PiaproCli.cs must accept --vst-dll from host-bridge.ps1 rather than only a hardcoded path"
  );
  assert.ok(
    cliText.includes("clippedSamples"),
    "PiaproCli.cs must detect and report internal VST output bus clippedSamples"
  );
});

test("P0-05a: renderVocal rejects truncated WAVs on slow/multi-tempo scores and late-entry harmony tracks", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "piapro-dur-reg-"));
  try {
    // Late-entry harmony starting at bar 4 (tick 5760) for 1 bar (1920 ticks) at 60 BPM -> full singing timeline = 7680 ticks = 16.0s!
    const lateSlowScore: VocalScoreInput = {
      bpm: 60,
      notes: [{ start: 5760, duration: 1920, pitch: 64, lyric: "ら" }],
    };

    const truncatedBackend: RenderBackend = {
      name: "truncated-3sec-mock",
      async render(req: BackendRenderRequest): Promise<BackendRenderResult> {
        // Write only a 3.0s non-silent WAV (which falsely passed Math.min(activeBpmSec, daw120Sec) & ends-starts!)
        const sr = 48000;
        const frames = sr * 3;
        const left = new Float64Array(frames);
        const right = new Float64Array(frames);
        for (let i = 0; i < frames; i++) {
          const s = 0.35 * Math.sin((2 * Math.PI * 329.63 * i) / sr);
          left[i] = s;
          right[i] = s;
        }
        writeStereoPcm24Wav(req.localOutputWavPath, { sampleRate: sr, left, right });
        return {
          status: "completed",
          localWavPath: req.localOutputWavPath,
          cleanupVerified: true,
          nextJobReady: true,
        };
      },
    };

    const svc = new VocalMcpService({ dataDir: tmpDir, backend: truncatedBackend });
    const prep = svc.prepareVocal(lateSlowScore);
    assert.equal(prep.isError, false);
    const ren = await svc.renderVocal({ job_id: prep.payload.job_id! });
    assert.equal(ren.isError, true, "Truncated 3.0s WAV for 16.0s singing timeline must fail validation");
    assert.equal(ren.payload.status, "failed");
    assert.equal(ren.payload.reason_code, "wav_duration_too_short");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("P0-05b: decodeWavToStereo rejects truncated/unsupported WAVs and mixSongProject rejects invalid vocal_job_overrides", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "piapro-mix-reg-"));
  try {
    // 1. Truncated WAV where data chunk declares 96000 bytes but file has only 200 bytes
    const truncPath = path.join(tmpDir, "truncated.wav");
    const hdr = Buffer.alloc(244);
    hdr.write("RIFF", 0, "ascii");
    hdr.writeUInt32LE(96036, 4);
    hdr.write("WAVE", 8, "ascii");
    hdr.write("fmt ", 12, "ascii");
    hdr.writeUInt32LE(16, 16);
    hdr.writeUInt16LE(1, 20);
    hdr.writeUInt16LE(2, 22);
    hdr.writeUInt32LE(48000, 24);
    hdr.writeUInt32LE(48000 * 4, 28);
    hdr.writeUInt16LE(4, 32);
    hdr.writeUInt16LE(16, 34);
    hdr.write("data", 36, "ascii");
    hdr.writeUInt32LE(96000, 40);
    fs.writeFileSync(truncPath, hdr);

    assert.throws(
      () => decodeWavToStereo(truncPath),
      (err: unknown) => err instanceof WavValidationError,
      "decodeWavToStereo must throw WavValidationError on truncated data chunk"
    );

    // 2. Unsupported 8-bit PCM WAV must throw instead of returning silent 0 buffer
    const pcm8Path = path.join(tmpDir, "pcm8.wav");
    const h8 = Buffer.alloc(44 + 400);
    h8.write("RIFF", 0, "ascii");
    h8.writeUInt32LE(36 + 400, 4);
    h8.write("WAVE", 8, "ascii");
    h8.write("fmt ", 12, "ascii");
    h8.writeUInt32LE(16, 16);
    h8.writeUInt16LE(1, 20);
    h8.writeUInt16LE(1, 22);
    h8.writeUInt32LE(48000, 24);
    h8.writeUInt32LE(48000, 28);
    h8.writeUInt16LE(1, 32);
    h8.writeUInt16LE(8, 34);
    h8.write("data", 36, "ascii");
    h8.writeUInt32LE(400, 40);
    h8.fill(200, 44);
    fs.writeFileSync(pcm8Path, h8);

    assert.throws(
      () => decodeWavToStereo(pcm8Path),
      (err: unknown) => err instanceof WavValidationError,
      "decodeWavToStereo must throw WavValidationError on unsupported 8-bit PCM"
    );

    // 3. mixSongProject must reject unknown track IDs or unrendered job_ids in vocal_job_overrides
    const noopBackend: RenderBackend = {
      name: "noop",
      async render() {
        return { status: "failed", reasonCode: "noop", reason: "noop" };
      },
    };
    const svc = new VocalMcpService({ dataDir: tmpDir, backend: noopBackend });
    const built = svc.buildSongProject({
      title: "OverrideCheck",
      bpm: 120,
      vocal_tracks: [
        {
          id: "lead",
          name: "Lead",
          role: "lead",
          singer: "Original",
          notes: [{ start: 0, duration: 480, pitch: 60, lyric: "ら" }],
        },
      ],
      instrument_tracks: [
        {
          id: "piano",
          name: "Piano",
          patch: "electric_piano",
          midi_channel: 0,
          gm_program: 4,
          notes: [{ start: 0, duration: 960, pitch: 60, velocity: 80 }],
        },
      ],
    });
    assert.equal(built.isError, false);
    const songId = (built.payload as { song_id: string }).song_id;

    const badTrackMix = svc.mixSongProject({
      song_id: songId,
      vocal_job_overrides: { nonexistent_track: "11111111-1111-4111-8111-111111111111" },
    });
    assert.equal(badTrackMix.isError, true, "mixSongProject must reject unknown track ID in vocal_job_overrides");

    const badJobMix = svc.mixSongProject({
      song_id: songId,
      vocal_job_overrides: { lead: "not-a-uuid" },
    });
    assert.equal(badJobMix.isError, true, "mixSongProject must reject malformed UUID in vocal_job_overrides");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("P0-06 & P1-02: MCP ListTools exposes full nested build_song_project schemas and CallTool catches unexpected exceptions", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "piapro-mcp-schema-"));
  try {
    const svc = new VocalMcpService({
      dataDir: tmpDir,
      backend: {
        name: "boom",
        async render() {
          throw new Error("simulated_unexpected_backend_explosion");
        },
      },
    });
    const prep = svc.prepareVocal({
      bpm: 120,
      notes: [{ start: 0, duration: 480, pitch: 60, lyric: "ら" }],
    });

    const server = createPiaproMcpServer(svc);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "audit-test-client", version: "1.0.0" }, { capabilities: {} });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    const listRes = await client.listTools();
    const buildTool = listRes.tools.find((t) => t.name === "build_song_project");
    assert.ok(buildTool, "build_song_project tool must exist");
    const props = (buildTool.inputSchema as { properties: Record<string, { items?: unknown }> }).properties;
    assert.ok(props.vocal_tracks?.items, "vocal_tracks must define items JSON Schema");
    assert.ok(props.instrument_tracks?.items, "instrument_tracks must define items JSON Schema");
    assert.ok(props.sections?.items, "sections must define items JSON Schema");
    assert.ok(props.chords?.items, "chords must define items JSON Schema");

    const callRes = await client.callTool({
      name: "render_vocal",
      arguments: { job_id: prep.payload.job_id! },
    });
    assert.equal(callRes.isError, true, "Unexpected backend throw must be caught by CallTool error boundary");

    await client.close();
    await server.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("P1-01: evaluateVocalAudio detects single-channel stereo clipping and retuneScoreFromEvaluation respects custom PBS & short notes", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "piapro-eval-reg-"));
  try {
    const sr = 48000;
    const frames = sr * 2;
    const left = new Float64Array(frames);
    const right = new Float64Array(frames);
    // Single-channel clip on Left=1.0 while Right=0.0 (mono average = 0.5, previously missed!)
    for (let i = 0; i < frames; i++) {
      left[i] = Math.max(-1, Math.min(1, 1.3 * Math.sin((2 * Math.PI * 261.63 * i) / sr)));
      right[i] = 0;
    }
    const wavPath = path.join(tmpDir, "one_ch_clip.wav");
    writeStereoPcm24Wav(wavPath, { sampleRate: sr, left, right });
    const wavBuf = fs.readFileSync(wavPath);

    const score: VocalScoreInput = {
      bpm: 120,
      control_curves: {
        pitch_bend_sens: [{ tick: 0, value: 12 }],
        dynamics: [{ tick: 0, value: 92 }],
      },
      notes: [
        { start: 0, duration: 240, pitch: 60, lyric: "ら" },
        { start: 240, duration: 960, pitch: 60, lyric: "ら" },
      ],
    };

    const rep = evaluateVocalAudio(wavBuf, score);
    assert.ok(rep.clippedSamples > 0, "Single-channel clipping must be detected even when other channel is quiet");

    // Simulate +30 cents flat offset on both short note (240 ticks) and sustained note (960 ticks)
    const syntheticRep = {
      ...rep,
      notes: rep.notes.map((nr) => ({
        ...nr,
        medianCentsOffset: 30,
        voicedFrameRatio: 0.9,
      })),
    };
    const retuned = retuneScoreFromEvaluation(score, syntheticRep);
    const pit = retuned.retunedScore.control_curves?.pitch_bend ?? [];
    // Must NOT inject step-function PIT kinks inside short 240-tick eighth note (ticks < 240)
    assert.equal(
      pit.some((p) => p.tick > 0 && p.tick < 240 && p.value !== 0),
      false,
      "Short eighth notes (<360 ticks) must not receive harsh step-function PIT kinks"
    );
    // With PBS=12 (1200 cents full scale), -22.5 cents compensation must be ~ -154 (NOT ~ -922 computed for hardcoded PBS=2!)
    const maxAbsPit = Math.max(0, ...pit.map((p) => Math.abs(p.value)));
    assert.ok(maxAbsPit > 0 && maxAbsPit <= 260, `Expected PBS=12 scaled PIT (<=260), got ${maxAbsPit}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("P1-03 & P1-04: converter sorts out-of-order notes, handles English -ed/-le G2P, prevents hatsuon assimilation across sokuon, and avoids MIDI channel collisions", () => {
  // 1. Out-of-order notes passed to validateAndResolveScore -> generateVsqxFromResolved
  const v = validateAndResolveScore({
    bpm: 120,
    tempo_map: [
      { tick: 480, bpm: 100 },
      { tick: 480, bpm: 90 }, // duplicate tick must deduplicate cleanly
    ],
    notes: [
      { start: 480, duration: 480, pitch: 62, lyric: "く" },
      { start: 0, duration: 480, pitch: 60, lyric: "み" },
    ],
  });
  assert.equal(v.valid, true);
  assert.equal(v.tempoMap.filter((t) => t.tick === 480).length, 1, "Duplicate tempo_map ticks must be deduplicated");
  const reversedResolved = [...v.notes].reverse();
  const gen = generateVsqxFromResolved(v.bpm, reversedResolved, { tempoMap: v.tempoMap });
  assert.equal(gen.singingTicks, 960, "generateVsqxFromResolved must compute singingTicks from sorted notes");
  assert.deepEqual(
    gen.summary.notes.map((n) => n.start),
    [0, 480]
  );

  // 2. English fallback G2P for -ed ("hoped") and -le ("sparkle")
  const hoped = resolveEnglishLyric("hoped", 0, 0, false);
  assert.equal(hoped.ok, true);
  assert.equal(
    hoped.phoneme?.endsWith("e d"),
    false,
    `English past-tense 'hoped' must not end with literal 'e d' (got: ${hoped.phoneme})`
  );
  for (const tok of (hoped.phoneme ?? "").split(/\s+/)) {
    assert.ok(VALID_ENGLISH_V4_PHONEMES.has(tok), `Invalid V4 English token '${tok}' in hoped`);
  }

  const sparkle = resolveEnglishLyric("sparkle", 0, 0, false);
  assert.equal(sparkle.ok, true);
  assert.equal(
    sparkle.phoneme?.endsWith("l e"),
    false,
    `English '-le' word 'sparkle' must not end with 'l e' (got: ${sparkle.phoneme})`
  );
  for (const tok of (sparkle.phoneme ?? "").split(/\s+/)) {
    assert.ok(VALID_ENGLISH_V4_PHONEMES.has(tok), `Invalid V4 English token '${tok}' in sparkle`);
  }

  // 3. MIDI vocal guide tracks must not collide with instrument channels 0..2
  const manifest = createSongManifest({
    title: "MidiChannelTest",
    bpm: 120,
    vocal_tracks: [
      { id: "lead", name: "Lead", role: "lead", singer: "Original", notes: [{ start: 0, duration: 480, pitch: 60, lyric: "ら" }] },
      { id: "harm", name: "Harm", role: "harmony", singer: "Soft", notes: [{ start: 0, duration: 480, pitch: 64, lyric: "ら" }] },
    ],
    instrument_tracks: [
      { id: "pno", name: "Piano", patch: "electric_piano", midi_channel: 0, gm_program: 4, notes: [{ start: 0, duration: 480, pitch: 48, velocity: 80 }] },
      { id: "bas", name: "Bass", patch: "synth_bass", midi_channel: 1, gm_program: 38, notes: [{ start: 0, duration: 480, pitch: 36, velocity: 90 }] },
    ],
  });
  const smf = buildSongMidiBuffer(manifest);
  const inspected = inspectSmfBuffer(smf);
  assert.equal(inspected.noteOnCount, 4);

  // Extract channel of NoteOn events in Track 1 & Track 2 (vocal guides) vs Track 3 & Track 4 (instruments)
  const trackChannels: number[] = [];
  let pos = 14;
  for (let t = 0; t < inspected.trackCount; t++) {
    const len = smf.readUInt32BE(pos + 4);
    const chunk = smf.subarray(pos + 8, pos + 8 + len);
    for (let i = 0; i + 2 < chunk.length; i++) {
      if ((chunk[i]! & 0xf0) === 0x90 && chunk[i + 2]! > 0 && chunk[i - 1] !== 0xff) {
        trackChannels.push(chunk[i]! & 0x0f);
        break;
      }
    }
    pos += 8 + len;
  }
  const vocalChs = trackChannels.slice(0, 2);
  const instChs = new Set(trackChannels.slice(2));
  for (const vc of vocalChs) {
    assert.equal(instChs.has(vc), false, `Vocal guide MIDI channel ${vc} collided with instrument channels`);
  }
});

test("P0-06b & P1-04b: SerialExecutionLock atomic stale recovery, dynamic render timeout, accompaniment DC blocker, SMF running status/SysEx, and CLI non-interference guard", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "piapro-lock-dc-reg-"));
  try {
    // 1. Stale dead-PID lockfile is atomically recovered without deadlocking
    const lockFile = path.join(tmpDir, "render.lock");
    fs.writeFileSync(lockFile, JSON.stringify({ pid: 99999999, token: "stale-tok", acquiredAt: new Date(0).toISOString() }), "utf8");
    const lock = new SerialExecutionLock(lockFile, { pollIntervalMs: 20, acquireTimeoutMs: 1500 });
    let ran = false;
    await lock.runExclusive(async () => {
      ran = true;
      const active = JSON.parse(fs.readFileSync(lockFile, "utf8")) as { pid: number; token: string };
      assert.equal(active.pid, process.pid);
      assert.notEqual(active.token, "stale-tok");
    });
    assert.equal(ran, true);
    assert.equal(fs.existsSync(lockFile), false);

    // 2. Dynamic render timeout scales for >90s songs
    assert.equal(computeEffectiveRenderTimeoutSec(90, 12), 90);
    assert.ok(computeEffectiveRenderTimeoutSec(90, 120) >= 260);

    // 3. Accompaniment DC offset is blocked (< 1e-4)
    const manifest = createSongManifest({
      title: "DcCheck",
      bpm: 128,
      vocal_tracks: [{ id: "lead", name: "Lead", role: "lead", singer: "Original", notes: [{ start: 0, duration: 960, pitch: 60, lyric: "ら" }] }],
      instrument_tracks: [
        { id: "drm", name: "Drums", patch: "drums", midi_channel: 9, gm_program: 0, notes: [{ start: 0, duration: 240, pitch: 36, velocity: 115 }] },
        { id: "bas", name: "Bass", patch: "synth_bass", midi_channel: 1, gm_program: 38, notes: [{ start: 0, duration: 960, pitch: 36, velocity: 105 }] },
      ],
    });
    const accRes = renderAllAccompanimentStems(manifest, tmpDir, 0.5, STUDIO_SAMPLE_RATE);
    const accStereo = decodeWavToStereo(accRes.accompanimentWavPath, STUDIO_SAMPLE_RATE);
    let meanL = 0;
    let meanR = 0;
    for (let i = 0; i < accStereo.left.length; i++) {
      meanL += accStereo.left[i]!;
      meanR += accStereo.right[i]!;
    }
    meanL /= accStereo.left.length;
    meanR /= accStereo.right.length;
    assert.ok(Math.abs(meanL) < 1e-4 && Math.abs(meanR) < 1e-4, `Expected DC offset < 1e-4, got L=${meanL}, R=${meanR}`);

    // 4. SMF parser handles SysEx (0xF0) + running status NoteOn events
    const trackEvents = Buffer.from([
      0x00, 0xf0, 0x03, 0x7e, 0x7f, 0x09, // SysEx (3 payload bytes)
      0x00, 0x90, 60, 100,                // NoteOn ch0 C4 vel 100
      0x10, 64, 95,                       // Running status NoteOn ch0 E4 vel 95
      0x10, 60, 0,                        // Running status NoteOn vel 0 (= NoteOff)
      0x00, 64, 0,                        // Running status NoteOn vel 0 (= NoteOff)
      0x00, 0xff, 0x2f, 0x00,             // End of Track
    ]);
    const smfHdr = Buffer.alloc(14 + 8);
    smfHdr.write("MThd", 0, "ascii");
    smfHdr.writeUInt32BE(6, 4);
    smfHdr.writeUInt16BE(0, 8);
    smfHdr.writeUInt16BE(1, 10);
    smfHdr.writeUInt16BE(480, 12);
    smfHdr.write("MTrk", 14, "ascii");
    smfHdr.writeUInt32BE(trackEvents.length, 18);
    const smfInfo = inspectSmfBuffer(Buffer.concat([smfHdr, trackEvents]));
    assert.equal(smfInfo.noteOnCount, 2);

    // 5. Hatsuon followed by trailing sokuon ("んっ" -> next note "ば") does not falsely assimilate across glottal stop
    const sokuonHatsuon = validateAndResolveScore({
      bpm: 120,
      notes: [
        { start: 0, duration: 480, pitch: 60, lyric: "んっ" },
        { start: 480, duration: 480, pitch: 60, lyric: "ば" },
      ],
    });
    assert.equal(sokuonHatsuon.valid, true);
    assert.equal(sokuonHatsuon.notes[0]?.phoneme, "N\\");

    // 6. Isolated CLI render reporting unexpected Explorer/Console show event fails with non_interference_violation
    const badTelemetrySvc = new VocalMcpService({
      dataDir: tmpDir,
      backend: {
        name: "bad-telemetry-mock",
        async render(req: BackendRenderRequest): Promise<BackendRenderResult> {
          const sr = 48000;
          const frames = sr * 2;
          const ch = new Float64Array(frames);
          for (let i = 0; i < frames; i++) ch[i] = 0.3 * Math.sin((2 * Math.PI * 440 * i) / sr);
          writeStereoPcm24Wav(req.localOutputWavPath, { sampleRate: sr, left: ch, right: ch });
          return {
            status: "completed",
            localWavPath: req.localOutputWavPath,
            cleanupVerified: true,
            nextJobReady: true,
            nonInterference: {
              executionMode: "dedicated_vst2_cli_isolated_desktop",
              initialForegroundIsDaw: false,
              focusStolenByDaw: false,
              maxFocusStolenDurationMs: 0,
              cursorMovedByWorker: false,
              globalKeyboardSentByWorker: false,
              clipboardModifiedByWorker: false,
              clipboardSequenceChangedOverall: false,
              cubaseWasMinimized: false,
              piaproWasMinimized: false,
              telemetrySampleCount: 1,
              eventMonitor: {
                monitorSchemaVersion: 2,
                monitorDurationMs: 1200,
                userIdleMsAtStart: 5000,
                hookSysInstalled: true,
                hookObjInstalled: true,
                hooksInstalled: true,
                hookInstallError: 0,
                childLaunched: true,
                childExited: true,
                postExitDrainCompleted: true,
                monitorHealthy: true,
                childPid: 4321,
                childExitCode: 0,
                timedOut: false,
                consoleShowOrCreateCount: 0,
                explorerShowCount: 1,
                dialog32770UncloakedShowCount: 0,
                dialog32770CloakedCount: 0,
                foregroundDepartureCount: 0,
                foregroundToTrackedProcessCount: 0,
                userAppForegroundSwitchCount: 0,
                focusToTrackedProcessCount: 0,
                menuOrCaptureToTrackedProcessCount: 0,
                maxForegroundDepartureMs: 0,
                maxTrackedForegroundMs: 0,
                clipboardSeqDelta: 0,
                events: [],
              },
            },
          };
        },
      },
    });
    const pBad = badTelemetrySvc.prepareVocal({ bpm: 120, notes: [{ start: 0, duration: 480, pitch: 69, lyric: "ら" }] });
    const rBad = await badTelemetrySvc.renderVocal({ job_id: pBad.payload.job_id! });
    assert.equal(rBad.isError, true);
    assert.equal(rBad.payload.reason_code, "non_interference_violation");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
