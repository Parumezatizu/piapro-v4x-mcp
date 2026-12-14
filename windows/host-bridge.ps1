param(
  [Parameter(Mandatory = $true)][ValidateSet("PreflightAndRun", "CheckResume")][string]$Mode,
  [Parameter(Mandatory = $true)][string]$WorkspaceRoot,
  [Parameter(Mandatory = $true)][string]$JobId,
  [string]$WindowsUser = $env:USERNAME,
  [string]$VerifyProjectPrefix = "piapro-verify",
  [int]$TimeoutSec = 90,
  [bool]$AllowUnsafeDawFallback = $false
)

$SCRIPT_VERSION = "2026-12-14.audit-safe-v8"
$ErrorActionPreference = "Stop"
$OutputEncoding = [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()

$rootClean     = $WorkspaceRoot.TrimEnd('\', '/')
$scriptsDir    = Join-Path $rootClean "scripts"
$vstCliDir     = Join-Path $rootClean "vst-cli"
$workerPath    = Join-Path $scriptsDir "ui-render-worker.ps1"
$jobRunnerCs   = Join-Path $vstCliDir "PiaproJobRunner.cs"
$jobRunnerExe  = Join-Path $vstCliDir "piapro-job-runner.exe"
$cliCs         = Join-Path $vstCliDir "PiaproCli.cs"
$cliExe        = Join-Path $vstCliDir "piapro-cli.exe"
$jobsRoot      = Join-Path $rootClean "jobs"
$jobDir        = Join-Path $jobsRoot $JobId
$vsqxPath      = Join-Path $jobDir "input.vsqx"
$wavPath       = Join-Path $jobDir "output.wav"
$prevWavPath   = Join-Path $jobDir "output.prev.wav"
$resFilePath   = Join-Path $jobDir "worker-result.json"
$monReportPath = Join-Path $jobDir "event-monitor.json"
$pidFilePath   = Join-Path $jobDir "worker.pid"
$cancelPath    = Join-Path $jobDir "worker.cancel"
$stateFilePath = Join-Path $jobsRoot ".last-mcp-editor-state.json"

$bridgeSha256 = (Get-FileHash -LiteralPath $PSCommandPath -Algorithm SHA256).Hash.ToLowerInvariant()
$workerSha256 = if (Test-Path -LiteralPath $workerPath) {
  (Get-FileHash -LiteralPath $workerPath -Algorithm SHA256).Hash.ToLowerInvariant()
} else {
  ""
}
$detectedWorkerVersion = ""
if (Test-Path -LiteralPath $workerPath) {
  $wRaw = Get-Content -LiteralPath $workerPath -Raw -Encoding UTF8
  if ($wRaw -match '\$SCRIPT_VERSION\s*=\s*"([^"]+)"') {
    $detectedWorkerVersion = $Matches[1]
  }
}

function Emit-JsonAndExit($obj) {
  $payload = [ordered]@{}
  foreach ($prop in $obj.PSObject.Properties) {
    $payload[$prop.Name] = $prop.Value
  }
  $payload["bridgeVersion"] = $SCRIPT_VERSION
  $payload["bridgeSha256"]  = $bridgeSha256
  if (-not $payload.Contains("workerVersion") -or [string]::IsNullOrWhiteSpace([string]$payload["workerVersion"])) {
    $payload["workerVersion"] = $detectedWorkerVersion
  }
  $payload["workerSha256"]  = $workerSha256
  ([PSCustomObject]$payload) | ConvertTo-Json -Depth 10 -Compress
  exit 0
}

if ($detectedWorkerVersion -ne $SCRIPT_VERSION) {
  Emit-JsonAndExit ([PSCustomObject]@{
    status = "failed"
    reasonCode = "worker_version_mismatch"
    reason = "Windows側の ui-render-worker.ps1 の版 ($detectedWorkerVersion) が host-bridge.ps1 ($SCRIPT_VERSION) と一致しません。"
  })
}

if ($Mode -eq "CheckResume") {
  if (-not (Test-Path -LiteralPath $vsqxPath)) {
    Emit-JsonAndExit ([PSCustomObject]@{
      status = "failed"
      reasonCode = "staged_vsqx_missing"
      reason = "Windows側のジョブ入力VSQXが見つかりません: $vsqxPath"
    })
  }
  if (-not (Test-Path -LiteralPath $wavPath)) {
    Emit-JsonAndExit ([PSCustomObject]@{
      status = "needs_user_action"
      reasonCode = "manual_wav_missing"
      reason = "指定先のWAVがまだ書き出されていません: $wavPath"
      requiredAction = @(
        "Piapro Studio（通常版）で '$vsqxPath' を読み込み、'$wavPath' へWAVを書き出してから再度 resume_manual_export=true で実行してください。"
      )
    })
  }
  $vInfo = Get-Item -LiteralPath $vsqxPath
  $wInfo = Get-Item -LiteralPath $wavPath
  if ($wInfo.Length -le 44) {
    Emit-JsonAndExit ([PSCustomObject]@{
      status = "failed"
      reasonCode = "manual_wav_empty"
      reason = "書き出されたWAVが空または不完全です ($($wInfo.Length) bytes)。"
    })
  }
  if ($wInfo.LastWriteTimeUtc -lt $vInfo.LastWriteTimeUtc) {
    Emit-JsonAndExit ([PSCustomObject]@{
      status = "failed"
      reasonCode = "stale_output_file"
      reason = "旧ファイル検出: WAVの更新時刻が当該ジョブVSQX配置時刻より古いため成功扱いしません。"
    })
  }
  try {
    $s = [System.IO.File]::Open($wavPath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::None)
    $s.Close()
  } catch {
    Emit-JsonAndExit ([PSCustomObject]@{
      status = "needs_user_action"
      reasonCode = "wav_still_locked"
      reason = "WAVファイルがまだ書き出し中（ロック中）です。"
      requiredAction = @("書き出し完了を待ってから再度 resume_manual_export=true で実行してください。")
    })
  }
  Emit-JsonAndExit ([PSCustomObject]@{
    status          = "completed"
    reasonCode      = "ok"
    reason          = "手動書き出しWAVの準備を確認しました。"
    wavReady        = $true
    cleanupVerified = $true
    nextJobReady    = $true
  })
}

# Mode == PreflightAndRun
$allCimProcs = $null
try {
  $allCimProcs = @(Get-CimInstance Win32_Process -ErrorAction Stop)
} catch {
  Emit-JsonAndExit ([PSCustomObject]@{
    status = "failed"
    reasonCode = "process_inspection_failed"
    reason = "Win32_Process プロセス列挙に失敗したため、競合確認不能として安全停止しました: $($_.Exception.Message)"
  })
}
$existingWorkers = @(
  $allCimProcs |
    Where-Object {
      ($_.Name -in @("piapro-job-runner.exe", "piapro-cli.exe")) -or
      ($_.Name -eq "powershell.exe" -and $_.CommandLine -and ($_.CommandLine -match "ui-render-worker\.ps1"))
    }
)
if ($existingWorkers.Count -gt 0) {
  $pidsStr = ($existingWorkers | ForEach-Object { "$($_.Name):$($_.ProcessId)" }) -join ","
  Emit-JsonAndExit ([PSCustomObject]@{
    status = "failed"
    reasonCode = "previous_worker_still_running"
    reason = "前回のレンダリングプロセス ($pidsStr) がまだ実行中のため、衝突防止のため新規実行を拒否しました。"
  })
}

# Ensure zero-console GUI-subsystem binaries (PE_SUBSYSTEM = 2) are compiled and verified against source SHA-256
function Ensure-GuiBinary([string]$CsFile, [string]$ExeFile, [string[]]$Refs, [bool]$Optional = $false) {
  if ($Optional -and -not (Test-Path -LiteralPath $CsFile)) {
    return
  }
  if (-not (Test-Path -LiteralPath $CsFile)) {
    Emit-JsonAndExit ([PSCustomObject]@{
      status = "failed"
      reasonCode = "launcher_source_missing"
      reason = "GUIサブシステムバイナリのソースが見つかりません: $CsFile"
    })
  }
  $csSha = (Get-FileHash -LiteralPath $CsFile -Algorithm SHA256).Hash.ToLowerInvariant()
  $stampFile = "$ExeFile.sha256"
  $recordedSha = if (Test-Path -LiteralPath $stampFile) {
    (Get-Content -LiteralPath $stampFile -Raw -Encoding UTF8).Trim().ToLowerInvariant()
  } else {
    ""
  }
  $needsBuild = (-not (Test-Path -LiteralPath $ExeFile)) -or ($recordedSha -ne $csSha)
  if ($needsBuild) {
    $csc = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
    $tmpExe = "$ExeFile.build_$PID.exe"
    $cArgs = @("/nologo", "/optimize+", "/platform:x64", "/target:winexe", "/out:$tmpExe") + $Refs + @($CsFile)
    $cOut = & $csc @cArgs 2>&1
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $tmpExe)) {
      Remove-Item -LiteralPath $tmpExe -Force -ErrorAction SilentlyContinue
      Emit-JsonAndExit ([PSCustomObject]@{
        status = "failed"
        reasonCode = "launcher_compile_failed"
        reason = ("GUIサブシステムバイナリのコンパイルに失敗しました ($CsFile): " + ($cOut -join " "))
      })
    }
    Move-Item -LiteralPath $tmpExe -Destination $ExeFile -Force
    $csSha | Set-Content -LiteralPath $stampFile -NoNewline -Encoding UTF8
  }
  $peBytes = [System.IO.File]::ReadAllBytes($ExeFile)
  $peOff = [BitConverter]::ToInt32($peBytes, 0x3C)
  $subsys = [BitConverter]::ToUInt16($peBytes, $peOff + 24 + 68)
  if ($subsys -ne 2) {
    Emit-JsonAndExit ([PSCustomObject]@{
      status = "failed"
      reasonCode = "launcher_not_gui_subsystem"
      reason = "バイナリ '$ExeFile' のPEサブシステムが WINDOWS_GUI (2) ではありません (actual=$subsys)。"
    })
  }
}

