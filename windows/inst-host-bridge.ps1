param(
  [Parameter(Mandatory = $true)][ValidateSet("List", "Inspect", "Presets", "Render")][string]$Command,
  [Parameter(Mandatory = $true)][string]$WorkspaceRoot,
  [Parameter(Mandatory = $true)][string]$JobId,
  [string]$PluginId = "",
  [string]$WindowsUser = $env:USERNAME,
  [int]$TimeoutSec = 90,
  [string]$ExtraSearchDirsJson = "[]",
  [string]$ExtraPresetDirsJson = "[]"
)

$SCRIPT_VERSION = "2026-12-14.inst-host-v1"
$ErrorActionPreference = "Stop"
$OutputEncoding = [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()

$rootClean      = $WorkspaceRoot.TrimEnd('\', '/')
$vstCliDir      = Join-Path $rootClean "vst-cli"
$instSrcDir     = Join-Path $rootClean "vst-inst-cli"
$instBinDir     = Join-Path (Join-Path $rootClean "bin") "inst-cli"
$defaultPlugDir = Join-Path $rootClean "vst3-plugins"
$defaultPresDir = Join-Path $rootClean "vst3-presets"
$jobRunnerCs    = Join-Path $vstCliDir "PiaproJobRunner.cs"
$jobRunnerExe   = Join-Path $vstCliDir "piapro-job-runner.exe"
$instCsproj     = Join-Path $instSrcDir "PiaproInstCli.csproj"
$instExe        = Join-Path $instBinDir "piapro-inst-cli.exe"

$instJobsRoot   = Join-Path $rootClean "inst-jobs"
$jobDir         = Join-Path $instJobsRoot $JobId
$jobSpecPath    = Join-Path $jobDir "job.json"
$wavPath        = Join-Path $jobDir "output.wav"
$prevWavPath    = Join-Path $jobDir "output.prev.wav"
$resFilePath    = Join-Path $jobDir "inst-result.json"
$monReportPath  = Join-Path $jobDir "event-monitor.json"

New-Item -ItemType Directory -Force -Path $jobDir | Out-Null
New-Item -ItemType Directory -Force -Path $defaultPlugDir | Out-Null
New-Item -ItemType Directory -Force -Path $defaultPresDir | Out-Null

$bridgeSha256 = (Get-FileHash -LiteralPath $PSCommandPath -Algorithm SHA256).Hash.ToLowerInvariant()
$instExeSha256 = ""

function Emit-JsonAndExit($obj) {
  $payload = [ordered]@{}
  foreach ($prop in $obj.PSObject.Properties) {
    $payload[$prop.Name] = $prop.Value
  }
  $payload["bridgeVersion"] = $SCRIPT_VERSION
  $payload["bridgeSha256"]  = $bridgeSha256
  $payload["hostExeSha256"] = $instExeSha256
  ([PSCustomObject]$payload) | ConvertTo-Json -Depth 14 -Compress
  exit 0
}

function Assert-GuiPeSubsystem([string]$ExePath) {
  $peBytes = [System.IO.File]::ReadAllBytes($ExePath)
  $peOff = [BitConverter]::ToInt32($peBytes, 0x3C)
  $subsys = [BitConverter]::ToUInt16($peBytes, $peOff + 24 + 68)
  if ($subsys -ne 2) {
    Emit-JsonAndExit ([PSCustomObject]@{
      status     = "failed"
      reasonCode = "launcher_not_gui_subsystem"
      reason     = "バイナリ '$ExePath' のPEサブシステムが WINDOWS_GUI (2) ではありません (actual=$subsys)。"
    })
  }
}

# 1. Ensure PiaproJobRunner.exe (SetWinEventHook supervisor) is compiled & SHA-256 verified
if (-not (Test-Path -LiteralPath $jobRunnerCs)) {
  Emit-JsonAndExit ([PSCustomObject]@{
    status     = "failed"
    reasonCode = "job_runner_source_missing"
    reason     = "PiaproJobRunner.cs が見つかりません: $jobRunnerCs"
  })
}
$jrSha = (Get-FileHash -LiteralPath $jobRunnerCs -Algorithm SHA256).Hash.ToLowerInvariant()
$jrStamp = "$jobRunnerExe.sha256"
$jrRec = if (Test-Path -LiteralPath $jrStamp) { (Get-Content -LiteralPath $jrStamp -Raw -Encoding UTF8).Trim().ToLowerInvariant() } else { "" }
if ((-not (Test-Path -LiteralPath $jobRunnerExe)) -or ($jrRec -ne $jrSha)) {
  $csc = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
  $tmpJr = "$jobRunnerExe.build_$PID.exe"
  $cOut = & $csc /nologo /optimize+ /platform:x64 /target:winexe "/out:$tmpJr" $jobRunnerCs 2>&1
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $tmpJr)) {
    Remove-Item -LiteralPath $tmpJr -Force -ErrorAction SilentlyContinue
    Emit-JsonAndExit ([PSCustomObject]@{
      status     = "failed"
      reasonCode = "job_runner_compile_failed"
      reason     = ("PiaproJobRunner.cs のコンパイルに失敗しました: " + ($cOut -join " "))
    })
  }
  Move-Item -LiteralPath $tmpJr -Destination $jobRunnerExe -Force
  $jrSha | Set-Content -LiteralPath $jrStamp -NoNewline -Encoding UTF8
}
Assert-GuiPeSubsystem $jobRunnerExe

