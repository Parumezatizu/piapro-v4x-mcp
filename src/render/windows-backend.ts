import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { BackendRenderRequest, BackendRenderResult, NonInterferenceTelemetry, RenderBackend } from "../types.js";

const execFileAsync = promisify(execFile);

export const EXPECTED_WINDOWS_SCRIPT_VERSION = "2026-12-14.audit-safe-v8";

const STRICT_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SAFE_TOKEN_RE = /^[A-Za-z0-9_-]{1,40}$/;
const SAFE_HOST_RE = /^[A-Za-z0-9._@-]{1,128}$/;
const SAFE_WIN_ROOT_RE = /^[A-Za-z]:\\[A-Za-z0-9._\\ -]{1,200}$/;

export interface WindowsSshBackendConfig {
  sshHost: string;
  windowsUser: string;
  remoteWorkspaceRoot: string;
  verifyProjectPrefix: string;
  localWorkerScriptPath: string;
  localHostBridgeScriptPath?: string;
  sshConnectTimeoutSec?: number;
  renderTimeoutSec?: number;
  dynamicRenderTimeout?: boolean;
  allowUnsafeDawFallback?: boolean;
}

export function computeEffectiveRenderTimeoutSec(baseTimeoutSec: number, regionDurationSec?: number): number {
  const dur = typeof regionDurationSec === "number" && Number.isFinite(regionDurationSec) && regionDurationSec > 0 ? regionDurationSec : 10;
  return Math.max(baseTimeoutSec, Math.min(900, Math.ceil(dur * 1.8 + 45)));
}

function sha256FileHex(filePath: string): string {
  const buf = fs.readFileSync(filePath);
  return crypto.createHash("sha256").update(buf).digest("hex").toLowerCase();
}

export class WindowsSshRenderBackend implements RenderBackend {
  readonly name = "windows-ssh-piapro";
  readonly requiresNonInterferenceProof = true;
  private readonly cfg: Required<WindowsSshBackendConfig>;

  constructor(config: WindowsSshBackendConfig) {
    if (!SAFE_TOKEN_RE.test(config.verifyProjectPrefix)) {
      throw new Error(`Unsafe verifyProjectPrefix: ${config.verifyProjectPrefix}`);
    }
    if (!SAFE_TOKEN_RE.test(config.windowsUser)) {
      throw new Error(`Unsafe windowsUser: ${config.windowsUser}`);
    }
    if (!SAFE_HOST_RE.test(config.sshHost)) {
      throw new Error(`Unsafe sshHost: ${config.sshHost}`);
    }
    if (!SAFE_WIN_ROOT_RE.test(config.remoteWorkspaceRoot)) {
      throw new Error(`Unsafe remoteWorkspaceRoot: ${config.remoteWorkspaceRoot}`);
    }
    const defaultBridge = path.join(path.dirname(config.localWorkerScriptPath), "host-bridge.ps1");
    this.cfg = {
      ...config,
      localHostBridgeScriptPath: config.localHostBridgeScriptPath ?? defaultBridge,
      sshConnectTimeoutSec: config.sshConnectTimeoutSec ?? 10,
      renderTimeoutSec: config.renderTimeoutSec ?? 90,
      dynamicRenderTimeout: config.dynamicRenderTimeout ?? true,
      allowUnsafeDawFallback: config.allowUnsafeDawFallback ?? false,
    };
  }

  private async runSshCommand(remoteCmd: string, timeoutMs = 60_000): Promise<{ stdout: string; stderr: string }> {
    const { stdout, stderr } = await execFileAsync(
      "ssh",
      [
        "-T",
        "-n",
        "-o",
        "BatchMode=yes",
        "-o",
        `ConnectTimeout=${this.cfg.sshConnectTimeoutSec}`,
        this.cfg.sshHost,
        remoteCmd,
      ],
      { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }
    );
    return { stdout, stderr };
  }

