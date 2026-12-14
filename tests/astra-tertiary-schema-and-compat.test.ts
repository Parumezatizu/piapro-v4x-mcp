import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { VocalMcpService, verifyNonInterferenceTelemetry } from "../src/mcp/service.js";
import { writeStereoPcm24Wav } from "../src/studio/accompaniment.js";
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

function makeValidEventMonitor(): EventMonitorReport {
  return {
    monitorSchemaVersion: 2,
    monitorDurationMs: 1520,
    userIdleMsAtStart: 42000,
    hookSysInstalled: true,
    hookObjInstalled: true,
    hooksInstalled: true,
    hookInstallError: 0,
    childLaunched: true,
    childExited: true,
    postExitDrainCompleted: true,
    monitorHealthy: true,
    childPid: 12345,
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
  };
}

function makeValidTelemetry(): NonInterferenceTelemetry {
  return {
    executionMode: "dedicated_vst2_cli_isolated_desktop",
    initialForegroundIsDaw: false,
    focusStolenByDaw: false,
    maxFocusStolenDurationMs: 0,
    cursorMovedByWorker: false,
    globalKeyboardSentByWorker: false,
    clipboardModifiedByWorker: false,
    clipboardSeqDeltaDuringDialogs: 0,
    clipboardSequenceChangedOverall: false,
    cubaseWasMinimized: false,
    piaproWasMinimized: false,
    telemetrySampleCount: 1,
    eventMonitor: makeValidEventMonitor(),
  };
}

function writeSineWav(filePath: string, durationSec = 2.0, freqHz = 440, sampleRate = 48000): void {
  const frames = Math.max(1, Math.round(durationSec * sampleRate));
  const ch = new Float64Array(frames);
  for (let i = 0; i < frames; i++) {
    ch[i] = 0.35 * Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
  }
  writeStereoPcm24Wav(filePath, { sampleRate, left: ch, right: ch });
}

test("Astra-3rd-01: Exact reproduction of focusToTrackedProcessCount mutations (0 -> ok; 1, undefined, -1, 'oops', 0.5, NaN, null -> fail)", () => {
  const baseOk = verifyNonInterferenceTelemetry(makeValidTelemetry(), true);
  assert.equal(baseOk.ok, true, "Valid baseline telemetry must pass");

  const badFocusValues: unknown[] = [1, undefined, null, -1, -100, 0.5, Number.NaN, Number.POSITIVE_INFINITY, "oops", "0", false, {}, []];
  for (const badVal of badFocusValues) {
    const t = makeValidTelemetry();
    if (badVal === undefined) {
      delete (t.eventMonitor as unknown as Record<string, unknown>).focusToTrackedProcessCount;
    } else {
      (t.eventMonitor as unknown as Record<string, unknown>).focusToTrackedProcessCount = badVal;
    }
    const res = verifyNonInterferenceTelemetry(t, true);
    assert.equal(
      res.ok,
      false,
      `focusToTrackedProcessCount=${String(badVal)} (type=${typeof badVal}) MUST be rejected!`
    );
  }
});

