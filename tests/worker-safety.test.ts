import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { VocalMcpService } from "../src/mcp/service.js";
import { EXPECTED_WINDOWS_SCRIPT_VERSION } from "../src/render/windows-backend.js";
import type { BackendRenderRequest, BackendRenderResult, RenderBackend, VocalScoreInput } from "../src/types.js";
import { parseVsqx, TICKS_PER_QUARTER } from "../src/vsqx/converter.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..", "..");
const caseA = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, "examples", "case-a.json"), "utf8")) as VocalScoreInput;

function makeValidWavFromVsqx(xml: string, amplitude = 0.45): Buffer {
  const parsed = parseVsqx(xml);
  const sampleRate = 24000;
  const secPerTick = 60 / (parsed.bpm * TICKS_PER_QUARTER);
  const totalFrames = Math.max(1, Math.round(parsed.partPlayTimeTicks * secPerTick * sampleRate));
  const samples = new Int16Array(totalFrames);
  for (const note of parsed.notes) {
    const s = Math.max(0, Math.round(note.start * secPerTick * sampleRate));
    const e = Math.min(totalFrames, Math.round((note.start + note.duration) * secPerTick * sampleRate));
    const freq = 440 * Math.pow(2, (note.pitch - 69) / 12);
    for (let f = s; f < e; f++) {
      const t = (f - s) / sampleRate;
      samples[f] = Math.round(Math.sin(2 * Math.PI * freq * t) * amplitude * 32767);
    }
  }
  const dataBytes = samples.byteLength;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(dataBytes, 40);
  return Buffer.concat([header, Buffer.from(samples.buffer)]);
}

test("Windows scripts maintain UTF-8 BOM, matching strict version, zero start-of-job deletion, and zero blind input injection", () => {
  for (const fn of ["host-bridge.ps1", "ui-render-worker.ps1"]) {
    const full = path.join(ROOT_DIR, "windows", fn);
    const rawBuf = fs.readFileSync(full);
    assert.equal(rawBuf[0], 0xef, `${fn} missing UTF-8 BOM byte 0`);
    assert.equal(rawBuf[1], 0xbb, `${fn} missing UTF-8 BOM byte 1`);
    assert.equal(rawBuf[2], 0xbf, `${fn} missing UTF-8 BOM byte 2`);

    const text = rawBuf.toString("utf8");
    assert.ok(
      text.includes(`$SCRIPT_VERSION = "${EXPECTED_WINDOWS_SCRIPT_VERSION}"`),
      `${fn} must embed EXPECTED_WINDOWS_SCRIPT_VERSION (${EXPECTED_WINDOWS_SCRIPT_VERSION})`
    );
    for (const forbidden of [
      "mouse_event",
      "SendInput",
      "SetCursorPos",
      "keybd_event",
      "SendKeys",
      "SetForegroundWindow",
      "SwitchToThisWindow",
      "BringWindowToTop",
      "ShowWindow(",
      "BlockInput",
      "OpenClipboard",
      "SetClipboardData",
      "GetClipboardData",
      "Set-Clipboard",
      "Get-Clipboard",
      ".SetFocus(",
      "$delTry",
    ]) {
      assert.equal(text.includes(forbidden), false, `${fn} must never contain ${forbidden}`);
    }
  }

  const bridgeText = fs.readFileSync(path.join(ROOT_DIR, "windows", "host-bridge.ps1"), "utf8");
  assert.equal(
    bridgeText.includes('-Execute "powershell.exe"'),
    false,
    "host-bridge.ps1 must never register powershell.exe directly as Scheduled Task -Execute (causes CUI console flash)"
  );
  assert.ok(
    bridgeText.includes("-Execute $jobRunnerExe"),
    "host-bridge.ps1 must launch PE_SUBSYSTEM=2 piapro-job-runner.exe via Scheduled Task"
  );

  const workerText = fs.readFileSync(path.join(ROOT_DIR, "windows", "ui-render-worker.ps1"), "utf8");
  for (const focusThiefHex of ["0x0086", "0x0007"]) {
    assert.equal(
      workerText.includes(focusThiefHex),
      false,
      `ui-render-worker.ps1 must never send ${focusThiefHex} (WM_ACTIVATE/WM_NCACTIVATE/WM_SETFOCUS)`
    );
  }


  for (const csFile of ["PiaproJobRunner.cs", "PiaproCli.cs", "PiaproSilentLauncher.cs", "PiaproEventMonitor.cs"]) {
    const csFull = path.join(ROOT_DIR, "vst-cli", csFile);
    assert.ok(fs.existsSync(csFull), `Missing vst-cli/${csFile}`);
    const csText = fs.readFileSync(csFull, "utf8");
    for (const forbidden of ["SendInput", "SetForegroundWindow", "keybd_event", "mouse_event", "SetCursorPos", "OpenClipboard"]) {
      assert.equal(csText.includes(forbidden), false, `vst-cli/${csFile} must never contain ${forbidden}`);
    }
  }

});