  private async scpToWindows(localPath: string, remoteWindowsPath: string): Promise<void> {
    const scpTargetPath = remoteWindowsPath.replace(/\\/g, "/");
    await execFileAsync(
      "scp",
      [
        "-B",
        "-o",
        `ConnectTimeout=${this.cfg.sshConnectTimeoutSec}`,
        localPath,
        `${this.cfg.sshHost}:${scpTargetPath}`,
      ],
      { timeout: 30_000 }
    );
  }

  /**
   * Copies WAV from Windows without `-p` so local mtime reflects Ubuntu's own clock upon receipt,
   * eliminating cross-host NTP clock-skew false positives/negatives (Windows host-bridge.ps1 already
   * enforces remote LastWriteTimeUtc >= input.vsqx on Windows's clock).
   */
  private async scpFromWindows(remoteWindowsPath: string, localPath: string): Promise<void> {
    const scpSourcePath = remoteWindowsPath.replace(/\\/g, "/");
    fs.mkdirSync(path.dirname(localPath), { recursive: true });
    await execFileAsync(
      "scp",
      [
        "-B",
        "-o",
        `ConnectTimeout=${this.cfg.sshConnectTimeoutSec}`,
        `${this.cfg.sshHost}:${scpSourcePath}`,
        localPath,
      ],
      { timeout: 60_000 }
    );
  }

  /**
   * Best-effort remote orphan task/process cleanup when SSH execution times out or disconnects mid-render,
   * preventing lingering Scheduled Tasks or piapro-cli.exe instances from blocking subsequent jobs.
   */
  private async cleanupRemoteOrphanJob(jobId: string): Promise<void> {
    if (!STRICT_UUID_RE.test(jobId)) return;
    const shortId = jobId.slice(0, 8);
    const taskName = `PiaproMcpRender_${shortId}`;
    const cleanupPs =
      `powershell.exe -NoProfile -NonInteractive -Command "` +
      `$ProgressPreference='SilentlyContinue'; ` +
      `Stop-ScheduledTask -TaskName '${taskName}' -ErrorAction SilentlyContinue; ` +
      `Unregister-ScheduledTask -TaskName '${taskName}' -Confirm:$false -ErrorAction SilentlyContinue; ` +
      `Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { ` +
      `$_.CommandLine -and ($_.CommandLine -like '*${jobId}*') -and ($_.Name -in @('piapro-job-runner.exe','piapro-cli.exe','powershell.exe')) ` +
      `} | ForEach-Object { try { Stop-Process -Id ([int]$_.ProcessId) -Force -ErrorAction SilentlyContinue } catch {} }"`;
    try {
      await this.runSshCommand(cleanupPs, 15_000);
    } catch {
      // Best-effort remote cleanup
    }
  }