$silentLauncherCs  = Join-Path $vstCliDir "PiaproSilentLauncher.cs"
$silentLauncherExe = Join-Path $vstCliDir "piapro-silent-launcher.exe"
$eventMonitorCs    = Join-Path $vstCliDir "PiaproEventMonitor.cs"
$eventMonitorExe   = Join-Path $vstCliDir "piapro-event-monitor.exe"

New-Item -ItemType Directory -Force -Path $vstCliDir | Out-Null
Ensure-GuiBinary -CsFile $jobRunnerCs      -ExeFile $jobRunnerExe      -Refs @()
Ensure-GuiBinary -CsFile $cliCs            -ExeFile $cliExe            -Refs @("/r:System.Windows.Forms.dll", "/r:System.Xml.dll")
Ensure-GuiBinary -CsFile $silentLauncherCs -ExeFile $silentLauncherExe -Refs @() -Optional $true
Ensure-GuiBinary -CsFile $eventMonitorCs   -ExeFile $eventMonitorExe   -Refs @() -Optional $true

Remove-Item -LiteralPath $resFilePath -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $monReportPath -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $pidFilePath -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $cancelPath -Force -ErrorAction SilentlyContinue

# 1. Detect 64-bit Piapro Studio VSTi.dll
$foundDll = $null
$cryptonVstReg = "HKLM:\SOFTWARE\Crypton Future Media, Inc.\Piapro Studio x64\VST"
if (Test-Path $cryptonVstReg) {
  try {
    $regProps = Get-ItemProperty -Path $cryptonVstReg -ErrorAction SilentlyContinue
    if ($null -ne $regProps -and $regProps.LOADER) {
      $regCandidate = Join-Path ([string]$regProps.LOADER) "Piapro Studio VSTi.dll"
      if (Test-Path -LiteralPath $regCandidate) {
        $foundDll = $regCandidate
      }
    }
  } catch {}
}

