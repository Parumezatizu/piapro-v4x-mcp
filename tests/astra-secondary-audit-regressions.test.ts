import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { evaluateVocalAudio } from "../src/audio/vocal-evaluator.js";
import { VocalMcpService } from "../src/mcp/service.js";
import { STUDIO_SAMPLE_RATE, writeStereoPcm24Wav } from "../src/studio/accompaniment.js";
import type {
  BackendRenderRequest,
  BackendRenderResult,
  EventMonitorReport,
  NonInterferenceTelemetry,
  RenderBackend,
  VocalScoreInput,
} from "../src/types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..", "..");

function writeSineWav(filePath: string, durationSec = 2.0, freqHz = 440, sampleRate = 48000, amp = 0.35): void {
  const frames = Math.max(1, Math.round(durationSec * sampleRate));
  const ch = new Float64Array(frames);
  for (let i = 0; i < frames; i++) {
    ch[i] = amp * Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
  }
  writeStereoPcm24Wav(filePath, { sampleRate, left: ch, right: ch });
}

function makeHealthyEventMonitor(overrides: Record<string, unknown> = {}): EventMonitorReport {
  return {
    monitorSchemaVersion: 2,
    monitorDurationMs: 1450,
    userIdleMsAtStart: 1200,
    hookSysInstalled: true,
    hookObjInstalled: true,
    hooksInstalled: true,
    hookInstallError: 0,
    childLaunched: true,
    childExited: true,
    postExitDrainCompleted: true,
    monitorHealthy: true,
    childPid: 4242,
    childExitCode: 0,
    timedOut: false,
    consoleShowOrCreateCount: 0,
    explorerShowCount: 0,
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
    ...overrides,
  } as EventMonitorReport;
}

function makeTelemetry(
  emOverrides: Record<string, unknown> = {},
  niOverrides: Record<string, unknown> = {}
): NonInterferenceTelemetry {
  return {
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
    eventMonitor: makeHealthyEventMonitor(emOverrides),
    ...niOverrides,
  } as NonInterferenceTelemetry;
}

test("Astra-01: PiaproJobRunner.cs and PiaproEventMonitor.cs validate SetWinEventHook handles and prove full hook lifecycle", () => {
  for (const csName of ["PiaproJobRunner.cs", "PiaproEventMonitor.cs"]) {
    const text = fs.readFileSync(path.join(ROOT_DIR, "vst-cli", csName), "utf8");
    assert.ok(
      text.includes("hHookSys == IntPtr.Zero") || text.includes("hHookSys != IntPtr.Zero"),
      `${csName} must validate hHookSys return handle`
    );
    assert.ok(
      text.includes("hHookObj == IntPtr.Zero") || text.includes("hHookObj != IntPtr.Zero"),
      `${csName} must validate hHookObj return handle`
    );
    assert.ok(text.includes('\\"hooksInstalled\\"'), `${csName} must emit hooksInstalled proof field`);
    assert.ok(text.includes('\\"postExitDrainCompleted\\"'), `${csName} must emit postExitDrainCompleted proof field`);
    assert.ok(text.includes('\\"monitorHealthy\\"'), `${csName} must emit monitorHealthy proof field`);
    assert.ok(
      text.includes('\\"foregroundToTrackedProcessCount\\"'),
      `${csName} must distinguish foregroundToTrackedProcessCount from benign user app switches`
    );
  }
});