  async render(req: BackendRenderRequest): Promise<BackendRenderResult> {
    if (!STRICT_UUID_RE.test(req.jobId)) {
      return {
        status: "failed",
        reasonCode: "invalid_job_id",
        reason: "job_id がUUIDv4形式ではありません。",
      };
    }

    if (!fs.existsSync(this.cfg.localHostBridgeScriptPath) || !fs.existsSync(this.cfg.localWorkerScriptPath)) {
      return {
        status: "failed",
        reasonCode: "local_windows_scripts_missing",
        reason: "Ubuntu側の windows/host-bridge.ps1 または windows/ui-render-worker.ps1 が見つかりません。",
      };
    }

    const expectedBridgeSha = sha256FileHex(this.cfg.localHostBridgeScriptPath);
    const expectedWorkerSha = sha256FileHex(this.cfg.localWorkerScriptPath);

    const remoteRoot = this.cfg.remoteWorkspaceRoot.replace(/[\\/]+$/, "");
    const remoteScriptsDir = `${remoteRoot}\\scripts`;
    const remoteVstCliDir = `${remoteRoot}\\vst-cli`;
    const remoteBaselineDir = `${remoteRoot}\\baseline`;
    const remoteBridgePath = `${remoteScriptsDir}\\host-bridge.ps1`;
    const remoteWorkerPath = `${remoteScriptsDir}\\ui-render-worker.ps1`;
    const remoteJobDir = `${remoteRoot}\\jobs\\${req.jobId}`;
    const remoteVsqxPath = `${remoteJobDir}\\input.vsqx`;
    const remoteWavPath = `${remoteJobDir}\\output.wav`;
    const localVstCliDir = path.resolve(path.dirname(this.cfg.localWorkerScriptPath), "..", "vst-cli");
    const stageSuffix = `.stage_${req.jobId.slice(0, 8)}`;

    try {
      await this.runSshCommand(
        `powershell.exe -NoProfile -NonInteractive -Command "New-Item -ItemType Directory -Force -Path '${remoteScriptsDir}','${remoteVstCliDir}','${remoteBaselineDir}','${remoteJobDir}' | Out-Null"`,
        20_000
      );

      // Atomic file deployment: upload to job-unique staging filenames first, then Move-Item -Force atomically on Windows
      const stagedPairs: Array<[string, string]> = [];
      const stageUpload = async (localFile: string, finalRemotePath: string) => {
        const tmpRemote = `${finalRemotePath}${stageSuffix}`;
        await this.scpToWindows(localFile, tmpRemote);
        stagedPairs.push([tmpRemote, finalRemotePath]);
      };

      await stageUpload(this.cfg.localHostBridgeScriptPath, remoteBridgePath);
      await stageUpload(this.cfg.localWorkerScriptPath, remoteWorkerPath);
      for (const csName of ["PiaproJobRunner.cs", "PiaproCli.cs", "PiaproSilentLauncher.cs", "PiaproEventMonitor.cs"]) {
        const localCs = path.join(localVstCliDir, csName);
        if (fs.existsSync(localCs)) {
          await stageUpload(localCs, `${remoteVstCliDir}\\${csName}`);
        }
      }
      if (!req.resumeManualExport) {
        await stageUpload(req.localVsqxPath, remoteVsqxPath);
      }

      const moveCmds = stagedPairs
        .map(([src, dst]) => `Move-Item -LiteralPath '${src}' -Destination '${dst}' -Force`)
        .join("; ");
      await this.runSshCommand(`powershell.exe -NoProfile -NonInteractive -Command "${moveCmds}"`, 20_000);
    } catch (err) {
      return {
        status: "failed",
        reasonCode: "ssh_connection_failed",
        reason: `Windowsホスト (${this.cfg.sshHost}) へのSSH/SCP接続・ファイル配置に失敗しました: ${(err as Error).message}`,
      };
    }

    const effectiveTimeoutSec = this.cfg.dynamicRenderTimeout
      ? computeEffectiveRenderTimeoutSec(this.cfg.renderTimeoutSec, req.meta.region_duration_sec)
      : this.cfg.renderTimeoutSec;
    const mode = req.resumeManualExport ? "CheckResume" : "PreflightAndRun";
    const fallbackArg = this.cfg.allowUnsafeDawFallback ? " -AllowUnsafeDawFallback $true" : "";
    const psCmd =
      `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${remoteBridgePath}" ` +
      `-Mode ${mode} -WorkspaceRoot "${remoteRoot}" -JobId ${req.jobId} ` +
      `-WindowsUser ${this.cfg.windowsUser} -VerifyProjectPrefix ${this.cfg.verifyProjectPrefix} ` +
      `-TimeoutSec ${effectiveTimeoutSec}${fallbackArg}`;

    try {
      const { stdout } = await this.runSshCommand(psCmd, (effectiveTimeoutSec + 40) * 1000);
      const bridgeOut = JSON.parse(stdout.trim()) as {
        status: "completed" | "needs_user_action" | "failed";
        reasonCode: string;
        reason: string;
        requiredAction?: string[];
        wavReady?: boolean;
        cleanupVerified?: boolean;
        nextJobReady?: boolean;
        bridgeVersion?: string;
        bridgeSha256?: string;
        workerVersion?: string;
        workerSha256?: string;
        nonInterference?: NonInterferenceTelemetry;
      };

      // Strictly verify deployed Windows script versions & SHA-256 hashes
      if (
        bridgeOut.bridgeVersion !== EXPECTED_WINDOWS_SCRIPT_VERSION ||
        bridgeOut.workerVersion !== EXPECTED_WINDOWS_SCRIPT_VERSION ||
        (bridgeOut.bridgeSha256 ?? "").toLowerCase() !== expectedBridgeSha ||
        (bridgeOut.workerSha256 ?? "").toLowerCase() !== expectedWorkerSha
      ) {
        return {
          status: "failed",
          reasonCode: "script_version_mismatch",
          reason:
            `Windows実機スクリプトの版またはハッシュがUbuntu側と一致しません ` +
            `(bridge=${bridgeOut.bridgeVersion}/${bridgeOut.bridgeSha256}, worker=${bridgeOut.workerVersion}/${bridgeOut.workerSha256}, expected=${EXPECTED_WINDOWS_SCRIPT_VERSION})。`,
          remoteJobDir,
          remoteVsqxPath,
          remoteWavPath,
        };
      }

      if (bridgeOut.status === "needs_user_action") {
        let wavCollected = false;
        if (bridgeOut.wavReady === true) {
          fs.rmSync(req.localOutputWavPath, { force: true });
          await this.scpFromWindows(remoteWavPath, req.localOutputWavPath);
          wavCollected = true;
        }
        return {
          status: "needs_user_action",
          reasonCode: bridgeOut.reasonCode,
          reason: bridgeOut.reason,
          requiredAction: bridgeOut.requiredAction ?? [],
          wavCollected,
          localWavPath: wavCollected ? req.localOutputWavPath : undefined,
          cleanupVerified: Boolean(bridgeOut.cleanupVerified),
          nextJobReady: Boolean(bridgeOut.nextJobReady),
          workerVersion: bridgeOut.workerVersion,
          nonInterference: bridgeOut.nonInterference,
          remoteJobDir,
          remoteVsqxPath,
          remoteWavPath,
        };
      }

      if (bridgeOut.status !== "completed") {
        return {
          status: "failed",
          reasonCode: bridgeOut.reasonCode || "bridge_failed",
          reason: bridgeOut.reason || "Windows側レンダリング処理に失敗しました。",
          nonInterference: bridgeOut.nonInterference,
          remoteJobDir,
          remoteVsqxPath,
          remoteWavPath,
        };
      }

      if (!req.resumeManualExport && bridgeOut.cleanupVerified !== true) {
        fs.rmSync(req.localOutputWavPath, { force: true });
        if (bridgeOut.wavReady === true) {
          await this.scpFromWindows(remoteWavPath, req.localOutputWavPath);
        }
        return {
          status: "needs_user_action",
          reasonCode: "cleanup_unverified_after_export",
          reason: "WAV書き出し後のエディタ後片付けが確認できなかったため、連続実行を安全停止しました。",
          requiredAction: ["Piapro Studio上のトラック状態を確認し、エディタを空にしてから次のジョブを実行してください。"],
          wavCollected: bridgeOut.wavReady === true,
          localWavPath: bridgeOut.wavReady === true ? req.localOutputWavPath : undefined,
          cleanupVerified: false,
          nextJobReady: false,
          workerVersion: bridgeOut.workerVersion,
          nonInterference: bridgeOut.nonInterference,
          remoteJobDir,
          remoteVsqxPath,
          remoteWavPath,
        };
      }

      fs.rmSync(req.localOutputWavPath, { force: true });
      await this.scpFromWindows(remoteWavPath, req.localOutputWavPath);

      return {
        status: "completed",
        localWavPath: req.localOutputWavPath,
        cleanupVerified: bridgeOut.cleanupVerified ?? true,
        nextJobReady: bridgeOut.nextJobReady ?? true,
        workerVersion: bridgeOut.workerVersion,
        nonInterference: bridgeOut.nonInterference,
        remoteJobDir,
        remoteVsqxPath,
        remoteWavPath,
      };
    } catch (err) {
      await this.cleanupRemoteOrphanJob(req.jobId);
      return {
        status: "failed",
        reasonCode: "render_execution_error",
        reason: `Windowsレンダリング実行中にエラーが発生しました（リモート残留タスク回収済み）: ${(err as Error).message}`,
        remoteJobDir,
        remoteVsqxPath,
        remoteWavPath,
      };
    }
  }
}
