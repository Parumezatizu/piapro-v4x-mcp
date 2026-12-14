import { loadWindowsEnv } from "./load-env.mjs";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const { sshHost, remoteWorkspaceRoot } = loadWindowsEnv(ROOT_DIR);
const remoteSimRoot = `${remoteWorkspaceRoot}\\tmp-worker-sim`;

async function sshPs(cmd) {
  return execFileAsync(
    "ssh",
    ["-T", "-n", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", sshHost, cmd],
    { timeout: 45_000, maxBuffer: 8 * 1024 * 1024 }
  );
}

const cleanEmptyMenus = {
  importVsqx: true,
  newVocaloidTrack: true,
  stopPlayback: false,
  undoEdit: false,
  redoEdit: false,
  exportVsq4: false,
  exportVsq3: false,
  deleteTrack: false,
  duplicateTrack: false,
  selectSinger: false,
  exportTrack: false,
  exportAudio: false,
  exportRegion: false,
};

const activeSingleTrackMenus = {
  importVsqx: true,
  newVocaloidTrack: true,
  stopPlayback: false,
  undoEdit: true,
  redoEdit: false,
  exportVsq4: true,
  exportVsq3: true,
  deleteTrack: true,
  duplicateTrack: true,
  selectSinger: true,
  exportTrack: true,
  exportAudio: true,
  exportRegion: true,
};

const cleanPostDeleteMenus = {
  ...cleanEmptyMenus,
  undoEdit: true,
  redoEdit: false,
};

const harnessPs1 = `
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$simRoot = "${remoteSimRoot}"
$worker = Join-Path $simRoot "ui-render-worker.ps1"
$hb     = Join-Path $simRoot "host-bridge.ps1"
$jobsDir = Join-Path $simRoot "jobs"
$statePath = Join-Path $jobsDir ".last-mcp-editor-state.json"

# 1. AST Parse & C# Compile verification
$t1 = $null; $e1 = $null
[void][System.Management.Automation.Language.Parser]::ParseFile($hb, [ref]$t1, [ref]$e1)
if ($e1.Count -gt 0) { throw ("host-bridge parse errors: " + ($e1 -join "; ")) }
$t2 = $null; $e2 = $null
[void][System.Management.Automation.Language.Parser]::ParseFile($worker, [ref]$t2, [ref]$e2)
if ($e2.Count -gt 0) { throw ("ui-render-worker parse errors: " + ($e2 -join "; ")) }

$uwRaw = Get-Content -LiteralPath $worker -Raw -Encoding UTF8
$sMarker = '$win32TypeDef = @"'
$eMarker = '"@'
$sIdx = $uwRaw.IndexOf($sMarker)
$eIdx = $uwRaw.IndexOf($eMarker, $sIdx + $sMarker.Length)
$csCode = $uwRaw.Substring($sIdx + $sMarker.Length, $eIdx - ($sIdx + $sMarker.Length))
Add-Type -TypeDefinition $csCode -Language CSharp

function Invoke-Sim([string]$CaseId, [hashtable]$Spec, $PresetState = $null) {
  New-Item -ItemType Directory -Force -Path $jobsDir | Out-Null
  if ($null -eq $PresetState) {
    Remove-Item -LiteralPath $statePath -Force -ErrorAction SilentlyContinue
  } elseif ($PresetState -is [string] -and $PresetState -eq "KEEP") {
    # keep existing state file
  } else {
    $PresetState | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $statePath -Encoding UTF8
  }

  $jDir = Join-Path $jobsDir $CaseId
  New-Item -ItemType Directory -Force -Path $jDir | Out-Null
  $specFile = Join-Path $jDir "spec.json"
  $resFile  = Join-Path $jDir "result.json"
  $wavFile  = Join-Path $jDir "output.wav"
  $vsqxFile = Join-Path $jDir "input.vsqx"
  "dummy" | Set-Content -LiteralPath $vsqxFile -Encoding UTF8
  $Spec | ConvertTo-Json -Depth 7 | Set-Content -LiteralPath $specFile -Encoding UTF8

  & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $worker -WorkspaceRoot $simRoot -JobDir $jDir -VsqxPath $vsqxFile -WavPath $wavFile -ResultPath $resFile -SimulationSpecPath $specFile | Out-Null

  return (Get-Content -LiteralPath $resFile -Raw -Encoding UTF8 | ConvertFrom-Json)
}

$cleanEmpty = '${JSON.stringify(cleanEmptyMenus)}' | ConvertFrom-Json
$activeTrack = '${JSON.stringify(activeSingleTrackMenus)}' | ConvertFrom-Json
$cleanPostDel = '${JSON.stringify(cleanPostDeleteMenus)}' | ConvertFrom-Json

$results = [ordered]@{}

# Case 1a: Interrupted previous job (inFlight = true) -> zero delete, stops!
$results["1a_interrupted_inflight"] = Invoke-Sim -CaseId "c1a" -PresetState @{
  cubasePid = 100; piaproHwnd = 200; inFlight = $true; cleanupVerified = $false; jobId = "prev1"; updatedAtUtc = (Get-Date).ToUniversalTime().ToString("o")
} -Spec @{
  cubasePid = 100; piaproHwnd = 200; startTitle = "Piapro Studio *"; startLogLength = 1000; startMenus = $cleanEmpty
}

# Case 1b: Stale state file (old timestamp / different HWND) with dirty title -> zero delete, stops!
$results["1b_stale_state_dirty_window"] = Invoke-Sim -CaseId "c1b" -PresetState @{
  cubasePid = 100; piaproHwnd = 999; inFlight = $false; cleanupVerified = $true; postCleanupUndoEnabled = $true; postCleanupRedoEnabled = $false; postCleanupLogLength = 1000; jobId = "old"; updatedAtUtc = (Get-Date).AddHours(-3).ToUniversalTime().ToString("o")
} -Spec @{
  cubasePid = 100; piaproHwnd = 200; startTitle = "Piapro Studio *"; startLogLength = 1000; startMenus = $cleanPostDel
}

# Case 2a: Manual edit in same window before job (Piapro Studio.log grew or redoEdit changed!) -> zero delete, stops!
$results["2a_manual_edit_before_job"] = Invoke-Sim -CaseId "c2a" -PresetState @{
  cubasePid = 100; piaproHwnd = 200; inFlight = $false; cleanupVerified = $true; postCleanupUndoEnabled = $true; postCleanupRedoEnabled = $false; postCleanupLogLength = 1000; jobId = "prevA"; updatedAtUtc = (Get-Date).ToUniversalTime().ToString("o")
} -Spec @{
  cubasePid = 100; piaproHwnd = 200; startTitle = "Piapro Studio *"; startLogLength = 1480; startMenus = $cleanPostDel
}

# Case 2b: Manual user interaction on Piapro during job -> skips delete, returns needs_user_action with wavReady=true, cleanupVerified=false, AND blocks next job!
$results["2b_manual_edit_during_job"] = Invoke-Sim -CaseId "c2b" -PresetState $null -Spec @{
  cubasePid = 100; piaproHwnd = 200; startTitle = "Piapro Studio"; startLogLength = 1000; startMenus = $cleanEmpty;
  writeDummyWav = $true; preCleanupSameProject = $true; preCleanupSameWindow = $true; preCleanupZeroForeignLocks = $true;
  userInteractedDuringJob = $true; preCleanupMenus = $activeTrack; postCleanupMenus = $cleanPostDel; endLogLength = 1120
}
$results["2c_next_job_blocked_after_2b"] = Invoke-Sim -CaseId "c2c" -PresetState "KEEP" -Spec @{
  cubasePid = 100; piaproHwnd = 200; startTitle = "Piapro Studio *"; startLogLength = 1120; startMenus = $cleanEmpty
}

# Case 3a: Unselected track at start (deleteTrack=false, but exportVsq4=true) -> NOT mistaken for empty, zero delete!
$unselectedTrackMenus = '${JSON.stringify({ ...cleanEmptyMenus, exportVsq4: true, exportVsq3: true })}' | ConvertFrom-Json
$results["3a_unselected_existing_track"] = Invoke-Sim -CaseId "c3a" -PresetState $null -Spec @{
  cubasePid = 100; piaproHwnd = 200; startTitle = "Piapro Studio"; startLogLength = 1000; startMenus = $unselectedTrackMenus
}

# Case 3b: Multiple tracks remaining after 1 delete -> needs_user_action, no loop, wavReady=true!
$secondTrackRemainsMenus = '${JSON.stringify({ ...cleanPostDeleteMenus, exportVsq4: true })}' | ConvertFrom-Json
$results["3b_multiple_tracks_remain_after_delete"] = Invoke-Sim -CaseId "c3b" -PresetState $null -Spec @{
  cubasePid = 100; piaproHwnd = 200; startTitle = "Piapro Studio"; startLogLength = 1000; startMenus = $cleanEmpty;
  writeDummyWav = $true; preCleanupSameProject = $true; preCleanupSameWindow = $true; preCleanupZeroForeignLocks = $true;
  userInteractedDuringJob = $false; preCleanupMenus = $activeTrack; postCleanupMenus = $secondTrackRemainsMenus; endLogLength = 1120
}

# Case 4: Confirmation dialogs at post-import & post-cleanup -> zero dialog approval!
$results["4a_post_import_dialog_blocked"] = Invoke-Sim -CaseId "c4a" -PresetState $null -Spec @{
  cubasePid = 100; piaproHwnd = 200; startTitle = "Piapro Studio"; startLogLength = 1000; startMenus = $cleanEmpty;
  postImportHasModal = $true; postImportModalSummary = "未導入歌手の割り当て確認"
}
$results["4b_cleanup_dialog_blocked"] = Invoke-Sim -CaseId "c4b" -PresetState $null -Spec @{
  cubasePid = 100; piaproHwnd = 200; startTitle = "Piapro Studio"; startLogLength = 1000; startMenus = $cleanEmpty;
  writeDummyWav = $true; preCleanupSameProject = $true; preCleanupSameWindow = $true; preCleanupZeroForeignLocks = $true;
  userInteractedDuringJob = $false; preCleanupMenus = $activeTrack; postCleanupHasModal = $true; postCleanupModalSummary = "削除確認"; postCleanupMenus = $activeTrack; endLogLength = 1120
}

# Case 5: Delete command fails -> needs_user_action, deleteSentCount=1 (no loop), wavReady=true!
$results["5_delete_failed_track_remains"] = Invoke-Sim -CaseId "c5" -PresetState $null -Spec @{
  cubasePid = 100; piaproHwnd = 200; startTitle = "Piapro Studio"; startLogLength = 1000; startMenus = $cleanEmpty;
  writeDummyWav = $true; preCleanupSameProject = $true; preCleanupSameWindow = $true; preCleanupZeroForeignLocks = $true;
  userInteractedDuringJob = $false; preCleanupMenus = $activeTrack; postCleanupMenus = $activeTrack; endLogLength = 1120
}

# Case 6: Uncertain state (playing / import disabled) -> editor_state_uncertain!
$playingMenus = '${JSON.stringify({ ...cleanEmptyMenus, stopPlayback: true, importVsqx: false })}' | ConvertFrom-Json
$results["6_uncertain_playing_state"] = Invoke-Sim -CaseId "c6" -PresetState $null -Spec @{
  cubasePid = 100; piaproHwnd = 200; startTitle = "Piapro Studio"; startLogLength = 1000; startMenus = $playingMenus
}

# Case 8a (Background Addendum): User typing & moving mouse inside an overlapping foreground app covering Piapro's RECT -> MUST NOT STOP!
$results["8a_other_app_typing_and_occluded_cursor"] = Invoke-Sim -CaseId "c8a" -PresetState $null -Spec @{
  cubasePid = 100; piaproHwnd = 200; startTitle = "Piapro Studio"; startLogLength = 2000; startMenus = $cleanEmpty;
  writeDummyWav = $true; preCleanupSameProject = $true; preCleanupSameWindow = $true; preCleanupZeroForeignLocks = $true;
  userInteractedDuringJob = $false;
  interactionSamples = @(
    @{ initialForegroundIsDaw = $false; fgIsDaw = $false; fgIsWorkerDialog = $false; dawHasMouseCapture = $false; dawInMenuOrMoveSize = $false; cursorInsidePiaproRect = $true; cursorUnoccludedOnDaw = $false; mouseButtonDownOnUnoccludedDaw = $false; baselineInputTick = 1000; currentInputTick = 1250; cursorMoved = $true },
    @{ initialForegroundIsDaw = $false; fgIsDaw = $false; fgIsWorkerDialog = $false; dawHasMouseCapture = $false; dawInMenuOrMoveSize = $false; cursorInsidePiaproRect = $true; cursorUnoccludedOnDaw = $true; mouseButtonDownOnUnoccludedDaw = $false; baselineInputTick = 1250; currentInputTick = 1490; cursorMoved = $false }
  );
  preCleanupMenus = $activeTrack; postCleanupMenus = $cleanPostDel; endLogLength = 2120
}

# Case 8b (Background Addendum): User actually clicks on unoccluded Piapro during background render -> MUST STOP cleanup & protect track!
$results["8b_unoccluded_daw_click_halts_cleanup"] = Invoke-Sim -CaseId "c8b" -PresetState $null -Spec @{
  cubasePid = 100; piaproHwnd = 200; startTitle = "Piapro Studio"; startLogLength = 3000; startMenus = $cleanEmpty;
  writeDummyWav = $true; preCleanupSameProject = $true; preCleanupSameWindow = $true; preCleanupZeroForeignLocks = $true;
  userInteractedDuringJob = $false;
  interactionSamples = @(
    @{ initialForegroundIsDaw = $false; fgIsDaw = $false; fgIsWorkerDialog = $false; dawHasMouseCapture = $false; dawInMenuOrMoveSize = $false; cursorInsidePiaproRect = $true; cursorUnoccludedOnDaw = $true; mouseButtonDownOnUnoccludedDaw = $true; baselineInputTick = 2000; currentInputTick = 2050; cursorMoved = $true }
  );
  preCleanupMenus = $activeTrack; postCleanupMenus = $cleanPostDel; endLogLength = 3120
}

# Case 8c (Background Addendum): User switches foreground focus into DAW during background render -> MUST STOP cleanup & protect track!
$results["8c_user_activates_daw_halts_cleanup"] = Invoke-Sim -CaseId "c8c" -PresetState $null -Spec @{
  cubasePid = 100; piaproHwnd = 200; startTitle = "Piapro Studio"; startLogLength = 4000; startMenus = $cleanEmpty;
  writeDummyWav = $true; preCleanupSameProject = $true; preCleanupSameWindow = $true; preCleanupZeroForeignLocks = $true;
  userInteractedDuringJob = $false;
  interactionSamples = @(
    @{ initialForegroundIsDaw = $false; fgIsDaw = $true; fgIsWorkerDialog = $false; dawHasMouseCapture = $false; dawInMenuOrMoveSize = $false; cursorInsidePiaproRect = $true; cursorUnoccludedOnDaw = $true; mouseButtonDownOnUnoccludedDaw = $false; baselineInputTick = 3000; currentInputTick = 3090; cursorMoved = $false }
  );
  preCleanupMenus = $activeTrack; postCleanupMenus = $cleanPostDel; endLogLength = 4120
}

# Case 7 (Background Addendum): Consecutive A1 -> B -> A2 while user continuously types & moves mouse in other apps between AND during jobs!
$results["7a_A1_clean_bg"] = Invoke-Sim -CaseId "c7a" -PresetState $null -Spec @{
  cubasePid = 100; piaproHwnd = 200; startTitle = "Piapro Studio"; startLogLength = 5000; startMenus = $cleanEmpty;
  writeDummyWav = $true; preCleanupSameProject = $true; preCleanupSameWindow = $true; preCleanupZeroForeignLocks = $true;
  userInteractedDuringJob = $false;
  interactionSamples = @(
    @{ initialForegroundIsDaw = $false; fgIsDaw = $false; cursorInsidePiaproRect = $true; cursorUnoccludedOnDaw = $false; baselineInputTick = 5000; currentInputTick = 5800; cursorMoved = $true }
  );
  preCleanupMenus = $activeTrack; postCleanupMenus = $cleanPostDel; endLogLength = 5120
}
$results["7b_B_continuity_while_user_active_in_other_app"] = Invoke-Sim -CaseId "c7b" -PresetState "KEEP" -Spec @{
  cubasePid = 100; piaproHwnd = 200; startTitle = "Piapro Studio *"; startLogLength = 5120; startMenus = $cleanPostDel;
  writeDummyWav = $true; preCleanupSameProject = $true; preCleanupSameWindow = $true; preCleanupZeroForeignLocks = $true;
  userInteractedDuringJob = $false;
  interactionSamples = @(
    @{ initialForegroundIsDaw = $false; fgIsDaw = $false; cursorInsidePiaproRect = $false; cursorUnoccludedOnDaw = $false; baselineInputTick = 7200; currentInputTick = 8400; cursorMoved = $true }
  );
  preCleanupMenus = $activeTrack; postCleanupMenus = $cleanPostDel; endLogLength = 5240
}
$results["7c_A2_continuity_while_user_active_in_other_app"] = Invoke-Sim -CaseId "c7c" -PresetState "KEEP" -Spec @{
  cubasePid = 100; piaproHwnd = 200; startTitle = "Piapro Studio *"; startLogLength = 5240; startMenus = $cleanPostDel;
  writeDummyWav = $true; preCleanupSameProject = $true; preCleanupSameWindow = $true; preCleanupZeroForeignLocks = $true;
  userInteractedDuringJob = $false;
  interactionSamples = @(
    @{ initialForegroundIsDaw = $false; fgIsDaw = $false; cursorInsidePiaproRect = $true; cursorUnoccludedOnDaw = $false; baselineInputTick = 9100; currentInputTick = 9950; cursorMoved = $true }
  );
  preCleanupMenus = $activeTrack; postCleanupMenus = $cleanPostDel; endLogLength = 5360
}

([PSCustomObject]$results) | ConvertTo-Json -Depth 7 -Compress
`;

const tmpHarness = path.join(os.tmpdir(), `piapro-win-harness-${Date.now()}.ps1`);
fs.writeFileSync(tmpHarness, "\uFEFF" + harnessPs1.replace(/\r?\n/g, "\r\n"), "utf8");

try {
  await sshPs(`powershell.exe -NoProfile -NonInteractive -Command "New-Item -ItemType Directory -Force -Path '${remoteSimRoot}' | Out-Null"`);
  await execFileAsync(
    "scp",
    [
      "-B",
      "-o",
      "ConnectTimeout=10",
      path.join(ROOT, "windows", "host-bridge.ps1"),
      path.join(ROOT, "windows", "ui-render-worker.ps1"),
      tmpHarness,
      `${sshHost}:${remoteSimRoot.replace(/\\/g, "/")}/`,
    ],
    { timeout: 30_000 }
  );

  const remoteHarness = `${remoteSimRoot}\\${path.basename(tmpHarness)}`;
  const { stdout } = await sshPs(
    `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${remoteHarness}"`
  );
  const out = JSON.parse(stdout.trim());

  assert.equal(out["1a_interrupted_inflight"].status, "needs_user_action");
  assert.equal(out["1a_interrupted_inflight"].reasonCode, "previous_job_interrupted");
  assert.equal(out["1a_interrupted_inflight"].simulation.deleteSentCount, 0);

  assert.equal(out["1b_stale_state_dirty_window"].status, "needs_user_action");
  assert.equal(out["1b_stale_state_dirty_window"].reasonCode, "manual_edit_or_dirty_editor_detected");
  assert.equal(out["1b_stale_state_dirty_window"].simulation.deleteSentCount, 0);

  assert.equal(out["2a_manual_edit_before_job"].status, "needs_user_action");
  assert.equal(out["2a_manual_edit_before_job"].reasonCode, "manual_edit_or_dirty_editor_detected");
  assert.equal(out["2a_manual_edit_before_job"].simulation.deleteSentCount, 0);

  assert.equal(out["2b_manual_edit_during_job"].status, "needs_user_action");
  assert.equal(out["2b_manual_edit_during_job"].reasonCode, "cleanup_skipped_user_activity");
  assert.equal(out["2b_manual_edit_during_job"].wavReady, true);
  assert.equal(out["2b_manual_edit_during_job"].cleanupVerified, false);
  assert.equal(out["2b_manual_edit_during_job"].nextJobReady, false);
  assert.equal(out["2b_manual_edit_during_job"].simulation.deleteSentCount, 0);

  assert.equal(out["2c_next_job_blocked_after_2b"].status, "needs_user_action");
  assert.equal(out["2c_next_job_blocked_after_2b"].reasonCode, "previous_job_cleanup_unverified");
  assert.equal(out["2c_next_job_blocked_after_2b"].simulation.deleteSentCount, 0);

  assert.equal(out["3a_unselected_existing_track"].status, "needs_user_action");
  assert.equal(out["3a_unselected_existing_track"].reasonCode, "preexisting_track_open");
  assert.equal(out["3a_unselected_existing_track"].simulation.deleteSentCount, 0);

  assert.equal(out["3b_multiple_tracks_remain_after_delete"].status, "needs_user_action");
  assert.equal(out["3b_multiple_tracks_remain_after_delete"].reasonCode, "cleanup_incomplete_tracks_remain");
  assert.equal(out["3b_multiple_tracks_remain_after_delete"].wavReady, true);
  assert.equal(out["3b_multiple_tracks_remain_after_delete"].cleanupVerified, false);
  assert.equal(out["3b_multiple_tracks_remain_after_delete"].simulation.deleteSentCount, 1);

  assert.equal(out["4a_post_import_dialog_blocked"].status, "needs_user_action");
  assert.equal(out["4a_post_import_dialog_blocked"].reasonCode, "post_import_dialog_blocked");
  assert.equal(out["4a_post_import_dialog_blocked"].simulation.dialogApprovedCount, 0);

  assert.equal(out["4b_cleanup_dialog_blocked"].status, "needs_user_action");
  assert.equal(out["4b_cleanup_dialog_blocked"].reasonCode, "cleanup_dialog_blocked");
  assert.equal(out["4b_cleanup_dialog_blocked"].wavReady, true);
  assert.equal(out["4b_cleanup_dialog_blocked"].cleanupVerified, false);
  assert.equal(out["4b_cleanup_dialog_blocked"].simulation.dialogApprovedCount, 0);

  assert.equal(out["5_delete_failed_track_remains"].status, "needs_user_action");
  assert.equal(out["5_delete_failed_track_remains"].reasonCode, "cleanup_failed_track_remains");
  assert.equal(out["5_delete_failed_track_remains"].wavReady, true);
  assert.equal(out["5_delete_failed_track_remains"].cleanupVerified, false);
  assert.equal(out["5_delete_failed_track_remains"].simulation.deleteSentCount, 1);

  assert.equal(out["6_uncertain_playing_state"].status, "needs_user_action");
  assert.equal(out["6_uncertain_playing_state"].reasonCode, "editor_state_uncertain");
  assert.equal(out["6_uncertain_playing_state"].simulation.deleteSentCount, 0);

  // Background Addendum Assertions (8a, 8b, 8c, 7a->7b->7c)
  assert.equal(out["8a_other_app_typing_and_occluded_cursor"].status, "completed");
  assert.equal(out["8a_other_app_typing_and_occluded_cursor"].cleanupVerified, true);
  assert.equal(out["8a_other_app_typing_and_occluded_cursor"].nextJobReady, true);

  assert.equal(out["8b_unoccluded_daw_click_halts_cleanup"].status, "needs_user_action");
  assert.equal(out["8b_unoccluded_daw_click_halts_cleanup"].reasonCode, "cleanup_skipped_user_activity");
  assert.equal(out["8b_unoccluded_daw_click_halts_cleanup"].wavReady, true);
  assert.equal(out["8b_unoccluded_daw_click_halts_cleanup"].cleanupVerified, false);
  assert.equal(out["8b_unoccluded_daw_click_halts_cleanup"].simulation.deleteSentCount, 0);
  assert.equal(out["8b_unoccluded_daw_click_halts_cleanup"].simulation.detectedConflictReason, "mouse_click_on_unoccluded_daw_window");

  assert.equal(out["8c_user_activates_daw_halts_cleanup"].status, "needs_user_action");
  assert.equal(out["8c_user_activates_daw_halts_cleanup"].reasonCode, "cleanup_skipped_user_activity");
  assert.equal(out["8c_user_activates_daw_halts_cleanup"].wavReady, true);
  assert.equal(out["8c_user_activates_daw_halts_cleanup"].cleanupVerified, false);
  assert.equal(out["8c_user_activates_daw_halts_cleanup"].simulation.deleteSentCount, 0);
  assert.equal(out["8c_user_activates_daw_halts_cleanup"].simulation.detectedConflictReason, "user_switched_foreground_to_daw");

  for (const k of [
    "7a_A1_clean_bg",
    "7b_B_continuity_while_user_active_in_other_app",
    "7c_A2_continuity_while_user_active_in_other_app",
  ]) {
    assert.equal(out[k].status, "completed", `${k} expected completed`);
    assert.equal(out[k].wavReady, true);
    assert.equal(out[k].cleanupVerified, true);
    assert.equal(out[k].nextJobReady, true);
    assert.equal(out[k].simulation.deleteSentCount, 1);
  }

  console.log("[WIN-SIM] All 17 Windows PowerShell 5.1 safety, occlusion-aware conflict & background continuity scenarios PASSED!");
} finally {
  fs.rmSync(tmpHarness, { force: true });
  await sshPs(
    `powershell.exe -NoProfile -NonInteractive -Command "Remove-Item -LiteralPath '${remoteSimRoot}' -Recurse -Force -ErrorAction SilentlyContinue"`
  ).catch(() => {});
}