test("Astra-3rd-02: Every single required field of EventMonitorReport (27 fields) and NonInterferenceTelemetry (12 fields) fails when omitted or corrupted", () => {
  const emNonNegIntFields = [
    "userIdleMsAtStart",
    "consoleShowOrCreateCount",
    "explorerShowCount",
    "dialog32770UncloakedShowCount",
    "dialog32770CloakedCount",
    "foregroundDepartureCount",
    "foregroundToTrackedProcessCount",
    "userAppForegroundSwitchCount",
    "focusToTrackedProcessCount",
    "menuOrCaptureToTrackedProcessCount",
  ];
  const emPosIntFields = ["childPid"];
  const emSignedIntFields = ["hookInstallError", "childExitCode", "clipboardSeqDelta"];
  const emDurationFields = ["monitorDurationMs", "maxForegroundDepartureMs", "maxTrackedForegroundMs"];
  const emBoolFields = [
    "hookSysInstalled",
    "hookObjInstalled",
    "hooksInstalled",
    "childLaunched",
    "childExited",
    "postExitDrainCompleted",
    "monitorHealthy",
    "timedOut",
  ];

  // 1. Test individual deletion (undefined) and null of all 27 EventMonitorReport fields
  const all27EmFields = [
    "monitorSchemaVersion",
    ...emNonNegIntFields,
    ...emPosIntFields,
    ...emSignedIntFields,
    ...emDurationFields,
    ...emBoolFields,
    "events",
  ];
  assert.equal(all27EmFields.length, 27);

  for (const field of all27EmFields) {
    const tMissing = makeValidTelemetry();
    delete (tMissing.eventMonitor as unknown as Record<string, unknown>)[field];
    const rMissing = verifyNonInterferenceTelemetry(tMissing, true);
    assert.equal(rMissing.ok, false, `Omitting eventMonitor.${field} MUST fail`);

    const tNull = makeValidTelemetry();
    (tNull.eventMonitor as unknown as Record<string, unknown>)[field] = null;
    const rNull = verifyNonInterferenceTelemetry(tNull, true);
    assert.equal(rNull.ok, false, `Setting eventMonitor.${field}=null MUST fail`);
  }

  // 2. Test negative, float, NaN, Infinity, string, boolean mutations on all integer counter fields
  for (const field of [...emNonNegIntFields, ...emPosIntFields]) {
    const corruptions: unknown[] = [-1, 0.25, Number.NaN, Number.POSITIVE_INFINITY, "0", "oops", true, false];
    if (emPosIntFields.includes(field)) corruptions.push(0);
    for (const bad of corruptions) {
      const t = makeValidTelemetry();
      (t.eventMonitor as unknown as Record<string, unknown>)[field] = bad;
      const r = verifyNonInterferenceTelemetry(t, true);
      assert.equal(r.ok, false, `Corrupting eventMonitor.${field}=${String(bad)} MUST fail`);
    }
  }

  // 3. Test float, NaN, Infinity, string on signed int fields
  for (const field of emSignedIntFields) {
    for (const bad of [0.5, Number.NaN, Number.NEGATIVE_INFINITY, "0", "oops", false]) {
      const t = makeValidTelemetry();
      (t.eventMonitor as unknown as Record<string, unknown>)[field] = bad;
      const r = verifyNonInterferenceTelemetry(t, true);
      assert.equal(r.ok, false, `Corrupting signed int eventMonitor.${field}=${String(bad)} MUST fail`);
    }
  }

  // 4. Test negative, NaN, Infinity, string on duration fields (plus 0 on monitorDurationMs)
  for (const field of emDurationFields) {
    const corruptions: unknown[] = [-0.001, -5, Number.NaN, Number.POSITIVE_INFINITY, "100", false];
    if (field === "monitorDurationMs") corruptions.push(0);
    for (const bad of corruptions) {
      const t = makeValidTelemetry();
      (t.eventMonitor as unknown as Record<string, unknown>)[field] = bad;
      const r = verifyNonInterferenceTelemetry(t, true);
      assert.equal(r.ok, false, `Corrupting duration eventMonitor.${field}=${String(bad)} MUST fail`);
    }
  }

  // 5. Test non-boolean coercion values (1, 0, "true", "false") on all boolean fields
  for (const field of emBoolFields) {
    for (const bad of [1, 0, "true", "false", "0", []]) {
      const t = makeValidTelemetry();
      (t.eventMonitor as unknown as Record<string, unknown>)[field] = bad;
      const r = verifyNonInterferenceTelemetry(t, true);
      assert.equal(r.ok, false, `Non-boolean eventMonitor.${field}=${JSON.stringify(bad)} MUST fail`);
    }
  }

  // 6. Test events non-array and unknown extra property rejection (.strict())
  {
    const tBadEvents = makeValidTelemetry();
    (tBadEvents.eventMonitor as unknown as Record<string, unknown>).events = "not-an-array";
    assert.equal(verifyNonInterferenceTelemetry(tBadEvents, true).ok, false);

    const tUnknownProp = makeValidTelemetry();
    (tUnknownProp.eventMonitor as unknown as Record<string, unknown>).unexpectedExtraField = 123;
    assert.equal(verifyNonInterferenceTelemetry(tUnknownProp, true).ok, false, "Unknown extra property in eventMonitor must fail strict schema");
  }

  // 7. Test all 12 required outer NonInterferenceTelemetry fields when omitted or type-corrupted
  const outerRequiredFields = [
    "executionMode",
    "initialForegroundIsDaw",
    "focusStolenByDaw",
    "maxFocusStolenDurationMs",
    "cursorMovedByWorker",
    "globalKeyboardSentByWorker",
    "clipboardModifiedByWorker",
    "clipboardSequenceChangedOverall",
    "cubaseWasMinimized",
    "piaproWasMinimized",
    "telemetrySampleCount",
    "eventMonitor",
  ];
  assert.equal(outerRequiredFields.length, 12);

  for (const field of outerRequiredFields) {
    const tMissing = makeValidTelemetry();
    delete (tMissing as unknown as Record<string, unknown>)[field];
    assert.equal(verifyNonInterferenceTelemetry(tMissing, true).ok, false, `Omitting nonInterference.${field} MUST fail`);

    const tBad = makeValidTelemetry();
    (tBad as unknown as Record<string, unknown>)[field] = "invalid_type_value";
    assert.equal(verifyNonInterferenceTelemetry(tBad, true).ok, false, `Corrupting nonInterference.${field} MUST fail`);
  }
});