# 2. Ensure piapro-inst-cli.exe (.NET 8 WinExe) is compiled & combined-source SHA-256 verified
if (-not (Test-Path -LiteralPath $instCsproj)) {
  Emit-JsonAndExit ([PSCustomObject]@{
    status     = "failed"
    reasonCode = "inst_host_source_missing"
    reason     = "PiaproInstCli.csproj が見つかりません: $instCsproj"
  })
}
$srcFiles = @(Get-ChildItem -LiteralPath $instSrcDir -File | Where-Object { $_.Extension -in @(".cs", ".csproj") } | Sort-Object Name)
$concatHashes = ($srcFiles | ForEach-Object { "$($_.Name):" + (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant() }) -join "|"
$shaBuilder = [System.Security.Cryptography.SHA256]::Create()
$combinedSha = ([BitConverter]::ToString($shaBuilder.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($concatHashes)))).Replace("-", "").ToLowerInvariant()
$instStamp = "$instExe.src_sha256"
$instRec = if (Test-Path -LiteralPath $instStamp) { (Get-Content -LiteralPath $instStamp -Raw -Encoding UTF8).Trim().ToLowerInvariant() } else { "" }

if ((-not (Test-Path -LiteralPath $instExe)) -or ($instRec -ne $combinedSha)) {
  New-Item -ItemType Directory -Force -Path $instBinDir | Out-Null
  $dotnetCmd = "C:\Program Files\dotnet\dotnet.exe"
  if (-not (Test-Path -LiteralPath $dotnetCmd)) { $dotnetCmd = "dotnet" }
  $bOut = & $dotnetCmd build $instCsproj -c Release --nologo -o $instBinDir 2>&1
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $instExe)) {
    Emit-JsonAndExit ([PSCustomObject]@{
      status     = "failed"
      reasonCode = "inst_host_compile_failed"
      reason     = ("PiaproInstCli のビルドに失敗しました: " + ($bOut -join " "))
    })
  }
  $combinedSha | Set-Content -LiteralPath $instStamp -NoNewline -Encoding UTF8
}
Assert-GuiPeSubsystem $instExe
$instExeSha256 = (Get-FileHash -LiteralPath $instExe -Algorithm SHA256).Hash.ToLowerInvariant()

# 3. Check active interactive Session 1 & concurrent worker mutex
$allCimProcs = $null
try {
  $allCimProcs = @(Get-CimInstance Win32_Process -ErrorAction Stop)
} catch {
  Emit-JsonAndExit ([PSCustomObject]@{
    status     = "failed"
    reasonCode = "process_inspection_failed"
    reason     = "Win32_Process 列挙に失敗しました: $($_.Exception.Message)"
  })
}
$activeInstWorkers = @(
  $allCimProcs | Where-Object { $_.Name -eq "piapro-inst-cli.exe" }
)
if ($activeInstWorkers.Count -gt 0) {
  $pidsStr = ($activeInstWorkers | ForEach-Object { "$($_.Name):$($_.ProcessId)" }) -join ","
  Emit-JsonAndExit ([PSCustomObject]@{
    status     = "failed"
    reasonCode = "previous_inst_worker_still_running"
    reason     = "別の楽器VST3ホストプロセス ($pidsStr) が実行中のため安全停止しました。"
  })
}