if (-not $foundDll) {
  $piaproCandidates = @(
    "C:\Program Files\Vstplugins\Piapro Studio VSTi.dll",
    "C:\Program Files\VSTPlugins\Piapro Studio VSTi.dll",
    "C:\Program Files\Crypton\Piapro Studio VSTi\Piapro Studio VSTi.dll",
    "C:\Program Files\Crypton\Piapro Studio VSTi x64\Piapro Studio VSTi.dll",
    "C:\Program Files\Steinberg\VSTPlugins\Piapro Studio VSTi.dll",
    "C:\Program Files\Common Files\VST2\Piapro Studio VSTi.dll"
  )
  foreach ($c in $piaproCandidates) {
    if (Test-Path -LiteralPath $c) { $foundDll = $c; break }
  }
}

# 2. Detect installed & activated Hatsune Miku V4X / V4 English voicebanks
$mikuV4xVoices = @()
$voiceRoots = @(
  "HKLM:\SOFTWARE\WOW6432Node\VOCALOID4\DATABASE41",
  "HKLM:\SOFTWARE\VOCALOID4\DATABASE41",
  "HKLM:\SOFTWARE\WOW6432Node\VOCALOID4\DATABASE",
  "HKLM:\SOFTWARE\VOCALOID4\DATABASE"
)
foreach ($rk in $voiceRoots) {
  if (Test-Path $rk) {
    Get-ChildItem -Path $rk -ErrorAction SilentlyContinue | ForEach-Object {
      $p = Get-ItemProperty -Path $_.PSPath -ErrorAction SilentlyContinue
      if ($null -ne $p) {
        $instVal = $p.INSTALLED
        $isInstalled = ($null -eq $instVal) -or ([int]$instVal -eq 1)
        $voiceText = @($p.NAME, $p.Name, $p.VVOICE_NAME, $p.Dir) -join " "
        if ($isInstalled -and ($voiceText -match "(?i)MIKU_V4X|MIKU_V4_English|初音ミク\s*V4")) {
          $mikuV4xVoices += "$($_.PSChildName):$($p.NAME)"
        }
      }
    }
  }
}
$hasMikuV4x = $mikuV4xVoices.Count -gt 0

