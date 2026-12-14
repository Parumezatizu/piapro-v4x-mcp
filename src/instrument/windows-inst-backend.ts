import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { NonInterferenceTelemetry } from "../types.js";
import { computeEffectiveRenderTimeoutSec } from "../render/windows-backend.js";
import {
  STRICT_PLUGIN_ID_RE,
  type AuxBusRenderedOutput,
  type InstrumentHostBackend,
  type InstrumentInspectBackendResult,
  type InstrumentListBackendResult,
  type InstrumentPresetsBackendResult,
  type InstrumentRenderBackendResult,
  type InstrumentRenderJobSpec,
  type RawVst3PresetEntry,
  type Vst3BinaryScanDiagnostic,
  type Vst3PluginClassInfo,
} from "./types.js";

const execFileAsync = promisify(execFile);

export const EXPECTED_INST_BRIDGE_VERSION = "2026-12-14.inst-host-v1";

const STRICT_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SAFE_TOKEN_RE = /^[A-Za-z0-9_-]{1,40}$/;
const SAFE_HOST_RE = /^[A-Za-z0-9._@-]{1,128}$/;
const SAFE_WIN_ROOT_RE = /^[A-Za-z]:\\[A-Za-z0-9._\\ -]{1,200}$/;
const SAFE_WIN_DIR_RE = /^[A-Za-z]:\\[A-Za-z0-9._\\ ()-]{1,240}$/;

export interface WindowsSshInstrumentBackendConfig {
  sshHost: string;
  windowsUser: string;
  remoteWorkspaceRoot: string;
  projectRoot: string;
  extraSearchDirs?: string[];
  extraPresetDirs?: string[];
  sshConnectTimeoutSec?: number;
  renderTimeoutSec?: number;
}

function sha256FileHex(filePath: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex").toLowerCase();
}

function stripHostPathsFromPluginInfo(raw: Record<string, unknown>): Vst3PluginClassInfo {
  return {
    plugin_id: String(raw.plugin_id ?? "").toUpperCase(),
    controller_cid: typeof raw.controller_cid === "string" ? raw.controller_cid.toUpperCase() : undefined,
    name: String(raw.name ?? ""),
    vendor: String(raw.vendor ?? ""),
    version: String(raw.version ?? ""),
    sdk_version: String(raw.sdk_version ?? ""),
    category: String(raw.category ?? ""),
    sub_categories: String(raw.sub_categories ?? ""),
    kind: raw.kind === "instrument" || raw.kind === "effect" ? raw.kind : "other",
    single_component: Boolean(raw.single_component),
    supports_sample32: Boolean(raw.supports_sample32),
    supports_sample64: Boolean(raw.supports_sample64),
    supports_offline_processing: Boolean(raw.supports_offline_processing),
    latency_samples: typeof raw.latency_samples === "number" ? raw.latency_samples : 0,
    tail_samples: typeof raw.tail_samples === "number" ? raw.tail_samples : 0,
    audio_inputs: Array.isArray(raw.audio_inputs) ? (raw.audio_inputs as Vst3PluginClassInfo["audio_inputs"]) : [],
    audio_outputs: Array.isArray(raw.audio_outputs) ? (raw.audio_outputs as Vst3PluginClassInfo["audio_outputs"]) : [],
    event_inputs: Array.isArray(raw.event_inputs) ? (raw.event_inputs as Vst3PluginClassInfo["event_inputs"]) : [],
    event_outputs: Array.isArray(raw.event_outputs) ? (raw.event_outputs as Vst3PluginClassInfo["event_outputs"]) : [],
    supported_controls:
      raw.supported_controls && typeof raw.supported_controls === "object"
        ? (raw.supported_controls as Vst3PluginClassInfo["supported_controls"])
        : undefined,
    parameters: Array.isArray(raw.parameters) ? (raw.parameters as Vst3PluginClassInfo["parameters"]) : [],
    keyswitches: Array.isArray(raw.keyswitches) ? (raw.keyswitches as Vst3PluginClassInfo["keyswitches"]) : [],
    program_lists: Array.isArray(raw.program_lists) ? (raw.program_lists as Vst3PluginClassInfo["program_lists"]) : [],
    warnings: Array.isArray(raw.warnings) ? raw.warnings.map(String) : [],
  };
}

export class WindowsSshInstrumentBackend implements InstrumentHostBackend {
  readonly name = "windows-ssh-vst3-inst-host";
  readonly requiresNonInterferenceProof = true;