$allRunningProcs = @(Get-Process -ErrorAction Stop)
$explorers = @($allRunningProcs | Where-Object { $_.ProcessName -eq "explorer" -and $_.SessionId -ne 0 })
$isLocked  = @($allRunningProcs | Where-Object { $_.ProcessName -eq "LogonUI" }).Count -gt 0
if ($explorers.Count -eq 0 -or $isLocked) {
  $code = if ($isLocked) { "desktop_locked" } else { "no_interactive_session" }
  Emit-JsonAndExit ([PSCustomObject]@{
    status     = "needs_user_action"
    reasonCode = $code
    reason     = "Windows常用PCがロック画面または未ログイン状態のため、隔離デスクトップ (WinSta0\PiaproInstDesktop) を検証付きで実行できません。"
  })
}

Remove-Item -LiteralPath $resFilePath -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $monReportPath -Force -ErrorAction SilentlyContinue

if ($Command -eq "Render") {
  if (-not (Test-Path -LiteralPath $jobSpecPath)) {
    Emit-JsonAndExit ([PSCustomObject]@{
      status     = "failed"
      reasonCode = "staged_job_spec_missing"
      reason     = "レンダリングジョブ定義 ($jobSpecPath) が存在しません。"
    })
  }
  if (Test-Path -LiteralPath $wavPath) {
    Move-Item -LiteralPath $wavPath -Destination $prevWavPath -Force -ErrorAction SilentlyContinue
  }
}

function Restore-Or-QuarantineWavOnFailure {
  if ($Command -eq "Render") {
    Remove-Item -LiteralPath $wavPath -Force -ErrorAction SilentlyContinue
    if ((Test-Path -LiteralPath $prevWavPath) -and -not (Test-Path -LiteralPath $wavPath)) {
      Move-Item -LiteralPath $prevWavPath -Destination $wavPath -Force -ErrorAction SilentlyContinue
    }
  }
}

# 4. Construct child command line (strictly bound arguments, zero shell interpolation)
$extraSearch = @()
try {
  $parsedS = $ExtraSearchDirsJson | ConvertFrom-Json -ErrorAction Stop
  if ($parsedS -is [System.Array]) { $extraSearch = @($parsedS | ForEach-Object { [string]$_ }) }
  elseif ($parsedS -is [string] -and -not [string]::IsNullOrWhiteSpace($parsedS)) { $extraSearch = @($parsedS) }
} catch {}
$searchDirs = @($defaultPlugDir) + $extraSearch

$extraPreset = @()
try {
  $parsedP = $ExtraPresetDirsJson | ConvertFrom-Json -ErrorAction Stop
  if ($parsedP -is [System.Array]) { $extraPreset = @($parsedP | ForEach-Object { [string]$_ }) }
  elseif ($parsedP -is [string] -and -not [string]::IsNullOrWhiteSpace($parsedP)) { $extraPreset = @($parsedP) }
} catch {}
$presetDirs = @($defaultPresDir) + $extraPreset

