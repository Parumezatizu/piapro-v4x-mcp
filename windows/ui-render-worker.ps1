param(
  [Parameter(Mandatory = $true)][string]$JobDir,
  [Parameter(Mandatory = $true)][string]$VsqxPath,
  [Parameter(Mandatory = $true)][string]$WavPath,
  [Parameter(Mandatory = $true)][string]$ResultPath,
  [string]$WorkspaceRoot = "",
  [string]$VerifyProjectPrefix = "piapro-verify",
  [int]$TimeoutSec = 90,
  [string]$SimulationSpecPath = ""
)

$SCRIPT_VERSION = "2026-12-14.audit-safe-v8"
$ErrorActionPreference = "Stop"
$OutputEncoding = [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()

$pidFilePath    = Join-Path $JobDir "worker.pid"
$cancelFilePath = Join-Path $JobDir "worker.cancel"
$workerHardDeadline = (Get-Date).AddSeconds([Math]::Max(5, $TimeoutSec - 2))

New-Item -ItemType Directory -Force -Path $JobDir | Out-Null
"$PID" | Set-Content -LiteralPath $pidFilePath -Encoding UTF8

$script:nonInterferenceTelemetry = $null

function Write-ResultAndExit {
  param(
    [string]$Status,
    [string]$ReasonCode,
    [string]$Reason,
    [string[]]$RequiredAction = @(),
    [bool]$WavReady = $false,
    [bool]$CleanupVerified = $false,
    [bool]$NextJobReady = $false,
    $Extra = $null
  )
  Remove-Item -LiteralPath $pidFilePath -Force -ErrorAction SilentlyContinue
  if ($null -ne $script:FinalizeTelemetryFn) {
    try { & $script:FinalizeTelemetryFn } catch {}
  }
  $obj = [ordered]@{
    status          = $Status
    reasonCode      = $ReasonCode
    reason          = $Reason
    requiredAction  = $RequiredAction
    wavReady        = $WavReady
    cleanupVerified = $CleanupVerified
    nextJobReady    = $NextJobReady
    workerVersion   = $SCRIPT_VERSION
    sessionId       = [System.Diagnostics.Process]::GetCurrentProcess().SessionId
    timestampUtc    = (Get-Date).ToUniversalTime().ToString("o")
  }
  if ($null -ne $script:nonInterferenceTelemetry) {
    $obj["nonInterference"] = $script:nonInterferenceTelemetry
  }
  if ($null -ne $Extra) {
    $obj["simulation"] = $Extra
  }
  ([PSCustomObject]$obj) | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $ResultPath -Encoding UTF8
  exit 0
}

function Assert-WorkerActive([string]$Phase, [string]$StateFilePath, [bool]$WavReadyNow = $false) {
  $cancelled = Test-Path -LiteralPath $cancelFilePath
  $expired   = (Get-Date) -ge $workerHardDeadline
  if ($cancelled -or $expired) {
    if ($StateFilePath) {
      [PSCustomObject]@{
        cubasePid       = 0
        piaproHwnd      = 0
        inFlight        = $false
        cleanupVerified = $false
        dirtyReason     = "worker_cancelled_or_expired_at_$Phase"
        jobId           = (Split-Path -Leaf $JobDir)
        workerVersion   = $SCRIPT_VERSION
        updatedAtUtc    = (Get-Date).ToUniversalTime().ToString("o")
      } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $StateFilePath -Encoding UTF8
    }
    Write-ResultAndExit -Status "failed" -ReasonCode "worker_cancelled_or_expired" `
      -Reason "タイムアウトまたはキャンセル要求を検知したため、遅延コマンド送信を抑止して停止しました (phase=$Phase)。" `
      -WavReady $WavReadyNow -CleanupVerified $false -NextJobReady $false
  }
}

$resolvedWorkspaceRoot = if ($WorkspaceRoot) {
  $WorkspaceRoot.TrimEnd('\', '/')
} else {
  Split-Path -Parent (Split-Path -Parent $JobDir)
}
$stateFilePath = Join-Path (Split-Path -Parent $JobDir) ".last-mcp-editor-state.json"

function Get-PiaproLogLength {
  $logPath = Join-Path ([Environment]::GetFolderPath("MyDocuments")) "Crypton\Piapro Studio\Log\Piapro Studio.log"
  if (Test-Path -LiteralPath $logPath) {
    try { return [long](Get-Item -LiteralPath $logPath).Length } catch { return -1L }
  }
  return -1L
}

function Save-McpEditorState {
  param(
    [int]$CubasePid,
    [long]$PiaproHwnd,
    [bool]$InFlight,
    [bool]$CleanupVerified,
    [bool]$PostCleanupUndoEnabled = $false,
    [bool]$PostCleanupRedoEnabled = $false,
    [long]$PostCleanupLogLength = -1L,
    [string]$DirtyReason = ""
  )
  [PSCustomObject]@{
    cubasePid              = $CubasePid
    piaproHwnd             = $PiaproHwnd
    inFlight               = $InFlight
    cleanupVerified        = $CleanupVerified
    postCleanupUndoEnabled = $PostCleanupUndoEnabled
    postCleanupRedoEnabled = $PostCleanupRedoEnabled
    postCleanupLogLength   = $PostCleanupLogLength
    dirtyReason            = $DirtyReason
    jobId                  = (Split-Path -Leaf $JobDir)
    workerVersion          = $SCRIPT_VERSION
    updatedAtUtc           = (Get-Date).ToUniversalTime().ToString("o")
  } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $stateFilePath -Encoding UTF8
}

# =====================================================================
# Pure Safety, Continuity & Occlusion-Aware Conflict Decision Functions
# =====================================================================

function Evaluate-StartEditorSafety {
  param(
    [int]$CurrentPid,
    [long]$CurrentHwnd,
    [string]$PiaproTitle,
    [hashtable]$Menus,          # importVsqx, newVocaloidTrack, stopPlayback, undoEdit, redoEdit, exportVsq4, exportVsq3, deleteTrack, duplicateTrack, selectSinger, exportTrack, exportAudio, exportRegion
    $PrevState,
    [long]$CurrentLogLength = -1L,
    [bool]$HasModalDialog,
    [string]$ModalSummary = ""
  )
  # 0. Never touch if any modal dialog is already open
  if ($HasModalDialog) {
    return [PSCustomObject]@{
      ok         = $false
      reasonCode = "unexpected_dialog_open"
      reason     = "開始時に予期しないモーダルダイアログが開いているため停止しました: $ModalSummary"
    }
  }

  # 1. Check previous state file for interrupted or uncleaned runs (NEVER auto-delete, NEVER fail due to other apps' GetLastInputInfo!)
  $hasCleanMcpContinuity = $false
  if ($null -ne $PrevState) {
    if ([bool]$PrevState.inFlight -eq $true) {
      return [PSCustomObject]@{
        ok         = $false
        reasonCode = "previous_job_interrupted"
        reason     = "前回ジョブ ($($PrevState.jobId)) が処理途中で中断されているため、誤削除・混在防止のため一切操作せず停止しました。"
      }
    }
    if ($null -ne $PrevState.cleanupVerified -and ([bool]$PrevState.cleanupVerified -eq $false)) {
      return [PSCustomObject]@{
        ok         = $false
        reasonCode = "previous_job_cleanup_unverified"
        reason     = "前回ジョブ ($($PrevState.jobId)) の後片付けが未確認 (dirtyReason=$($PrevState.dirtyReason)) のため、連続実行を停止しました。"
      }
    }

    $ageOk = $false
    if ($PrevState.updatedAtUtc) {
      try {
        $dt = [DateTime]::Parse([string]$PrevState.updatedAtUtc).ToUniversalTime()
        $ageSec = ((Get-Date).ToUniversalTime() - $dt).TotalSeconds
        if ($ageSec -ge -5 -and $ageSec -le 9000) { $ageOk = $true }
      } catch {}
    }

    $undoMatches = ($null -ne $PrevState.postCleanupUndoEnabled) -and ([bool]$PrevState.postCleanupUndoEnabled -eq [bool]$Menus.undoEdit)
    $redoMatches = ($null -eq $PrevState.postCleanupRedoEnabled) -or ([bool]$PrevState.postCleanupRedoEnabled -eq [bool]$Menus.redoEdit)
    $logMatches  = $true
    if ($null -ne $PrevState.postCleanupLogLength -and ([long]$PrevState.postCleanupLogLength -ge 0) -and ($CurrentLogLength -ge 0)) {
      $prevLen = [long]$PrevState.postCleanupLogLength
      if ($prevLen -eq $CurrentLogLength) {
        $logMatches = $true
      } elseif ($CurrentLogLength -gt $prevLen -and ($CurrentLogLength - $prevLen) -le 4096 -and [string]::IsNullOrWhiteSpace($SimulationSpecPath)) {
        $logMatches = $false
        $lp = Join-Path ([Environment]::GetFolderPath("MyDocuments")) "Crypton\Piapro Studio\Log\Piapro Studio.log"
        if (Test-Path -LiteralPath $lp) {
          try {
            $fs = [System.IO.File]::Open($lp, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
            $fs.Seek($prevLen, [System.IO.SeekOrigin]::Begin) | Out-Null
            $buf = New-Object byte[] ($CurrentLogLength - $prevLen)
            $rd = $fs.Read($buf, 0, $buf.Length)
            $fs.Close()
            $deltaText = [System.Text.Encoding]::UTF8.GetString($buf, 0, $rd)
            $nonZeroLines = @($deltaText -split "`r?`n" | Where-Object { $_.Trim() -ne "" -and $_ -notmatch "save editor data : # of (engne|ui) tracks=0$" })
            if ($nonZeroLines.Count -eq 0) { $logMatches = $true }
          } catch {}
        }
      } else {
        $logMatches = $false
      }
    }

    if ($ageOk -and
        ([int]$PrevState.cubasePid -eq $CurrentPid) -and
        ([long]$PrevState.piaproHwnd -eq $CurrentHwnd) -and
        ([bool]$PrevState.cleanupVerified -eq $true) -and
        $undoMatches -and
        $redoMatches -and
        $logMatches) {
      $hasCleanMcpContinuity = $true
    }
  }

  # 2. Editor controllability / non-playback check (NEVER assume deleteTrack=disabled means empty!)
  if ((-not [bool]$Menus.importVsqx) -or (-not [bool]$Menus.newVocaloidTrack) -or ([bool]$Menus.stopPlayback)) {
    return [PSCustomObject]@{
      ok         = $false
      reasonCode = "editor_state_uncertain"
      reason     = "Piapro Studioの状態が不確定（DAW再生中・読み込み不可・またはメニュー状態取得不能: import=$($Menus.importVsqx), newTrack=$($Menus.newVocaloidTrack), stopEnabled=$($Menus.stopPlayback)）のため停止しました。"
    }
  }

  # 3. All 8 track/sequence presence indicators MUST be disabled (catches unselected tracks via exportVsq4/exportVsq3!)
  $trackSignals = @("exportVsq4", "exportVsq3", "deleteTrack", "duplicateTrack", "selectSinger", "exportTrack", "exportAudio", "exportRegion")
  $activeSignals = @($trackSignals | Where-Object { [bool]$Menus[$_] })
  if ($activeSignals.Count -gt 0) {
    return [PSCustomObject]@{
      ok         = $false
      reasonCode = "preexisting_track_open"
      reason     = "既存データ保護のため停止しました。Piapro Studio上に既存のトラックまたはリージョンが存在します (有効メニュー: $($activeSignals -join ', '))。既存トラックの自動削除は行いません。"
    }
  }

  # 4. Dirty asterisk ("Piapro Studio *") or Undo/Redo history check: reject if no verified MCP continuity!
  $isDirtyEditor = ($PiaproTitle -match "\*") -or ([bool]$Menus.redoEdit)
  if ($isDirtyEditor -and (-not $hasCleanMcpContinuity)) {
    return [PSCustomObject]@{
      ok         = $false
      reasonCode = "manual_edit_or_dirty_editor_detected"
      reason     = "Piapro Studioに未保存の編集履歴 ('$PiaproTitle', undo=$($Menus.undoEdit), redo=$($Menus.redoEdit)) があり、直前の検証済みMCPクリーン状態とも一致しないため、手作業保護のため停止しました。"
    }
  }

  return [PSCustomObject]@{
    ok         = $true
    reasonCode = "ok"
    reason     = "空かつ操作可能な検証用エディタ状態を確認しました。"
  }
}

function Evaluate-DuringRenderConflictSample {
  param(
    [bool]$InitialForegroundIsDaw,
    [bool]$FgIsDaw,
    [bool]$FgIsWorkerDialog = $false,
    [bool]$DawHasMouseCapture = $false,
    [bool]$DawInMenuOrMoveSize = $false,
    [bool]$CursorInsidePiaproRect = $false,
    [bool]$CursorUnoccludedOnDaw = $false,
    [bool]$MouseButtonDownOnUnoccludedDaw = $false,
    [uint32]$BaselineInputTick = 0,
    [uint32]$CurrentInputTick = 0,
    [bool]$CursorMoved = $false
  )
  # IMPORTANT:
  # 1. Never treat GetLastInputInfo change alone as user intervention.
  # 2. Never stop due to typing or mouse movement/clicks in other apps.
  # 3. Never stop merely because cursor is inside Piapro's RECT when occluded by another foreground window (CursorUnoccludedOnDaw == false)
  #    or merely resting motionless while typing in another foreground app.
  if ($DawHasMouseCapture) {
    return [PSCustomObject]@{ conflict = $true; reason = "daw_mouse_capture_active" }
  }
  if ($DawInMenuOrMoveSize) {
    return [PSCustomObject]@{ conflict = $true; reason = "daw_menu_or_window_drag_active" }
  }
  if ($CursorUnoccludedOnDaw -and $MouseButtonDownOnUnoccludedDaw) {
    return [PSCustomObject]@{ conflict = $true; reason = "mouse_click_on_unoccluded_daw_window" }
  }
  if ((-not $InitialForegroundIsDaw) -and $FgIsDaw -and (-not $FgIsWorkerDialog)) {
    return [PSCustomObject]@{ conflict = $true; reason = "user_switched_foreground_to_daw" }
  }
  if ($InitialForegroundIsDaw -and $FgIsDaw -and (-not $FgIsWorkerDialog) -and ($CurrentInputTick -ne $BaselineInputTick) -and (-not $CursorMoved)) {
    return [PSCustomObject]@{ conflict = $true; reason = "keyboard_or_wheel_input_while_daw_foreground" }
  }
  return [PSCustomObject]@{ conflict = $false; reason = "" }
}

function Evaluate-PreCleanupSafety {
  param(
    [bool]$StartedFromVerifiedEmpty,
    [bool]$SingleTrackImportedByThisJob,
    [bool]$SameSingleVerifyProject,
    [bool]$SameSinglePiaproWindow,
    [bool]$ZeroForeignProjectLocks,
    [bool]$HasModalDialog,
    [bool]$UserInteractedWithPiaproDuringJob,
    [string]$UserInteractionDetail = "",
    [hashtable]$PreDeleteMenus
  )
  if ((-not $StartedFromVerifiedEmpty) -or (-not $SingleTrackImportedByThisJob)) {
    return [PSCustomObject]@{ ok = $false; reasonCode = "cleanup_skipped_unverified_origin"; reason = "このジョブ自身が空状態から単一トラックをインポートした確証がないため、削除を行わず停止しました。" }
  }
  if ((-not $SameSingleVerifyProject) -or (-not $SameSinglePiaproWindow) -or (-not $ZeroForeignProjectLocks)) {
    return [PSCustomObject]@{ ok = $false; reasonCode = "cleanup_skipped_window_or_project_changed"; reason = "書き出し完了時点で対象プロジェクトまたはPiaproウィンドウの単一性が変化したため、削除を行わず停止しました。" }
  }
  if ($HasModalDialog) {
    return [PSCustomObject]@{ ok = $false; reasonCode = "cleanup_skipped_dialog_present"; reason = "後片付け直前にモーダルダイアログが存在するため、削除を行わず停止しました。" }
  }
  if ($UserInteractedWithPiaproDuringJob) {
    $detailSuffix = if ($UserInteractionDetail) { " ($UserInteractionDetail)" } else { "" }
    return [PSCustomObject]@{ ok = $false; reasonCode = "cleanup_skipped_user_activity"; reason = "ジョブ実行中にPiapro Studio/Cubaseへの直接操作が検知されたため$detailSuffix、手動編集保護のため削除を行わず連続実行を停止しました。" }
  }
  if ((-not [bool]$PreDeleteMenus.importVsqx) -or
      ([bool]$PreDeleteMenus.stopPlayback) -or
      (-not [bool]$PreDeleteMenus.deleteTrack) -or
      (-not [bool]$PreDeleteMenus.selectSinger) -or
      (-not [bool]$PreDeleteMenus.exportVsq4)) {
    return [PSCustomObject]@{
      ok         = $false
      reasonCode = "cleanup_skipped_track_selection_changed"
      reason     = "後片付け直前に今回インポートしたVOCALOIDトラックの選択状態または再生停止状態を確認できないため、誤削除防止のため削除を行わず停止しました。"
    }
  }
  return [PSCustomObject]@{ ok = $true; reasonCode = "ok"; reason = "後片付け直前の単一インポートトラック状態を確認しました。" }
}

function Evaluate-PostCleanupEmpty {
  param(
    [bool]$HasModalDialog,
    [string]$ModalSummary,
    [hashtable]$PostDeleteMenus
  )
  if ($HasModalDialog) {
    return [PSCustomObject]@{
      ok         = $false
      reasonCode = "cleanup_dialog_blocked"
      reason     = "トラック後片付け時に確認ダイアログが表示されたため自動承認せず停止しました: $ModalSummary"
    }
  }
  if ((-not [bool]$PostDeleteMenus.importVsqx) -or (-not [bool]$PostDeleteMenus.newVocaloidTrack) -or ([bool]$PostDeleteMenus.stopPlayback)) {
    return [PSCustomObject]@{
      ok         = $false
      reasonCode = "cleanup_post_state_uncertain"
      reason     = "後片付け後のエディタ操作可能状態を確認できないため、連続実行を停止しました。"
    }
  }
  if ([bool]$PostDeleteMenus.deleteTrack) {
    return [PSCustomObject]@{
      ok         = $false
      reasonCode = "cleanup_failed_track_remains"
      reason     = "単一トラック削除送信後も削除メニューが有効のままであり、後片付け完了を確認できませんでした。"
    }
  }
  $trackSignals = @("exportVsq4", "exportVsq3", "deleteTrack", "duplicateTrack", "selectSinger", "exportTrack", "exportAudio", "exportRegion")
  $remaining = @($trackSignals | Where-Object { [bool]$PostDeleteMenus[$_] })
  if ($remaining.Count -gt 0) {
    return [PSCustomObject]@{
      ok         = $false
      reasonCode = "cleanup_incomplete_tracks_remain"
      reason     = "1トラック削除後も他のトラック/シーケンスが残存しています (有効メニュー: $($remaining -join ', '))。追加削除は行わず連続実行を停止しました。"
    }
  }
  return [PSCustomObject]@{
    ok         = $true
    reasonCode = "ok"
    reason     = "一時トラックの後片付けと0トラック復帰を確認しました。"
  }
}

# =====================================================================
# Offline / Session-0 Simulation Runner (Zero GUI touch!)
# =====================================================================
if (-not [string]::IsNullOrWhiteSpace($SimulationSpecPath)) {
  $spec = Get-Content -LiteralPath $SimulationSpecPath -Raw -Encoding UTF8 | ConvertFrom-Json
  $simPid  = [int]$spec.cubasePid
  $simHwnd = [long]$spec.piaproHwnd
  $prevState = if (Test-Path -LiteralPath $stateFilePath) {
    Get-Content -LiteralPath $stateFilePath -Raw -Encoding UTF8 | ConvertFrom-Json
  } else {
    $null
  }

  function ConvertTo-MenuHash($mObj) {
    $h = @{}
    foreach ($k in @("importVsqx","newVocaloidTrack","stopPlayback","undoEdit","redoEdit","exportVsq4","exportVsq3","deleteTrack","duplicateTrack","selectSinger","exportTrack","exportAudio","exportRegion")) {
      $h[$k] = if ($null -ne $mObj -and $null -ne $mObj.$k) { [bool]$mObj.$k } else { $false }
    }
    return $h
  }

  $actionsLog = New-Object System.Collections.Generic.List[string]
  $startMenus = ConvertTo-MenuHash $spec.startMenus
  $simStartLogLen = if ($null -ne $spec.startLogLength) { [long]$spec.startLogLength } else { 1000L }

  $startEval = Evaluate-StartEditorSafety `
    -CurrentPid $simPid -CurrentHwnd $simHwnd -PiaproTitle ([string]$spec.startTitle) `
    -Menus $startMenus -PrevState $prevState -CurrentLogLength $simStartLogLen `
    -HasModalDialog ([bool]$spec.startHasModal) -ModalSummary ([string]$spec.startModalSummary)

  if (-not $startEval.ok) {
    Write-ResultAndExit -Status "needs_user_action" -ReasonCode $startEval.reasonCode -Reason $startEval.reason `
      -WavReady $false -CleanupVerified $false -NextJobReady $false `
      -Extra ([PSCustomObject]@{ actions = $actionsLog.ToArray(); deleteSentCount = 0; dialogApprovedCount = 0 })
  }

  Save-McpEditorState -CubasePid $simPid -PiaproHwnd $simHwnd -InFlight $true -CleanupVerified $false
  $actionsLog.Add("import_vsqx")

  if ([bool]$spec.postImportHasModal) {
    Save-McpEditorState -CubasePid $simPid -PiaproHwnd $simHwnd -InFlight $false -CleanupVerified $false -DirtyReason "post_import_dialog_blocked"
    Write-ResultAndExit -Status "needs_user_action" -ReasonCode "post_import_dialog_blocked" `
      -Reason ("VSQX読み込み後に確認ダイアログが表示されたため停止しました: " + [string]$spec.postImportModalSummary) `
      -WavReady $false -CleanupVerified $false -NextJobReady $false `
      -Extra ([PSCustomObject]@{ actions = $actionsLog.ToArray(); deleteSentCount = 0; dialogApprovedCount = 0 })
  }

  if ([bool]$spec.exportHasNonFileModal) {
    Save-McpEditorState -CubasePid $simPid -PiaproHwnd $simHwnd -InFlight $false -CleanupVerified $false -DirtyReason "unexpected_modal_dialog_blocked"
    Write-ResultAndExit -Status "needs_user_action" -ReasonCode "unexpected_modal_dialog_blocked" `
      -Reason ("WAV書き出し時に確認ダイアログが表示されたため停止しました: " + [string]$spec.exportModalSummary) `
      -WavReady $false -CleanupVerified $false -NextJobReady $false `
      -Extra ([PSCustomObject]@{ actions = $actionsLog.ToArray(); deleteSentCount = 0; dialogApprovedCount = 0 })
  }

  $actionsLog.Add("export_wav")
  if ($spec.writeDummyWav -eq $true) {
    [System.IO.File]::WriteAllBytes($WavPath, [byte[]](0x52,0x49,0x46,0x46))
  }

  # Evaluate optional conflict samples during render
  $simInteracted = [bool]$spec.userInteractedDuringJob
  $simInteractionReason = ""
  if ($null -ne $spec.interactionSamples) {
    foreach ($smp in @($spec.interactionSamples)) {
      $ce = Evaluate-DuringRenderConflictSample `
        -InitialForegroundIsDaw ([bool]$smp.initialForegroundIsDaw) `
        -FgIsDaw ([bool]$smp.fgIsDaw) `
        -FgIsWorkerDialog ([bool]$smp.fgIsWorkerDialog) `
        -DawHasMouseCapture ([bool]$smp.dawHasMouseCapture) `
        -DawInMenuOrMoveSize ([bool]$smp.dawInMenuOrMoveSize) `
        -CursorInsidePiaproRect ([bool]$smp.cursorInsidePiaproRect) `
        -CursorUnoccludedOnDaw ([bool]$smp.cursorUnoccludedOnDaw) `
        -MouseButtonDownOnUnoccludedDaw ([bool]$smp.mouseButtonDownOnUnoccludedDaw) `
        -BaselineInputTick ([uint32]$smp.baselineInputTick) `
        -CurrentInputTick ([uint32]$smp.currentInputTick) `
        -CursorMoved ([bool]$smp.cursorMoved)
      if ($ce.conflict) {
        $simInteracted = $true
        $simInteractionReason = $ce.reason
        break
      }
    }
  }

  $preDelMenus = ConvertTo-MenuHash $spec.preCleanupMenus
  $preEval = Evaluate-PreCleanupSafety `
    -StartedFromVerifiedEmpty $true `
    -SingleTrackImportedByThisJob $true `
    -SameSingleVerifyProject ([bool]$spec.preCleanupSameProject) `
    -SameSinglePiaproWindow ([bool]$spec.preCleanupSameWindow) `
    -ZeroForeignProjectLocks ([bool]$spec.preCleanupZeroForeignLocks) `
    -HasModalDialog ([bool]$spec.preCleanupHasModal) `
    -UserInteractedWithPiaproDuringJob $simInteracted `
    -UserInteractionDetail $simInteractionReason `
    -PreDeleteMenus $preDelMenus

  if (-not $preEval.ok) {
    Save-McpEditorState -CubasePid $simPid -PiaproHwnd $simHwnd -InFlight $false -CleanupVerified $false -DirtyReason $preEval.reasonCode
    Write-ResultAndExit -Status "needs_user_action" -ReasonCode $preEval.reasonCode -Reason $preEval.reason `
      -WavReady $true -CleanupVerified $false -NextJobReady $false `
      -Extra ([PSCustomObject]@{ actions = $actionsLog.ToArray(); deleteSentCount = 0; dialogApprovedCount = 0; detectedConflictReason = $simInteractionReason })
  }

  $actionsLog.Add("delete_track_once")
  $postDelMenus = ConvertTo-MenuHash $spec.postCleanupMenus
  $postEval = Evaluate-PostCleanupEmpty `
    -HasModalDialog ([bool]$spec.postCleanupHasModal) `
    -ModalSummary ([string]$spec.postCleanupModalSummary) `
    -PostDeleteMenus $postDelMenus

  if (-not $postEval.ok) {
    Save-McpEditorState -CubasePid $simPid -PiaproHwnd $simHwnd -InFlight $false -CleanupVerified $false -DirtyReason $postEval.reasonCode
    Write-ResultAndExit -Status "needs_user_action" -ReasonCode $postEval.reasonCode -Reason $postEval.reason `
      -WavReady $true -CleanupVerified $false -NextJobReady $false `
      -Extra ([PSCustomObject]@{ actions = $actionsLog.ToArray(); deleteSentCount = 1; dialogApprovedCount = 0 })
  }

  $simEndLogLen = if ($null -ne $spec.endLogLength) { [long]$spec.endLogLength } else { $simStartLogLen + 120L }
  Save-McpEditorState -CubasePid $simPid -PiaproHwnd $simHwnd -InFlight $false -CleanupVerified $true `
    -PostCleanupUndoEnabled ([bool]$postDelMenus.undoEdit) `
    -PostCleanupRedoEnabled ([bool]$postDelMenus.redoEdit) `
    -PostCleanupLogLength $simEndLogLen
  Write-ResultAndExit -Status "completed" -ReasonCode "ok" -Reason "WAV書き出しおよび一時トラック後片付け完了を確認しました。" `
    -WavReady $true -CleanupVerified $true -NextJobReady $true `
    -Extra ([PSCustomObject]@{ actions = $actionsLog.ToArray(); deleteSentCount = 1; dialogApprovedCount = 0 })
}

# =====================================================================
# Live Session 1 Non-Interfering Pure Win32 Background Execution
# =====================================================================

$win32TypeDef = @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class PiaproWin32Bridge {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  [StructLayout(LayoutKind.Sequential)]
  public struct LASTINPUTINFO {
    public uint cbSize;
    public uint dwTime;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct RECT {
    public int Left;
    public int Top;
    public int Right;
    public int Bottom;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct POINT {
    public int X;
    public int Y;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct GUITHREADINFO {
    public int cbSize;
    public int flags;
    public IntPtr hwndActive;
    public IntPtr hwndFocus;
    public IntPtr hwndCapture;
    public IntPtr hwndMenuOwner;
    public IntPtr hwndMoveSize;
    public IntPtr hwndCaret;
    public RECT rcCaret;
  }

  [DllImport("user32.dll")]
  public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

  [DllImport("user32.dll")]
  public static extern bool EnumChildWindows(IntPtr hWndParent, EnumWindowsProc lpEnumFunc, IntPtr lParam);

  [DllImport("user32.dll")]
  public static extern bool IsWindow(IntPtr hWnd);

  [DllImport("user32.dll")]
  public static extern bool IsWindowVisible(IntPtr hWnd);

  [DllImport("user32.dll")]
  public static extern bool IsWindowEnabled(IntPtr hWnd);

  [DllImport("user32.dll")]
  public static extern bool IsIconic(IntPtr hWnd);

  [DllImport("user32.dll")]
  public static extern IntPtr GetParent(IntPtr hWnd);

  [DllImport("user32.dll")]
  public static extern int GetDlgCtrlID(IntPtr hWnd);

  [DllImport("user32.dll")]
  public static extern IntPtr GetForegroundWindow();

  [DllImport("user32.dll")]
  public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

  [DllImport("user32.dll")]
  public static extern bool GetCursorPos(out POINT lpPoint);

  [DllImport("user32.dll")]
  public static extern IntPtr WindowFromPoint(POINT Point);

  [DllImport("user32.dll")]
  private static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);

  [DllImport("user32.dll")]
  public static extern uint GetClipboardSequenceNumber();

  [DllImport("user32.dll")]
  public static extern bool GetGUIThreadInfo(uint idThread, ref GUITHREADINFO lpgui);

  [DllImport("user32.dll")]
  private static extern short GetAsyncKeyState(int vKey);

  [DllImport("user32.dll")]
  public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int GetWindowTextW(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int GetClassNameW(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

  [DllImport("user32.dll")]
  public static extern IntPtr GetMenu(IntPtr hWnd);

  [DllImport("user32.dll")]
  public static extern int GetMenuItemCount(IntPtr hMenu);

  [DllImport("user32.dll")]
  public static extern IntPtr GetSubMenu(IntPtr hMenu, int nPos);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int GetMenuStringW(IntPtr hMenu, uint uIDItem, StringBuilder lpString, int nMaxCount, uint uFlag);

  [DllImport("user32.dll")]
  public static extern uint GetMenuItemID(IntPtr hMenu, int nPos);

  [DllImport("user32.dll")]
  public static extern uint GetMenuState(IntPtr hMenu, uint uId, uint uFlags);

  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern IntPtr SendMessageTimeoutW(
    IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam,
    uint fuFlags, uint uTimeout, out IntPtr lpdwResult);

  [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern IntPtr SendMessageTimeoutSbW(
    IntPtr hWnd, uint Msg, IntPtr wParam, StringBuilder lParam,
    uint fuFlags, uint uTimeout, out IntPtr lpdwResult);

  [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern IntPtr SendMessageTimeoutStrW(
    IntPtr hWnd, uint Msg, IntPtr wParam, string lParam,
    uint fuFlags, uint uTimeout, out IntPtr lpdwResult);

  [DllImport("user32.dll", SetLastError = true)]
  public static extern bool PostMessageW(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

  [DllImport("user32.dll", SetLastError = true)]
  public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);

  public static void CloakDialogOffscreen(IntPtr hWnd) {
    if (hWnd != IntPtr.Zero && IsWindow(hWnd)) {
      // SWP_NOSIZE(0x0001) | SWP_NOZORDER(0x0004) | SWP_NOACTIVATE(0x0010) | SWP_NOOWNERZORDER(0x0200)
      SetWindowPos(hWnd, IntPtr.Zero, -32000, -32000, 0, 0, 0x0215);
    }
  }

  public static void RestoreDialogOnscreen(IntPtr hWnd) {
    if (hWnd != IntPtr.Zero && IsWindow(hWnd)) {
      SetWindowPos(hWnd, IntPtr.Zero, 240, 200, 0, 0, 0x0215);
    }
  }

  public static string GetMenuItemTextById(IntPtr hMenu, uint cmdId) {
    var sb = new StringBuilder(512);
    int len = GetMenuStringW(hMenu, cmdId, sb, sb.Capacity, 0x00000000); // MF_BYCOMMAND
    return len > 0 ? sb.ToString(0, len) : string.Empty;
  }

  public static uint GetLastInputTick() {
    var lii = new LASTINPUTINFO();
    lii.cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO));
    return GetLastInputInfo(ref lii) ? lii.dwTime : 0u;
  }

  // Step 2 Verified Focus-Safe Wake: ONLY WM_ACTIVATEAPP(1).
  // WM_ACTIVATE(WA_ACTIVE), WM_NCACTIVATE, and WM_SETFOCUS are intentionally omitted
  // because SetWinEventHook isolation proved WM_ACTIVATE triggers DefWindowProcW -> SetFocus (FOREGROUND/OBJ_FOCUS).
  public static void SyntheticBackgroundWake(IntPtr hostHwnd, IntPtr piaproHwnd) {
    IntPtr dummy;
    if (hostHwnd != IntPtr.Zero && IsWindow(hostHwnd)) {
      SendMessageTimeoutW(hostHwnd, 0x001C, new IntPtr(1), IntPtr.Zero, 0x0002, 1500, out dummy); // WM_ACTIVATEAPP(1)
    }
    if (piaproHwnd != IntPtr.Zero && IsWindow(piaproHwnd)) {
      SendMessageTimeoutW(piaproHwnd, 0x001C, new IntPtr(1), IntPtr.Zero, 0x0002, 1500, out dummy); // WM_ACTIVATEAPP(1)
      if (IsIconic(piaproHwnd) || (hostHwnd != IntPtr.Zero && IsIconic(hostHwnd))) {
        // Minimized MFC CFrameWnd clears WF_ACTIVE and drops WM_COMMAND(0x0160/0x0260) unless woken on piaproHwnd
        SendMessageTimeoutW(piaproHwnd, 0x0006, new IntPtr(1), IntPtr.Zero, 0x0002, 1500, out dummy);
      }
    }
  }

  public static string GetWindowTitle(IntPtr hWnd) {
    var sb = new StringBuilder(1024);
    int len = GetWindowTextW(hWnd, sb, sb.Capacity);
    return len > 0 ? sb.ToString(0, len) : string.Empty;
  }

  public static string GetWindowClass(IntPtr hWnd) {
    var sb = new StringBuilder(512);
    int len = GetClassNameW(hWnd, sb, sb.Capacity);
    return len > 0 ? sb.ToString(0, len) : string.Empty;
  }

  public static string GetMenuItemTextByPos(IntPtr hMenu, int pos) {
    var sb = new StringBuilder(512);
    int len = GetMenuStringW(hMenu, (uint)pos, sb, sb.Capacity, 0x00000400);
    return len > 0 ? sb.ToString(0, len) : string.Empty;
  }

  public static bool SetDialogEditPath(IntPtr dlgHwnd, IntPtr editHwnd, int ctrlId, string text) {
    IntPtr res;
    IntPtr ok = SendMessageTimeoutStrW(editHwnd, 0x000C, IntPtr.Zero, text, 0x0002, 3000, out res);
    if (ok == IntPtr.Zero) return false;
    IntPtr notifyWParam = new IntPtr(((0x0300) << 16) | (ctrlId & 0xFFFF)); // EN_CHANGE
    IntPtr parent = GetParent(editHwnd);
    if (parent != IntPtr.Zero) {
      SendMessageTimeoutW(parent, 0x0111, notifyWParam, editHwnd, 0x0002, 1500, out res);
    }
    if (dlgHwnd != IntPtr.Zero && dlgHwnd != parent) {
      SendMessageTimeoutW(dlgHwnd, 0x0111, notifyWParam, editHwnd, 0x0002, 1500, out res);
    }
    return true;
  }

  public static string GetEditControlText(IntPtr editHwnd) {
    IntPtr lenRes;
    IntPtr ok1 = SendMessageTimeoutW(editHwnd, 0x000E, IntPtr.Zero, IntPtr.Zero, 0x0002, 2000, out lenRes);
    if (ok1 == IntPtr.Zero) return string.Empty;
    int len = lenRes.ToInt32();
    if (len <= 0 || len > 32768) return string.Empty;
    var sb = new StringBuilder(len + 4);
    IntPtr copyRes;
    IntPtr ok2 = SendMessageTimeoutSbW(editHwnd, 0x000D, new IntPtr(sb.Capacity), sb, 0x0002, 2000, out copyRes);
    if (ok2 == IntPtr.Zero) return string.Empty;
    return sb.ToString();
  }

  public class TopWinInfo {
    public IntPtr Hwnd;
    public int Pid;
    public string Title;
    public string ClassName;
    public bool IsVisible;
    public bool IsMinimized;
    public bool HasMenu;
  }

  public static List<TopWinInfo> GetTopWindowsForPids(int[] targetPids) {
    var pidSet = new HashSet<int>(targetPids ?? new int[0]);
    var list = new List<TopWinInfo>();
    EnumWindows((hWnd, lParam) => {
      uint pid;
      GetWindowThreadProcessId(hWnd, out pid);
      if (!pidSet.Contains((int)pid)) return true;
      bool vis = IsWindowVisible(hWnd);
      bool iconic = IsIconic(hWnd);
      IntPtr hMenu = GetMenu(hWnd);
      if (vis || iconic || hMenu != IntPtr.Zero) {
        list.Add(new TopWinInfo {
          Hwnd = hWnd,
          Pid = (int)pid,
          Title = GetWindowTitle(hWnd),
          ClassName = GetWindowClass(hWnd),
          IsVisible = vis,
          IsMinimized = iconic,
          HasMenu = (hMenu != IntPtr.Zero)
        });
      }
      return true;
    }, IntPtr.Zero);
    return list;
  }

  public class ChildCtrlInfo {
    public IntPtr Hwnd;
    public int CtrlId;
    public string ClassName;
    public string Text;
    public bool IsVisible;
  }

  public static List<ChildCtrlInfo> GetChildControls(IntPtr parentHwnd) {
    var list = new List<ChildCtrlInfo>();
    if (parentHwnd == IntPtr.Zero) return list;
    EnumChildWindows(parentHwnd, (hWnd, lParam) => {
      string cls = GetWindowClass(hWnd);
      int cid = GetDlgCtrlID(hWnd);
      string txt = GetWindowTitle(hWnd);
      if (string.IsNullOrEmpty(txt) && string.Equals(cls, "Edit", StringComparison.OrdinalIgnoreCase)) {
        txt = GetEditControlText(hWnd);
      }
      list.Add(new ChildCtrlInfo {
        Hwnd = hWnd,
        CtrlId = cid,
        ClassName = cls,
        Text = txt,
        IsVisible = IsWindowVisible(hWnd)
      });
      return true;
    }, IntPtr.Zero);
    return list;
  }

  public class DawInteractionSample {
    public IntPtr FgHwnd;
    public int FgPid;
    public bool FgIsDaw;
    public bool FgIsWorkerDialog;
    public int CursorX;
    public int CursorY;
    public bool CursorInsidePiaproRect;
    public bool CursorUnoccludedOnDaw;
    public bool DawHasMouseCapture;
    public bool DawInMenuOrMoveSize;
    public bool MouseButtonDownOnUnoccludedDaw;
    public uint LastInputTick;
    public uint ClipboardSeq;
  }

  public static DawInteractionSample SampleDawInteraction(int[] allowedPids, IntPtr piaproHwnd, IntPtr workerDialogHwnd) {
    var pidSet = new HashSet<int>(allowedPids ?? new int[0]);
    var s = new DawInteractionSample();
    s.LastInputTick = GetLastInputTick();
    s.ClipboardSeq = GetClipboardSequenceNumber();

    IntPtr fg = GetForegroundWindow();
    s.FgHwnd = fg;
    if (fg != IntPtr.Zero) {
      uint fpid;
      GetWindowThreadProcessId(fg, out fpid);
      s.FgPid = (int)fpid;
      s.FgIsDaw = pidSet.Contains(s.FgPid);
      s.FgIsWorkerDialog = (workerDialogHwnd != IntPtr.Zero && fg == workerDialogHwnd);
    }

    POINT pt;
    if (GetCursorPos(out pt)) {
      s.CursorX = pt.X;
      s.CursorY = pt.Y;
      RECT r;
      if (piaproHwnd != IntPtr.Zero && IsWindowVisible(piaproHwnd) && !IsIconic(piaproHwnd) && GetWindowRect(piaproHwnd, out r)) {
        if (pt.X >= r.Left && pt.X <= r.Right && pt.Y >= r.Top && pt.Y <= r.Bottom) {
          s.CursorInsidePiaproRect = true;
        }
      }
      IntPtr atPt = WindowFromPoint(pt);
      if (atPt != IntPtr.Zero && atPt != workerDialogHwnd) {
        uint cpid;
        GetWindowThreadProcessId(atPt, out cpid);
        if (pidSet.Contains((int)cpid)) {
          s.CursorUnoccludedOnDaw = true;
          // Check ONLY mouse buttons (L/R/M = 0x01/0x02/0x04) when cursor is directly on an unoccluded DAW pixel
          bool mbDown = ((GetAsyncKeyState(0x01) & 0x8000) != 0) ||
                        ((GetAsyncKeyState(0x02) & 0x8000) != 0) ||
                        ((GetAsyncKeyState(0x04) & 0x8000) != 0);
          s.MouseButtonDownOnUnoccludedDaw = mbDown;
        }
      }
    }

    if (piaproHwnd != IntPtr.Zero) {
      uint pPid;
      uint pTid = GetWindowThreadProcessId(piaproHwnd, out pPid);
      if (pTid != 0) {
        var gti = new GUITHREADINFO();
        gti.cbSize = Marshal.SizeOf(typeof(GUITHREADINFO));
        if (GetGUIThreadInfo(pTid, ref gti)) {
          if (gti.hwndCapture != IntPtr.Zero && gti.hwndCapture != workerDialogHwnd) {
            s.DawHasMouseCapture = true;
          }
          // GUI_INMOVESIZE (0x02) | GUI_INMENUMODE (0x04) | GUI_POPUPMENUMODE (0x10)
          if ((gti.flags & 0x0016) != 0) {
            s.DawInMenuOrMoveSize = true;
          }
        }
      }
    }

    return s;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct RM_UNIQUE_PROCESS {
    public int dwProcessId;
    public System.Runtime.InteropServices.ComTypes.FILETIME ProcessStartTime;
  }

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  private struct RM_PROCESS_INFO {
    public RM_UNIQUE_PROCESS Process;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)]
    public string strAppName;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)]
    public string strServiceShortName;
    public int ApplicationType;
    public uint AppStatus;
    public uint TSSessionId;
    [MarshalAs(UnmanagedType.Bool)]
    public bool bRestartable;
  }

  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
  private static extern int RmStartSession(out uint pSessionHandle, int dwSessionFlags, string strSessionKey);

  [DllImport("rstrtmgr.dll")]
  private static extern int RmEndSession(uint dwSessionHandle);

  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
  private static extern int RmRegisterResources(
    uint dwSessionHandle, uint nFiles, string[] rgsFilenames,
    uint nApplications, IntPtr rgApplications, uint nServices, string[] rgsServiceNames);

  [DllImport("rstrtmgr.dll")]
  private static extern int RmGetList(
    uint dwSessionHandle, out uint pnProcInfoNeeded, ref uint pnProcInfo,
    [In, Out] RM_PROCESS_INFO[] rgAffectedApps, ref uint lpdwRebootReasons);

  public static int[] GetLockingPids(string[] files) {
    if (files == null || files.Length == 0) return new int[0];
    uint handle;
    string key = Guid.NewGuid().ToString("N");
    int rc = RmStartSession(out handle, 0, key);
    if (rc != 0) return new int[0];
    try {
      rc = RmRegisterResources(handle, (uint)files.Length, files, 0, IntPtr.Zero, 0, null);
      if (rc != 0) return new int[0];
      uint needed = 0;
      uint count = 0;
      uint reboot = 0;
      rc = RmGetList(handle, out needed, ref count, null, ref reboot);
      if (rc == 234 && needed > 0) {
        var infos = new RM_PROCESS_INFO[needed];
        count = needed;
        rc = RmGetList(handle, out needed, ref count, infos, ref reboot);
        if (rc == 0) {
          var pids = new HashSet<int>();
          for (int i = 0; i < count; i++) {
            pids.Add(infos[i].Process.dwProcessId);
          }
          var arr = new int[pids.Count];
          pids.CopyTo(arr);
          return arr;
        }
      }
      return new int[0];
    } finally {
      RmEndSession(handle);
    }
  }
}
"@

try {
  if (-not ("PiaproWin32Bridge" -as [type])) {
    Add-Type -TypeDefinition $win32TypeDef -Language CSharp
  }
} catch {
  Write-ResultAndExit -Status "failed" -ReasonCode "win32_bridge_compile_failed" `
    -Reason ("Win32ブリッジ型のコンパイルに失敗しました: " + $_.Exception.Message)
}

if (Get-Process -Name "LogonUI" -ErrorAction SilentlyContinue) {
  Write-ResultAndExit -Status "needs_user_action" -ReasonCode "desktop_locked" `
    -Reason "Windowsのロック画面が表示されているため、GUI操作を実行できません。" `
    -RequiredAction @("Windows常用PCのロックを解除し、検証用DAWプロジェクトを開いた状態で再実行してください。")
}

$mySession = [System.Diagnostics.Process]::GetCurrentProcess().SessionId
if ($mySession -eq 0) {
  Write-ResultAndExit -Status "failed" -ReasonCode "session_zero_isolated" `
    -Reason "ワーカーがSession 0で起動されたため、対話デスクトップへアクセスできません。"
}

# 1. Locate host DAW processes in the interactive session and check UIPI elevation compatibility
$dawProcs = @(Get-Process -ErrorAction SilentlyContinue | Where-Object {
  $_.SessionId -eq $mySession -and $_.ProcessName -match "^(Cubase\d*|Studio One|reaper|SONAR.*|Cakewalk)$"
})

if ($dawProcs.Count -eq 0) {
  Write-ResultAndExit -Status "needs_user_action" -ReasonCode "daw_not_running" `
    -Reason "対応DAW（Cubase 15等）が対話セッション上で起動していません。" `
    -RequiredAction @(
      "Windows常用PCで Cubase 15 を通常ユーザー権限で起動し、検証専用プロジェクト '$resolvedWorkspaceRoot\baseline\$VerifyProjectPrefix.cpr'（120 BPM・4/4）のみを開いてください。",
      "トラックに『Piapro Studio VSTi』（通常版）を挿入してエディタ画面を開いた状態で render_vocal を再実行してください。"
    )
}

$dawPidSet = @{}
foreach ($p in $dawProcs) {
  try {
    $null = $p.Handle
  } catch {
    Write-ResultAndExit -Status "needs_user_action" -ReasonCode "daw_elevated_uipi_mismatch" `
      -Reason "DAW ($($p.ProcessName)) が管理者権限で起動されているため、Windows UIPI保護により通常権限ワーカーから安全に操作できません。" `
      -RequiredAction @(
        "DAWを一度終了し、「管理者として実行」を使わずに通常ユーザー権限で起動し直してから検証プロジェクト '$VerifyProjectPrefix.cpr' を開いてください。"
      )
  }
  $dawPidSet[$p.Id] = $p.ProcessName
}

$allowedPidSet = @{}
foreach ($k in $dawPidSet.Keys) { $allowedPidSet[$k] = $dawPidSet[$k] }
try {
  $cimProcs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue
  foreach ($cp in $cimProcs) {
    if ($dawPidSet.ContainsKey([int]$cp.ParentProcessId)) {
      $allowedPidSet[[int]$cp.ProcessId] = [string]$cp.Name
    }
  }
} catch {}
$allowedPidArray = [int[]]@($allowedPidSet.Keys)

# Initialize Privacy-Safe Non-Interference Telemetry (NEVER reads clipboard content, keystrokes, or non-DAW window titles!)
$initSample = [PiaproWin32Bridge]::SampleDawInteraction($allowedPidArray, [IntPtr]::Zero, [IntPtr]::Zero)
$telemetryStopwatch = [System.Diagnostics.Stopwatch]::StartNew()
$focusStolenStartMs = -1L
$maxFocusStolenMs   = 0L
$focusStolenDetected = $false
$clipSeqDeltaDuringDialogOps = 0
$telemetrySamplesCount = 1

function Update-NonInterferenceTelemetry([IntPtr]$PiaproTarget = [IntPtr]::Zero, [IntPtr]$ActiveWorkerDialog = [IntPtr]::Zero) {
  $smp = [PiaproWin32Bridge]::SampleDawInteraction($allowedPidArray, $PiaproTarget, $ActiveWorkerDialog)
  $script:telemetrySamplesCount++
  if (-not $initSample.FgIsDaw) {
    if ($smp.FgIsDaw) {
      $script:focusStolenDetected = $true
      if ($script:focusStolenStartMs -lt 0) {
        $script:focusStolenStartMs = $telemetryStopwatch.ElapsedMilliseconds
      }
      $dur = $telemetryStopwatch.ElapsedMilliseconds - $script:focusStolenStartMs
      if ($dur -gt $script:maxFocusStolenMs) { $script:maxFocusStolenMs = $dur }
    } else {
      if ($script:focusStolenStartMs -ge 0) {
        $dur = $telemetryStopwatch.ElapsedMilliseconds - $script:focusStolenStartMs
        if ($dur -gt $script:maxFocusStolenMs) { $script:maxFocusStolenMs = $dur }
        $script:focusStolenStartMs = -1L
      }
    }
  }
  return $smp
}

$script:cubaseWasMinimizedFlag = $false
$script:piaproWasMinimizedFlag = $false

$script:FinalizeTelemetryFn = {
  $endSmp = Update-NonInterferenceTelemetry
  $script:nonInterferenceTelemetry = [PSCustomObject]@{
    executionMode                   = "zero_console_cloaked_win32_0x0260"
    initialForegroundIsDaw          = [bool]$initSample.FgIsDaw
    focusStolenByDaw                = [bool]$script:focusStolenDetected
    maxFocusStolenDurationMs        = [long]$script:maxFocusStolenMs
    cursorMovedByWorker             = $false
    globalKeyboardSentByWorker      = $false
    clipboardModifiedByWorker       = $false
    clipboardSeqDeltaDuringDialogs  = [int]$script:clipSeqDeltaDuringDialogOps
    clipboardSequenceChangedOverall = ($endSmp.ClipboardSeq -ne $initSample.ClipboardSeq)
    cubaseWasMinimized              = [bool]$script:cubaseWasMinimizedFlag
    piaproWasMinimized              = [bool]$script:piaproWasMinimizedFlag
    telemetrySampleCount            = [int]$script:telemetrySamplesCount
  }
}

$escapedPrefix = [Regex]::Escape($VerifyProjectPrefix)
$verifyMainRegex = "^(?:Cubase.*?(?:プロジェクト|Project)\s*-\s*)?$escapedPrefix(?:\.cpr)?(?:\s*\*)?$"
$subEditorRegex  = "(?i)^(MixConsole|Key Editor|キーエディター|Score Editor|スコアエディター|Sample Editor|サンプルエディター|Drum Editor|ドラムエディター|List Editor|リストエディター|In-Place Editor|プール|Pool)\s*-\s*(.+)$"

function Inspect-DawWindowsSnapshot([int[]]$TargetPids) {
  $wins = [PiaproWin32Bridge]::GetTopWindowsForPids($TargetPids)
  $modals = @()
  $piapros = @()
  $verifyWinInfos = @()
  $verifyWins = @()
  $foreignWins = @()

  foreach ($vw in $wins) {
    $wTitle = if ($null -ne $vw.Title) { $vw.Title.Trim() } else { "" }
    $wClass = if ($null -ne $vw.ClassName) { $vw.ClassName } else { "" }

    if ($wClass -eq "#32770") {
      if ($vw.IsVisible) { $modals += $vw }
      continue
    }
    if ($wTitle -match "^Piapro Studio(\b|$)" -and $wTitle -notmatch "NT" -and $wTitle -notmatch "VSTi" -and ($vw.IsVisible -or $vw.IsMinimized -or $vw.HasMenu)) {
      $piapros += $vw
      continue
    }
    if (-not ($vw.IsVisible -or $vw.IsMinimized)) { continue }
    if (-not $wTitle) { continue }

    if ($wTitle -match "(?i)Steinberg\s+Hub|^Hub$") {
      $foreignWins += $wTitle
    } elseif ($wTitle -match $verifyMainRegex) {
      $verifyWins += $wTitle
      $verifyWinInfos += $vw
    } elseif ($wTitle -match $subEditorRegex) {
      $subTarget = $Matches[2].Trim()
      if ($subTarget -notmatch "^$escapedPrefix(?:\.cpr)?(?:\s*\*)?$") {
        $foreignWins += $wTitle
      }
    } elseif ($wTitle -match "\.cpr\b|\.bak\b|プロジェクト|Project") {
      $foreignWins += $wTitle
    }
  }

  return [PSCustomObject]@{
    modals         = $modals
    piapros        = $piapros
    verifyWins     = $verifyWins
    verifyWinInfos = $verifyWinInfos
    foreignWins    = $foreignWins
  }
}

function Test-ZeroPersonalProjectLocks([hashtable]$AllowedPids) {
  $personalRoot = if ($env:PIAPRO_PERSONAL_PROJECTS_DIR) { $env:PIAPRO_PERSONAL_PROJECTS_DIR } else { Join-Path ([Environment]::GetFolderPath("MyDocuments")) "Steinberg\Cubase Projects" }
  if (-not (Test-Path -LiteralPath $personalRoot)) { return $true }
  try {
    $cutoff = (Get-Date).AddHours(-48)
    $recent = @(
      Get-ChildItem -LiteralPath $personalRoot -Recurse -File -Include "*.cpr","*.bak","*.wav" -ErrorAction Stop |
        Where-Object { $_.LastWriteTime -ge $cutoff } |
        Sort-Object LastWriteTime -Descending |
        Select-Object -First 35 |
        ForEach-Object { $_.FullName }
    )
    if ($recent.Count -gt 0) {
      $locking = [PiaproWin32Bridge]::GetLockingPids([string[]]$recent)
      foreach ($lp in $locking) {
        if ($AllowedPids.ContainsKey([int]$lp)) { return $false }
      }
    }
  } catch { return $false }
  return $true
}

$winSnap = Inspect-DawWindowsSnapshot -TargetPids $allowedPidArray

if ($winSnap.foreignWins.Count -gt 0 -or $winSnap.verifyWins.Count -ne 1) {
  $allObserved = @($winSnap.verifyWins + $winSnap.foreignWins)
  $titlesDesc = if ($allObserved.Count -gt 0) { ($allObserved -join " / ") } else { "(プロジェクトウィンドウ未検出)" }
  Write-ResultAndExit -Status "needs_user_action" -ReasonCode "non_verification_or_multiple_projects_open" `
    -Reason "既存作品保護のため停止しました。検証専用プロジェクト '$VerifyProjectPrefix.cpr' のみが単一で開かれていることを確認できません（検出されたDAWウィンドウ: $titlesDesc）。" `
    -RequiredAction @(
      "個人の作業プロジェクトやSteinberg Hubが開いている場合は手元で保存して閉じてください。",
      "空の検証専用プロジェクト '$resolvedWorkspaceRoot\baseline\$VerifyProjectPrefix.cpr'（120 BPM・4/4）のみを単一で開き、Piapro Studio VSTi を表示してから再実行してください。"
    )
}

$expectedCprPath = Join-Path (Join-Path $resolvedWorkspaceRoot "baseline") "$VerifyProjectPrefix.cpr"
if (-not (Test-Path -LiteralPath $expectedCprPath)) {
  Write-ResultAndExit -Status "needs_user_action" -ReasonCode "verify_project_file_missing" `
    -Reason "検証専用プロジェクトファイル '$expectedCprPath' がディスク上に存在しないため停止しました。" `
    -RequiredAction @(
      "検証専用プロジェクトを '$expectedCprPath' として保存（120 BPM・4/4）し、そのプロジェクトのみを開いた状態で再実行してください。"
    )
}

if (-not (Test-ZeroPersonalProjectLocks -AllowedPids $allowedPidSet)) {
  Write-ResultAndExit -Status "needs_user_action" -ReasonCode "foreign_project_path_locked" `
    -Reason "DAWプロセスが個人作品フォルダ 個人DAW作品フォルダ 配下のファイルをロックしているため、作品保護のため停止しました。" `
    -RequiredAction @(
      "個人DAW作品フォルダ 配下のプロジェクトをすべて閉じ、'$expectedCprPath' のみを開いた状態で再実行してください。"
    )
}

if ($winSnap.modals.Count -gt 0) {
  $mNames = ($winSnap.modals | ForEach-Object { if ($_.Title) { $_.Title } else { "#32770" } }) -join ", "
  Write-ResultAndExit -Status "needs_user_action" -ReasonCode "unexpected_dialog_open" `
    -Reason "DAW上に予期しないモーダルダイアログが開いているため停止しました: $mNames" `
    -RequiredAction @("DAW上のダイアログを手元で確認して閉じてから再実行してください。")
}

if ($winSnap.piapros.Count -eq 0) {
  Write-ResultAndExit -Status "needs_user_action" -ReasonCode "piapro_window_not_open" `
    -Reason "検証プロジェクトは開いていますが、DAWプロセス配下に『Piapro Studio』（通常版 VSTi）のエディタウィンドウが表示されていません。" `
    -RequiredAction @("Cubaseで『Piapro Studio VSTi』のエディタ画面を表示（背面配置可）してから再実行してください。")
}

if ($winSnap.piapros.Count -gt 1) {
  Write-ResultAndExit -Status "needs_user_action" -ReasonCode "multiple_piapro_windows_open" `
    -Reason "複数の『Piapro Studio』エディタウィンドウ ($($winSnap.piapros.Count)件) が開いているため停止しました。" `
    -RequiredAction @("『Piapro Studio VSTi』エディタウィンドウが1枚だけ開いた状態で再実行してください。")
}

$cubaseVerifyWinInfo = $winSnap.verifyWinInfos[0]
$cubaseVerifyHwnd    = [IntPtr]$cubaseVerifyWinInfo.Hwnd
$piaproWin           = $winSnap.piapros[0]
$piaproHwnd          = [IntPtr]$piaproWin.Hwnd
$piaproPid           = [int]$piaproWin.Pid
$initialVerifyProj   = $winSnap.verifyWins[0]

$script:cubaseWasMinimizedFlag = [bool]$cubaseVerifyWinInfo.IsMinimized
$script:piaproWasMinimizedFlag = ([bool]$piaproWin.IsMinimized) -or (-not [bool]$piaproWin.IsVisible)
$null = Update-NonInterferenceTelemetry -PiaproTarget $piaproHwnd

# 3. Pre-Import VSQX XML & Registry Singer Verification
function Verify-VsqxSingleMikuV4xSinger([string]$XmlPath) {
  if (-not (Test-Path -LiteralPath $XmlPath)) {
    Write-ResultAndExit -Status "failed" -ReasonCode "vsqx_missing" -Reason "入力VSQXが存在しません: $XmlPath"
  }
  $doc = New-Object System.Xml.XmlDocument
  try {
    $doc.Load($XmlPath)
  } catch {
    Write-ResultAndExit -Status "failed" -ReasonCode "vsqx_xml_malformed" -Reason ("入力VSQXのXML解析に失敗しました: " + $_.Exception.Message)
  }

  $vsTracks = @($doc.GetElementsByTagName("*") | Where-Object { $_.LocalName -eq "vsTrack" })
  if ($vsTracks.Count -ne 1) {
    Write-ResultAndExit -Status "needs_user_action" -ReasonCode "singer_mixed" `
      -Reason "入力VSQXのボーカルトラック数が1件ではありません (vsTrack=$($vsTracks.Count))。" `
      -RequiredAction @("単一ボーカルトラック・単一歌手のVSQXのみを使用してください。")
  }

  $voiceMap = @{}
  $vVoices = @($doc.GetElementsByTagName("*") | Where-Object { $_.LocalName -eq "vVoice" })
  foreach ($vv in $vVoices) {
    $bs = "0"; $pc = "0"; $cid = ""; $cid2 = ""; $vname = ""
    foreach ($ch in $vv.ChildNodes) {
      if ($ch.LocalName -in @("bs", "vBS")) { $bs = $ch.InnerText.Trim() }
      elseif ($ch.LocalName -in @("pc", "vPC")) { $pc = $ch.InnerText.Trim() }
      elseif ($ch.LocalName -in @("id", "compID")) { $cid = $ch.InnerText.Trim() }
      elseif ($ch.LocalName -in @("id2", "compID2")) { $cid2 = $ch.InnerText.Trim() }
      elseif ($ch.LocalName -in @("name", "vVoiceName")) { $vname = $ch.InnerText.Trim() }
    }
    $voiceMap["$bs`:$pc"] = [PSCustomObject]@{ bs = $bs; pc = $pc; compID = $cid; compID2 = $cid2; voiceName = $vname }
  }

  $parts = @($vsTracks[0].ChildNodes | Where-Object { $_.LocalName -in @("vsPart", "musicalPart") })
  if ($parts.Count -ne 1) {
    Write-ResultAndExit -Status "needs_user_action" -ReasonCode "singer_unknown" `
      -Reason "入力VSQXのリージョン(vsPart)数が1件ではありません (count=$($parts.Count))。" `
      -RequiredAction @("単一リージョンのVSQXを使用してください。")
  }

  $singerNodes = @($parts[0].ChildNodes | Where-Object { $_.LocalName -eq "singer" })
  if ($singerNodes.Count -eq 0) {
    Write-ResultAndExit -Status "needs_user_action" -ReasonCode "singer_unknown" `
      -Reason "入力VSQXのリージョン内に <singer> 指定が存在しないため歌手を特定できません。" `
      -RequiredAction @("初音ミク V4X 日本語音源が明示指定された基準VSQXを同期してから再実行してください。")
  }

  $resolvedIds = @{}
  $resolvedEntry = $null
  foreach ($sn in $singerNodes) {
    $sBs = "0"; $sPc = "0"
    foreach ($ch in $sn.ChildNodes) {
      if ($ch.LocalName -in @("bs", "vBS")) { $sBs = $ch.InnerText.Trim() }
      elseif ($ch.LocalName -in @("pc", "vPC")) { $sPc = $ch.InnerText.Trim() }
    }
    $key = "$sBs`:$sPc"
    if (-not $voiceMap.ContainsKey($key) -or [string]::IsNullOrWhiteSpace($voiceMap[$key].compID)) {
      Write-ResultAndExit -Status "needs_user_action" -ReasonCode "singer_unknown" `
        -Reason "入力VSQXの <singer> ($key) に対応する <vVoice> compID が未定義です。" `
        -RequiredAction @("実機基準VSQXで npm run sync-baseline を実行してから再試行してください。")
    }
    $entry = $voiceMap[$key]
    $resolvedIds[$entry.compID] = $entry
    $resolvedEntry = $entry
  }

  if ($resolvedIds.Count -ne 1) {
    $mixedDesc = ($resolvedIds.Values | ForEach-Object { "$($_.voiceName)($($_.compID))" }) -join ", "
    Write-ResultAndExit -Status "needs_user_action" -ReasonCode "singer_mixed" `
      -Reason "入力VSQX内で複数の歌手が混在しているため停止しました ($mixedDesc)。" `
      -RequiredAction @("単一の初音ミク V4X 日本語音源のみを使用してください。")
  }

  function Find-AuthenticatedMikuVoice([string]$CompId) {
    if ([string]::IsNullOrWhiteSpace($CompId)) { return $null }
    $roots = @(
      "HKLM:\SOFTWARE\WOW6432Node\VOCALOID4\DATABASE41",
      "HKLM:\SOFTWARE\VOCALOID4\DATABASE41",
      "HKLM:\SOFTWARE\WOW6432Node\VOCALOID4\DATABASE",
      "HKLM:\SOFTWARE\VOCALOID4\DATABASE"
    )
    foreach ($dbRoot in $roots) {
      $candKey = Join-Path $dbRoot $CompId
      if (Test-Path $candKey) {
        $rp = Get-ItemProperty -Path $candKey -ErrorAction SilentlyContinue
        if ($null -ne $rp -and ([int]$rp.INSTALLED -eq 1) -and ("$($rp.NAME)" -match "(?i)MIKU_V4X|MIKU_V4_English")) {
          return [string]$rp.NAME
        }
      }
    }
    return $null
  }

  $cidToCheck = $resolvedEntry.compID
  $regMatchedName = Find-AuthenticatedMikuVoice $cidToCheck

  if (-not $regMatchedName) {
    Write-ResultAndExit -Status "needs_user_action" -ReasonCode "singer_not_installed_or_mismatch" `
      -Reason "入力VSQXの指定歌手 (compID='$cidToCheck', name='$($resolvedEntry.voiceName)') が実機の『初音ミク V4X / V4 English』認証済みDBと一致しないため停止しました。" `
      -RequiredAction @(
        "実機にインストール・アクティベーション済みの初音ミク V4X ボイスバンク (Original / Soft / Solid / Dark / Sweet / English) を指定してください。"
      )
  }

  if (-not [string]::IsNullOrWhiteSpace($resolvedEntry.compID2)) {
    $xsyMatchedName = Find-AuthenticatedMikuVoice $resolvedEntry.compID2
    if (-not $xsyMatchedName) {
      Write-ResultAndExit -Status "needs_user_action" -ReasonCode "xsy_singer_not_installed" `
        -Reason "クロスシンセシス副歌手 (<id2>='$($resolvedEntry.compID2)') が実機の認証済み初音ミク V4X DBに存在しないため停止しました。" `
        -RequiredAction @("実機に認証済みの初音ミク V4X サブボイスバンクを指定してください。")
    }
  }

  return [PSCustomObject]@{
    compID       = $cidToCheck
    vsqxName     = $resolvedEntry.voiceName
    registryName = $regMatchedName
  }
}