  private readonly sshHost: string;
  private readonly windowsUser: string;
  private readonly remoteWorkspaceRoot: string;
  private readonly projectRoot: string;
  private readonly extraSearchDirs: string[];
  private readonly extraPresetDirs: string[];
  private readonly sshConnectTimeoutSec: number;
  private readonly renderTimeoutSec: number;
  private syncedSignature: string | null = null;

  constructor(config: WindowsSshInstrumentBackendConfig) {
    if (!SAFE_HOST_RE.test(config.sshHost)) {
      throw new Error(`Unsafe sshHost: ${config.sshHost}`);
    }
    if (!SAFE_TOKEN_RE.test(config.windowsUser)) {
      throw new Error(`Unsafe windowsUser: ${config.windowsUser}`);
    }
    if (!SAFE_WIN_ROOT_RE.test(config.remoteWorkspaceRoot)) {
      throw new Error(`Unsafe remoteWorkspaceRoot: ${config.remoteWorkspaceRoot}`);
    }
    const extraS = (config.extraSearchDirs ?? []).map((d) => d.trim()).filter(Boolean);
    for (const d of extraS) {
      if (!SAFE_WIN_DIR_RE.test(d)) {
        throw new Error(`Unsafe extraSearchDir configured in environment: ${d}`);
      }
    }
    const extraP = (config.extraPresetDirs ?? []).map((d) => d.trim()).filter(Boolean);
    for (const d of extraP) {
      if (!SAFE_WIN_DIR_RE.test(d)) {
        throw new Error(`Unsafe extraPresetDir configured in environment: ${d}`);
      }
    }

    this.sshHost = config.sshHost;
    this.windowsUser = config.windowsUser;
    this.remoteWorkspaceRoot = config.remoteWorkspaceRoot.replace(/[\\/]+$/, "");
    this.projectRoot = config.projectRoot;
    this.extraSearchDirs = extraS;
    this.extraPresetDirs = extraP;
    this.sshConnectTimeoutSec = config.sshConnectTimeoutSec ?? 10;
    this.renderTimeoutSec = config.renderTimeoutSec ?? 90;
  }

  private async runSshPowerShellStdin(psScript: string, timeoutMs = 60_000): Promise<{ stdout: string; stderr: string }> {
    return new Promise((resolve, reject) => {
      const child = spawn(
        "ssh",
        [
          "-T",
          "-o",
          "BatchMode=yes",
          "-o",
          `ConnectTimeout=${this.sshConnectTimeoutSec}`,
          this.sshHost,
          "powershell.exe -NoProfile -NonInteractive -Command -",
        ],
        { stdio: ["pipe", "pipe", "pipe"] }
      );

      const outChunks: Buffer[] = [];
      const errChunks: Buffer[] = [];
      let settled = false;

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          try { child.kill("SIGKILL"); } catch {}
          reject(new Error(`SSH PowerShell timed out after ${timeoutMs} ms`));
        }
      }, timeoutMs);

      child.stdout.on("data", (chunk: Buffer) => outChunks.push(chunk));
      child.stderr.on("data", (chunk: Buffer) => errChunks.push(chunk));
      child.on("error", (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      });
      child.on("close", (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const stdout = Buffer.concat(outChunks).toString("utf8");
        const stderr = Buffer.concat(errChunks).toString("utf8");
        if (code !== 0 && !stdout.trim()) {
          reject(new Error(`SSH exited with code ${code}: ${stderr.trim()}`));
          return;
        }
        resolve({ stdout, stderr });
      });