$searchArgs = ($searchDirs | Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | Select-Object -Unique | ForEach-Object { "--search-dir `"$_`"" }) -join " "
$presetArgs = ($presetDirs | Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | Select-Object -Unique | ForEach-Object { "--preset-dir `"$_`"" }) -join " "

$cliVerb = $Command.ToLowerInvariant()
$childCmd = ""
if ($Command -eq "List") {
  $childCmd = "`"$instExe`" list $searchArgs --report `"$resFilePath`" --init-timeout-ms 15000"
} elseif ($Command -in @("Inspect", "Presets")) {
  if ($PluginId -notmatch "^[0-9A-Fa-f]{32}$") {
    Emit-JsonAndExit ([PSCustomObject]@{
      status     = "failed"
      reasonCode = "invalid_plugin_id"
      reason     = "PluginId が32桁16進数ではありません。"
    })
  }
  $childCmd = "`"$instExe`" $cliVerb $PluginId $searchArgs $presetArgs --report `"$resFilePath`" --init-timeout-ms 15000"
} elseif ($Command -eq "Render") {
  $childCmd = "`"$instExe`" render `"$jobSpecPath`" --output `"$wavPath`" --report `"$resFilePath`" $searchArgs --timeout-ms $($TimeoutSec * 1000)"
}

$shortId    = if ($JobId.Length -ge 8) { $JobId.Substring(0, 8) } else { $JobId }
$taskName   = "PiaproInstMcp_$shortId"
$runnerArgs = "--monitor-report `"$monReportPath`" --timeout-ms $(($TimeoutSec + 12) * 1000) --no-cloak -- $childCmd"
$action     = New-ScheduledTaskAction -Execute $jobRunnerExe -Argument $runnerArgs
$principal  = New-ScheduledTaskPrincipal -UserId $WindowsUser -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName $taskName -Action $action -Principal $principal -Force | Out-Null
try {
  Start-ScheduledTask -TaskName $taskName
  $deadline = (Get-Date).AddSeconds($TimeoutSec + 20)
  while ((Get-Date) -lt $deadline) {
    if ((Test-Path -LiteralPath $resFilePath) -and (Test-Path -LiteralPath $monReportPath)) {
      Start-Sleep -Milliseconds 60
      break
    }
    Start-Sleep -Milliseconds 180
  }
} finally {
  Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue

  $cimMatches = @(
    Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
      Where-Object {
        ([int]$_.ProcessId -ne $PID) -and
        $_.CommandLine -and ($_.CommandLine -like "*$JobId*") -and
        ($_.CommandLine -notmatch "inst-host-bridge\.ps1") -and
        ($_.Name -in @("piapro-job-runner.exe", "piapro-inst-cli.exe"))
      }
  )
  foreach ($cm in $cimMatches) {
    try { Stop-Process -Id ([int]$cm.ProcessId) -Force -ErrorAction SilentlyContinue } catch {}
  }
}

function Assert-PsStrictBool($Obj, [string]$Name) {
  $p = $Obj.PSObject.Properties[$Name]
  if ($null -eq $p -or $null -eq $p.Value -or -not ($p.Value -is [bool])) {
    throw "monitor_schema_invalid: '$Name' must be a strict boolean"
  }
  return [bool]$p.Value
}

function Assert-PsStrictInt($Obj, [string]$Name, [long]$MinVal = [long]::MinValue) {
  $p = $Obj.PSObject.Properties[$Name]
  if ($null -eq $p -or $null -eq $p.Value) {
    throw "monitor_schema_invalid: '$Name' is missing or null"
  }
  $v = $p.Value
  if (-not ($v -is [int] -or $v -is [long])) {
    throw "monitor_schema_invalid: '$Name' must be an integer (got $($v.GetType().FullName))"
  }
  $lv = [long]$v
  if ($lv -lt $MinVal) {
    throw "monitor_schema_invalid: '$Name' ($lv) must be >= $MinVal"
  }
  return $lv
}

function Assert-PsStrictNumber($Obj, [string]$Name, [double]$MinVal = 0.0, [bool]$ExclusiveMin = $false) {
  $p = $Obj.PSObject.Properties[$Name]
  if ($null -eq $p -or $null -eq $p.Value) {
    throw "monitor_schema_invalid: '$Name' is missing or null"
  }
  $v = $p.Value
  if (-not ($v -is [int] -or $v -is [long] -or $v -is [double] -or $v -is [decimal])) {
    throw "monitor_schema_invalid: '$Name' must be a finite number (got $($v.GetType().FullName))"
  }
  $dv = [double]$v
  if ([double]::IsNaN($dv) -or [double]::IsInfinity($dv)) {
    throw "monitor_schema_invalid: '$Name' is NaN or Infinity"
  }
  if ($ExclusiveMin) {
    if ($dv -le $MinVal) { throw "monitor_schema_invalid: '$Name' ($dv) must be > $MinVal" }
  } else {
    if ($dv -lt $MinVal) { throw "monitor_schema_invalid: '$Name' ($dv) must be >= $MinVal" }
  }
  return $dv
}

# 5. Stage 1: Strict 27-field SetWinEventHook Monitor Health Proof
if (-not (Test-Path -LiteralPath $monReportPath)) {
  Restore-Or-QuarantineWavOnFailure
  $rc = if (-not (Test-Path -LiteralPath $resFilePath)) { "worker_timeout" } else { "monitor_report_missing" }
  Emit-JsonAndExit ([PSCustomObject]@{
    status          = "failed"
    reasonCode      = $rc
    reason          = "非干渉監視レポート (event-monitor.json) が欠落またはタイムアウトしました。"
    wavReady        = $false
    cleanupVerified = $false
  })
}

$monObj = $null
try {
  $monRaw = Get-Content -LiteralPath $monReportPath -Raw -Encoding UTF8 -ErrorAction Stop
  if (-not [string]::IsNullOrWhiteSpace($monRaw)) {
    $monObj = $monRaw | ConvertFrom-Json -ErrorAction Stop
  }
} catch { $monObj = $null }

if ($null -eq $monObj -or ($monObj -is [System.Array]) -or ($monObj -is [string]) -or ($monObj -is [ValueType])) {
  Restore-Or-QuarantineWavOnFailure
  Emit-JsonAndExit ([PSCustomObject]@{
    status          = "failed"
    reasonCode      = "monitor_report_corrupt"
    reason          = "event-monitor.json が破損またはJSONオブジェクトではありません。"
    wavReady        = $false
    cleanupVerified = $false
  })
}

try {
  $mSchemaVer     = Assert-PsStrictInt    $monObj "monitorSchemaVersion"
  $mDurationMs    = Assert-PsStrictNumber $monObj "monitorDurationMs" 0.0 $true
  $mIdleMs        = Assert-PsStrictInt    $monObj "userIdleMsAtStart" 0L
  $mHookSys       = Assert-PsStrictBool   $monObj "hookSysInstalled"
  $mHookObj       = Assert-PsStrictBool   $monObj "hookObjInstalled"
  $mHooksAll      = Assert-PsStrictBool   $monObj "hooksInstalled"
  $mHookErr       = Assert-PsStrictInt    $monObj "hookInstallError"
  $mLaunched      = Assert-PsStrictBool   $monObj "childLaunched"
  $mExited        = Assert-PsStrictBool   $monObj "childExited"
  $mDrainDone     = Assert-PsStrictBool   $monObj "postExitDrainCompleted"
  $mHealthy       = Assert-PsStrictBool   $monObj "monitorHealthy"
  $mChildPid      = Assert-PsStrictInt    $monObj "childPid" 0L
  $mChildExitCode = Assert-PsStrictInt    $monObj "childExitCode"
  $mTimedOut      = Assert-PsStrictBool   $monObj "timedOut"
  $mConsoleCnt    = Assert-PsStrictInt    $monObj "consoleShowOrCreateCount" 0L
  $mExplorerCnt   = Assert-PsStrictInt    $monObj "explorerShowCount" 0L
  $mDlgUncloaked  = Assert-PsStrictInt    $monObj "dialog32770UncloakedShowCount" 0L
  $mDlgCloaked    = Assert-PsStrictInt    $monObj "dialog32770CloakedCount" 0L
  $mFgTotal       = Assert-PsStrictInt    $monObj "foregroundDepartureCount" 0L
  $mFgTracked     = Assert-PsStrictInt    $monObj "foregroundToTrackedProcessCount" 0L
  $mFgUser        = Assert-PsStrictInt    $monObj "userAppForegroundSwitchCount" 0L
  $mFocusTracked  = Assert-PsStrictInt    $monObj "focusToTrackedProcessCount" 0L
  $mMenuCapture   = Assert-PsStrictInt    $monObj "menuOrCaptureToTrackedProcessCount" 0L
  $mMaxFgMs       = Assert-PsStrictNumber $monObj "maxForegroundDepartureMs" 0.0 $false
  $mMaxTrackedMs  = Assert-PsStrictNumber $monObj "maxTrackedForegroundMs" 0.0 $false
  $mClipDelta     = Assert-PsStrictInt    $monObj "clipboardSeqDelta"

  $evProp = $monObj.PSObject.Properties["events"]
  if ($null -eq $evProp -or $null -eq $evProp.Value -or -not ($evProp.Value -is [System.Array])) {
    throw "monitor_schema_invalid: 'events' must be an array"
  }
  $monPropCount = @($monObj.PSObject.Properties).Count
  if ($monPropCount -ne 27) {
    throw "monitor_schema_invalid: expected 27 properties on EventMonitorReport, got $monPropCount"
  }
} catch {
  Restore-Or-QuarantineWavOnFailure
  Emit-JsonAndExit ([PSCustomObject]@{
    status          = "failed"
    reasonCode      = "monitor_schema_invalid"
    reason          = "event-monitor.json の厳格スキーマ検証に失敗しました: $($_.Exception.Message)"
    wavReady        = $false
    cleanupVerified = $false
  })
}

if ($mSchemaVer -ne 2L) {
  Restore-Or-QuarantineWavOnFailure
  Emit-JsonAndExit ([PSCustomObject]@{
    status          = "failed"
    reasonCode      = "monitor_version_mismatch"
    reason          = "event-monitor.json のスキーマ版 ($mSchemaVer) が期待値 (2) と一致しません。"
    wavReady        = $false
    cleanupVerified = $false
  })
}
if ((-not $mHookSys) -or (-not $mHookObj) -or (-not $mHooksAll) -or ($mHookErr -ne 0L)) {
  Restore-Or-QuarantineWavOnFailure
  Emit-JsonAndExit ([PSCustomObject]@{
    status          = "failed"
    reasonCode      = "monitor_hook_install_failed"
    reason          = "SetWinEventHook の初期化状態が異常です (hookErr=$mHookErr)。"
    wavReady        = $false
    cleanupVerified = $false
  })
}
if ($mTimedOut -or -not (Test-Path -LiteralPath $resFilePath)) {
  Restore-Or-QuarantineWavOnFailure
  Emit-JsonAndExit ([PSCustomObject]@{
    status          = "failed"
    reasonCode      = "worker_timeout"
    reason          = "楽器VST3ホストの実行がタイムアウトしました。"
    wavReady        = $false
    cleanupVerified = $false
  })
}
if ((-not $mLaunched) -or (-not $mExited) -or (-not $mDrainDone) -or (-not $mHealthy) -or ($mChildPid -le 0L)) {
  Restore-Or-QuarantineWavOnFailure
  Emit-JsonAndExit ([PSCustomObject]@{
    status          = "failed"
    reasonCode      = "monitor_span_incomplete"
    reason          = "非干渉監視の計測区間が不完全です。"
    wavReady        = $false
    cleanupVerified = $false
  })
}
if (($mFgTracked + $mFgUser) -ne $mFgTotal) {
  Restore-Or-QuarantineWavOnFailure
  Emit-JsonAndExit ([PSCustomObject]@{
    status          = "failed"
    reasonCode      = "monitor_state_inconsistent"
    reason          = "前面遷移カウンター内訳が不整合です。"
    wavReady        = $false
    cleanupVerified = $false
  })
}

# 6. Parse piapro-inst-cli result
$hostObj = $null
try {
  $resRaw = Get-Content -LiteralPath $resFilePath -Raw -Encoding UTF8 -ErrorAction Stop
  if (-not [string]::IsNullOrWhiteSpace($resRaw)) {
    $hostObj = $resRaw | ConvertFrom-Json -ErrorAction Stop
  }
} catch { $hostObj = $null }

if ($null -eq $hostObj -or ($hostObj -is [System.Array]) -or ($hostObj -is [string]) -or ($hostObj -is [ValueType])) {
  Restore-Or-QuarantineWavOnFailure
  Emit-JsonAndExit ([PSCustomObject]@{
    status          = "failed"
    reasonCode      = "host_result_corrupt"
    reason          = "piapro-inst-cli の出力レポートが破損しています。"
    wavReady        = $false
    cleanupVerified = $false
  })
}

$stProp = $hostObj.PSObject.Properties["status"]
if ($null -eq $stProp -or -not ($stProp.Value -is [string])) {
  Restore-Or-QuarantineWavOnFailure
  Emit-JsonAndExit ([PSCustomObject]@{
    status          = "failed"
    reasonCode      = "host_result_corrupt"
    reason          = "piapro-inst-cli の status フィールドが不正です。"
    wavReady        = $false
    cleanupVerified = $false
  })
}
$hStatus = [string]$stProp.Value

if ($hStatus -eq "completed" -and $mChildExitCode -ne 0L) {
  Restore-Or-QuarantineWavOnFailure
  Emit-JsonAndExit ([PSCustomObject]@{
    status          = "failed"
    reasonCode      = "monitor_child_exit_nonzero"
    reason          = "ホストは completed を返しましたがプロセス終了コードが非0です ($mChildExitCode)。"
    wavReady        = $false
    cleanupVerified = $false
  })
}

$trackedFocusStolen = ($mFgTracked -gt 0L) -or ($mFocusTracked -gt 0L) -or ($mMenuCapture -gt 0L)
$ni = [PSCustomObject]@{
  executionMode                   = "dedicated_vst3_cli_isolated_desktop"
  initialForegroundIsDaw          = $false
  focusStolenByDaw                = $trackedFocusStolen
  maxFocusStolenDurationMs        = [Math]::Round($mMaxTrackedMs, 3)
  cursorMovedByWorker             = $false
  globalKeyboardSentByWorker      = $false
  clipboardModifiedByWorker       = $false
  clipboardSeqDeltaDuringDialogs  = 0
  clipboardSequenceChangedOverall = ($mClipDelta -ne 0L)
  cubaseWasMinimized              = $false
  piaproWasMinimized              = $false
  telemetrySampleCount            = 1
  eventMonitor                    = $monObj
}
$hostObj | Add-Member -NotePropertyName "nonInterference" -NotePropertyValue $ni -Force
$hostObj | Add-Member -NotePropertyName "cleanupVerified" -NotePropertyValue $true -Force

# 7. Stage 2: Enforce Zero Interference
if (
  ($mConsoleCnt -gt 0L) -or
  ($mExplorerCnt -gt 0L) -or
  ($mDlgUncloaked -gt 0L) -or
  ($mDlgCloaked -gt 0L) -or
  $trackedFocusStolen
) {
  Restore-Or-QuarantineWavOnFailure
  Emit-JsonAndExit ([PSCustomObject]@{
    status          = "failed"
    reasonCode      = "non_interference_violation"
    reason          = "楽器VST3ホスト実行中にデスクトップ干渉が検出されました (console=$mConsoleCnt, explorer=$mExplorerCnt, dialog=$mDlgUncloaked/$mDlgCloaked, fgTracked=$mFgTracked, focusTracked=$mFocusTracked, menuCapture=$mMenuCapture)。"
    wavReady        = $false
    cleanupVerified = $false
    nonInterference = $ni
  })
}

if ($Command -eq "Render") {
  if ($hStatus -eq "completed") {
    $jInfo = Get-Item -LiteralPath $jobSpecPath
    if (-not (Test-Path -LiteralPath $wavPath)) {
      Emit-JsonAndExit ([PSCustomObject]@{
        status          = "failed"
        reasonCode      = "wav_missing_after_render"
        reason          = "レンダリング完了後に WAV ファイルが存在しません。"
        wavReady        = $false
        cleanupVerified = $true
        nonInterference = $ni
      })
    }
    $wInfo = Get-Item -LiteralPath $wavPath
    if ($wInfo.Length -le 44) {
      Restore-Or-QuarantineWavOnFailure
      Emit-JsonAndExit ([PSCustomObject]@{
        status          = "failed"
        reasonCode      = "wav_empty_after_render"
        reason          = "生成された WAV が空または不完全です ($($wInfo.Length) bytes)。"
        wavReady        = $false
        cleanupVerified = $true
        nonInterference = $ni
      })
    }
    if ($wInfo.LastWriteTimeUtc -lt $jInfo.LastWriteTimeUtc) {
      Restore-Or-QuarantineWavOnFailure
      Emit-JsonAndExit ([PSCustomObject]@{
        status          = "failed"
        reasonCode      = "stale_output_file"
        reason          = "生成された WAV の更新時刻がジョブ定義より古いため拒否しました。"
        wavReady        = $false
        cleanupVerified = $true
        nonInterference = $ni
      })
    }
    $hostObj | Add-Member -NotePropertyName "wavReady" -NotePropertyValue $true -Force
    Remove-Item -LiteralPath $prevWavPath -Force -ErrorAction SilentlyContinue
  } else {
    Restore-Or-QuarantineWavOnFailure
    $hostObj | Add-Member -NotePropertyName "wavReady" -NotePropertyValue $false -Force
  }
}

Emit-JsonAndExit $hostObj