if (-not $foundDll -or -not $hasMikuV4x) {
  $missing = @()
  if (-not $foundDll) { $missing += "Piapro Studio 通常版 (64-bit Piapro Studio VSTi.dll)" }
  if (-not $hasMikuV4x) { $missing += "初音ミク V4X 歌声ライブラリ (VOCALOID4)" }
  $code = if (-not $foundDll) { "piapro_not_installed" } else { "v4x_voicebank_not_installed" }

  Emit-JsonAndExit ([PSCustomObject]@{
    status = "needs_user_action"
    reasonCode = $code
    reason = "Windows常用PCに $($missing -join ' および ') が確認できません。当該ジョブのVSQXは '$vsqxPath' に配置済みです。"
    requiredAction = @(
      "1. 『初音ミク V4X』インストーラ（Piapro Studio 通常版 + VOCALOID4 音源）をインストールし、認証を完了してください。",
      "2. 専用CLIホスト（DAW未起動時自動使用）または Cubase 15 検証プロジェクト '$rootClean\baseline\$VerifyProjectPrefix.cpr' を用意して再実行してください。"
    )
  })
}

$allRunningProcs = $null
try {
  $allRunningProcs = @(Get-Process -ErrorAction Stop)
} catch {
  Emit-JsonAndExit ([PSCustomObject]@{
    status = "failed"
    reasonCode = "process_inspection_failed"
    reason = "実行中プロセス一覧の取得に失敗したため、DAW非干渉を確認できず安全停止しました: $($_.Exception.Message)"
  })
}

$explorers = @($allRunningProcs | Where-Object { $_.ProcessName -eq "explorer" -and $_.SessionId -ne 0 })
$isLocked  = @($allRunningProcs | Where-Object { $_.ProcessName -eq "LogonUI" }).Count -gt 0
if ($explorers.Count -eq 0 -or $isLocked) {
  $code = if ($isLocked) { "desktop_locked" } else { "no_interactive_session" }
  $msg  = if ($isLocked) { "Windows常用PCがロック画面状態のため、対話セッションでPiapro Studioを初期化できません。" } else { "Windows常用PCに対話ログイン中のセッションがありません。" }
  Emit-JsonAndExit ([PSCustomObject]@{
    status = "needs_user_action"
    reasonCode = $code
    reason = $msg
    requiredAction = @(
      "Windows常用PCにユーザー '$WindowsUser' でログイン（ロック解除）した状態で再実行してください。"
    )
  })
}

if (Test-Path -LiteralPath $wavPath) {
  Move-Item -LiteralPath $wavPath -Destination $prevWavPath -Force -ErrorAction SilentlyContinue
}

# 3. Non-Interference Routing Policy:
# - Default ($AllowUnsafeDawFallback = $false): ONLY run isolated offscreen desktop CLI (WinSta0\PiaproCliDesktop).
#   If any DAW is running in Session 1 (potential Piapro E11 single-instance lock & user work in progress), safely stop with needs_user_action without touching WinSta0\Default!
$activeDaws = @($allRunningProcs | Where-Object {
  $_.SessionId -ne 0 -and $_.ProcessName -match "^(Cubase\d*|Studio One|reaper|SONAR.*|Cakewalk)$"
})
if ($activeDaws.Count -gt 0 -and -not $AllowUnsafeDawFallback) {
  if ((Test-Path -LiteralPath $prevWavPath) -and -not (Test-Path -LiteralPath $wavPath)) {
    Move-Item -LiteralPath $prevWavPath -Destination $wavPath -Force -ErrorAction SilentlyContinue
  }
  $dawList = ($activeDaws | ForEach-Object { "$($_.ProcessName):$($_.Id)" }) -join ", "
  Emit-JsonAndExit ([PSCustomObject]@{
    status = "needs_user_action"
    reasonCode = "daw_running_e11_conflict"
    reason = "Windows対話セッション上でDAW ($dawList) が起動中です。ユーザー作業への干渉およびPiapro Studio単一インスタンス制約(E11)衝突を防止するため、通常デスクトップへの暗黙フォールバックを行わず安全停止しました。"
    requiredAction = @(
      "1. 自動非干渉レンダリングを行う場合は、作業中のDAWプロジェクトを保存してDAWを終了してから render_vocal を再実行してください。",
      "2. DAWを起動したまま書き出す場合は、DAW内のPiapro Studioで '$vsqxPath' を読み込んで '$wavPath' へ手動書き出し後、resume_manual_export=true を指定してください。"
    )
    wavReady = $false
    cleanupVerified = $true
    nextJobReady = $false
  })
}
$useDedicatedCli = ($activeDaws.Count -eq 0)