test("Astra-02a & 02b: renderVocal fails closed when eventMonitor is missing or hook/lifecycle proof is unhealthy even if counts are 0", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "piapro-astra-mon-"));
  try {
    let currentNi: NonInterferenceTelemetry | undefined = undefined;
    const strictBackend: RenderBackend = {
      name: "strict-win-mock",
      requiresNonInterferenceProof: true,
      async render(req: BackendRenderRequest): Promise<BackendRenderResult> {
        writeSineWav(req.localOutputWavPath, 2.0, 440);
        return {
          status: "completed",
          localWavPath: req.localOutputWavPath,
          cleanupVerified: true,
          nextJobReady: true,
          nonInterference: currentNi,
        };
      },
    };

    const svc = new VocalMcpService({ dataDir: tmpDir, backend: strictBackend });
    const score: VocalScoreInput = { bpm: 120, notes: [{ start: 0, duration: 960, pitch: 69, lyric: "ら" }] };

    // Case 1: nonInterference completely missing on backend requiring proof -> monitor_report_missing
    currentNi = undefined;
    const p1 = svc.prepareVocal(score);
    const r1 = await svc.renderVocal({ job_id: p1.payload.job_id! });
    assert.equal(r1.isError, true, "Missing nonInterference on strict backend must fail closed");
    assert.equal(r1.payload.reason_code, "monitor_report_missing");

    // Case 2: nonInterference present, eventMonitor missing -> monitor_report_missing
    currentNi = { ...makeTelemetry(), eventMonitor: undefined };
    const p2 = svc.prepareVocal(score);
    const r2 = await svc.renderVocal({ job_id: p2.payload.job_id! });
    assert.equal(r2.isError, true, "Missing eventMonitor must fail closed");
    assert.equal(r2.payload.reason_code, "monitor_report_missing");

    // Case 3: SetWinEventHook failed (hooksInstalled: false, all interference counts 0) -> monitor_hook_install_failed
    currentNi = makeTelemetry({ hookSysInstalled: true, hookObjInstalled: false, hooksInstalled: false, monitorHealthy: false });
    const p3 = svc.prepareVocal(score);
    const r3 = await svc.renderVocal({ job_id: p3.payload.job_id! });
    assert.equal(r3.isError, true, "Failed SetWinEventHook must NOT be treated as 0-interference success");
    assert.equal(r3.payload.reason_code, "monitor_hook_install_failed");

    // Case 4: Incomplete monitoring span (postExitDrainCompleted: false) -> monitor_span_incomplete
    currentNi = makeTelemetry({ postExitDrainCompleted: false, monitorHealthy: false });
    const p4 = svc.prepareVocal(score);
    const r4 = await svc.renderVocal({ job_id: p4.payload.job_id! });
    assert.equal(r4.isError, true, "Incomplete post-exit drain span must fail closed");
    assert.equal(r4.payload.reason_code, "monitor_span_incomplete");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Astra-02c & 02d: renderVocal fails on focusToTrackedProcessCount / foregroundToTrackedProcessCount, but ALLOWS normal user app switching", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "piapro-astra-focus-"));
  try {
    let currentNi: NonInterferenceTelemetry = makeTelemetry();
    const strictBackend: RenderBackend = {
      name: "strict-focus-mock",
      requiresNonInterferenceProof: true,
      async render(req: BackendRenderRequest): Promise<BackendRenderResult> {
        writeSineWav(req.localOutputWavPath, 2.0, 440);
        return {
          status: "completed",
          localWavPath: req.localOutputWavPath,
          cleanupVerified: true,
          nextJobReady: true,
          nonInterference: currentNi,
        };
      },
    };
    const svc = new VocalMcpService({ dataDir: tmpDir, backend: strictBackend });
    const score: VocalScoreInput = { bpm: 120, notes: [{ start: 0, duration: 960, pitch: 69, lyric: "ら" }] };

    // 1. Focus stolen by tracked process (focusToTrackedProcessCount = 1) -> MUST FAIL
    currentNi = makeTelemetry({ focusToTrackedProcessCount: 1 });
    const p1 = svc.prepareVocal(score);
    const r1 = await svc.renderVocal({ job_id: p1.payload.job_id! });
    assert.equal(r1.isError, true);
    assert.equal(r1.payload.reason_code, "non_interference_violation");

    // 2. Foreground stolen by tracked process (foregroundToTrackedProcessCount = 1) -> MUST FAIL
    currentNi = makeTelemetry({ foregroundDepartureCount: 1, foregroundToTrackedProcessCount: 1, maxTrackedForegroundMs: 120 });
    const p2 = svc.prepareVocal(score);
    const r2 = await svc.renderVocal({ job_id: p2.payload.job_id! });
    assert.equal(r2.isError, true);
    assert.equal(r2.payload.reason_code, "non_interference_violation");

    // 3. focusStolenByDaw boolean true -> MUST FAIL
    currentNi = makeTelemetry({}, { focusStolenByDaw: true });
    const p3 = svc.prepareVocal(score);
    const r3 = await svc.renderVocal({ job_id: p3.payload.job_id! });
    assert.equal(r3.isError, true);
    assert.equal(r3.payload.reason_code, "non_interference_violation");

    // 4. Normal user switching between their own apps (Chrome <-> VS Code):
    //    foregroundDepartureCount = 4, userAppForegroundSwitchCount = 4, maxForegroundDepartureMs = 3400,
    //    while foregroundToTrackedProcessCount = 0 and focusToTrackedProcessCount = 0 -> MUST SUCCEED!
    currentNi = makeTelemetry({
      foregroundDepartureCount: 4,
      userAppForegroundSwitchCount: 4,
      maxForegroundDepartureMs: 3400,
      foregroundToTrackedProcessCount: 0,
      focusToTrackedProcessCount: 0,
      menuOrCaptureToTrackedProcessCount: 0,
    });
    const p4 = svc.prepareVocal(score);
    const r4 = await svc.renderVocal({ job_id: p4.payload.job_id! });
    assert.equal(r4.isError, false, "Benign user switching between unrelated user apps must NOT be misclassified as MCP focus theft");
    assert.equal(r4.payload.status, "completed");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Astra-03: host-bridge.ps1 and ui-render-worker.ps1 enforce fail-closed monitoring, JSON parsing, process inspection, and project lock checks", () => {
  const bridgeText = fs.readFileSync(path.join(ROOT_DIR, "windows", "host-bridge.ps1"), "utf8");
  for (const requiredCode of [
    "monitor_report_missing",
    "monitor_report_corrupt",
    "worker_result_corrupt",
    "monitor_hook_install_failed",
    "monitor_span_incomplete",
    "monitor_child_exit_nonzero",
    "process_inspection_failed",
    "foregroundToTrackedProcessCount",
    "focusToTrackedProcessCount",
  ]) {
    assert.ok(bridgeText.includes(requiredCode), `host-bridge.ps1 missing fail-closed check: ${requiredCode}`);
  }
  assert.equal(
    bridgeText.includes("try { $monObj = Get-Content -LiteralPath $monReportPath -Raw -Encoding UTF8 | ConvertFrom-Json } catch {}"),
    false,
    "host-bridge.ps1 must never silently swallow event-monitor.json parse errors"
  );

  const workerText = fs.readFileSync(path.join(ROOT_DIR, "windows", "ui-render-worker.ps1"), "utf8");
  const lockFnIdx = workerText.indexOf("function Test-ZeroPersonalProjectLocks");
  assert.ok(lockFnIdx >= 0, "Test-ZeroPersonalProjectLocks must exist in ui-render-worker.ps1");
  const lockFnBody = workerText.slice(lockFnIdx, lockFnIdx + 1000);
  assert.ok(
    lockFnBody.includes("catch { return $false }") || lockFnBody.includes("catch {\n    return $false\n  }"),
    "Test-ZeroPersonalProjectLocks must fail closed (return $false) when lock inspection throws"
  );
});