      child.stdin.end(psScript, "utf8");
    });
  }

  private async scpToWindows(localPaths: string[], remoteWindowsPath: string): Promise<void> {
    const scpTarget = remoteWindowsPath.replace(/\\/g, "/");
    await execFileAsync(
      "scp",
      [
        "-B",
        "-q",
        "-o",
        `ConnectTimeout=${this.sshConnectTimeoutSec}`,
        ...localPaths,
        `${this.sshHost}:${scpTarget}`,
      ],
      { timeout: 45_000 }
    );
  }

  private async scpFromWindows(remoteWindowsPath: string, localPath: string): Promise<void> {
    const scpSource = remoteWindowsPath.replace(/\\/g, "/");
    fs.mkdirSync(path.dirname(localPath), { recursive: true });
    await execFileAsync(
      "scp",
      [
        "-B",
        "-q",
        "-o",
        `ConnectTimeout=${this.sshConnectTimeoutSec}`,
        `${this.sshHost}:${scpSource}`,
        localPath,
      ],
      { timeout: 60_000 }
    );
  }

  private async ensureHostAssetsSynced(): Promise<{ bridgeSha256: string }> {
    const bridgePath = path.join(this.projectRoot, "windows", "inst-host-bridge.ps1");
    const jobRunnerPath = path.join(this.projectRoot, "vst-cli", "PiaproJobRunner.cs");
    const instCliDir = path.join(this.projectRoot, "vst-inst-cli");

    if (!fs.existsSync(bridgePath) || !fs.existsSync(jobRunnerPath) || !fs.existsSync(instCliDir)) {
      throw new Error("Local inst-host-bridge.ps1, PiaproJobRunner.cs, or vst-inst-cli sources are missing.");
    }

    const instSrcFiles = fs
      .readdirSync(instCliDir)
      .filter((f) => f.endsWith(".cs") || f.endsWith(".csproj"))
      .sort()
      .map((f) => path.join(instCliDir, f));

    const bridgeSha256 = sha256FileHex(bridgePath);
    const sigParts = [bridgeSha256, sha256FileHex(jobRunnerPath), ...instSrcFiles.map(sha256FileHex)];
    const combinedSig = crypto.createHash("sha256").update(sigParts.join("|")).digest("hex");

    if (this.syncedSignature === combinedSig) {
      return { bridgeSha256 };
    }

    const mkPs =
      `New-Item -ItemType Directory -Force -Path ` +
      `'${this.remoteWorkspaceRoot}\\scripts',` +
      `'${this.remoteWorkspaceRoot}\\vst-cli',` +
      `'${this.remoteWorkspaceRoot}\\vst-inst-cli',` +
      `'${this.remoteWorkspaceRoot}\\vst3-plugins',` +
      `'${this.remoteWorkspaceRoot}\\vst3-presets',` +
      `'${this.remoteWorkspaceRoot}\\inst-jobs' | Out-Null`;
    await this.runSshPowerShellStdin(mkPs, 20_000);

    await this.scpToWindows([bridgePath], `${this.remoteWorkspaceRoot}/scripts/inst-host-bridge.ps1`);
    await this.scpToWindows([jobRunnerPath], `${this.remoteWorkspaceRoot}/vst-cli/PiaproJobRunner.cs`);
    await this.scpToWindows(instSrcFiles, `${this.remoteWorkspaceRoot}/vst-inst-cli/`);

    // Also sync locally built test/reference .vst3 plugins if present in data/vst3-plugins
    const localPlugDir = path.join(this.projectRoot, "data", "vst3-plugins");
    if (fs.existsSync(localPlugDir)) {
      const vst3Bins = fs
        .readdirSync(localPlugDir)
        .filter((f) => f.toLowerCase().endsWith(".vst3"))
        .map((f) => path.join(localPlugDir, f));
      if (vst3Bins.length > 0) {
        await this.scpToWindows(vst3Bins, `${this.remoteWorkspaceRoot}/vst3-plugins/`);
      }
    }

    this.syncedSignature = combinedSig;
    return { bridgeSha256 };
  }

  private async cleanupRemoteOrphanJob(jobId: string): Promise<void> {
    if (!STRICT_UUID_RE.test(jobId)) return;
    const shortId = jobId.slice(0, 8);
    const taskName = `PiaproInstMcp_${shortId}`;
    const ps =
      `$ProgressPreference='SilentlyContinue'; ` +
      `Stop-ScheduledTask -TaskName '${taskName}' -ErrorAction SilentlyContinue; ` +
      `Unregister-ScheduledTask -TaskName '${taskName}' -Confirm:$false -ErrorAction SilentlyContinue; ` +
      `Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { ` +
      `$_.CommandLine -and ($_.CommandLine -like '*${jobId}*') -and ($_.Name -in @('piapro-job-runner.exe','piapro-inst-cli.exe')) ` +
      `} | ForEach-Object { try { Stop-Process -Id ([int]$_.ProcessId) -Force -ErrorAction SilentlyContinue } catch {} }`;
    try {
      await this.runSshPowerShellStdin(ps, 15_000);
    } catch {
      // Best-effort cleanup
    }
  }

  private buildBridgePowerShellCall(params: {
    command: "List" | "Inspect" | "Presets" | "Render";
    jobId: string;
    pluginId?: string;
    timeoutSec: number;
  }): string {
    const searchJsonLiteral = JSON.stringify(this.extraSearchDirs).replace(/'/g, "''");
    const presetJsonLiteral = JSON.stringify(this.extraPresetDirs).replace(/'/g, "''");
    const pluginArg = params.pluginId ? ` -PluginId '${params.pluginId}'` : "";
    return (
      `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()\n` +
      `& '${this.remoteWorkspaceRoot}\\scripts\\inst-host-bridge.ps1' ` +
      `-Command ${params.command} ` +
      `-WorkspaceRoot '${this.remoteWorkspaceRoot}' ` +
      `-JobId '${params.jobId}'` +
      pluginArg +
      ` -WindowsUser '${this.windowsUser}' ` +
      `-TimeoutSec ${params.timeoutSec} ` +
      `-ExtraSearchDirsJson '${searchJsonLiteral}' ` +
      `-ExtraPresetDirsJson '${presetJsonLiteral}'\n`
    );
  }

  private parseAndVerifyBridgeOutput(
    stdout: string,
    expectedBridgeSha256: string
  ): { ok: true; obj: Record<string, unknown> } | { ok: false; reasonCode: string; reason: string } {
    const lines = stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const jsonLine = [...lines].reverse().find((l) => l.startsWith("{") && l.endsWith("}"));
    if (!jsonLine) {
      return {
        ok: false,
        reasonCode: "invalid_bridge_output",
        reason: `Windows inst-host-bridge から有効なJSON出力が得られませんでした: ${stdout.slice(0, 240)}`,
      };
    }
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(jsonLine) as Record<string, unknown>;
    } catch (err) {
      return {
        ok: false,
        reasonCode: "bridge_json_parse_error",
        reason: `Windows inst-host-bridge JSON解析失敗: ${(err as Error).message}`,
      };
    }
    if (parsed.bridgeVersion !== EXPECTED_INST_BRIDGE_VERSION) {
      return {
        ok: false,
        reasonCode: "bridge_version_mismatch",
        reason: `Windows inst-host-bridge の版 (${String(parsed.bridgeVersion)}) が期待値 (${EXPECTED_INST_BRIDGE_VERSION}) と一致しません。`,
      };
    }
    if (parsed.bridgeSha256 !== expectedBridgeSha256) {
      return {
        ok: false,
        reasonCode: "bridge_hash_mismatch",
        reason: "Windows inst-host-bridge の SHA-256 がローカルスクリプトと一致しません。",
      };
    }
    return { ok: true, obj: parsed };
  }

  async listPlugins(req: { jobId: string }): Promise<InstrumentListBackendResult> {
    if (!STRICT_UUID_RE.test(req.jobId)) {
      return { status: "failed", reasonCode: "invalid_job_id", reason: "jobId がUUIDv4形式ではありません。" };
    }
    let bridgeSha256: string;
    try {
      ({ bridgeSha256 } = await this.ensureHostAssetsSynced());
    } catch (err) {
      return { status: "failed", reasonCode: "ssh_sync_failed", reason: (err as Error).message };
    }

    let stdout: string;
    try {
      ({ stdout } = await this.runSshPowerShellStdin(
        this.buildBridgePowerShellCall({ command: "List", jobId: req.jobId, timeoutSec: 45 }),
        65_000
      ));
    } catch (err) {
      await this.cleanupRemoteOrphanJob(req.jobId);
      return { status: "failed", reasonCode: "ssh_execution_failed", reason: (err as Error).message };
    }

    const v = this.parseAndVerifyBridgeOutput(stdout, bridgeSha256);
    if (!v.ok) return { status: "failed", reasonCode: v.reasonCode, reason: v.reason };
    const obj = v.obj;
    const ni = obj.nonInterference as NonInterferenceTelemetry | undefined;

    if (obj.status !== "completed") {
      return {
        status: obj.status === "needs_user_action" ? "needs_user_action" : "failed",
        reasonCode: String(obj.reasonCode ?? obj.reason_code ?? "list_failed"),
        reason: String(obj.reason ?? "VST3一覧取得に失敗しました。"),
        nonInterference: ni,
      };
    }

    const plugins = Array.isArray(obj.plugins)
      ? (obj.plugins as Array<Record<string, unknown>>).map(stripHostPathsFromPluginInfo)
      : [];
    const scanDiagnostics: Vst3BinaryScanDiagnostic[] = Array.isArray(obj.scan_diagnostics)
      ? (obj.scan_diagnostics as Array<Record<string, unknown>>).map((d) => ({
          status: String(d.status ?? "unknown"),
          error: typeof d.error === "string" ? d.error : undefined,
          class_count: Array.isArray(d.classes) ? d.classes.length : 0,
        }))
      : [];

    return {
      status: "completed",
      hostVersion: typeof obj.host_version === "string" ? obj.host_version : undefined,
      scannedBinaryCount: typeof obj.scanned_binary_count === "number" ? obj.scanned_binary_count : plugins.length,
      plugins,
      scanDiagnostics,
      nonInterference: ni,
    };
  }

  async inspectPlugin(req: { jobId: string; pluginId: string }): Promise<InstrumentInspectBackendResult> {
    if (!STRICT_UUID_RE.test(req.jobId)) {
      return { status: "failed", reasonCode: "invalid_job_id", reason: "jobId がUUIDv4形式ではありません。" };
    }
    if (!STRICT_PLUGIN_ID_RE.test(req.pluginId)) {
      return { status: "failed", reasonCode: "invalid_plugin_id", reason: "plugin_id が32桁16進数ではありません。" };
    }
    let bridgeSha256: string;
    try {
      ({ bridgeSha256 } = await this.ensureHostAssetsSynced());
    } catch (err) {
      return { status: "failed", reasonCode: "ssh_sync_failed", reason: (err as Error).message };
    }

    let stdout: string;
    try {
      ({ stdout } = await this.runSshPowerShellStdin(
        this.buildBridgePowerShellCall({
          command: "Inspect",
          jobId: req.jobId,
          pluginId: req.pluginId.toUpperCase(),
          timeoutSec: 30,
        }),
        50_000
      ));
    } catch (err) {
      await this.cleanupRemoteOrphanJob(req.jobId);
      return { status: "failed", reasonCode: "ssh_execution_failed", reason: (err as Error).message };
    }

    const v = this.parseAndVerifyBridgeOutput(stdout, bridgeSha256);
    if (!v.ok) return { status: "failed", reasonCode: v.reasonCode, reason: v.reason };
    const obj = v.obj;
    const ni = obj.nonInterference as NonInterferenceTelemetry | undefined;

    if (obj.status !== "completed" || !obj.plugin || typeof obj.plugin !== "object") {
      return {
        status: obj.status === "needs_user_action" ? "needs_user_action" : "failed",
        reasonCode: String(obj.reasonCode ?? obj.reason_code ?? "inspect_failed"),
        reason: String(obj.reason ?? "VST3詳細検査に失敗しました。"),
        nonInterference: ni,
      };
    }

    return {
      status: "completed",
      hostVersion: typeof obj.host_version === "string" ? obj.host_version : undefined,
      plugin: stripHostPathsFromPluginInfo(obj.plugin as Record<string, unknown>),
      nonInterference: ni,
    };
  }

  async listPresets(req: { jobId: string; pluginId: string }): Promise<InstrumentPresetsBackendResult> {
    if (!STRICT_UUID_RE.test(req.jobId)) {
      return { status: "failed", reasonCode: "invalid_job_id", reason: "jobId がUUIDv4形式ではありません。" };
    }
    if (!STRICT_PLUGIN_ID_RE.test(req.pluginId)) {
      return { status: "failed", reasonCode: "invalid_plugin_id", reason: "plugin_id が32桁16進数ではありません。" };
    }
    let bridgeSha256: string;
    try {
      ({ bridgeSha256 } = await this.ensureHostAssetsSynced());
    } catch (err) {
      return { status: "failed", reasonCode: "ssh_sync_failed", reason: (err as Error).message };
    }

    let stdout: string;
    try {
      ({ stdout } = await this.runSshPowerShellStdin(
        this.buildBridgePowerShellCall({
          command: "Presets",
          jobId: req.jobId,
          pluginId: req.pluginId.toUpperCase(),
          timeoutSec: 30,
        }),
        50_000
      ));
    } catch (err) {
      await this.cleanupRemoteOrphanJob(req.jobId);
      return { status: "failed", reasonCode: "ssh_execution_failed", reason: (err as Error).message };
    }

    const v = this.parseAndVerifyBridgeOutput(stdout, bridgeSha256);
    if (!v.ok) return { status: "failed", reasonCode: v.reasonCode, reason: v.reason };
    const obj = v.obj;
    const ni = obj.nonInterference as NonInterferenceTelemetry | undefined;

    if (obj.status !== "completed") {
      return {
        status: obj.status === "needs_user_action" ? "needs_user_action" : "failed",
        reasonCode: String(obj.reasonCode ?? obj.reason_code ?? "presets_failed"),
        reason: String(obj.reason ?? "プリセット一覧取得に失敗しました。"),
        nonInterference: ni,
      };
    }

    const presets: RawVst3PresetEntry[] = Array.isArray(obj.presets)
      ? (obj.presets as Array<Record<string, unknown>>).map((p) => ({
          source: p.source === "vstpreset_file" ? "vstpreset_file" : "program_list",
          name: String(p.name ?? ""),
          preset_path: typeof p.preset_path === "string" ? p.preset_path : null,
          program_list_id: typeof p.program_list_id === "number" ? p.program_list_id : null,
          program_index: typeof p.program_index === "number" ? p.program_index : null,
        }))
      : [];

    return {
      status: "completed",
      hostVersion: typeof obj.host_version === "string" ? obj.host_version : undefined,
      pluginId: typeof obj.plugin_id === "string" ? obj.plugin_id.toUpperCase() : req.pluginId.toUpperCase(),
      pluginName: typeof obj.plugin_name === "string" ? obj.plugin_name : undefined,
      presets,
      nonInterference: ni,
    };
  }

  async renderInstrument(req: {
    jobId: string;
    jobSpec: InstrumentRenderJobSpec;
    localOutputWavPath: string;
    expectedDurationSec?: number;
  }): Promise<InstrumentRenderBackendResult> {
    if (!STRICT_UUID_RE.test(req.jobId)) {
      return { status: "failed", reasonCode: "invalid_job_id", reason: "jobId がUUIDv4形式ではありません。" };
    }
    if (!STRICT_PLUGIN_ID_RE.test(req.jobSpec.plugin_id)) {
      return { status: "failed", reasonCode: "invalid_plugin_id", reason: "plugin_id が32桁16進数ではありません。" };
    }

    let bridgeSha256: string;
    try {
      ({ bridgeSha256 } = await this.ensureHostAssetsSynced());
    } catch (err) {
      return { status: "failed", reasonCode: "ssh_sync_failed", reason: (err as Error).message };
    }

    const remoteJobDir = `${this.remoteWorkspaceRoot}\\inst-jobs\\${req.jobId}`;
    const localSpecPath = path.join(path.dirname(req.localOutputWavPath), "job.json");
    fs.mkdirSync(path.dirname(localSpecPath), { recursive: true });
    fs.writeFileSync(localSpecPath, JSON.stringify(req.jobSpec, null, 2), "utf8");

    try {
      await this.runSshPowerShellStdin(`New-Item -ItemType Directory -Force -Path '${remoteJobDir}' | Out-Null`, 15_000);
      await this.scpToWindows([localSpecPath], `${remoteJobDir}/job.json`);
    } catch (err) {
      return { status: "failed", reasonCode: "ssh_stage_failed", reason: (err as Error).message };
    }

    const effectiveTimeoutSec = computeEffectiveRenderTimeoutSec(this.renderTimeoutSec, req.expectedDurationSec);
    let stdout: string;
    try {
      ({ stdout } = await this.runSshPowerShellStdin(
        this.buildBridgePowerShellCall({
          command: "Render",
          jobId: req.jobId,
          timeoutSec: effectiveTimeoutSec,
        }),
        (effectiveTimeoutSec + 30) * 1000
      ));
    } catch (err) {
      await this.cleanupRemoteOrphanJob(req.jobId);
      return { status: "failed", reasonCode: "ssh_execution_failed", reason: (err as Error).message };
    }

    const v = this.parseAndVerifyBridgeOutput(stdout, bridgeSha256);
    if (!v.ok) return { status: "failed", reasonCode: v.reasonCode, reason: v.reason };
    const obj = v.obj;
    const ni = obj.nonInterference as NonInterferenceTelemetry | undefined;

    if (obj.status !== "completed" || obj.wavReady !== true) {
      return {
        status: obj.status === "needs_user_action" ? "needs_user_action" : "failed",
        reasonCode: String(obj.reasonCode ?? obj.reason_code ?? "render_failed"),
        reason: String(obj.reason ?? "楽器VST3レンダリングに失敗しました。"),
        wavReady: false,
        warnings: Array.isArray(obj.warnings) ? obj.warnings.map(String) : [],
        nonInterference: ni,
      };
    }

    const tmpLocalWav = `${req.localOutputWavPath}.tmp_${process.pid}`;
    try {
      await this.scpFromWindows(`${remoteJobDir}\\output.wav`, tmpLocalWav);
      fs.renameSync(tmpLocalWav, req.localOutputWavPath);
    } catch (err) {
      try {
        if (fs.existsSync(tmpLocalWav)) fs.unlinkSync(tmpLocalWav);
      } catch {}
      return {
        status: "failed",
        reasonCode: "wav_pull_failed",
        reason: `レンダリング済みWAVの回収に失敗しました: ${(err as Error).message}`,
        nonInterference: ni,
      };
    }

    const auxOutputs: AuxBusRenderedOutput[] = [];
    if (Array.isArray(obj.aux_outputs)) {
      for (const rawAux of obj.aux_outputs as Array<Record<string, unknown>>) {
        const remoteAux = typeof rawAux.wav_path === "string" ? rawAux.wav_path : "";
        const busIdx = typeof rawAux.bus_index === "number" ? rawAux.bus_index : 1;
        const busName = typeof rawAux.bus_name === "string" ? rawAux.bus_name : `aux_${busIdx}`;
        if (remoteAux && remoteAux.startsWith(remoteJobDir)) {
          const safeName = busName.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 32) || `aux_${busIdx}`;
          const localAux = path.join(path.dirname(req.localOutputWavPath), `instrument_aux${busIdx}_${safeName}.wav`);
          try {
            await this.scpFromWindows(remoteAux, localAux);
            auxOutputs.push({
              bus_index: busIdx,
              bus_name: busName,
              local_wav_path: localAux,
              peak_dbfs: typeof rawAux.peak_dbfs === "number" ? rawAux.peak_dbfs : -160,
              rms_dbfs: typeof rawAux.rms_dbfs === "number" ? rawAux.rms_dbfs : -160,
            });
          } catch {
            // Optional aux pull failure should not corrupt main output
          }
        }
      }
    }

    return {
      status: "completed",
      wavReady: true,
      pluginId: typeof obj.plugin_id === "string" ? obj.plugin_id.toUpperCase() : req.jobSpec.plugin_id.toUpperCase(),
      pluginName: typeof obj.plugin_name === "string" ? obj.plugin_name : undefined,
      auxOutputs,
      sampleRate: typeof obj.sample_rate === "number" ? obj.sample_rate : 48000,
      bitsPerSample: typeof obj.bits_per_sample === "number" ? obj.bits_per_sample : 24,
      channels: typeof obj.channels === "number" ? obj.channels : 2,
      renderedFrames: typeof obj.rendered_frames === "number" ? obj.rendered_frames : 0,
      durationSec: typeof obj.duration_sec === "number" ? obj.duration_sec : 0,
      latencyCompensatedSamples:
        typeof obj.latency_compensated_samples === "number" ? obj.latency_compensated_samples : 0,
      processMode: typeof obj.process_mode === "string" ? obj.process_mode : undefined,
      peakDbfs: typeof obj.peak_dbfs === "number" ? obj.peak_dbfs : -160,
      rmsDbfs: typeof obj.rms_dbfs === "number" ? obj.rms_dbfs : -160,
      maxAbsDcOffset: typeof obj.max_abs_dc_offset === "number" ? obj.max_abs_dc_offset : 0,
      clippedSamples: typeof obj.clipped_samples === "number" ? obj.clipped_samples : 0,
      nanOrInfSamples: typeof obj.nan_or_inf_samples === "number" ? obj.nan_or_inf_samples : 0,
      wallTimeMs: typeof obj.wall_time_ms === "number" ? obj.wall_time_ms : 0,
      cpuTimeMs: typeof obj.cpu_time_ms === "number" ? obj.cpu_time_ms : 0,
      peakWorkingSetMb: typeof obj.peak_working_set_mb === "number" ? obj.peak_working_set_mb : 0,
      warnings: Array.isArray(obj.warnings) ? obj.warnings.map(String) : [],
      nonInterference: ni,
    };
  }
}