test("Astra-3rd-03: Version consistency, exit-code consistency, and cross-field state invariants are strictly enforced", () => {
  // 1. Report schema version mismatch (1 or 3 instead of 2)
  for (const wrongVer of [0, 1, 3, 99]) {
    const t = makeValidTelemetry();
    t.eventMonitor!.monitorSchemaVersion = wrongVer;
    const r = verifyNonInterferenceTelemetry(t, true);
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.reasonCode, "monitor_version_mismatch");
  }

  // 2. Non-zero childExitCode even when monitorHealthy claims true
  for (const badExit of [1, -1, 5, 124, 255]) {
    const t = makeValidTelemetry();
    t.eventMonitor!.childExitCode = badExit;
    const r = verifyNonInterferenceTelemetry(t, true);
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.reasonCode, "monitor_child_exit_nonzero");
  }

  // 3. Inconsistent hookInstallError !== 0 while hooksInstalled === true
  {
    const t = makeValidTelemetry();
    t.eventMonitor!.hookInstallError = 1455;
    const r = verifyNonInterferenceTelemetry(t, true);
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.reasonCode, "monitor_state_inconsistent");
  }

  // 4. Inconsistent foreground partition (tracked + userSwitch !== foregroundDepartureCount)
  {
    const t = makeValidTelemetry();
    t.eventMonitor!.foregroundDepartureCount = 0;
    t.eventMonitor!.userAppForegroundSwitchCount = 2;
    const r = verifyNonInterferenceTelemetry(t, true);
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.reasonCode, "monitor_state_inconsistent");
  }
});

test("Astra-3rd-04: PowerShell host-bridge.ps1 eliminates default-0 fallback and enforces strict PS runtime type/version checks", () => {
  const bridgeText = fs.readFileSync(path.join(ROOT_DIR, "windows", "host-bridge.ps1"), "utf8");
  assert.equal(
    bridgeText.includes('else { 0 }'),
    false,
    "host-bridge.ps1 must never fall back missing monitor counters to 0 ('else { 0 }')"
  );
  for (const token of [
    "Assert-PsStrictBool",
    "Assert-PsStrictInt",
    "Assert-PsStrictNumber",
    "monitor_schema_invalid",
    "monitor_version_mismatch",
    "monitor_state_inconsistent",
    "monitor_child_exit_nonzero",
  ]) {
    assert.ok(bridgeText.includes(token), `host-bridge.ps1 must include strict validation logic: ${token}`);
  }
});

test("Astra-3rd-05: Manual WAV recovery path (daw_running_e11_conflict -> resume_manual_export=true) remains 100% compatible", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "piapro-manual-compat-"));
  try {
    let phase: "preflight_daw_conflict" | "manual_resume_ok" = "preflight_daw_conflict";
    const strictWinBackend: RenderBackend = {
      name: "windows-ssh-piapro-sim",
      requiresNonInterferenceProof: true,
      async render(req: BackendRenderRequest): Promise<BackendRenderResult> {
        if (phase === "preflight_daw_conflict") {
          assert.equal(req.resumeManualExport, false);
          // Preflight safe stop before worker launch: no eventMonitor exists yet
          return {
            status: "needs_user_action",
            reasonCode: "daw_running_e11_conflict",
            reason: "DAW起動中のため安全停止しました。",
            requiredAction: ["手動でWAVを書き出してから resume_manual_export=true を実行してください。"],
            wavCollected: false,
            cleanupVerified: true,
            nextJobReady: false,
          };
        }
        // CheckResume path: user manually exported WAV, CheckResume verifies file without spawning SetWinEventHook worker
        assert.equal(req.resumeManualExport, true);
        writeSineWav(req.localOutputWavPath, 2.0, 440);
        return {
          status: "completed",
          localWavPath: req.localOutputWavPath,
          cleanupVerified: true,
          nextJobReady: true,
        };
      },
    };

    const svc = new VocalMcpService({ dataDir: tmpDir, backend: strictWinBackend });
    const score: VocalScoreInput = { bpm: 120, notes: [{ start: 0, duration: 960, pitch: 69, lyric: "ら" }] };
    const prep = svc.prepareVocal(score);
    const jobId = prep.payload.job_id!;

    // Step 1: Automated render stops safely at preflight -> needs_user_action (not an error)
    const r1 = await svc.renderVocal({ job_id: jobId });
    assert.equal(r1.isError, false);
    assert.equal(r1.payload.status, "needs_user_action");
    assert.equal(r1.payload.reason_code, "daw_running_e11_conflict");
    assert.equal(r1.payload.wav_collected, false);

    // Step 2: Manual export resume (CheckResume) succeeds without eventMonitor
    phase = "manual_resume_ok";
    const r2 = await svc.renderVocal({ job_id: jobId, resume_manual_export: true });
    assert.equal(r2.isError, false, `Manual WAV resume failed: ${JSON.stringify(r2.payload)}`);
    assert.equal(r2.payload.status, "completed");
    assert.equal(r2.payload.wav_collected, true);
    assert.ok(r2.payload.wav_path && fs.existsSync(r2.payload.wav_path));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