test("Unverified post-export cleanup separates WAV collection from next-job readiness (returns needs_user_action, never completed, while validating WAV)", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "piapro-cleanup-sep-"));
  try {
    let mode: "good_wav_unverified_cleanup" | "silent_wav_unverified_cleanup" | "stale_wav_unverified_cleanup" =
      "good_wav_unverified_cleanup";

    const mockBackend: RenderBackend = {
      name: "cleanup-separation-mock",
      async render(req: BackendRenderRequest): Promise<BackendRenderResult> {
        const xml = fs.readFileSync(req.localVsqxPath, "utf8");
        if (mode === "good_wav_unverified_cleanup") {
          fs.writeFileSync(req.localOutputWavPath, makeValidWavFromVsqx(xml, 0.45));
        } else if (mode === "silent_wav_unverified_cleanup") {
          fs.writeFileSync(req.localOutputWavPath, makeValidWavFromVsqx(xml, 0.0));
        } else {
          fs.writeFileSync(req.localOutputWavPath, makeValidWavFromVsqx(xml, 0.45));
          const oldDate = new Date(Date.now() - 120_000);
          fs.utimesSync(req.localOutputWavPath, oldDate, oldDate);
        }
        return {
          status: "needs_user_action",
          reasonCode: "cleanup_incomplete_tracks_remain",
          reason: "WAVは書き出されましたが、後片付け完了を確認できないため連続実行を停止しました。",
          requiredAction: ["Piapro Studio上の残存トラックを確認してください。"],
          wavCollected: true,
          localWavPath: req.localOutputWavPath,
          cleanupVerified: false,
          nextJobReady: false,
        };
      },
    };

    const svc = new VocalMcpService({ dataDir: tmpDir, backend: mockBackend });

    // 1. Valid WAV + unverified cleanup -> status MUST be needs_user_action (not completed), wav_collected=true, next_job_ready=false
    const p1 = svc.prepareVocal(caseA);
    const r1 = await svc.renderVocal({ job_id: p1.payload.job_id! });
    assert.equal(r1.isError, false);
    assert.equal(r1.payload.status, "needs_user_action");
    assert.equal(r1.payload.reason_code, "cleanup_incomplete_tracks_remain");
    assert.equal(r1.payload.wav_collected, true);
    assert.equal(r1.payload.cleanup_verified, false);
    assert.equal(r1.payload.next_job_ready, false);
    assert.ok(r1.payload.wav_path && fs.existsSync(r1.payload.wav_path));
    assert.equal(r1.payload.duration_sec, 6.0);
    assert.ok((r1.payload.peak ?? 0) > 0.3);

    // 2. Silent WAV + unverified cleanup -> must still fail WAV validation and remove bad WAV
    const p2 = svc.prepareVocal(caseA);
    mode = "silent_wav_unverified_cleanup";
    const r2 = await svc.renderVocal({ job_id: p2.payload.job_id! });
    assert.equal(r2.isError, true);
    assert.equal(r2.payload.status, "failed");
    assert.equal(r2.payload.reason_code, "wav_silent");
    assert.equal(r2.payload.wav_collected, false);

    // 3. Stale WAV + unverified cleanup -> must reject stale output file
    const p3 = svc.prepareVocal(caseA);
    mode = "stale_wav_unverified_cleanup";
    const r3 = await svc.renderVocal({ job_id: p3.payload.job_id! });
    assert.equal(r3.isError, true);
    assert.equal(r3.payload.status, "failed");
    assert.equal(r3.payload.reason_code, "stale_output_file");
    assert.equal(r3.payload.wav_collected, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
