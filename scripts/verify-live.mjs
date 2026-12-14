import { loadWindowsEnv } from "./load-env.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { analyzeTerminalPitchFile, inspectWavFile } from "../dist/src/audio/wav.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const prepareOnly = process.argv.includes("--prepare-only");

const caseA = JSON.parse(fs.readFileSync(path.join(ROOT, "examples", "case-a.json"), "utf8"));
const caseB = JSON.parse(fs.readFileSync(path.join(ROOT, "examples", "case-b.json"), "utf8"));

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [path.join(ROOT, "dist", "src", "index.js")],
  env: {
    ...process.env,
    ...(() => { const e = loadWindowsEnv(ROOT_DIR); return { PIAPRO_WINDOWS_SSH_HOST: e.sshHost, PIAPRO_WINDOWS_USER: e.windowsUser }; })(),
  },
});

const client = new Client({ name: "piapro-live-verifier", version: "0.1.0" }, { capabilities: {} });

try {
  await client.connect(transport);

  // 1. Verify exposed tools
  const toolsList = await client.listTools();
  const toolNames = toolsList.tools.map((t) => t.name);
  assert.ok(toolNames.includes("prepare_vocal") && toolNames.includes("render_vocal"), "Missing core tools");
  console.log("[LIVE 1/5] tools/list OK:", toolNames);

  // 2. Live prepare_vocal for Case A and Case B (never overwrite examples/output-*.vsqx)
  const resA = await client.callTool({ name: "prepare_vocal", arguments: caseA });
  assert.ok(!resA.isError);
  const payloadA = JSON.parse(resA.content[0].text);
  assert.equal(payloadA.status, "prepared");
  assert.ok(fs.existsSync(payloadA.vsqx_path));

  const resB = await client.callTool({ name: "prepare_vocal", arguments: caseB });
  assert.ok(!resB.isError);
  const payloadB = JSON.parse(resB.content[0].text);
  assert.equal(payloadB.status, "prepared");
  assert.ok(fs.existsSync(payloadB.vsqx_path));

  console.log("[LIVE 2/5] prepare_vocal Case A & Case B OK:", {
    jobA: payloadA.job_id,
    jobB: payloadB.job_id,
    templateSource: payloadA.summary?.template_source,
    singerId: payloadA.summary?.singer?.id,
    vsqxA: payloadA.vsqx_path,
    vsqxB: payloadB.vsqx_path,
  });

  // 3. Live anomaly tests over stdio MCP (7 cases)
  const anomalyCases = [
    { label: "empty_lyric", args: { bpm: 120, notes: [{ start: 0, duration: 480, pitch: 60, lyric: "" }] }, expectedCode: "empty_lyric" },
    { label: "negative_start", args: { bpm: 120, notes: [{ start: -10, duration: 480, pitch: 60, lyric: "み" }] }, expectedCode: "negative_start" },
    { label: "zero_duration", args: { bpm: 120, notes: [{ start: 0, duration: 0, pitch: 60, lyric: "み" }] }, expectedCode: "invalid_duration" },
    { label: "note_overlap", args: { bpm: 120, notes: [{ start: 0, duration: 480, pitch: 60, lyric: "み" }, { start: 240, duration: 480, pitch: 62, lyric: "く" }] }, expectedCode: "note_overlap" },
    { label: "invalid_midi_pitch", args: { bpm: 120, notes: [{ start: 0, duration: 480, pitch: 128, lyric: "み" }] }, expectedCode: "invalid_midi_pitch" },
    { label: "unsupported_kanji_lyric", args: { bpm: 120, notes: [{ start: 960, duration: 480, pitch: 64, lyric: "歌" }] }, expectedCode: "unsupported_lyric" },
  ];

  for (const tc of anomalyCases) {
    const r = await client.callTool({ name: "prepare_vocal", arguments: tc.args });
    assert.equal(r.isError, true, `${tc.label} should return isError=true`);
    const p = JSON.parse(r.content[0].text);
    assert.equal(p.errors?.[0]?.code, tc.expectedCode, `${tc.label} expected ${tc.expectedCode}`);
  }

  const unknownJobRes = await client.callTool({
    name: "render_vocal",
    arguments: { job_id: "550e8400-e29b-41d4-a716-446655440000" },
  });
  assert.equal(unknownJobRes.isError, true);
  assert.equal(JSON.parse(unknownJobRes.content[0].text).reason_code, "unknown_job");
  console.log("[LIVE 3/5] Live stdio anomaly checks OK (all 7 cases rejected cleanly)");

  if (prepareOnly) {
    console.log("[LIVE 4/4] --prepare-only mode: tools/list, prepare_vocal (A/B), and 7 anomaly checks passed without calling Windows GUI render_vocal.");
  } else {
    // 4. Live E2E A1 -> B -> A2 render_vocal against Windows over SSH with dedicated jobs
    const runStartMs = Date.now();

    const prepE2eA1 = await client.callTool({ name: "prepare_vocal", arguments: caseA });
    const prepE2eB = await client.callTool({ name: "prepare_vocal", arguments: caseB });
    const prepE2eA2 = await client.callTool({ name: "prepare_vocal", arguments: caseA });
    assert.ok(!prepE2eA1.isError && !prepE2eB.isError && !prepE2eA2.isError);

    const jobA1 = JSON.parse(prepE2eA1.content[0].text).job_id;
    const jobB = JSON.parse(prepE2eB.content[0].text).job_id;
    const jobA2 = JSON.parse(prepE2eA2.content[0].text).job_id;
    assert.equal(new Set([jobA1, jobB, jobA2]).size, 3, "E2E job IDs must be distinct");

    const steps = [
      { label: "A1", jobId: jobA1 },
      { label: "B", jobId: jobB },
      { label: "A2", jobId: jobA2 },
    ];

    const completedPayloads = {};
    let needsUserActionDetected = false;

    for (const step of steps) {
      const renRes = await client.callTool({ name: "render_vocal", arguments: { job_id: step.jobId } });
      const renPayload = JSON.parse(renRes.content[0].text);

      if (renPayload.status === "needs_user_action") {
        console.error(
          `[LIVE 4/5] 未完了（要手操作: ${renPayload.reason_code ?? "unknown"}） [step=${step.label}, job_id=${step.jobId}]`
        );
        if (renPayload.reason) {
          console.error(`  理由: ${renPayload.reason}`);
        }
        if (Array.isArray(renPayload.required_action) && renPayload.required_action.length > 0) {
          console.error(`  必要な操作:\n    - ${renPayload.required_action.join("\n    - ")}`);
        }
        process.exitCode = 2;
        needsUserActionDetected = true;
        break;
      }

      if (renRes.isError || renPayload.status !== "completed") {
        throw new Error(
          `render_vocal failed at step ${step.label} (job_id=${step.jobId}): status=${renPayload.status}, reason_code=${renPayload.reason_code}, reason=${renPayload.reason}`
        );
      }

      completedPayloads[step.label] = renPayload;
    }

    if (!needsUserActionDetected) {
      const pA1 = completedPayloads.A1;
      const pB = completedPayloads.B;
      const pA2 = completedPayloads.A2;

      console.log("[LIVE 4/5] Live Windows SSH A1 -> B -> A2 completed:", {
        A1: { job_id: pA1.job_id, wav_path: pA1.wav_path, duration_sec: pA1.duration_sec, peak: pA1.peak, eventMonitor: pA1.non_interference?.eventMonitor },
        B: { job_id: pB.job_id, wav_path: pB.wav_path, duration_sec: pB.duration_sec, peak: pB.peak, eventMonitor: pB.non_interference?.eventMonitor },
        A2: { job_id: pA2.job_id, wav_path: pA2.wav_path, duration_sec: pA2.duration_sec, peak: pA2.peak, eventMonitor: pA2.non_interference?.eventMonitor },
      });
      for (const [lbl, pl] of [["A1", pA1], ["B", pB], ["A2", pA2]]) {
        const em = pl.non_interference?.eventMonitor;
        if (em) {
          assert.equal(em.consoleShowOrCreateCount, 0, `${lbl}: console window flashed!`);
          assert.equal(em.dialog32770UncloakedShowCount ?? 0, 0, `${lbl}: uncloaked #32770 dialog shown!`);
          if (pl.non_interference?.executionMode === "dedicated_vst2_cli_isolated_desktop") {
            assert.equal(em.explorerShowCount, 0, `${lbl}: dedicated CLI host opened Explorer!`);
            assert.equal(em.foregroundDepartureCount, 0, `${lbl}: dedicated CLI host changed foreground!`);
          }
        }
      }

      // Verify distinctness, file existence, freshness, duration, and peak
      const wavPaths = [pA1.wav_path, pB.wav_path, pA2.wav_path];
      assert.ok(wavPaths.every((wp) => typeof wp === "string" && wp.length > 0), "All wav_path values must be non-empty strings");
      assert.equal(new Set(wavPaths).size, 3, "All 3 wav_path outputs (A1, B, A2) must be distinct");

      const inspectedMetrics = {};
      for (const [label, payload] of [
        ["A1", pA1],
        ["B", pB],
        ["A2", pA2],
      ]) {
        assert.ok(fs.existsSync(payload.wav_path), `${label}: wav_path does not exist: ${payload.wav_path}`);
        const st = fs.statSync(payload.wav_path);
        // ctimeMs is set locally on Ubuntu when SCP lands the file; mtimeMs allows 2s NTP tolerance for scp -p
        assert.ok(
          st.ctimeMs >= runStartMs - 50 && st.mtimeMs >= runStartMs - 2000,
          `${label}: WAV timestamp is stale (mtime=${st.mtime.toISOString()}, ctime=${st.ctime.toISOString()}, runStart=${new Date(runStartMs).toISOString()})`
        );
        assert.ok(payload.duration_sec >= 3.6, `${label}: duration_sec (${payload.duration_sec}) must be >= 3.6`);
        assert.ok(payload.peak >= 0.001, `${label}: peak (${payload.peak}) must be >= 0.001`);

        const wavInfo = inspectWavFile(payload.wav_path, { minDurationSec: 3.6, silencePeakThreshold: 0.001 });
        const pitch = analyzeTerminalPitchFile(payload.wav_path);
        inspectedMetrics[label] = {
          job_id: payload.job_id,
          wav_path: payload.wav_path,
          mtime_iso: st.mtime.toISOString(),
          duration_sec: wavInfo.durationSec,
          sample_rate: wavInfo.sampleRate,
          channels: wavInfo.channels,
          bits_per_sample: wavInfo.bitsPerSample,
          peak: wavInfo.peak,
          peak_dbfs: wavInfo.peakDbfs,
          rms_dbfs: wavInfo.rmsDbfs,
          voiced_start_sec: pitch.voicedStartSec,
          voiced_end_sec: pitch.voicedEndSec,
          terminal_start_sec: pitch.terminalStartSec,
          terminal_end_sec: pitch.terminalEndSec,
          median_f0_hz: pitch.medianF0Hz,
          midi_note: pitch.midiNote,
          nearest_midi_note: pitch.nearestMidiNote,
          cents_offset: pitch.centsOffset,
          voiced_frame_ratio: pitch.voicedFrameRatio,
          mean_cmnd_min: pitch.meanCmndMin,
          confidence: pitch.confidence,
        };
      }

      const pitchA1 = inspectedMetrics.A1;
      const pitchB = inspectedMetrics.B;
      const pitchA2 = inspectedMetrics.A2;

      assert.ok(
        Math.abs(pitchA1.midi_note - 60) <= 1.5,
        `A1 terminal MIDI pitch (${pitchA1.midi_note}, ${pitchA1.median_f0_hz} Hz) expected 60 ± 1.5 (C4 ≈ 261.63 Hz)`
      );
      assert.ok(
        Math.abs(pitchA2.midi_note - 60) <= 1.5,
        `A2 terminal MIDI pitch (${pitchA2.midi_note}, ${pitchA2.median_f0_hz} Hz) expected 60 ± 1.5 (C4 ≈ 261.63 Hz)`
      );
      assert.ok(
        Math.abs(pitchB.midi_note - 65) <= 1.5,
        `B terminal MIDI pitch (${pitchB.midi_note}, ${pitchB.median_f0_hz} Hz) expected 65 ± 1.5 (F4 ≈ 349.23 Hz)`
      );

      const diffBA1 = Number((pitchB.midi_note - pitchA1.midi_note).toFixed(4));
      const diffBA2 = Number((pitchB.midi_note - pitchA2.midi_note).toFixed(4));
      assert.ok(diffBA1 >= 3.5, `Expected B.midiNote - A1.midiNote >= 3.5, got ${diffBA1}`);
      assert.ok(diffBA2 >= 3.5, `Expected B.midiNote - A2.midi_note >= 3.5, got ${diffBA2}`);

      console.log(
        "[LIVE 5/5] E2E Real Audio Terminal Pitch Verification PASSED:",
        JSON.stringify(
          {
            A1: pitchA1,
            B: pitchB,
            A2: pitchA2,
            pitch_differences_semitones: {
              B_minus_A1: diffBA1,
              B_minus_A2: diffBA2,
            },
          },
          null,
          2
        )
      );
    }
  }
} finally {
  await client.close();
}