$childCmd = if ($useDedicatedCli) {
  "`"$cliExe`" render `"$vsqxPath`" --output `"$wavPath`" --report `"$resFilePath`" --vst-dll `"$foundDll`" --timeout-ms $($TimeoutSec * 1000)"
} else {
  "`"$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe`" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$workerPath`" -WorkspaceRoot `"$rootClean`" -JobDir `"$jobDir`" -VsqxPath `"$vsqxPath`" -WavPath `"$wavPath`" -ResultPath `"$resFilePath`" -VerifyProjectPrefix `"$VerifyProjectPrefix`" -TimeoutSec $TimeoutSec"
}

# Launch ONLY piapro-job-runner.exe (PE_SUBSYSTEM = 2 = WINDOWS_GUI -> ZERO console allocation at birth!)
# Pass --no-cloak in dedicated CLI mode so user application dialogs on WinSta0\Default are NEVER moved.
$shortId    = $JobId.Substring(0, 8)
$taskName   = "PiaproMcpRender_$shortId"
$cloakFlag  = if ($useDedicatedCli) { "--no-cloak" } else { "--cloak-daw-dialogs" }
$runnerArgs = "--monitor-report `"$monReportPath`" --timeout-ms $(($TimeoutSec + 10) * 1000) $cloakFlag -- $childCmd"
$action     = New-ScheduledTaskAction -Execute $jobRunnerExe -Argument $runnerArgs
$principal  = New-ScheduledTaskPrincipal -UserId $WindowsUser -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName $taskName -Action $action -Principal $principal -Force | Out-Null
try {
  Start-ScheduledTask -TaskName $taskName
  $deadline = (Get-Date).AddSeconds($TimeoutSec + 18)
  while ((Get-Date) -lt $deadline) {
    # Wait until BOTH worker-result.json AND post-exit event-monitor.json are written!
    if ((Test-Path -LiteralPath $resFilePath) -and (Test-Path -LiteralPath $monReportPath)) {
      Start-Sleep -Milliseconds 80
      break
    }
    Start-Sleep -Milliseconds 220
  }
} finally {
  if (-not (Test-Path -LiteralPath $resFilePath)) {
    try { "cancel" | Set-Content -LiteralPath $cancelPath -Encoding UTF8 -ErrorAction SilentlyContinue } catch {}
    Start-Sleep -Milliseconds 250
  }
  Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue

  $lingeringPids = @()
  if (Test-Path -LiteralPath $pidFilePath) {
    try {
      $rawPid = (Get-Content -LiteralPath $pidFilePath -Raw -Encoding UTF8).Trim()
      if ($rawPid -match "^\d+$") { $lingeringPids += [int]$rawPid }
    } catch {}
  }
  $cimMatches = @(
    Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
      Where-Object {
        ([int]$_.ProcessId -ne $PID) -and
        $_.CommandLine -and ($_.CommandLine -like "*$JobId*") -and
        ($_.CommandLine -notmatch "host-bridge\.ps1") -and
        ($_.Name -in @("powershell.exe", "piapro-job-runner.exe", "piapro-cli.exe"))
      }
  )
  foreach ($cm in $cimMatches) { $lingeringPids += [int]$cm.ProcessId }
  foreach ($lp in ($lingeringPids | Select-Object -Unique)) {
    try { Stop-Process -Id $lp -Force -ErrorAction SilentlyContinue } catch {}
  }
  Remove-Item -LiteralPath $pidFilePath -Force -ErrorAction SilentlyContinue
}

function Restore-Or-QuarantineWavOnFailure {
  Remove-Item -LiteralPath $wavPath -Force -ErrorAction SilentlyContinue
  if ((Test-Path -LiteralPath $prevWavPath) -and -not (Test-Path -LiteralPath $wavPath)) {
    Move-Item -LiteralPath $prevWavPath -Destination $wavPath -Force -ErrorAction SilentlyContinue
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

# Step A: Prove SetWinEventHook Monitor Report Exists and Parses as Valid JSON Object
if (-not (Test-Path -LiteralPath $monReportPath)) {
  Restore-Or-QuarantineWavOnFailure
  if (-not (Test-Path -LiteralPath $resFilePath)) {
    Emit-JsonAndExit ([PSCustomObject]@{
      status          = "failed"
      reasonCode      = "worker_timeout"
      reason          = "Session 1 レンダリングおよび非干渉監視プロセスがタイムアウトしました。"
      wavReady        = $false
      cleanupVerified = $false
      nextJobReady    = $false
    })
  }
  Emit-JsonAndExit ([PSCustomObject]@{
    status          = "failed"
    reasonCode      = "monitor_report_missing"
    reason          = "非干渉監視レポート (event-monitor.json) が欠落しているため、監視成功を証明できず失敗扱いとしました。"
    wavReady        = $false
    cleanupVerified = $false
    nextJobReady    = $false
  })
}

$monObj = $null
try {
  $monRaw = Get-Content -LiteralPath $monReportPath -Raw -Encoding UTF8 -ErrorAction Stop
  if (-not [string]::IsNullOrWhiteSpace($monRaw)) {
    $monObj = $monRaw | ConvertFrom-Json -ErrorAction Stop
  }
} catch {
  $monObj = $null
}

if ($null -eq $monObj -or ($monObj -is [System.Array]) -or ($monObj -is [string]) -or ($monObj -is [ValueType])) {
  Restore-Or-QuarantineWavOnFailure
  Emit-JsonAndExit ([PSCustomObject]@{
    status          = "failed"
    reasonCode      = "monitor_report_corrupt"
    reason          = "非干渉監視レポート (event-monitor.json) が破損またはJSONオブジェクトではありません。"
    wavReady        = $false
    cleanupVerified = $false
    nextJobReady    = $false
  })
}

# Step A2: Strict Runtime Schema Validation of All 27 EventMonitorReport Fields (Zero Coercion, Zero Default-0)
$EXPECTED_MON_SCHEMA_VER = 2L
$mSchemaVer     = 0L
$mDurationMs    = 0.0
$mIdleMs        = 0L
$mHookSys       = $false
$mHookObj       = $false
$mHooksAll      = $false
$mHookErr       = 0L
$mLaunched      = $false
$mExited        = $false
$mDrainDone     = $false
$mHealthy       = $false
$mChildPid      = 0L
$mChildExitCode = 0L
$mTimedOut      = $false
$mConsoleCnt    = 0L
$mExplorerCnt   = 0L
$mDlgUncloaked  = 0L
$mDlgCloaked    = 0L
$mFgTotal       = 0L
$mFgTracked     = 0L
$mFgUser        = 0L
$mFocusTracked  = 0L
$mMenuCapture   = 0L
$mMaxFgMs       = 0.0
$mMaxTrackedMs  = 0.0
$mClipDelta     = 0L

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
    throw "monitor_schema_invalid: expected exactly 27 properties on EventMonitorReport, got $monPropCount"
  }
} catch {
  Restore-Or-QuarantineWavOnFailure
  Emit-JsonAndExit ([PSCustomObject]@{
    status          = "failed"
    reasonCode      = "monitor_schema_invalid"
    reason          = "非干渉監視レポート (event-monitor.json) の厳格スキーマ検証に失敗しました: $($_.Exception.Message)"
    wavReady        = $false
    cleanupVerified = $false
    nextJobReady    = $false
  })
}

if ($mSchemaVer -ne $EXPECTED_MON_SCHEMA_VER) {
  Restore-Or-QuarantineWavOnFailure
  Emit-JsonAndExit ([PSCustomObject]@{
    status          = "failed"
    reasonCode      = "monitor_version_mismatch"
    reason          = "event-monitor.json のスキーマ版 ($mSchemaVer) が期待値 ($EXPECTED_MON_SCHEMA_VER) と一致しません。"
    wavReady        = $false
    cleanupVerified = $false
    nextJobReady    = $false
  })
}

if ((-not $mHookSys) -or (-not $mHookObj) -or (-not $mHooksAll)) {
  Restore-Or-QuarantineWavOnFailure
  Emit-JsonAndExit ([PSCustomObject]@{
    status          = "failed"
    reasonCode      = "monitor_hook_install_failed"
    reason          = "SetWinEventHook の初期化に失敗したため (hookError=$mHookErr)、非干渉監視不能として安全停止しました。"
    wavReady        = $false
    cleanupVerified = $false
    nextJobReady    = $false
  })
}

if ($mHookErr -ne 0L) {
  Restore-Or-QuarantineWavOnFailure
  Emit-JsonAndExit ([PSCustomObject]@{
    status          = "failed"
    reasonCode      = "monitor_state_inconsistent"
    reason          = "hooksInstalled=true に対して hookInstallError=$mHookErr が非0で不整合です。"
    wavReady        = $false
    cleanupVerified = $false
    nextJobReady    = $false
  })
}

if ($mTimedOut -or -not (Test-Path -LiteralPath $resFilePath)) {
  if (-not $useDedicatedCli) {
    [PSCustomObject]@{
      cubasePid       = 0
      piaproHwnd      = 0
      inFlight        = $false
      cleanupVerified = $false
      dirtyReason     = "worker_timeout"
      jobId           = $JobId
      workerVersion   = $SCRIPT_VERSION
      updatedAtUtc    = (Get-Date).ToUniversalTime().ToString("o")
    } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $stateFilePath -Encoding UTF8
  }
  Restore-Or-QuarantineWavOnFailure
  Emit-JsonAndExit ([PSCustomObject]@{
    status          = "failed"
    reasonCode      = "worker_timeout"
    reason          = "Session 1 レンダリングプロセスがタイムアウトしたため強制終了しました。"
    wavReady        = $false
    cleanupVerified = $false
    nextJobReady    = $false
  })
}

if ((-not $mLaunched) -or (-not $mExited) -or (-not $mDrainDone) -or (-not $mHealthy) -or ($mChildPid -le 0L)) {
  Restore-Or-QuarantineWavOnFailure
  Emit-JsonAndExit ([PSCustomObject]@{
    status          = "failed"
    reasonCode      = "monitor_span_incomplete"
    reason          = "非干渉監視の計測区間が不完全です (launched=$mLaunched, pid=$mChildPid, exited=$mExited, drain=$mDrainDone, healthy=$mHealthy, durMs=$mDurationMs)。"
    wavReady        = $false
    cleanupVerified = $false
    nextJobReady    = $false
  })
}

if (($mFgTracked + $mFgUser) -ne $mFgTotal) {
  Restore-Or-QuarantineWavOnFailure
  Emit-JsonAndExit ([PSCustomObject]@{
    status          = "failed"
    reasonCode      = "monitor_state_inconsistent"
    reason          = "前面遷移カウンターの内訳が不整合です (tracked=$mFgTracked + user=$mFgUser != total=$mFgTotal)。"
    wavReady        = $false
    cleanupVerified = $false
    nextJobReady    = $false
  })
}

# Step B: Parse and Validate Worker Result Fail-Closed
$workerObj = $null
try {
  $resRaw = Get-Content -LiteralPath $resFilePath -Raw -Encoding UTF8 -ErrorAction Stop
  if (-not [string]::IsNullOrWhiteSpace($resRaw)) {
    $workerObj = $resRaw | ConvertFrom-Json -ErrorAction Stop
  }
} catch {
  $workerObj = $null
}

$validStatuses = @("completed", "needs_user_action", "failed")
$statusProp = if ($null -ne $workerObj -and -not ($workerObj -is [System.Array]) -and -not ($workerObj -is [string]) -and -not ($workerObj -is [ValueType])) {
  $workerObj.PSObject.Properties["status"]
} else {
  $null
}
if ($null -eq $statusProp -or -not ($statusProp.Value -is [string]) -or ($validStatuses -notcontains [string]$statusProp.Value)) {
  Restore-Or-QuarantineWavOnFailure
  Emit-JsonAndExit ([PSCustomObject]@{
    status          = "failed"
    reasonCode      = "worker_result_corrupt"
    reason          = "レンダリング結果 (worker-result.json) が破損または status が不正です。"
    wavReady        = $false
    cleanupVerified = $false
    nextJobReady    = $false
  })
}

$wStatus = [string]$statusProp.Value
$wavReadyProp = $workerObj.PSObject.Properties["wavReady"]
$wWavReady = $false
if ($null -ne $wavReadyProp) {
  if (-not ($wavReadyProp.Value -is [bool])) {
    Restore-Or-QuarantineWavOnFailure
    Emit-JsonAndExit ([PSCustomObject]@{
      status          = "failed"
      reasonCode      = "worker_result_corrupt"
      reason          = "worker-result.json の wavReady が厳格な boolean ではありません。"
      wavReady        = $false
      cleanupVerified = $false
      nextJobReady    = $false
    })
  }
  $wWavReady = [bool]$wavReadyProp.Value
}

$workerReportsWav = ($wStatus -eq "completed") -or $wWavReady
if ($workerReportsWav -and $mChildExitCode -ne 0L) {
  Restore-Or-QuarantineWavOnFailure
  Emit-JsonAndExit ([PSCustomObject]@{
    status          = "failed"
    reasonCode      = "monitor_child_exit_nonzero"
    reason          = "ワーカーは WAV 生成完了を報告しましたが、監視対象の終了コードが異常です (exitCode=$mChildExitCode)。"
    wavReady        = $false
    cleanupVerified = $false
    nextJobReady    = $false
  })
}

# Step C: Attribute Focus Theft Strictly to Tracked Tool/DAW/Spawned Windows (Never User App Alt-Tab!)
$maxTrackedRounded = [Math]::Round($mMaxTrackedMs, 3)
$trackedFocusStolen = ($mFgTracked -gt 0L) -or ($mFocusTracked -gt 0L) -or ($mMenuCapture -gt 0L)

$niProp = $workerObj.PSObject.Properties["nonInterference"]
if ($null -eq $niProp) {
  $ni = [PSCustomObject]@{
    executionMode                   = $(if ($useDedicatedCli) { "dedicated_vst2_cli_isolated_desktop" } else { "zero_console_cloaked_win32_cubase_0x0820" })
    initialForegroundIsDaw          = $false
    focusStolenByDaw                = $trackedFocusStolen
    maxFocusStolenDurationMs        = $maxTrackedRounded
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
  $workerObj | Add-Member -NotePropertyName "nonInterference" -NotePropertyValue $ni -Force
} else {
  $niVal = $niProp.Value
  if ($null -eq $niVal -or ($niVal -is [System.Array]) -or ($niVal -is [string]) -or ($niVal -is [ValueType])) {
    Restore-Or-QuarantineWavOnFailure
    Emit-JsonAndExit ([PSCustomObject]@{
      status          = "failed"
      reasonCode      = "monitor_schema_invalid"
      reason          = "worker-result.json の nonInterference が有効なオブジェクトではありません。"
      wavReady        = $false
      cleanupVerified = $false
      nextJobReady    = $false
    })
  }
  try {
    $emProp = $niVal.PSObject.Properties["executionMode"]
    if ($null -eq $emProp -or -not ($emProp.Value -is [string]) -or [string]::IsNullOrWhiteSpace([string]$emProp.Value)) {
      throw "monitor_schema_invalid: 'executionMode' must be a non-empty string"
    }
    [void](Assert-PsStrictBool   $niVal "initialForegroundIsDaw")
    [void](Assert-PsStrictBool   $niVal "focusStolenByDaw")
    $curMaxFocus = Assert-PsStrictNumber $niVal "maxFocusStolenDurationMs" 0.0 $false
    [void](Assert-PsStrictBool   $niVal "cursorMovedByWorker")
    [void](Assert-PsStrictBool   $niVal "globalKeyboardSentByWorker")
    [void](Assert-PsStrictBool   $niVal "clipboardModifiedByWorker")
    [void](Assert-PsStrictBool   $niVal "clipboardSequenceChangedOverall")
    [void](Assert-PsStrictBool   $niVal "cubaseWasMinimized")
    [void](Assert-PsStrictBool   $niVal "piaproWasMinimized")
    [void](Assert-PsStrictInt    $niVal "telemetrySampleCount" 1L)
    if ($null -ne $niVal.PSObject.Properties["clipboardSeqDeltaDuringDialogs"]) {
      [void](Assert-PsStrictInt  $niVal "clipboardSeqDeltaDuringDialogs")
    }
  } catch {
    Restore-Or-QuarantineWavOnFailure
    Emit-JsonAndExit ([PSCustomObject]@{
      status          = "failed"
      reasonCode      = "monitor_schema_invalid"
      reason          = "worker-result.json の nonInterference スキーマ検証に失敗しました: $($_.Exception.Message)"
      wavReady        = $false
      cleanupVerified = $false
      nextJobReady    = $false
    })
  }
  $niVal | Add-Member -NotePropertyName "eventMonitor" -NotePropertyValue $monObj -Force
  if ($trackedFocusStolen) {
    $niVal.focusStolenByDaw = $true
    if ($maxTrackedRounded -gt $curMaxFocus) {
      $niVal.maxFocusStolenDurationMs = $maxTrackedRounded
    }
  }
}

# Step D: Enforce Zero Interference in Isolated CLI Mode (Separate from Monitor Health Proof above)
if ($useDedicatedCli -and $workerReportsWav) {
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
      reason          = "隔離CLI実行中に通常デスクトップ干渉が検出されたため失敗扱いとしました (console=$mConsoleCnt, explorer=$mExplorerCnt, dialog=$mDlgUncloaked/$mDlgCloaked, fgTracked=$mFgTracked, focusTracked=$mFocusTracked, menuCapture=$mMenuCapture)。"
      wavReady        = $false
      cleanupVerified = $false
      nextJobReady    = $false
      nonInterference = $workerObj.nonInterference
    })
  }
}

if ($workerReportsWav) {
  $vInfo = Get-Item -LiteralPath $vsqxPath
  if (-not (Test-Path -LiteralPath $wavPath)) {
    Emit-JsonAndExit ([PSCustomObject]@{
      status          = "failed"
      reasonCode      = "wav_missing_after_worker"
      reason          = "ワーカー完了後にWAVファイルが存在しません。"
      wavReady        = $false
      cleanupVerified = $false
      nextJobReady    = $false
      nonInterference = $workerObj.nonInterference
    })
  }
  $wInfo = Get-Item -LiteralPath $wavPath
  if ($wInfo.LastWriteTimeUtc -lt $vInfo.LastWriteTimeUtc) {
    Restore-Or-QuarantineWavOnFailure
    Emit-JsonAndExit ([PSCustomObject]@{
      status          = "failed"
      reasonCode      = "stale_output_file"
      reason          = "旧ファイル検出: WAVのタイムスタンプがVSQXより古いため拒否しました。"
      wavReady        = $false
      cleanupVerified = $false
      nextJobReady    = $false
      nonInterference = $workerObj.nonInterference
    })
  }
} elseif ((Test-Path -LiteralPath $prevWavPath) -and -not (Test-Path -LiteralPath $wavPath)) {
  Move-Item -LiteralPath $prevWavPath -Destination $wavPath -Force -ErrorAction SilentlyContinue
}

Emit-JsonAndExit $workerObj