test("FailOpen-04..06: renderVocal rejects corrupt score.json, evaluateVocal penalizes octave-unmeasurable notes & validates song_id, and mixSongProject rejects unrendered vocal tracks", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "piapro-failopen-suite-"));
  try {
    const svc = new VocalMcpService({
      dataDir: tmpDir,
      backend: {
        name: "simple-sim",
        async render(req: BackendRenderRequest): Promise<BackendRenderResult> {
          // Corrupt score.json mid-flight before service.ts computes minExpectedSec
          fs.writeFileSync(path.join(req.localJobDir, "score.json"), "{corrupt-json", "utf8");
          writeSineWav(req.localOutputWavPath, 0.6, 440);
          return {
            status: "completed",
            localWavPath: req.localOutputWavPath,
            cleanupVerified: true,
            nextJobReady: true,
          };
        },
      },
    });

    // FailOpen-04: corrupt score.json during renderVocal must NOT silently fall back to 480 ticks and pass a 0.6s WAV for a 10s score!
    const longPrep = svc.prepareVocal({
      bpm: 120,
      notes: [{ start: 0, duration: 9600, pitch: 60, lyric: "ら" }], // 10.0s score
    });
    const corruptRen = await svc.renderVocal({ job_id: longPrep.payload.job_id! });
    assert.equal(corruptRen.isError, true, "Corrupt score.json must fail closed during duration verification");
    assert.equal(corruptRen.payload.reason_code, "corrupt_job_score");

    // FailOpen-05a: evaluateVocal with invalid or missing song_id must fail closed instead of silently skipping masking
    const cleanSvc = new VocalMcpService({
      dataDir: tmpDir,
      backend: {
        name: "clean-sim",
        async render(req: BackendRenderRequest): Promise<BackendRenderResult> {
          // Synthesize 880 Hz (A5 = MIDI 81, +1200 cents octave error relative to target MIDI 69 = 440 Hz!)
          writeSineWav(req.localOutputWavPath, 2.0, 880, 24000, 0.4);
          return { status: "completed", localWavPath: req.localOutputWavPath, cleanupVerified: true, nextJobReady: true };
        },
      },
    });
    const pOct = cleanSvc.prepareVocal({
      bpm: 120,
      notes: [{ start: 0, duration: 960, pitch: 69, lyric: "ら" }], // expects 440 Hz (MIDI 69)
    });
    await cleanSvc.renderVocal({ job_id: pOct.payload.job_id! });

    const badSongEval = cleanSvc.evaluateVocal({ job_id: pOct.payload.job_id!, song_id: "not-a-valid-uuid" });
    assert.equal(badSongEval.isError, true, "Invalid song_id in evaluateVocal must fail closed");

    const missingSongEval = cleanSvc.evaluateVocal({
      job_id: pOct.payload.job_id!,
      song_id: "22222222-2222-4222-8222-222222222222",
    });
    assert.equal(missingSongEval.isError, true, "Nonexistent song_id in evaluateVocal must fail closed");

    // FailOpen-05b: Octave-wrong note (+1200c filtered out of +-650c window) must NOT receive qualityScore=100!
    const octWavBuf = fs.readFileSync(path.join(tmpDir, "jobs", pOct.payload.job_id!, "vocal.wav"));
    const accPath = path.join(tmpDir, "acc48.wav");
    writeSineWav(accPath, 2.0, 440, STUDIO_SAMPLE_RATE, 0.35); // 48kHz accompaniment vs 24kHz vocal!
    const octRep = evaluateVocalAudio(
      octWavBuf,
      { bpm: 120, notes: [{ start: 0, duration: 960, pitch: 69, lyric: "ら" }] },
      fs.readFileSync(accPath)
    );
    assert.ok(
      octRep.notes[0]!.flags.includes("pitch_unmeasurable_or_octave_error"),
      `Octave-wrong note must be flagged, got flags=${JSON.stringify(octRep.notes[0]!.flags)}`
    );
    assert.ok(octRep.qualityScore <= 85, `Octave-wrong note must not score 100, got ${octRep.qualityScore}`);
    assert.notEqual(
      octRep.vocalToBackingPresenceDb,
      undefined,
      "Cross-sample-rate accompaniment masking must still be measured instead of silently skipped"
    );

    // FailOpen-06: mixSongProject with unrendered non-muted vocal track must fail closed instead of silently mixing instrumental-only!
    const built = cleanSvc.buildSongProject({
      title: "UnrenderedVocalCheck",
      bpm: 120,
      vocal_tracks: [
        { id: "lead", name: "Lead", role: "lead", singer: "Original", notes: [{ start: 0, duration: 960, pitch: 60, lyric: "ら" }] },
      ],
      instrument_tracks: [
        { id: "pno", name: "Piano", patch: "electric_piano", midi_channel: 0, gm_program: 4, notes: [{ start: 0, duration: 960, pitch: 60, velocity: 85 }] },
      ],
    });
    assert.equal(built.isError, false);
    const prematureMix = cleanSvc.mixSongProject({ song_id: built.payload.song_id! });
    assert.equal(prematureMix.isError, true, "mixSongProject must fail closed when non-muted vocal_track has not been rendered yet");
    assert.equal(prematureMix.payload.reason_code, "unrendered_vocal_track");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