$verifiedSinger = Verify-VsqxSingleMikuV4xSinger -XmlPath $VsqxPath

# 4. Win32 Native HMENU Dynamic Resolution & Pure Background Command Helper
function Normalize-MenuLabel([string]$Raw) {
  if ([string]::IsNullOrWhiteSpace($Raw)) { return "" }
  $s = ($Raw -split "`t")[0]
  $s = [Regex]::Replace($s, "\(&[A-Za-z0-9Ａ-Ｚ０-９]\)", "")
  $s = $s.Replace("&", "")
  $s = [Regex]::Replace($s, "(\.\.\.|…)+$", "")
  return $s.Trim()
}

function Traverse-Win32Menu {
  param(
    [IntPtr]$MenuHandle,
    [string[]]$PathLabels = @(),
    [IntPtr[]]$ChainMenus = @(),
    [int[]]$ChainPositions = @(),
    [int]$Depth = 0
  )
  $items = @()
  if ($MenuHandle -eq [IntPtr]::Zero -or $Depth -gt 5) { return $items }
  $count = [PiaproWin32Bridge]::GetMenuItemCount($MenuHandle)
  for ($i = 0; $i -lt $count; $i++) {
    $raw = [PiaproWin32Bridge]::GetMenuItemTextByPos($MenuHandle, $i)
    $clean = Normalize-MenuLabel $raw
    $sub = [PiaproWin32Bridge]::GetSubMenu($MenuHandle, $i)
    $cmdId = [PiaproWin32Bridge]::GetMenuItemID($MenuHandle, $i)
    $curPath = @($PathLabels + $(if ($clean) { $clean } else { "(sep)" }))
    if ($sub -ne [IntPtr]::Zero) {
      $items += Traverse-Win32Menu -MenuHandle $sub -PathLabels $curPath `
        -ChainMenus @($ChainMenus + $sub) -ChainPositions @($ChainPositions + $i) -Depth ($Depth + 1)
    } elseif ($cmdId -ne 0xFFFFFFFF -and $cmdId -ne 0 -and $clean) {
      $items += [PSCustomObject]@{
        id             = [uint32]$cmdId
        idHex          = ("0x{0:X4}" -f $cmdId)
        label          = $clean
        rawLabel       = $raw
        fullPath       = ($curPath -join " > ")
        parentMenu     = $MenuHandle
        chainMenus     = $ChainMenus
        chainPositions = $ChainPositions
      }
    }
  }
  return $items
}

function Get-RefreshedMenuCommandEnabled([IntPtr]$Hwnd, [IntPtr]$RootMenu, $CmdEntry) {
  if ($null -eq $CmdEntry) { return $false }
  $dummy = [IntPtr]::Zero
  $null = [PiaproWin32Bridge]::SendMessageTimeoutW($Hwnd, 0x0116, $RootMenu, [IntPtr]::Zero, 0x0002, 3000, [ref]$dummy)
  for ($idx = 0; $idx -lt $CmdEntry.chainMenus.Count; $idx++) {
    $sm = [IntPtr]$CmdEntry.chainMenus[$idx]
    $pos = [int]$CmdEntry.chainPositions[$idx]
    $null = [PiaproWin32Bridge]::SendMessageTimeoutW($Hwnd, 0x0117, $sm, [IntPtr]$pos, 0x0002, 3000, [ref]$dummy)
  }
  $state = [PiaproWin32Bridge]::GetMenuState([IntPtr]$CmdEntry.parentMenu, [uint32]$CmdEntry.id, 0x00000000)
  if ($state -eq 0xFFFFFFFF) { return $false }
  return (($state -band 0x3) -eq 0)
}

function Wait-PiaproWindowEnabled([IntPtr]$TargetHwnd, [int]$MaxWaitMs = 2500) {
  $dl = (Get-Date).AddMilliseconds($MaxWaitMs)
  while ((Get-Date) -lt $dl) {
    $null = Update-NonInterferenceTelemetry -PiaproTarget $TargetHwnd
    if ([PiaproWin32Bridge]::IsWindowEnabled($TargetHwnd)) { return $true }
    Start-Sleep -Milliseconds 60
  }
  return [PiaproWin32Bridge]::IsWindowEnabled($TargetHwnd)
}

function Invoke-BackgroundMenuCommand([IntPtr]$HostHwnd, [IntPtr]$TargetHwnd, [uint32]$CommandId, [IntPtr]$RootMenu = [IntPtr]::Zero) {
  $null = Wait-PiaproWindowEnabled -TargetHwnd $TargetHwnd -MaxWaitMs 2500
  [PiaproWin32Bridge]::SyntheticBackgroundWake($HostHwnd, $TargetHwnd)
  if ($RootMenu -ne [IntPtr]::Zero) {
    $dummy = [IntPtr]::Zero
    $null = [PiaproWin32Bridge]::SendMessageTimeoutW($TargetHwnd, 0x0116, $RootMenu, [IntPtr]::Zero, 0x0002, 1500, [ref]$dummy)
  }
  $null = Update-NonInterferenceTelemetry -PiaproTarget $TargetHwnd
  $null = [PiaproWin32Bridge]::PostMessageW($TargetHwnd, 0x0111, [IntPtr]([int]$CommandId), [IntPtr]::Zero)
  $null = Update-NonInterferenceTelemetry -PiaproTarget $TargetHwnd
}

function Invoke-DialogMenuCommandWithRetry([IntPtr]$HostHwnd, [IntPtr]$TargetHwnd, [IntPtr]$RootMenu, [uint32]$CommandId, [int[]]$TargetPids, [int]$TotalWaitMs = 8000) {
  Invoke-BackgroundMenuCommand -HostHwnd $HostHwnd -TargetHwnd $TargetHwnd -CommandId $CommandId -RootMenu $RootMenu
  $dlg = Wait-AllowedModalDialog -TargetPids $TargetPids -WaitMs 1800
  if ($null -eq $dlg -and [PiaproWin32Bridge]::IsWindowEnabled($TargetHwnd)) {
    Invoke-BackgroundMenuCommand -HostHwnd $HostHwnd -TargetHwnd $TargetHwnd -CommandId $CommandId -RootMenu $RootMenu
    $dlg = Wait-AllowedModalDialog -TargetPids $TargetPids -WaitMs ([Math]::Max(1000, $TotalWaitMs - 1800))
  }
  return $dlg
}

$hRootMenu = [PiaproWin32Bridge]::GetMenu($piaproHwnd)
$uiaSnapshotPath = Join-Path $JobDir "uia-snapshot.json"

if ($hRootMenu -eq [IntPtr]::Zero) {
  Write-ResultAndExit -Status "needs_user_action" -ReasonCode "uia_menu_not_exposed" `
    -Reason "Piapro StudioウィンドウにWin32メニューバーが見つからないため停止しました。" `
    -RequiredAction @("Piapro Studioで '$VsqxPath' を読み込み、'$WavPath' にWAVを書き出した後、resume_manual_export=true で再実行してください。")
}

$flatMenuCommands = @(Traverse-Win32Menu -MenuHandle $hRootMenu)
$cmdMap = @{
  importVsqx       = $flatMenuCommands | Where-Object { $_.id -eq 0x0160 -or $_.fullPath -match "(読み込み|Import).*(VOCALOID\s*シーケンス|VOCALOID\s*Sequence)" } | Select-Object -First 1
  newVocaloidTrack = $flatMenuCommands | Where-Object { $_.id -eq 0x0583 -or $_.fullPath -match "(新規トラック|New Track).*(VOCALOID)" } | Select-Object -First 1
  stopPlayback     = $flatMenuCommands | Where-Object { $_.id -eq 0x0D80 -or $_.fullPath -match "(再生|Transport|Play)\s*>\s*(停止|Stop)" } | Select-Object -First 1
  undoEdit         = $flatMenuCommands | Where-Object { $_.id -eq 0x0360 -or $_.fullPath -match "(編集|Edit)\s*>\s*(元に戻す|Undo)" } | Select-Object -First 1
  redoEdit         = $flatMenuCommands | Where-Object { $_.id -eq 0x0380 -or $_.fullPath -match "(編集|Edit)\s*>\s*(やり直し|Redo)" } | Select-Object -First 1
  selectAll        = $flatMenuCommands | Where-Object { $_.id -eq 0x0420 -or $_.fullPath -match "(編集|Edit).*(すべてを選択|すべて選択|全て選択|Select All)" } | Select-Object -First 1
  exportAudio      = $flatMenuCommands | Where-Object { $_.id -eq 0x0260 -or $_.fullPath -match "(ファイル|File)\s*>\s*(書き出し|Export).*(オーディオファイル|Audio File)" } | Select-Object -First 1
  exportVsq3       = $flatMenuCommands | Where-Object { $_.id -eq 0x0280 -or $_.fullPath -match "(書き出し|Export).*(VOCALOID3)" } | Select-Object -First 1
  exportVsq4       = $flatMenuCommands | Where-Object { $_.id -eq 0x02A0 -or $_.fullPath -match "(書き出し|Export).*(VOCALOID4)" } | Select-Object -First 1
  duplicateTrack   = $flatMenuCommands | Where-Object { $_.id -eq 0x05A0 -or $_.fullPath -match "(トラック|Track).*(を複製|Duplicate)" } | Select-Object -First 1
  deleteTrack      = $flatMenuCommands | Where-Object { $_.id -eq 0x05C0 -or $_.fullPath -match "(トラック|Track).*(を削除|Delete)" } | Select-Object -First 1
  selectSinger     = $flatMenuCommands | Where-Object { $_.id -eq 0x05E0 -or $_.fullPath -match "(トラック|Track).*(歌手を選択|Select Singer)" } | Select-Object -First 1
  exportTrack      = $flatMenuCommands | Where-Object { $_.id -eq 0x0820 -or $_.fullPath -match "(トラック|Track).*(トラックの書き出し|Export Track)" } | Select-Object -First 1
  exportRegion     = $flatMenuCommands | Where-Object { $_.id -eq 0x08A0 -or $_.fullPath -match "(リージョン|Region).*(リージョンの書き出し|Export Region)" } | Select-Object -First 1
}

$missingCmdKeys = @($cmdMap.Keys | Where-Object { $null -eq $cmdMap[$_] })

[PSCustomObject]@{
  workerVersion      = $SCRIPT_VERSION
  piaproTitle        = [PiaproWin32Bridge]::GetWindowTitle($piaproHwnd)
  piaproClass        = $piaproWin.ClassName
  piaproPid          = $piaproPid
  piaproHwnd         = ("0x{0:X}" -f $piaproHwnd.ToInt64())
  cubaseWasMinimized = $script:cubaseWasMinimizedFlag
  piaproWasMinimized = $script:piaproWasMinimizedFlag
  totalMenuCommands  = $flatMenuCommands.Count
  missingCommands    = $missingCmdKeys
  vsqxVerifiedSinger = $verifiedSinger
} | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $uiaSnapshotPath -Encoding UTF8

if ($missingCmdKeys.Count -gt 0) {
  Write-ResultAndExit -Status "needs_user_action" -ReasonCode "menu_command_not_found" `
    -Reason ("Piapro StudioのWin32メニューから必須コマンドを特定できないため停止しました (未検出: " + ($missingCmdKeys -join ", ") + ")。") `
    -RequiredAction @("Piapro Studioの画面状態を確認してください。")
}

function Read-AllMenuFlags([IntPtr]$HostHwnd, [IntPtr]$Hwnd, [IntPtr]$RootMenu, [hashtable]$CmdTable) {
  [PiaproWin32Bridge]::SyntheticBackgroundWake($HostHwnd, $Hwnd)
  $null = Update-NonInterferenceTelemetry -PiaproTarget $Hwnd
  $flags = @{}
  foreach ($k in $CmdTable.Keys) {
    $flags[$k] = Get-RefreshedMenuCommandEnabled -Hwnd $Hwnd -RootMenu $RootMenu -CmdEntry $CmdTable[$k]
  }
  return $flags
}

function Get-AllowedModalDialogs([int[]]$TargetPids) {
  $dialogs = @()
  foreach ($w in ([PiaproWin32Bridge]::GetTopWindowsForPids($TargetPids))) {
    if ($w.IsVisible -and $w.ClassName -eq "#32770") {
      $dialogs += $w
    }
  }
  return $dialogs
}

function Wait-AllowedModalDialog([int[]]$TargetPids, [int]$WaitMs, [IntPtr]$ExcludeHwnd = [IntPtr]::Zero) {
  $deadline = (Get-Date).AddMilliseconds($WaitMs)
  while ((Get-Date) -lt $deadline) {
    $null = Update-NonInterferenceTelemetry -PiaproTarget $piaproHwnd
    $dlgs = @(Get-AllowedModalDialogs -TargetPids $TargetPids | Where-Object { $_.Hwnd -ne $ExcludeHwnd })
    if ($dlgs.Count -gt 0) {
      $null = Update-NonInterferenceTelemetry -PiaproTarget $piaproHwnd -ActiveWorkerDialog ([IntPtr]$dlgs[0].Hwnd)
      return $dlgs[0]
    }
    Start-Sleep -Milliseconds 120
  }
  return $null
}

function Get-DialogMessageSummary([IntPtr]$DlgHwnd) {
  try {
    $children = [PiaproWin32Bridge]::GetChildControls($DlgHwnd)
    $texts = @()
    foreach ($ch in $children) {
      if ($ch.ClassName -eq "Static" -and -not [string]::IsNullOrWhiteSpace($ch.Text)) {
        $t = $ch.Text.Trim()
        if ($t -and ($texts -notcontains $t)) { $texts += $t }
      }
    }
    if ($texts.Count -gt 0) { return ($texts -join " / ") }
  } catch {}
  return [PiaproWin32Bridge]::GetWindowTitle($DlgHwnd)
}

function Submit-CommonFileDialog($ModalWinInfo, [string]$TargetPath, [string]$ContextLabel) {
  Assert-WorkerActive -Phase "FileDialog_$ContextLabel" -StateFilePath $stateFilePath
  $dlgHwnd = [IntPtr]$ModalWinInfo.Hwnd
  [PiaproWin32Bridge]::CloakDialogOffscreen($dlgHwnd)
  $null = Update-NonInterferenceTelemetry -PiaproTarget $piaproHwnd -ActiveWorkerDialog $dlgHwnd

  $children = [PiaproWin32Bridge]::GetChildControls($dlgHwnd)
  $fileEdit = $children | Where-Object {
    $_.ClassName -eq "Edit" -and ($_.CtrlId -eq 1148 -or $_.CtrlId -eq 1001)
  } | Select-Object -First 1

  if ($null -eq $fileEdit) {
    [PiaproWin32Bridge]::RestoreDialogOnscreen($dlgHwnd)
    $summary = Get-DialogMessageSummary -DlgHwnd $dlgHwnd
    Write-ResultAndExit -Status "needs_user_action" -ReasonCode "unexpected_modal_dialog_blocked" `
      -Reason ("${ContextLabel}: ファイル選択ダイアログではなく確認/警告ダイアログが表示されたため停止しました（自動承認禁止）: " + $summary) `
      -RequiredAction @("Piapro Studio上のダイアログを手元で確認・解決してから再実行してください。")
  }

  $clipBefore = [PiaproWin32Bridge]::GetClipboardSequenceNumber()
  $pathApplied = $false
  for ($attempt = 0; $attempt -lt 3; $attempt++) {
    $okSet = [PiaproWin32Bridge]::SetDialogEditPath($dlgHwnd, [IntPtr]$fileEdit.Hwnd, [int]$fileEdit.CtrlId, $TargetPath)
    Start-Sleep -Milliseconds 80
    if ($okSet -and ([PiaproWin32Bridge]::GetEditControlText([IntPtr]$fileEdit.Hwnd) -eq $TargetPath)) {
      $pathApplied = $true
      break
    }
  }
  $clipAfterSet = [PiaproWin32Bridge]::GetClipboardSequenceNumber()
  if ($clipAfterSet -ne $clipBefore) {
    $script:clipSeqDeltaDuringDialogOps += [int]($clipAfterSet - $clipBefore)
  }

  if (-not $pathApplied) {
    Write-ResultAndExit -Status "failed" -ReasonCode "file_dialog_set_path_failed" `
      -Reason "${ContextLabel}: ファイルダイアログのパス入力欄に '$TargetPath' をセットできませんでした。"
  }

  $confirmBtn = $children | Where-Object {
    $_.ClassName -eq "Button" -and $_.CtrlId -eq 1 -and ($_.Text -notmatch "キャンセル|Cancel")
  } | Select-Object -First 1

  if ($null -eq $confirmBtn) {
    Write-ResultAndExit -Status "failed" -ReasonCode "file_dialog_confirm_button_missing" `
      -Reason "${ContextLabel}: ファイルダイアログの確定ボタン(CtrlId=1)を特定できませんでした。"
  }

  Assert-WorkerActive -Phase "FileDialogInvoke_$ContextLabel" -StateFilePath $stateFilePath
  $null = [PiaproWin32Bridge]::PostMessageW([IntPtr]$confirmBtn.Hwnd, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero) # BM_CLICK
  $null = Update-NonInterferenceTelemetry -PiaproTarget $piaproHwnd -ActiveWorkerDialog $dlgHwnd

  $closeDeadline = (Get-Date).AddMilliseconds(4000)
  while ((Get-Date) -lt $closeDeadline) {
    $null = Update-NonInterferenceTelemetry -PiaproTarget $piaproHwnd -ActiveWorkerDialog $dlgHwnd
    $secondary = Wait-AllowedModalDialog -TargetPids $allowedPidArray -WaitMs 120 -ExcludeHwnd $dlgHwnd
    if ($null -ne $secondary) {
      $secTitle = if ($secondary.Title) { $secondary.Title } else { "" }
      $secSummary = Get-DialogMessageSummary -DlgHwnd ([IntPtr]$secondary.Hwnd)
      $isRenderProgress = ($ContextLabel -eq "WAV書き出し") -and (($secTitle -match "レンダリング|Rendering") -or ($secSummary -match "レンダリング中|Rendering"))
      if (-not $isRenderProgress) {
        Write-ResultAndExit -Status "needs_user_action" -ReasonCode "file_dialog_alert_blocked" `
          -Reason ("${ContextLabel}: ファイル確定直後に確認/警告ダイアログが表示されたため停止しました（自動承認禁止）: " + $secSummary) `
          -RequiredAction @("Piapro Studio上のダイアログを手元で確認・解決してから再実行してください。")
      }
    }
    if (-not [PiaproWin32Bridge]::IsWindowVisible($dlgHwnd)) {
      $null = Update-NonInterferenceTelemetry -PiaproTarget $piaproHwnd
      return
    }
    Start-Sleep -Milliseconds 100
  }

  if ([PiaproWin32Bridge]::IsWindowVisible($dlgHwnd)) {
    Write-ResultAndExit -Status "needs_user_action" -ReasonCode "file_dialog_did_not_close" `
      -Reason "${ContextLabel}: ファイルダイアログが閉じなかったため停止しました。" `
      -RequiredAction @("Piapro Studio上のファイルダイアログを確認して閉じてから再実行してください。")
  }
}

# 5. Strict Start-of-Job Safety Check (ZERO start-of-job deletion, immune to other apps' input!)
$prevStateObj = if (Test-Path -LiteralPath $stateFilePath) {
  try { Get-Content -LiteralPath $stateFilePath -Raw -Encoding UTF8 | ConvertFrom-Json } catch { $null }
} else {
  $null
}

$startMenuFlags   = Read-AllMenuFlags -HostHwnd $cubaseVerifyHwnd -Hwnd $piaproHwnd -RootMenu $hRootMenu -CmdTable $cmdMap
$startPiaproTitle = [PiaproWin32Bridge]::GetWindowTitle($piaproHwnd)
$startLogLength   = Get-PiaproLogLength
$startModals      = @(Get-AllowedModalDialogs -TargetPids $allowedPidArray)

$startSafety = Evaluate-StartEditorSafety `
  -CurrentPid $piaproPid `
  -CurrentHwnd ($piaproHwnd.ToInt64()) `
  -PiaproTitle $startPiaproTitle `
  -Menus $startMenuFlags `
  -PrevState $prevStateObj `
  -CurrentLogLength $startLogLength `
  -HasModalDialog ($startModals.Count -gt 0) `
  -ModalSummary $(if ($startModals.Count -gt 0) { Get-DialogMessageSummary -DlgHwnd ([IntPtr]$startModals[0].Hwnd) } else { "" })

if (-not $startSafety.ok) {
  Write-ResultAndExit -Status "needs_user_action" -ReasonCode $startSafety.reasonCode -Reason $startSafety.reason `
    -RequiredAction @(
      "既存データ・手作業保護のため一切削除せず停止しました。",
      "検証専用プロジェクト '$expectedCprPath' 上でPiapro Studioを空（0トラック）かつ再生停止状態にしてから再実行してください。"
    )
}

if ($script:cubaseWasMinimizedFlag -or $script:piaproWasMinimizedFlag) {
  # Note: Never restore minimized windows automatically so user work is never interrupted.
  # Attempt background command; if minimized state suppresses #32770 dialog creation, report piapro_or_host_minimized cleanly below.
}

$startedFromVerifiedEmpty = $true

# 6. Import VSQX ([ファイル] > [読み込み] > [VOCALOID シーケンスファイル...]) in Pure Background
Assert-WorkerActive -Phase "BeforeImport" -StateFilePath $stateFilePath
Save-McpEditorState -CubasePid $piaproPid -PiaproHwnd ($piaproHwnd.ToInt64()) -InFlight $true -CleanupVerified $false

$openDlg = Invoke-DialogMenuCommandWithRetry -HostHwnd $cubaseVerifyHwnd -TargetHwnd $piaproHwnd -RootMenu $hRootMenu -CommandId ([uint32]$cmdMap.importVsqx.id) -TargetPids $allowedPidArray -TotalWaitMs 8000
if ($null -eq $openDlg) {
  # Nothing was imported yet (editor was verified 0-track empty at Step 5); preserve clean state for safe retry!
  Save-McpEditorState -CubasePid $piaproPid -PiaproHwnd ($piaproHwnd.ToInt64()) -InFlight $false -CleanupVerified $true `
    -PostCleanupUndoEnabled ([bool]$startMenuFlags.undoEdit) `
    -PostCleanupRedoEnabled ([bool]$startMenuFlags.redoEdit) `
    -PostCleanupLogLength $startLogLength
  if ($script:cubaseWasMinimizedFlag -or $script:piaproWasMinimizedFlag) {
    Write-ResultAndExit -Status "needs_user_action" -ReasonCode "piapro_or_host_minimized" `
      -Reason "CubaseまたはPiapro Studioが最小化されているため、Win32ファイル選択ダイアログ(#32770)を背面生成できませんでした（他アプリを妨げないよう自動復元は行いません）。" `
      -RequiredAction @("CubaseとPiapro Studioの最小化のみ解除してください（他アプリの背面配置のままで非干渉動作します）。") `
      -CleanupVerified $true -NextJobReady $true
  }
  Write-ResultAndExit -Status "failed" -ReasonCode "open_dialog_timeout" -Reason "VSQX読み込みファイルダイアログが開きませんでした。" `
    -CleanupVerified $true -NextJobReady $true
}

Submit-CommonFileDialog -ModalWinInfo $openDlg -TargetPath $VsqxPath -ContextLabel "VSQX読み込み"

Start-Sleep -Milliseconds 500
$postImportDlg = Wait-AllowedModalDialog -TargetPids $allowedPidArray -WaitMs 500
if ($null -ne $postImportDlg) {
  $postMsg = Get-DialogMessageSummary -DlgHwnd ([IntPtr]$postImportDlg.Hwnd)
  Save-McpEditorState -CubasePid $piaproPid -PiaproHwnd ($piaproHwnd.ToInt64()) -InFlight $false -CleanupVerified $false -DirtyReason "post_import_dialog_blocked"
  Write-ResultAndExit -Status "needs_user_action" -ReasonCode "post_import_dialog_blocked" `
    -Reason ("VSQX読み込み後に確認/警告ダイアログが表示されたため自動承認せず停止しました: " + $postMsg) `
    -RequiredAction @("Piapro Studio上のダイアログを手元で確認・解決してから再実行してください。")
}

# 7. Post-Import Runtime Verification
$trackLoaded       = $false
$singerMenuEnabled = $false
$vsq4ExportEnabled = $false
$trackExportReady  = $false
$audioExportReady  = $false
for ($chk = 0; $chk -lt 12; $chk++) {
  [PiaproWin32Bridge]::SyntheticBackgroundWake($cubaseVerifyHwnd, $piaproHwnd)
  $trackLoaded       = Get-RefreshedMenuCommandEnabled -Hwnd $piaproHwnd -RootMenu $hRootMenu -CmdEntry $cmdMap.deleteTrack
  $singerMenuEnabled = Get-RefreshedMenuCommandEnabled -Hwnd $piaproHwnd -RootMenu $hRootMenu -CmdEntry $cmdMap.selectSinger
  $vsq4ExportEnabled = Get-RefreshedMenuCommandEnabled -Hwnd $piaproHwnd -RootMenu $hRootMenu -CmdEntry $cmdMap.exportVsq4
  $trackExportReady  = Get-RefreshedMenuCommandEnabled -Hwnd $piaproHwnd -RootMenu $hRootMenu -CmdEntry $cmdMap.exportTrack
  $audioExportReady  = Get-RefreshedMenuCommandEnabled -Hwnd $piaproHwnd -RootMenu $hRootMenu -CmdEntry $cmdMap.exportAudio
  $null = Update-NonInterferenceTelemetry -PiaproTarget $piaproHwnd
  if ($trackLoaded -and $singerMenuEnabled -and $vsq4ExportEnabled -and ($trackExportReady -or $audioExportReady)) { break }
  Start-Sleep -Milliseconds 180
}

if (-not $trackLoaded -or -not $singerMenuEnabled -or -not $vsq4ExportEnabled) {
  Save-McpEditorState -CubasePid $piaproPid -PiaproHwnd ($piaproHwnd.ToInt64()) -InFlight $false -CleanupVerified $false -DirtyReason "vsqx_import_not_applied"
  Write-ResultAndExit -Status "failed" -ReasonCode "vsqx_import_not_applied" `
    -Reason "VSQX読み込み後にVOCALOIDトラック生成を確認できませんでした (del=$trackLoaded, singer=$singerMenuEnabled, vsq4=$vsq4ExportEnabled)。"
}
$singleTrackImportedByThisJob = $true

# 8. Resolve WAV Export Menu Command (Prefer 0x0260 exportAudio if region already selected, otherwise 0x0820 exportTrack which works even when minimized!)
Assert-WorkerActive -Phase "BeforeExportWav" -StateFilePath $stateFilePath
$chosenExportCmd = $null
if ($audioExportReady) {
  $chosenExportCmd = $cmdMap.exportAudio
} elseif ($trackExportReady) {
  $chosenExportCmd = $cmdMap.exportTrack
} else {
  Invoke-BackgroundMenuCommand -HostHwnd $cubaseVerifyHwnd -TargetHwnd $piaproHwnd -CommandId ([uint32]$cmdMap.selectAll.id) -RootMenu $hRootMenu
  Start-Sleep -Milliseconds 250
  for ($echk = 0; $echk -lt 6; $echk++) {
    [PiaproWin32Bridge]::SyntheticBackgroundWake($cubaseVerifyHwnd, $piaproHwnd)
    if (Get-RefreshedMenuCommandEnabled -Hwnd $piaproHwnd -RootMenu $hRootMenu -CmdEntry $cmdMap.exportAudio) {
      $chosenExportCmd = $cmdMap.exportAudio
      break
    }
    if (Get-RefreshedMenuCommandEnabled -Hwnd $piaproHwnd -RootMenu $hRootMenu -CmdEntry $cmdMap.exportTrack) {
      $chosenExportCmd = $cmdMap.exportTrack
      break
    }
    Start-Sleep -Milliseconds 180
  }
}

if ($null -eq $chosenExportCmd) {
  Save-McpEditorState -CubasePid $piaproPid -PiaproHwnd ($piaproHwnd.ToInt64()) -InFlight $false -CleanupVerified $false -DirtyReason "export_menu_disabled"
  Write-ResultAndExit -Status "failed" -ReasonCode "export_menu_disabled" `
    -Reason "トラックの書き出し(0x0820)およびオーディオファイル書き出し(0x0260)がいずれも有効化されませんでした。"
}

# 9. Trigger WAV Export in Pure Background
Remove-Item -LiteralPath $WavPath -Force -ErrorAction SilentlyContinue
$saveDlg = Invoke-DialogMenuCommandWithRetry -HostHwnd $cubaseVerifyHwnd -TargetHwnd $piaproHwnd -RootMenu $hRootMenu -CommandId ([uint32]$chosenExportCmd.id) -TargetPids $allowedPidArray -TotalWaitMs 8000
if ($null -eq $saveDlg) {
  Save-McpEditorState -CubasePid $piaproPid -PiaproHwnd ($piaproHwnd.ToInt64()) -InFlight $false -CleanupVerified $false -DirtyReason "save_dialog_not_detected"
  Write-ResultAndExit -Status "needs_user_action" -ReasonCode "save_dialog_not_detected" `
    -Reason "WAV書き出し保存ダイアログを検出できませんでした。" `
    -RequiredAction @("Piapro Studio上で状態を確認してください。")
}

Submit-CommonFileDialog -ModalWinInfo $saveDlg -TargetPath $WavPath -ContextLabel "WAV書き出し"
Start-Sleep -Milliseconds 120

$postSubmitSample = Update-NonInterferenceTelemetry -PiaproTarget $piaproHwnd
$baselineInputTickAfterSaveSubmit = $postSubmitSample.LastInputTick
$prevCursorX = $postSubmitSample.CursorX
$prevCursorY = $postSubmitSample.CursorY
$userInteractedWithPiaproDuringRender = $false
$userInteractionDetail = ""

# 10. Dynamic WAV Completion Detection + Occlusion-Aware Conflict Monitoring
$deadline = (Get-Date).AddSeconds($TimeoutSec)
$stableCount = 0
$lastLen = -1L
$exportCompleted = $false

while ((Get-Date) -lt $deadline) {
  Assert-WorkerActive -Phase "DuringWavExport" -StateFilePath $stateFilePath
  $curSample = Update-NonInterferenceTelemetry -PiaproTarget $piaproHwnd
  $cursorMovedNow = ($curSample.CursorX -ne $prevCursorX) -or ($curSample.CursorY -ne $prevCursorY)

  $conflictEval = Evaluate-DuringRenderConflictSample `
    -InitialForegroundIsDaw ([bool]$initSample.FgIsDaw) `
    -FgIsDaw ([bool]$curSample.FgIsDaw) `
    -FgIsWorkerDialog ([bool]$curSample.FgIsWorkerDialog) `
    -DawHasMouseCapture ([bool]$curSample.DawHasMouseCapture) `
    -DawInMenuOrMoveSize ([bool]$curSample.DawInMenuOrMoveSize) `
    -CursorInsidePiaproRect ([bool]$curSample.CursorInsidePiaproRect) `
    -CursorUnoccludedOnDaw ([bool]$curSample.CursorUnoccludedOnDaw) `
    -MouseButtonDownOnUnoccludedDaw ([bool]$curSample.MouseButtonDownOnUnoccludedDaw) `
    -BaselineInputTick $baselineInputTickAfterSaveSubmit `
    -CurrentInputTick $curSample.LastInputTick `
    -CursorMoved $cursorMovedNow

  $prevCursorX = $curSample.CursorX
  $prevCursorY = $curSample.CursorY
  $baselineInputTickAfterSaveSubmit = $curSample.LastInputTick

  if ($conflictEval.conflict -and (-not $userInteractedWithPiaproDuringRender)) {
    $userInteractedWithPiaproDuringRender = $true
    $userInteractionDetail = $conflictEval.reason
  }

  $activeModals = @(Get-AllowedModalDialogs -TargetPids $allowedPidArray)
  $renderModalStillOpen = $false
  foreach ($md in $activeModals) {
    $mSummary = Get-DialogMessageSummary -DlgHwnd ([IntPtr]$md.Hwnd)
    $mTitle = if ($md.Title) { $md.Title } else { "" }
    if (($mTitle -match "レンダリング|Rendering") -or ($mSummary -match "^レンダリング中$|^Rendering|レンダリング中")) {
      $renderModalStillOpen = $true
    } else {
      Save-McpEditorState -CubasePid $piaproPid -PiaproHwnd ($piaproHwnd.ToInt64()) -InFlight $false -CleanupVerified $false -DirtyReason "export_error_or_confirm_dialog"
      Write-ResultAndExit -Status "needs_user_action" -ReasonCode "export_error_or_confirm_dialog" `
        -Reason ("WAV書き出し中に警告またはエラーダイアログが表示されたため停止しました: " + $mSummary) `
        -RequiredAction @("Piapro Studio上のダイアログを手元で確認・解決してください。")
    }
  }

  if ((-not $renderModalStillOpen) -and [PiaproWin32Bridge]::IsWindowEnabled($piaproHwnd) -and (Test-Path -LiteralPath $WavPath)) {
    $fi = Get-Item -LiteralPath $WavPath -ErrorAction SilentlyContinue
    if ($null -ne $fi -and $fi.Length -ge 44) {
      if ($fi.Length -eq $lastLen) {
        $stream = $null
        try {
          $stream = [System.IO.File]::Open($WavPath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::None)
          $hdr = New-Object byte[] 12
          $read = $stream.Read($hdr, 0, 12)
          $stream.Close()
          $stream = $null
          if ($read -eq 12) {
            $riffMagic = [System.Text.Encoding]::ASCII.GetString($hdr, 0, 4)
            $waveMagic = [System.Text.Encoding]::ASCII.GetString($hdr, 8, 4)
            $riffSize  = [System.BitConverter]::ToUInt32($hdr, 4)
            if ($riffMagic -eq "RIFF" -and $waveMagic -eq "WAVE" -and $fi.Length -ge ($riffSize + 8)) {
              $stableCount++
              if ($stableCount -ge 2) {
                $exportCompleted = $true
                break
              }
            }
          }
        } catch {
          $stableCount = 0
          if ($null -ne $stream) { try { $stream.Close() } catch {} }
        }
      } else {
        $lastLen = $fi.Length
        $stableCount = 0
      }
    }
  }
  Start-Sleep -Milliseconds 250
}

if (-not $exportCompleted) {
  Save-McpEditorState -CubasePid $piaproPid -PiaproHwnd ($piaproHwnd.ToInt64()) -InFlight $false -CleanupVerified $false -DirtyReason "export_timeout_or_stalled"
  Write-ResultAndExit -Status "failed" -ReasonCode "export_timeout_or_stalled" `
    -Reason ("WAV書き出しがタイムアウトまたは途中で停止しました (" + $TimeoutSec + "秒以内に完了を確認できませんでした)。")
}

# 11. Strict Pre-Cleanup Re-Verification & Single-Track Cleanup (NEVER return completed unless cleanup is verified!)
Assert-WorkerActive -Phase "BeforePostExportCleanup" -StateFilePath $stateFilePath -WavReadyNow $true

$preDelSample = Update-NonInterferenceTelemetry -PiaproTarget $piaproHwnd
$cursorMovedPreDel = ($preDelSample.CursorX -ne $prevCursorX) -or ($preDelSample.CursorY -ne $prevCursorY)
$preDelConflict = Evaluate-DuringRenderConflictSample `
  -InitialForegroundIsDaw ([bool]$initSample.FgIsDaw) `
  -FgIsDaw ([bool]$preDelSample.FgIsDaw) `
  -FgIsWorkerDialog ([bool]$preDelSample.FgIsWorkerDialog) `
  -DawHasMouseCapture ([bool]$preDelSample.DawHasMouseCapture) `
  -DawInMenuOrMoveSize ([bool]$preDelSample.DawInMenuOrMoveSize) `
  -CursorInsidePiaproRect ([bool]$preDelSample.CursorInsidePiaproRect) `
  -CursorUnoccludedOnDaw ([bool]$preDelSample.CursorUnoccludedOnDaw) `
  -MouseButtonDownOnUnoccludedDaw ([bool]$preDelSample.MouseButtonDownOnUnoccludedDaw) `
  -BaselineInputTick $baselineInputTickAfterSaveSubmit `
  -CurrentInputTick $preDelSample.LastInputTick `
  -CursorMoved $cursorMovedPreDel

if ($preDelConflict.conflict -and (-not $userInteractedWithPiaproDuringRender)) {
  $userInteractedWithPiaproDuringRender = $true
  $userInteractionDetail = $preDelConflict.reason
}

$preDelSnap  = Inspect-DawWindowsSnapshot -TargetPids $allowedPidArray
$sameProj    = ($preDelSnap.foreignWins.Count -eq 0) -and ($preDelSnap.verifyWins.Count -eq 1) -and ($preDelSnap.verifyWins[0] -eq $initialVerifyProj)
$sameWin     = ($preDelSnap.piapros.Count -eq 1) -and ($preDelSnap.piapros[0].Hwnd -eq $piaproHwnd) -and ([int]$preDelSnap.piapros[0].Pid -eq $piaproPid)
$zeroLocks   = Test-ZeroPersonalProjectLocks -AllowedPids $allowedPidSet
$preDelMenus = $null
for ($preChk = 0; $preChk -lt 10; $preChk++) {
  $preDelMenus = Read-AllMenuFlags -HostHwnd $cubaseVerifyHwnd -Hwnd $piaproHwnd -RootMenu $hRootMenu -CmdTable $cmdMap
  if ([bool]$preDelMenus.importVsqx -and (-not [bool]$preDelMenus.stopPlayback) -and [bool]$preDelMenus.deleteTrack -and [bool]$preDelMenus.selectSinger -and [bool]$preDelMenus.exportVsq4) {
    break
  }
  Start-Sleep -Milliseconds 150
}

$preCleanupEval = Evaluate-PreCleanupSafety `
  -StartedFromVerifiedEmpty $startedFromVerifiedEmpty `
  -SingleTrackImportedByThisJob $singleTrackImportedByThisJob `
  -SameSingleVerifyProject $sameProj `
  -SameSinglePiaproWindow $sameWin `
  -ZeroForeignProjectLocks $zeroLocks `
  -HasModalDialog ($preDelSnap.modals.Count -gt 0) `
  -UserInteractedWithPiaproDuringJob $userInteractedWithPiaproDuringRender `
  -UserInteractionDetail $userInteractionDetail `
  -PreDeleteMenus $preDelMenus

if (-not $preCleanupEval.ok) {
  Save-McpEditorState -CubasePid $piaproPid -PiaproHwnd ($piaproHwnd.ToInt64()) -InFlight $false -CleanupVerified $false -DirtyReason $preCleanupEval.reasonCode
  Write-ResultAndExit -Status "needs_user_action" -ReasonCode $preCleanupEval.reasonCode `
    -Reason ($preCleanupEval.reason + "（出力WAV自体は回収可能ですが、次ジョブの連続実行は安全停止しました）") `
    -RequiredAction @("Piapro Studio上のトラック状態を手元で確認し、空（0トラック）にしてから次のジョブを実行してください。") `
    -WavReady $true -CleanupVerified $false -NextJobReady $false
}

# Send deleteTrack AT MOST ONCE in Pure Background (never loop blindly!)
Invoke-BackgroundMenuCommand -HostHwnd $cubaseVerifyHwnd -TargetHwnd $piaproHwnd -CommandId ([uint32]$cmdMap.deleteTrack.id) -RootMenu $hRootMenu
Start-Sleep -Milliseconds 300

$cleanupModal = Wait-AllowedModalDialog -TargetPids $allowedPidArray -WaitMs 250
$postDelMenus = $null
for ($pchk = 0; $pchk -lt 6; $pchk++) {
  $postDelMenus = Read-AllMenuFlags -HostHwnd $cubaseVerifyHwnd -Hwnd $piaproHwnd -RootMenu $hRootMenu -CmdTable $cmdMap
  if ((-not [bool]$postDelMenus.deleteTrack) -and (-not [bool]$postDelMenus.exportVsq4)) { break }
  Start-Sleep -Milliseconds 150
}

$postCleanupEval = Evaluate-PostCleanupEmpty `
  -HasModalDialog ($null -ne $cleanupModal) `
  -ModalSummary $(if ($null -ne $cleanupModal) { Get-DialogMessageSummary -DlgHwnd ([IntPtr]$cleanupModal.Hwnd) } else { "" }) `
  -PostDeleteMenus $postDelMenus

if (-not $postCleanupEval.ok) {
  Save-McpEditorState -CubasePid $piaproPid -PiaproHwnd ($piaproHwnd.ToInt64()) -InFlight $false -CleanupVerified $false -DirtyReason $postCleanupEval.reasonCode
  Write-ResultAndExit -Status "needs_user_action" -ReasonCode $postCleanupEval.reasonCode `
    -Reason ($postCleanupEval.reason + "（出力WAV自体は回収可能ですが、後片付け未確認のため completed にはせず連続実行を停止しました）") `
    -RequiredAction @("Piapro Studio上の残存トラックやダイアログを手元で確認し、空（0トラック）にしてから次のジョブを実行してください。") `
    -WavReady $true -CleanupVerified $false -NextJobReady $false
}

$finalLogLength = Get-PiaproLogLength
Save-McpEditorState -CubasePid $piaproPid -PiaproHwnd ($piaproHwnd.ToInt64()) -InFlight $false -CleanupVerified $true `
  -PostCleanupUndoEnabled ([bool]$postDelMenus.undoEdit) `
  -PostCleanupRedoEnabled ([bool]$postDelMenus.redoEdit) `
  -PostCleanupLogLength $finalLogLength

Write-ResultAndExit -Status "completed" -ReasonCode "ok" `
  -Reason "バックグラウンド非干渉でのWAV書き出し完了および一時トラックの後片付け（0トラック復帰）を確認しました。" `
  -WavReady $true -CleanupVerified $true -NextJobReady $true
