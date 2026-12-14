import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { evaluateVocalAudio, retuneScoreFromEvaluation, type VocalEvaluationReport } from "../audio/vocal-evaluator.js";
import { inspectWavFile, WavValidationError } from "../audio/wav.js";
import { InstrumentRegistryStore } from "../instrument/registry.js";
import {
  STRICT_PLUGIN_ID_RE,
  STRICT_PRESET_ID_RE,
  type AuxBusRenderedOutput,
  type InstrumentHostBackend,
  type PublicInstrumentPresetEntry,
  type Vst3BinaryScanDiagnostic,
  type Vst3PluginClassInfo,
} from "../instrument/types.js";
import { renderAllAccompanimentStems, STUDIO_SAMPLE_RATE, writeStereoPcm24Wav } from "../studio/accompaniment.js";
import { writeSongMidiFile } from "../studio/midi.js";
import { decodeWavToStereo, mixAndMasterSong, type LoudnessReport } from "../studio/mixer.js";
import {
  commitManifestRevision,
  createSongManifest,
  loadSongManifest,
  saveSongManifest,
  type SongInstrumentTrack,
  type SongManifest,
  type SongVocalTrack,
} from "../studio/song-manifest.js";
import { listInstalledVoicebanks } from "../vsqx/voicebanks.js";
import { SerialExecutionLock } from "../render/lock.js";
import { EXPECTED_MONITOR_SCHEMA_VERSION, type JobMetadata, type NonInterferenceTelemetry, type RenderBackend, type ScoreWarning, type ValidationIssue, type VocalScoreInput } from "../types.js";
import { computeDurationSecFromTempoMap, generateVsqxFromResolved, validateAndResolveScore } from "../vsqx/converter.js";
import { loadTemplateXml } from "../vsqx/template.js";


const StrictNonNegIntSchema = z.number().finite().int().min(0);
const StrictPosIntSchema = z.number().finite().int().min(1);
const StrictSignedIntSchema = z.number().finite().int();
const StrictNonNegNumSchema = z.number().finite().min(0);
const StrictPosNumSchema = z.number().finite().gt(0);

const EventMonitorReportStrictSchema = z
  .object({
    monitorSchemaVersion: StrictSignedIntSchema,
    monitorDurationMs: StrictPosNumSchema,
    userIdleMsAtStart: StrictNonNegIntSchema,
    hookSysInstalled: z.boolean(),
    hookObjInstalled: z.boolean(),
    hooksInstalled: z.boolean(),
    hookInstallError: StrictSignedIntSchema,
    childLaunched: z.boolean(),
    childExited: z.boolean(),
    postExitDrainCompleted: z.boolean(),
    monitorHealthy: z.boolean(),
    childPid: StrictNonNegIntSchema,
    childExitCode: StrictSignedIntSchema,
    timedOut: z.boolean(),
    consoleShowOrCreateCount: StrictNonNegIntSchema,
    explorerShowCount: StrictNonNegIntSchema,
    dialog32770UncloakedShowCount: StrictNonNegIntSchema,
    dialog32770CloakedCount: StrictNonNegIntSchema,
    foregroundDepartureCount: StrictNonNegIntSchema,
    foregroundToTrackedProcessCount: StrictNonNegIntSchema,
    userAppForegroundSwitchCount: StrictNonNegIntSchema,
    focusToTrackedProcessCount: StrictNonNegIntSchema,
    menuOrCaptureToTrackedProcessCount: StrictNonNegIntSchema,
    maxForegroundDepartureMs: StrictNonNegNumSchema,
    maxTrackedForegroundMs: StrictNonNegNumSchema,
    clipboardSeqDelta: StrictSignedIntSchema,
    events: z.array(z.record(z.string(), z.unknown())),
  })
  .strict();

const NonInterferenceTelemetryStrictSchema = z
  .object({
    executionMode: z.enum([
      "dedicated_vst2_cli_isolated_desktop",
      "dedicated_vst3_cli_isolated_desktop",
      "zero_console_cloaked_win32_cubase_0x0820",
      "zero_console_cloaked_win32_0x0260",
    ]),
    initialForegroundIsDaw: z.boolean(),
    focusStolenByDaw: z.boolean(),
    maxFocusStolenDurationMs: StrictNonNegNumSchema,
    cursorMovedByWorker: z.boolean(),
    globalKeyboardSentByWorker: z.boolean(),
    clipboardModifiedByWorker: z.boolean(),
    clipboardSeqDeltaDuringDialogs: StrictNonNegIntSchema.optional(),
    clipboardSequenceChangedOverall: z.boolean(),
    cubaseWasMinimized: z.boolean(),
    piaproWasMinimized: z.boolean(),
    telemetrySampleCount: StrictPosIntSchema,
    eventMonitor: EventMonitorReportStrictSchema,
  })
  .strict();

export function verifyNonInterferenceTelemetry(
  ni: unknown,
  requireProof: boolean,
  options: { allowNonZeroChildExit?: boolean } = {}
): { ok: true } | { ok: false; reasonCode: string; reason: string } {
  if (ni === undefined) {
    if (requireProof) {
      return {
        ok: false,
        reasonCode: "monitor_report_missing",
        reason: "非干渉監視テレメトリ (nonInterference) が欠落しているため、非干渉を証明できず失敗扱いとしました。",
      };
    }
    return { ok: true };
  }

  if (ni === null || typeof ni !== "object" || Array.isArray(ni)) {
    return {
      ok: false,
      reasonCode: "monitor_schema_invalid",
      reason: "非干渉監視テレメトリ (nonInterference) の型がオブジェクトではありません。",
    };
  }

  const rawRec = ni as Record<string, unknown>;
  if (!("eventMonitor" in rawRec) || rawRec.eventMonitor === undefined) {
    return {
      ok: false,
      reasonCode: "monitor_report_missing",
      reason: "SetWinEventHook 監視レポート (eventMonitor) が欠落しているため、非干渉を証明できず失敗扱いとしました。",
    };
  }

  const parsed = NonInterferenceTelemetryStrictSchema.safeParse(ni);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((iss) => `${iss.path.join(".") || "<root>"}: ${iss.message}`)
      .join("; ");
    return {
      ok: false,
      reasonCode: "monitor_schema_invalid",
      reason: `非干渉監視レポートのスキーマ検証に失敗しました（必須フィールド欠落または異常値）: ${details}`,
    };
  }

  const vNi = parsed.data;
  const evMon = vNi.eventMonitor;

  // 1. Report schema version consistency
  if (evMon.monitorSchemaVersion !== EXPECTED_MONITOR_SCHEMA_VERSION) {
    return {
      ok: false,
      reasonCode: "monitor_version_mismatch",
      reason: `eventMonitor のスキーマ版 (${evMon.monitorSchemaVersion}) が期待値 (${EXPECTED_MONITOR_SCHEMA_VERSION}) と一致しません。`,
    };
  }

  // 2. Prove SetWinEventHook initialization succeeded
  if (!evMon.hookSysInstalled || !evMon.hookObjInstalled || !evMon.hooksInstalled) {
    return {
      ok: false,
      reasonCode: "monitor_hook_install_failed",
      reason: `SetWinEventHook の初期化成功が確認できません (sys=${evMon.hookSysInstalled}, obj=${evMon.hookObjInstalled}, hooks=${evMon.hooksInstalled}, err=${evMon.hookInstallError})。`,
    };
  }

  if (evMon.hookInstallError !== 0) {
    return {
      ok: false,
      reasonCode: "monitor_state_inconsistent",
      reason: `hooksInstalled=true ですが hookInstallError=${evMon.hookInstallError} が非0で不整合です。`,
    };
  }

  // 3. Prove complete monitoring lifecycle span
  if (
    evMon.timedOut ||
    !evMon.childLaunched ||
    !evMon.childExited ||
    !evMon.postExitDrainCompleted ||
    evMon.childPid <= 0 ||
    !evMon.monitorHealthy
  ) {
    return {
      ok: false,
      reasonCode: "monitor_span_incomplete",
      reason:
        `SetWinEventHook 監視区間が不完全です ` +
        `(launched=${evMon.childLaunched}, pid=${evMon.childPid}, exited=${evMon.childExited}, ` +
        `drain=${evMon.postExitDrainCompleted}, timedOut=${evMon.timedOut}, healthy=${evMon.monitorHealthy})。`,
    };
  }

  // 4. Exit-code and state consistency
  if (!options.allowNonZeroChildExit && evMon.childExitCode !== 0) {
    return {
      ok: false,
      reasonCode: "monitor_child_exit_nonzero",
      reason: `正常完了判定に対し監視対象プロセスの終了コードが非0です (childExitCode=${evMon.childExitCode})。`,
    };
  }

  if (evMon.foregroundToTrackedProcessCount + evMon.userAppForegroundSwitchCount !== evMon.foregroundDepartureCount) {
    return {
      ok: false,
      reasonCode: "monitor_state_inconsistent",
      reason:
        `前面遷移カウンターの内訳が不整合です ` +
        `(tracked=${evMon.foregroundToTrackedProcessCount} + user=${evMon.userAppForegroundSwitchCount} != total=${evMon.foregroundDepartureCount})。`,
    };
  }

  if (
    (evMon.foregroundDepartureCount === 0 && (evMon.maxForegroundDepartureMs > 0 || evMon.maxTrackedForegroundMs > 0)) ||
    (evMon.foregroundToTrackedProcessCount === 0 && evMon.maxTrackedForegroundMs > 0)
  ) {
    return {
      ok: false,
      reasonCode: "monitor_state_inconsistent",
      reason: "前面遷移回数0件に対して前面逸脱時間が正の値となっており不整合です。",
    };
  }

  // 5. Separately prove zero interference by tracked tool/DAW processes
  //    (Benign user switching between pre-existing/unrelated user apps — userAppForegroundSwitchCount — is allowed)
  const isIsolatedCli =
    vNi.executionMode === "dedicated_vst2_cli_isolated_desktop" ||
    vNi.executionMode === "dedicated_vst3_cli_isolated_desktop";
  const cloakedDlg = isIsolatedCli ? evMon.dialog32770CloakedCount : 0;
  if (
    evMon.consoleShowOrCreateCount > 0 ||
    evMon.explorerShowCount > 0 ||
    evMon.dialog32770UncloakedShowCount > 0 ||
    cloakedDlg > 0 ||
    evMon.foregroundToTrackedProcessCount > 0 ||
    evMon.focusToTrackedProcessCount > 0 ||
    evMon.menuOrCaptureToTrackedProcessCount > 0 ||
    vNi.focusStolenByDaw ||
    vNi.cursorMovedByWorker ||
    vNi.globalKeyboardSentByWorker ||
    vNi.clipboardModifiedByWorker
  ) {
    return {
      ok: false,
      reasonCode: "non_interference_violation",
      reason:
        `非干渉違反が検出されました ` +
        `(console=${evMon.consoleShowOrCreateCount}, explorer=${evMon.explorerShowCount}, ` +
        `dialog=${evMon.dialog32770UncloakedShowCount}/${cloakedDlg}, ` +
        `fgTracked=${evMon.foregroundToTrackedProcessCount}, focusTracked=${evMon.focusToTrackedProcessCount}, ` +
        `menuCapture=${evMon.menuOrCaptureToTrackedProcessCount}, focusStolenByDaw=${vNi.focusStolenByDaw}, ` +
        `clipboardModified=${vNi.clipboardModifiedByWorker})。`,
    };
  }

  return { ok: true };
}

function computeVerifiedMinDurationSecFromJobDir(jobDir: string, fallbackBpm: number, resumeManualExport: boolean): number {
  const scoreFilePath = path.join(jobDir, "score.json");
  let sc: { bpm?: unknown; tempo_map?: unknown; notes?: unknown };
  try {
    sc = JSON.parse(fs.readFileSync(scoreFilePath, "utf8")) as { bpm?: unknown; tempo_map?: unknown; notes?: unknown };
  } catch (err) {
    throw new WavValidationError(
      "corrupt_job_score",
      `ジョブの score.json を読み込めないため期待曲長を検証できません: ${(err as Error).message}`
    );
  }
  if (!sc || typeof sc !== "object" || !Array.isArray(sc.notes) || sc.notes.length === 0) {
    throw new WavValidationError("corrupt_job_score", "ジョブの score.json に有効な音符配列がありません。");
  }
  const baseBpm = typeof sc.bpm === "number" && Number.isFinite(sc.bpm) && sc.bpm >= 20 ? sc.bpm : Math.max(20, fallbackBpm || 120);
  const tempoMap: Array<{ tick: number; bpm: number }> =
    Array.isArray(sc.tempo_map) && sc.tempo_map.length > 0
      ? (sc.tempo_map as Array<{ tick: number; bpm: number }>)
      : [{ tick: 0, bpm: baseBpm }];

  const starts: number[] = [];
  const ends: number[] = [];
  for (const rawNote of sc.notes as Array<{ start?: unknown; duration?: unknown }>) {
    if (
      typeof rawNote?.start !== "number" ||
      !Number.isFinite(rawNote.start) ||
      rawNote.start < 0 ||
      typeof rawNote?.duration !== "number" ||
      !Number.isFinite(rawNote.duration) ||
      rawNote.duration <= 0
    ) {
      throw new WavValidationError("corrupt_job_score", "ジョブの score.json 内の音符 start/duration が破損しています。");
    }
    starts.push(rawNote.start);
    ends.push(rawNote.start + rawNote.duration);
  }
  const minStartTicks = Math.min(...starts);
  const fullEndTicks = Math.max(480, Math.max(...ends));
  const fullTimelineSec = computeDurationSecFromTempoMap(fullEndTicks, tempoMap, baseBpm);
  const expectedSec =
    resumeManualExport && minStartTicks > 0
      ? Math.max(0.25, fullTimelineSec - computeDurationSecFromTempoMap(minStartTicks, tempoMap, baseBpm))
      : Math.max(0.25, fullTimelineSec);
  return Number((expectedSec * 0.88).toFixed(4));
}

const STRICT_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const VibratoPointSchema = z
  .object({
    pos: z.number(),
    value: z.number(),
  })
  .strict();

const NoteVibratoSchema = z
  .object({
    type: z.number().optional(),
    length: z.number().optional(),
    depth: z.union([z.number(), z.array(VibratoPointSchema)]).optional(),
    rate: z.union([z.number(), z.array(VibratoPointSchema)]).optional(),
  })
  .strict();

const NoteEvecSchema = z
  .object({
    color: z.enum(["soft", "power"]).optional(),
    consonant: z.enum(["mild", "strong"]).optional(),
    release: z.enum(["short", "long"]).optional(),
  })
  .strict();

const NoteArgumentSchema = z
  .object({
    start: z.number(),
    duration: z.number(),
    pitch: z.number(),
    lyric: z.string(),
    velocity: z.number().optional(),
    phoneme: z.string().optional(),
    accent: z.number().optional(),
    decay: z.number().optional(),
    bend_depth: z.number().optional(),
    bend_length: z.number().optional(),
    opening: z.number().optional(),
    rise_portamento: z.boolean().optional(),
    fall_portamento: z.boolean().optional(),
    vibrato: NoteVibratoSchema.optional(),
    evec: NoteEvecSchema.optional(),
  })
  .strict();

const ControlPointSchema = z
  .object({
    tick: z.number(),
    value: z.number(),
  })
  .strict();

const ControlCurvesSchema = z
  .object({
    dynamics: z.array(ControlPointSchema).optional(),
    breathiness: z.array(ControlPointSchema).optional(),
    brightness: z.array(ControlPointSchema).optional(),
    clearness: z.array(ControlPointSchema).optional(),
    gender: z.array(ControlPointSchema).optional(),
    portamento: z.array(ControlPointSchema).optional(),
    pitch_bend: z.array(ControlPointSchema).optional(),
    pitch_bend_sens: z.array(ControlPointSchema).optional(),
    growl: z.array(ControlPointSchema).optional(),
    cross_synthesis: z.array(ControlPointSchema).optional(),
  })
  .strict();

const PrepareVocalArgumentSchema = z
  .object({
    bpm: z.number(),
    notes: z.array(NoteArgumentSchema),
    singer: z.string().optional(),
    xsy_singer: z.string().optional(),
    time_signature: z
      .object({
        numerator: z.number(),
        denominator: z.number(),
      })
      .strict()
      .optional(),
    tempo_map: z
      .array(
        z
          .object({
            tick: z.number(),
            bpm: z.number(),
          })
          .strict()
      )
      .optional(),
    control_curves: ControlCurvesSchema.optional(),
  })
  .strict();

const RenderVocalArgumentSchema = z
  .object({
    job_id: z.string(),
    resume_manual_export: z.boolean().optional(),
  })
  .strict();

export interface VocalServiceOptions {
  dataDir: string;
  baselineVsqxPath?: string;
  backend: RenderBackend;
  instrumentBackend?: InstrumentHostBackend;
  lock?: SerialExecutionLock;
  silencePeakThreshold?: number;
}

export interface PrepareVocalResponse {
  status: "prepared" | "invalid_input";
  job_id: string | null;
  vsqx_path: string | null;
  warnings: ScoreWarning[];
  errors?: ValidationIssue[];
  reason?: string;
  summary?: {
    bpm: number;
    note_count: number;
    pre_measure: number;
    pre_measure_ticks: number;
    singing_ticks: number;
    singing_duration_sec: number;
    part_play_time_ticks: number;
    region_duration_sec: number;
    template_source: "baseline_file" | "builtin_vsq4";
    schema_version: "vsq4" | "vsq3";
    singer: { id: string; name: string; bs: number; pc: number; id2?: string };
    time_signature?: { numerator: number; denominator: number };
    control_curve_counts?: Record<string, number>;
    notes: Array<{
      index: number;
      start: number;
      duration: number;
      pitch: number;
      velocity?: number;
      lyric: string;
      phoneme: string;
      phoneme_locked?: boolean;
    }>;
  };
}

export interface RenderVocalResponse {
  status: "completed" | "needs_user_action" | "failed";
  job_id: string;
  wav_path: string | null;
  duration_sec: number | null;
  peak: number | null;
  peak_dbfs: number | null;
  rms_dbfs: number | null;
  sample_rate: number | null;
  channels: number | null;
  bits_per_sample: number | null;
  reason_code: string | null;
  reason: string | null;
  required_action?: string[];
  wav_collected?: boolean;
  cleanup_verified?: boolean;
  next_job_ready?: boolean;
  non_interference?: NonInterferenceTelemetry;
  remote_vsqx_path?: string | null;
  remote_wav_path?: string | null;
}

export class VocalMcpService {
  readonly dataDir: string;
  readonly jobsDir: string;
  readonly instrumentJobsDir: string;
  readonly songsDir: string;
  readonly baselineVsqxPath: string;
  readonly backend: RenderBackend;
  readonly instrumentBackend?: InstrumentHostBackend;
  readonly instrumentRegistry: InstrumentRegistryStore;
  readonly lock: SerialExecutionLock;
  readonly silencePeakThreshold: number;

  constructor(options: VocalServiceOptions) {
    this.dataDir = path.resolve(options.dataDir);
    this.jobsDir = path.join(this.dataDir, "jobs");
    this.instrumentJobsDir = path.join(this.dataDir, "instrument-jobs");
    this.songsDir = path.join(this.dataDir, "songs");
    this.baselineVsqxPath = options.baselineVsqxPath
      ? path.resolve(options.baselineVsqxPath)
      : path.join(this.dataDir, "baseline", "baseline.vsqx");
    this.backend = options.backend;
    this.instrumentBackend = options.instrumentBackend;
    this.instrumentRegistry = new InstrumentRegistryStore(this.dataDir);
    this.lock = options.lock ?? new SerialExecutionLock(path.join(this.dataDir, "render.lock"));
    this.silencePeakThreshold = options.silencePeakThreshold ?? 0.001;

    fs.mkdirSync(this.jobsDir, { recursive: true });
    fs.mkdirSync(this.instrumentJobsDir, { recursive: true });
    fs.mkdirSync(this.songsDir, { recursive: true });
    fs.mkdirSync(path.dirname(this.baselineVsqxPath), { recursive: true });
  }

  prepareVocal(rawArgs: unknown): { isError: boolean; payload: PrepareVocalResponse } {
    // 1. Strict schema check (rejects arbitrary path/command fields)
    const parsedSchema = PrepareVocalArgumentSchema.safeParse(rawArgs);
    if (!parsedSchema.success) {
      const msg = parsedSchema.error.issues
        .map((iss) => `${iss.path.join(".") || "(root)"}: ${iss.message}`)
        .join("; ");
      return {
        isError: true,
        payload: {
          status: "invalid_input",
          job_id: null,
          vsqx_path: null,
          warnings: [],
          reason: `入力スキーマ検証エラー（未許可フィールドまたは型不一致）: ${msg}`,
        },
      };
    }

    // 2. Domain & musical validation + Japanese kana -> X-SAMPA conversion
    const validated = validateAndResolveScore(parsedSchema.data);
    if (!validated.valid) {
      return {
        isError: true,
        payload: {
          status: "invalid_input",
          job_id: null,
          vsqx_path: null,
          warnings: validated.warnings,
          errors: validated.issues,
          reason: validated.issues.map((i) => i.message).join(" / "),
        },
      };
    }

    // 3. Load baseline VSQX copy (or built-in vsq4 fallback)
    const loadedTemplate = loadTemplateXml(this.baselineVsqxPath);
    const warnings = [...validated.warnings];
    if (loadedTemplate.source === "builtin_vsq4") {
      warnings.push({
        code: "baseline_vsqx_fallback",
        message: `基準VSQX (${this.baselineVsqxPath}) が未配置のため、標準vsq4テンプレートから生成しました。実機で基準VSQXを配置すると実機のcompID/設定が自動継承されます。`,
      });
    }

    const artifact = generateVsqxFromResolved(validated.bpm, validated.notes, {
      templateXml: loadedTemplate.xml,
      timeSignature: validated.timeSignature,
      tempoMap: validated.tempoMap,
      explicitSinger: validated.explicitSinger,
      xsySinger: validated.xsySinger,
      controlCurves: validated.controlCurves,
      warningsOut: warnings,
    });

    // 4. Write to isolated job folder (never accepts caller-provided paths)
    const jobId = crypto.randomUUID();
    const jobDir = path.join(this.jobsDir, jobId);
    fs.mkdirSync(jobDir, { recursive: false });

    const scorePath = path.join(jobDir, "score.json");
    const vsqxPath = path.join(jobDir, "vocal.vsqx");
    const metaPath = path.join(jobDir, "meta.json");

    fs.writeFileSync(scorePath, JSON.stringify(parsedSchema.data, null, 2) + "\n", "utf8");
    fs.writeFileSync(vsqxPath, artifact.xml, "utf8");

    const meta: JobMetadata = {
      job_id: jobId,
      created_at: new Date().toISOString(),
      bpm: artifact.summary.bpm,
      singer_id: artifact.summary.singer.id,
      singer_name: artifact.summary.singer.name,
      note_count: artifact.summary.notes.length,
      singing_ticks: artifact.singingTicks,
      singing_duration_sec: artifact.singingDurationSec,
      part_play_time_ticks: artifact.summary.partPlayTimeTicks,
      region_duration_sec: artifact.regionDurationSec,
      pre_measure: artifact.summary.preMeasure,
      pre_measure_ticks: artifact.summary.preMeasureTicks,
      template_source: loadedTemplate.source,
      vsqx_path: vsqxPath,
      warnings,
      status: "prepared",
    };
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2) + "\n", "utf8");

    return {
      isError: false,
      payload: {
        status: "prepared",
        job_id: jobId,
        vsqx_path: vsqxPath,
        warnings,
        summary: {
          bpm: artifact.summary.bpm,
          note_count: artifact.summary.notes.length,
          pre_measure: artifact.summary.preMeasure,
          pre_measure_ticks: artifact.summary.preMeasureTicks,
          singing_ticks: artifact.singingTicks,
          singing_duration_sec: artifact.singingDurationSec,
          part_play_time_ticks: artifact.summary.partPlayTimeTicks,
          region_duration_sec: artifact.regionDurationSec,
          template_source: loadedTemplate.source,
          schema_version: artifact.summary.schemaVersion,
          singer: artifact.summary.singer,
          time_signature: artifact.summary.timeSignature,
          ...(artifact.summary.controlCurves
            ? {
                control_curve_counts: Object.fromEntries(
                  Object.entries(artifact.summary.controlCurves).map(([k, v]) => [k, v.length])
                ),
              }
            : {}),
          notes: artifact.summary.notes.map((n) => ({
            index: n.index,
            start: n.start,
            duration: n.duration,
            pitch: n.pitch,
            velocity: n.velocity,
            lyric: n.lyric,
            phoneme: n.phoneme,
            phoneme_locked: n.phonemeLocked,
          })),
        },
      },
    };
  }

  async renderVocal(rawArgs: unknown): Promise<{ isError: boolean; payload: RenderVocalResponse }> {
    const parsedSchema = RenderVocalArgumentSchema.safeParse(rawArgs);
    if (!parsedSchema.success) {
      const msg = parsedSchema.error.issues
        .map((iss) => `${iss.path.join(".") || "(root)"}: ${iss.message}`)
        .join("; ");
      return {
        isError: true,
        payload: {
          status: "failed",
          job_id: typeof (rawArgs as Record<string, unknown> | null)?.job_id === "string"
            ? String((rawArgs as Record<string, unknown>).job_id)
            : "invalid",
          wav_path: null,
          duration_sec: null,
          peak: null,
          peak_dbfs: null,
          rms_dbfs: null,
          sample_rate: null,
          channels: null,
          bits_per_sample: null,
          reason_code: "invalid_arguments",
          reason: `入力スキーマ検証エラー（未許可フィールドまたは型不一致）: ${msg}`,
        },
      };
    }

    const { job_id: jobId, resume_manual_export: resumeManualExport = false } = parsedSchema.data;

    // Reject path traversal / non-UUID job IDs immediately
    if (!STRICT_UUID_RE.test(jobId)) {
      return {
        isError: true,
        payload: {
          status: "failed",
          job_id: jobId,
          wav_path: null,
          duration_sec: null,
          peak: null,
          peak_dbfs: null,
          rms_dbfs: null,
          sample_rate: null,
          channels: null,
          bits_per_sample: null,
          reason_code: "invalid_job_id",
          reason: "不正な job_id 形式です。prepare_vocal が返した UUIDv4 を指定してください（任意パスは受け付けません）。",
        },
      };
    }

    // Serialize all GUI / render operations
    return this.lock.runExclusive(async () => {
      const jobDir = path.resolve(this.jobsDir, jobId);
      // Belt-and-suspenders containment check
      if (path.dirname(jobDir) !== this.jobsDir) {
        return {
          isError: true,
          payload: {
            status: "failed",
            job_id: jobId,
            wav_path: null,
            duration_sec: null,
            peak: null,
            peak_dbfs: null,
            rms_dbfs: null,
            sample_rate: null,
            channels: null,
            bits_per_sample: null,
            reason_code: "path_traversal_rejected",
            reason: "ジョブディレクトリ境界外のパスは拒否されました。",
          },
        };
      }

      const metaPath = path.join(jobDir, "meta.json");
      const vsqxPath = path.join(jobDir, "vocal.vsqx");
      const wavPath = path.join(jobDir, "vocal.wav");

      if (!fs.existsSync(metaPath) || !fs.existsSync(vsqxPath)) {
        return {
          isError: true,
          payload: {
            status: "failed",
            job_id: jobId,
            wav_path: null,
            duration_sec: null,
            peak: null,
            peak_dbfs: null,
            rms_dbfs: null,
            sample_rate: null,
            channels: null,
            bits_per_sample: null,
            reason_code: "unknown_job",
            reason: `指定された job_id (${jobId}) は存在しません。先に prepare_vocal を実行してください。`,
          },
        };
      }

      const meta = JSON.parse(fs.readFileSync(metaPath, "utf8")) as JobMetadata;

      const canResumeManual =
        meta.status === "needs_user_action" ||
        (meta.status === "failed" && typeof meta.action_requested_at === "string");
      if (resumeManualExport && !canResumeManual) {
        return {
          isError: true,
          payload: {
            status: "failed",
            job_id: jobId,
            wav_path: null,
            duration_sec: null,
            peak: null,
            peak_dbfs: null,
            rms_dbfs: null,
            sample_rate: null,
            channels: null,
            bits_per_sample: null,
            reason_code: "resume_not_pending",
            reason: `ジョブ ${jobId} は手動操作待ち (needs_user_action) 状態ではありません (現在の状態: ${meta.status})。`,
          },
        };
      }

      const attemptStartMs = Date.now();
      const attemptStartedIso = new Date(attemptStartMs).toISOString();

      // Remove any pre-existing local vocal.wav before fresh render so old files cannot pass as new output
      if (!resumeManualExport && fs.existsSync(wavPath)) {
        fs.rmSync(wavPath, { force: true });
      }

      meta.status = "rendering";
      meta.last_attempt_started_at = attemptStartedIso;
      fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2) + "\n", "utf8");

      const backendResult = await this.backend.render({
        jobId,
        localJobDir: jobDir,
        localVsqxPath: vsqxPath,
        localOutputWavPath: wavPath,
        meta,
        resumeManualExport,
      });

      if (backendResult.status === "needs_user_action") {
        if (
          backendResult.nonInterference !== undefined ||
          (!resumeManualExport && Boolean(this.backend.requiresNonInterferenceProof) && backendResult.wavCollected === true)
        ) {
          const niCheck = verifyNonInterferenceTelemetry(backendResult.nonInterference, true, {
            allowNonZeroChildExit: true,
          });
          if (!niCheck.ok) {
            fs.rmSync(wavPath, { force: true });
            meta.status = "failed";
            meta.last_reason_code = niCheck.reasonCode;
            meta.last_reason = niCheck.reason;
            fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2) + "\n", "utf8");
            return {
              isError: true,
              payload: {
                status: "failed",
                job_id: jobId,
                wav_path: null,
                duration_sec: null,
                peak: null,
                peak_dbfs: null,
                rms_dbfs: null,
                sample_rate: null,
                channels: null,
                bits_per_sample: null,
                reason_code: niCheck.reasonCode,
                reason: niCheck.reason,
                wav_collected: false,
                cleanup_verified: false,
                next_job_ready: false,
                non_interference: backendResult.nonInterference,
              },
            };
          }
        }

        let collectedWavPath: string | null = null;
        let collectedInspected: ReturnType<typeof inspectWavFile> | null = null;

        if (backendResult.wavCollected && backendResult.localWavPath) {
          const candidateWav = path.resolve(backendResult.localWavPath);
          if (candidateWav === wavPath && fs.existsSync(wavPath)) {
            const wavStat = fs.statSync(wavPath);
            const minFreshMs = resumeManualExport
              ? Date.parse(meta.created_at) - 2_000
              : attemptStartMs - 2_000;
            if (wavStat.mtimeMs < minFreshMs) {
              fs.rmSync(wavPath, { force: true });
              meta.status = "failed";
              meta.last_reason_code = "stale_output_file";
              meta.last_reason = "旧ファイル検出: 回収されたWAVの更新時刻が実行開始時刻より古いため拒否しました。";
              fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2) + "\n", "utf8");
              return {
                isError: true,
                payload: {
                  status: "failed",
                  job_id: jobId,
                  wav_path: null,
                  duration_sec: null,
                  peak: null,
                  peak_dbfs: null,
                  rms_dbfs: null,
                  sample_rate: null,
                  channels: null,
                  bits_per_sample: null,
                  reason_code: "stale_output_file",
                  reason: meta.last_reason,
                  wav_collected: false,
                  cleanup_verified: false,
                  next_job_ready: false,
                  remote_vsqx_path: backendResult.remoteVsqxPath ?? null,
                  remote_wav_path: backendResult.remoteWavPath ?? null,
                },
              };
            }
            try {
              const minExpectedSec = computeVerifiedMinDurationSecFromJobDir(jobDir, meta.bpm, resumeManualExport);
              collectedInspected = inspectWavFile(wavPath, {
                minDurationSec: minExpectedSec,
                silencePeakThreshold: this.silencePeakThreshold,
              });
              collectedWavPath = wavPath;
              meta.wav_path = wavPath;
              meta.wav_metrics = {
                duration_sec: collectedInspected.durationSec,
                peak: collectedInspected.peak,
                peak_dbfs: collectedInspected.peakDbfs,
                rms_dbfs: collectedInspected.rmsDbfs,
                sample_rate: collectedInspected.sampleRate,
                channels: collectedInspected.channels,
                bits_per_sample: collectedInspected.bitsPerSample,
              };
            } catch (err) {
              fs.rmSync(wavPath, { force: true });
              const code = err instanceof WavValidationError ? err.code : "wav_decode_error";
              const reason = err instanceof Error ? err.message : String(err);
              meta.status = "failed";
              meta.last_reason_code = code;
              meta.last_reason = reason;
              fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2) + "\n", "utf8");
              return {
                isError: true,
                payload: {
                  status: "failed",
                  job_id: jobId,
                  wav_path: null,
                  duration_sec: null,
                  peak: null,
                  peak_dbfs: null,
                  rms_dbfs: null,
                  sample_rate: null,
                  channels: null,
                  bits_per_sample: null,
                  reason_code: code,
                  reason,
                  wav_collected: false,
                  cleanup_verified: false,
                  next_job_ready: false,
                  remote_vsqx_path: backendResult.remoteVsqxPath ?? null,
                  remote_wav_path: backendResult.remoteWavPath ?? null,
                },
              };
            }
          }
        }

        meta.status = "needs_user_action";
        meta.action_requested_at = new Date().toISOString();
        meta.last_reason_code = backendResult.reasonCode;
        meta.last_reason = backendResult.reason;
        meta.required_action = backendResult.requiredAction;
        meta.remote_job_dir = backendResult.remoteJobDir;
        meta.remote_vsqx_path = backendResult.remoteVsqxPath;
        meta.remote_wav_path = backendResult.remoteWavPath;
        fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2) + "\n", "utf8");

        return {
          isError: false,
          payload: {
            status: "needs_user_action",
            job_id: jobId,
            wav_path: collectedWavPath,
            duration_sec: collectedInspected ? collectedInspected.durationSec : null,
            peak: collectedInspected ? collectedInspected.peak : null,
            peak_dbfs: collectedInspected ? collectedInspected.peakDbfs : null,
            rms_dbfs: collectedInspected ? collectedInspected.rmsDbfs : null,
            sample_rate: collectedInspected ? collectedInspected.sampleRate : null,
            channels: collectedInspected ? collectedInspected.channels : null,
            bits_per_sample: collectedInspected ? collectedInspected.bitsPerSample : null,
            reason_code: backendResult.reasonCode,
            reason: backendResult.reason,
            required_action: backendResult.requiredAction,
            wav_collected: collectedWavPath !== null,
            cleanup_verified: Boolean(backendResult.cleanupVerified),
            next_job_ready: Boolean(backendResult.nextJobReady),
            non_interference: backendResult.nonInterference,
            remote_vsqx_path: backendResult.remoteVsqxPath ?? null,
            remote_wav_path: backendResult.remoteWavPath ?? null,
          },
        };
      }

      if (backendResult.status === "failed") {
        meta.status = "failed";
        meta.last_reason_code = backendResult.reasonCode;
        meta.last_reason = backendResult.reason;
        meta.remote_job_dir = backendResult.remoteJobDir;
        meta.remote_vsqx_path = backendResult.remoteVsqxPath;
        meta.remote_wav_path = backendResult.remoteWavPath;
        fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2) + "\n", "utf8");

        return {
          isError: true,
          payload: {
            status: "failed",
            job_id: jobId,
            wav_path: null,
            duration_sec: null,
            peak: null,
            peak_dbfs: null,
            rms_dbfs: null,
            sample_rate: null,
            channels: null,
            bits_per_sample: null,
            reason_code: backendResult.reasonCode,
            reason: backendResult.reason,
            remote_vsqx_path: backendResult.remoteVsqxPath ?? null,
            remote_wav_path: backendResult.remoteWavPath ?? null,
          },
        };
      }

      // Backend reported completed: enforce local freshness, RIFF/WAVE decoding, expected length, and non-silence
      const targetWav = path.resolve(backendResult.localWavPath);
      if (targetWav !== wavPath || !fs.existsSync(wavPath)) {
        meta.status = "failed";
        meta.last_reason_code = "wav_not_found";
        meta.last_reason = "レンダリング完了後にジョブ専用出力先のWAVが確認できませんでした。";
        fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2) + "\n", "utf8");
        return {
          isError: true,
          payload: {
            status: "failed",
            job_id: jobId,
            wav_path: null,
            duration_sec: null,
            peak: null,
            peak_dbfs: null,
            rms_dbfs: null,
            sample_rate: null,
            channels: null,
            bits_per_sample: null,
            reason_code: "wav_not_found",
            reason: meta.last_reason,
          },
        };
      }

      const wavStat = fs.statSync(wavPath);
      const minFreshMs = resumeManualExport
        ? Date.parse(meta.created_at) - 2_000
        : attemptStartMs - 2_000;
      if (wavStat.mtimeMs < minFreshMs) {
        meta.status = "failed";
        meta.last_reason_code = "stale_output_file";
        meta.last_reason = "旧ファイル検出: 出力WAVの更新時刻が今回の実行開始時刻より古いため成功扱いしません。";
        fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2) + "\n", "utf8");
        return {
          isError: true,
          payload: {
            status: "failed",
            job_id: jobId,
            wav_path: null,
            duration_sec: null,
            peak: null,
            peak_dbfs: null,
            rms_dbfs: null,
            sample_rate: null,
            channels: null,
            bits_per_sample: null,
            reason_code: "stale_output_file",
            reason: meta.last_reason,
          },
        };
      }

      // Enforce two-stage Non-Interference Contract:
      // (1) Prove SetWinEventHook monitoring succeeded across the full span (never treat missing/failed monitor as 0 interference)
      // (2) Prove zero interference by tracked tool/DAW processes (while permitting benign user app switches)
      const requireMonitorProof =
        (!resumeManualExport && Boolean(this.backend.requiresNonInterferenceProof)) ||
        backendResult.nonInterference !== undefined;
      const niCheck = verifyNonInterferenceTelemetry(backendResult.nonInterference, requireMonitorProof);
      if (!niCheck.ok) {
        fs.rmSync(wavPath, { force: true });
        meta.status = "failed";
        meta.last_reason_code = niCheck.reasonCode;
        meta.last_reason = niCheck.reason;
        fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2) + "\n", "utf8");
        return {
          isError: true,
          payload: {
            status: "failed",
            job_id: jobId,
            wav_path: null,
            duration_sec: null,
            peak: null,
            peak_dbfs: null,
            rms_dbfs: null,
            sample_rate: null,
            channels: null,
            bits_per_sample: null,
            reason_code: niCheck.reasonCode,
            reason: niCheck.reason,
            non_interference: backendResult.nonInterference,
          },
        };
      }

      try {
        const minExpectedSec = computeVerifiedMinDurationSecFromJobDir(jobDir, meta.bpm, resumeManualExport);
        const inspected = inspectWavFile(wavPath, {
          minDurationSec: minExpectedSec,
          silencePeakThreshold: this.silencePeakThreshold,
        });

        meta.status = "completed";
        meta.wav_path = wavPath;
        meta.last_reason_code = undefined;
        meta.last_reason = undefined;
        meta.required_action = undefined;
        meta.remote_job_dir = backendResult.remoteJobDir;
        meta.remote_vsqx_path = backendResult.remoteVsqxPath;
        meta.remote_wav_path = backendResult.remoteWavPath;
        meta.wav_metrics = {
          duration_sec: inspected.durationSec,
          peak: inspected.peak,
          peak_dbfs: inspected.peakDbfs,
          rms_dbfs: inspected.rmsDbfs,
          sample_rate: inspected.sampleRate,
          channels: inspected.channels,
          bits_per_sample: inspected.bitsPerSample,
        };
        fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2) + "\n", "utf8");

        return {
          isError: false,
          payload: {
            status: "completed",
            job_id: jobId,
            wav_path: wavPath,
            duration_sec: inspected.durationSec,
            peak: inspected.peak,
            peak_dbfs: inspected.peakDbfs,
            rms_dbfs: inspected.rmsDbfs,
            sample_rate: inspected.sampleRate,
            channels: inspected.channels,
            bits_per_sample: inspected.bitsPerSample,
            reason_code: null,
            reason: null,
            wav_collected: true,
            cleanup_verified: backendResult.cleanupVerified ?? true,
            next_job_ready: backendResult.nextJobReady ?? true,
            non_interference: backendResult.nonInterference,
            remote_vsqx_path: backendResult.remoteVsqxPath ?? null,
            remote_wav_path: backendResult.remoteWavPath ?? null,
          },
        };
      } catch (err) {
        const code = err instanceof WavValidationError ? err.code : "wav_decode_error";
        const reason = err instanceof Error ? err.message : String(err);
        meta.status = "failed";
        meta.last_reason_code = code;
        meta.last_reason = reason;
        fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2) + "\n", "utf8");

        return {
          isError: true,
          payload: {
            status: "failed",
            job_id: jobId,
            wav_path: null,
            duration_sec: null,
            peak: null,
            peak_dbfs: null,
            rms_dbfs: null,
            sample_rate: null,
            channels: null,
            bits_per_sample: null,
            reason_code: code,
            reason,
            remote_vsqx_path: backendResult.remoteVsqxPath ?? null,
            remote_wav_path: backendResult.remoteWavPath ?? null,
          },
        };
      }
    });
  }

  listVoicebanks(): { isError: false; payload: { status: "ok"; voicebanks: ReturnType<typeof listInstalledVoicebanks> } } {
    return {
      isError: false,
      payload: {
        status: "ok",
        voicebanks: listInstalledVoicebanks(),
      },
    };
  }

  evaluateVocal(rawArgs: unknown): {
    isError: boolean;
    payload: {
      status: "evaluated" | "failed";
      job_id: string;
      evaluation?: VocalEvaluationReport;
      retuned_job_id?: string | null;
      retuned_vsqx_path?: string | null;
      retune_adjustments?: string[];
      reason_code?: string;
      reason?: string;
    };
  } {
    const schema = z
      .object({
        job_id: z.string(),
        auto_retune: z.boolean().optional(),
        song_id: z.string().optional(),
      })
      .strict();

    const parsed = schema.safeParse(rawArgs);
    if (!parsed.success) {
      return {
        isError: true,
        payload: {
          status: "failed",
          job_id: "invalid",
          reason_code: "invalid_arguments",
          reason: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
        },
      };
    }

    const { job_id: jobId, auto_retune: autoRetune = false, song_id: songId } = parsed.data;
    if (!STRICT_UUID_RE.test(jobId)) {
      return {
        isError: true,
        payload: {
          status: "failed",
          job_id: jobId,
          reason_code: "invalid_job_id",
          reason: "job_id がUUIDv4形式ではありません。",
        },
      };
    }

    const jobDir = path.resolve(this.jobsDir, jobId);
    const scorePath = path.join(jobDir, "score.json");
    const wavPath = path.join(jobDir, "vocal.wav");
    if (!fs.existsSync(scorePath) || !fs.existsSync(wavPath)) {
      return {
        isError: true,
        payload: {
          status: "failed",
          job_id: jobId,
          reason_code: "vocal_wav_or_score_missing",
          reason: `評価対象の score.json または vocal.wav が見つかりません (job_id=${jobId})。先に render_vocal を完了してください。`,
        },
      };
    }

    let accBuf: Buffer | undefined;
    if (songId !== undefined) {
      if (!STRICT_UUID_RE.test(songId)) {
        return {
          isError: true,
          payload: {
            status: "failed",
            job_id: jobId,
            reason_code: "invalid_song_id",
            reason: `song_id "${songId}" がUUIDv4形式ではありません。`,
          },
        };
      }
      const accPath = path.join(this.songsDir, songId, "accompaniment.wav");
      if (!fs.existsSync(accPath)) {
        return {
          isError: true,
          payload: {
            status: "failed",
            job_id: jobId,
            reason_code: "song_accompaniment_missing",
            reason: `指定された song_id (${songId}) の伴奏ファイル (accompaniment.wav) が見つかりません。`,
          },
        };
      }
      accBuf = fs.readFileSync(accPath);
    }

    const score = JSON.parse(fs.readFileSync(scorePath, "utf8")) as VocalScoreInput;
    const wavBuf = fs.readFileSync(wavPath);
    const report = evaluateVocalAudio(wavBuf, score, accBuf);

    fs.writeFileSync(path.join(jobDir, "evaluation.json"), JSON.stringify(report, null, 2) + "\n", "utf8");

    if (!autoRetune) {
      return {
        isError: false,
        payload: {
          status: "evaluated",
          job_id: jobId,
          evaluation: report,
        },
      };
    }

    const retuned = retuneScoreFromEvaluation(score, report);
    const prep = this.prepareVocal(retuned.retunedScore);
    return {
      isError: prep.isError,
      payload: {
        status: prep.isError ? "failed" : "evaluated",
        job_id: jobId,
        evaluation: report,
        retuned_job_id: prep.payload.job_id,
        retuned_vsqx_path: prep.payload.vsqx_path,
        retune_adjustments: retuned.adjustments,
        ...(prep.isError ? { reason_code: "retune_prepare_failed", reason: prep.payload.reason } : {}),
      },
    };
  }

  buildSongProject(rawArgs: unknown): {
    isError: boolean;
    payload: {
      status: "built" | "invalid_input";
      song_id: string | null;
      manifest_path: string | null;
      midi_path?: string;
      accompaniment_wav_path?: string;
      stem_paths?: Record<string, string>;
      vocal_jobs?: Array<{ track_id: string; singer: string; job_id: string; vsqx_path: string }>;
      reason?: string;
    };
  } {
    const InstNoteSchema = z
      .object({
        start: z.number().int().nonnegative(),
        duration: z.number().int().positive(),
        pitch: z.number().int().min(0).max(127),
        velocity: z.number().int().min(1).max(127),
      })
      .strict();

    const InstTrackSchema = z
      .object({
        id: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/),
        name: z.string().min(1).max(64),
        patch: z.enum([
          "drums",
          "synth_bass",
          "electric_piano",
          "warm_pad",
          "supersaw_lead",
          "pluck_arp",
          "strings",
        ]),
        midi_channel: z.number().int().min(0).max(15),
        gm_program: z.number().int().min(0).max(127),
        notes: z.array(InstNoteSchema),
        midi_cc: z
          .array(
            z.object({
              tick: z.number().int().nonnegative(),
              cc: z.number().int().min(0).max(127),
              value: z.number().int().min(0).max(127),
            }).strict()
          )
          .optional(),
        pitch_bends: z
          .array(
            z.object({
              tick: z.number().int().nonnegative(),
              value: z.number().int().min(-8192).max(8191),
            }).strict()
          )
          .optional(),
        keyswitches: z
          .array(
            z.object({
              tick: z.number().int().nonnegative(),
              pitch: z.number().int().min(0).max(127),
              duration: z.number().int().positive().optional(),
              velocity: z.number().int().min(1).max(127).optional(),
            }).strict()
          )
          .optional(),
        vst3_plugin_id: z.string().regex(STRICT_PLUGIN_ID_RE).optional(),
        vst3_preset_id: z.string().regex(STRICT_PRESET_ID_RE).optional(),
        vst3_program: z.number().int().min(0).max(127).optional(),
        vst3_params: z
          .array(
            z.object({
              param_id: z.number().int().nonnegative(),
              normalized_value: z.number().min(0).max(1),
            }).strict()
          )
          .optional(),
        gain_db: z.number().min(-48).max(18).optional(),
        pan: z.number().min(-1).max(1).optional(),
      })
      .strict();

    const VocalTrackSchema = z
      .object({
        id: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/),
        name: z.string().min(1).max(64),
        role: z.enum(["lead", "harmony", "double"]).optional(),
        singer: z.string().optional(),
        xsy_singer: z.string().optional(),
        notes: z.array(NoteArgumentSchema),
        control_curves: ControlCurvesSchema.optional(),
        gain_db: z.number().min(-48).max(18).optional(),
        pan: z.number().min(-1).max(1).optional(),
      })
      .strict();

    const BuildSongSchema = z
      .object({
        title: z.string().min(1).max(120),
        theme: z.string().max(240).optional(),
        bpm: z.number().min(20).max(300),
        time_signature: z.object({ numerator: z.number().int(), denominator: z.number().int() }).strict().optional(),
        tempo_map: z.array(z.object({ tick: z.number().int().nonnegative(), bpm: z.number() }).strict()).optional(),
        key: z.object({ tonic: z.string(), scale: z.enum(["major", "minor"]) }).strict().optional(),
        sections: z
          .array(
            z
              .object({
                id: z.string(),
                name: z.string(),
                start_tick: z.number().int().nonnegative(),
                end_tick: z.number().int().positive(),
                energy: z.number().min(0).max(1),
              })
              .strict()
          )
          .optional(),
        chords: z
          .array(
            z
              .object({
                start_tick: z.number().int().nonnegative(),
                duration: z.number().int().positive(),
                symbol: z.string(),
                root_midi: z.number().int(),
                bass_midi: z.number().int(),
                midi_notes: z.array(z.number().int()),
              })
              .strict()
          )
          .optional(),
        vocal_tracks: z.array(VocalTrackSchema),
        instrument_tracks: z.array(InstTrackSchema),
        target_lufs: z.number().min(-30).max(-6).optional(),
        true_peak_ceiling_dbtp: z.number().min(-6).max(-0.1).optional(),
      })
      .strict();

    const parsed = BuildSongSchema.safeParse(rawArgs);
    if (!parsed.success) {
      return {
        isError: true,
        payload: {
          status: "invalid_input",
          song_id: null,
          manifest_path: null,
          reason: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
        },
      };
    }

    const d = parsed.data;
    const songId = crypto.randomUUID();
    const songDir = path.join(this.songsDir, songId);
    fs.mkdirSync(songDir, { recursive: true });

    const vocalTracks: SongVocalTrack[] = [];
    const vocalJobs: Array<{ track_id: string; singer: string; job_id: string; vsqx_path: string }> = [];

    for (const vt of d.vocal_tracks) {
      const prep = this.prepareVocal({
        bpm: d.bpm,
        singer: vt.singer ?? "Original",
        ...(vt.xsy_singer ? { xsy_singer: vt.xsy_singer } : {}),
        ...(d.time_signature ? { time_signature: d.time_signature } : {}),
        ...(d.tempo_map ? { tempo_map: d.tempo_map } : {}),
        ...(vt.control_curves ? { control_curves: vt.control_curves } : {}),
        notes: vt.notes,
      });
      if (prep.isError || !prep.payload.job_id || !prep.payload.vsqx_path) {
        fs.rmSync(songDir, { recursive: true, force: true });
        return {
          isError: true,
          payload: {
            status: "invalid_input",
            song_id: null,
            manifest_path: null,
            reason: `vocal_track "${vt.id}" の検証に失敗しました: ${prep.payload.reason ?? "unknown"}`,
          },
        };
      }
      const trackVsqxCopy = path.join(songDir, `${vt.id}.vsqx`);
      fs.copyFileSync(prep.payload.vsqx_path, trackVsqxCopy);

      vocalTracks.push({
        id: vt.id,
        name: vt.name,
        role: vt.role ?? "lead",
        singer: vt.singer ?? "Original",
        xsy_singer: vt.xsy_singer,
        notes: vt.notes,
        control_curves: vt.control_curves,
        job_id: prep.payload.job_id,
        vsqx_path: prep.payload.vsqx_path,
      });
      vocalJobs.push({
        track_id: vt.id,
        singer: vt.singer ?? "Original",
        job_id: prep.payload.job_id,
        vsqx_path: prep.payload.vsqx_path,
      });
    }

    const trackMixOverrides: Record<string, { gain_db: number; pan: number }> = {};
    for (const vt of d.vocal_tracks) {
      if (vt.gain_db !== undefined || vt.pan !== undefined) {
        trackMixOverrides[vt.id] = {
          gain_db: vt.gain_db ?? (vt.role === "harmony" ? -5.5 : 1.5),
          pan: vt.pan ?? 0,
        };
      }
    }
    const instTracks: SongInstrumentTrack[] = d.instrument_tracks.map((it) => {
      const { gain_db, pan, ...rest } = it;
      if (gain_db !== undefined || pan !== undefined) {
        trackMixOverrides[it.id] = {
          gain_db: gain_db ?? -3.5,
          pan: pan ?? 0,
        };
      }
      return {
        ...rest,
        ...(rest.vst3_plugin_id ? { vst3_plugin_id: rest.vst3_plugin_id.toUpperCase() } : {}),
      };
    });

    const manifest: SongManifest = createSongManifest({
      song_id: songId,
      title: d.title,
      theme: d.theme,
      bpm: d.bpm,
      tempo_map: d.tempo_map,
      time_signature: d.time_signature,
      key: d.key,
      sections: d.sections,
      chords: d.chords,
      vocal_tracks: vocalTracks,
      instrument_tracks: instTracks,
      mix_settings: {
        target_lufs: d.target_lufs ?? -14.0,
        true_peak_ceiling_dbtp: d.true_peak_ceiling_dbtp ?? -1.0,
        tracks: trackMixOverrides,
      },
    });

    const midiPath = path.join(songDir, "song.mid");
    writeSongMidiFile(manifest, midiPath);
    manifest.artifacts.midi_path = midiPath;

    const accRes = renderAllAccompanimentStems(manifest, songDir);
    const manifestPath = path.join(songDir, "manifest.json");
    commitManifestRevision(manifest, "built_midi_and_accompaniment");
    saveSongManifest(manifest, manifestPath);

    return {
      isError: false,
      payload: {
        status: "built",
        song_id: songId,
        manifest_path: manifestPath,
        midi_path: midiPath,
        accompaniment_wav_path: accRes.accompanimentWavPath,
        stem_paths: accRes.stemPaths,
        vocal_jobs: vocalJobs,
      },
    };
  }

  mixSongProject(rawArgs: unknown): {
    isError: boolean;
    payload: {
      status: "mixed" | "failed";
      song_id: string;
      master_wav_path?: string;
      instrumental_wav_path?: string;
      vocal_wav_path?: string;
      vocal_presence_advantage_db?: number;
      duration_sec?: number;
      included_tracks?: string[];
      loudness_before_master?: LoudnessReport;
      loudness_after_master?: LoudnessReport;
      applied_master_gain_db?: number;
      reason_code?: string;
      reason?: string;
    };
  } {
    const schema = z
      .object({
        song_id: z.string(),
        target_lufs: z.number().min(-30).max(-6).optional(),
        true_peak_ceiling_dbtp: z.number().min(-6).max(-0.1).optional(),
        vocal_job_overrides: z.record(z.string(), z.string()).optional(),
      })
      .strict();

    const parsed = schema.safeParse(rawArgs);
    if (!parsed.success) {
      return {
        isError: true,
        payload: {
          status: "failed",
          song_id: "invalid",
          reason_code: "invalid_arguments",
          reason: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
        },
      };
    }

    const {
      song_id: songId,
      target_lufs: targetLufs,
      true_peak_ceiling_dbtp: ceilingDbtp,
      vocal_job_overrides: vocalJobOverrides,
    } = parsed.data;
    if (!STRICT_UUID_RE.test(songId)) {
      return {
        isError: true,
        payload: {
          status: "failed",
          song_id: songId,
          reason_code: "invalid_song_id",
          reason: "song_id がUUIDv4形式ではありません。",
        },
      };
    }

    const songDir = path.resolve(this.songsDir, songId);
    const manifestPath = path.join(songDir, "manifest.json");
    if (!fs.existsSync(manifestPath)) {
      return {
        isError: true,
        payload: {
          status: "failed",
          song_id: songId,
          reason_code: "unknown_song",
          reason: `指定された song_id (${songId}) が存在しません。`,
        },
      };
    }

    const manifest = loadSongManifest(manifestPath);
    if (targetLufs !== undefined) manifest.mix_settings.target_lufs = targetLufs;
    if (ceilingDbtp !== undefined) manifest.mix_settings.true_peak_ceiling_dbtp = ceilingDbtp;

    // Strictly validate vocal_job_overrides so invalid track IDs, malformed UUIDs, or unrendered jobs never silently mix stale/empty vocals
    if (vocalJobOverrides) {
      const knownTrackIds = new Set(manifest.vocal_tracks.map((vt) => vt.id));
      for (const [trackKey, overrideId] of Object.entries(vocalJobOverrides)) {
        if (!knownTrackIds.has(trackKey)) {
          return {
            isError: true,
            payload: {
              status: "failed",
              song_id: songId,
              reason_code: "unknown_vocal_track_override",
              reason: `vocal_job_overrides に存在しないボーカルトラックID "${trackKey}" が指定されました。`,
            },
          };
        }
        if (!STRICT_UUID_RE.test(overrideId)) {
          return {
            isError: true,
            payload: {
              status: "failed",
              song_id: songId,
              reason_code: "invalid_override_job_id",
              reason: `vocal_job_overrides["${trackKey}"] の job_id "${overrideId}" がUUIDv4形式ではありません。`,
            },
          };
        }
        const overrideWav = path.join(this.jobsDir, overrideId, "vocal.wav");
        if (!fs.existsSync(overrideWav)) {
          return {
            isError: true,
            payload: {
              status: "failed",
              song_id: songId,
              reason_code: "override_vocal_wav_missing",
              reason: `vocal_job_overrides["${trackKey}"] のジョブ (${overrideId}) は未レンダリング（vocal.wav不在）です。先に render_vocal を実行してください。`,
            },
          };
        }
      }
    }

    for (const vt of manifest.vocal_tracks) {
      const overrideJobId = vocalJobOverrides?.[vt.id];
      if (overrideJobId) {
        vt.job_id = overrideJobId;
        const overrideVsqx = path.join(this.jobsDir, overrideJobId, "vocal.vsqx");
        if (fs.existsSync(overrideVsqx)) {
          vt.vsqx_path = overrideVsqx;
        }
      }
      if (vt.job_id && STRICT_UUID_RE.test(vt.job_id)) {
        const candidateWav = path.join(this.jobsDir, vt.job_id, "vocal.wav");
        if (fs.existsSync(candidateWav)) {
          vt.wav_path = candidateWav;
        }
      }
    }

    for (const vt of manifest.vocal_tracks) {
      if (manifest.mix_settings.tracks[vt.id]?.mute) continue;
      if (!vt.wav_path || !fs.existsSync(vt.wav_path)) {
        return {
          isError: true,
          payload: {
            status: "failed",
            song_id: songId,
            reason_code: "unrendered_vocal_track",
            reason: `ボーカルトラック "${vt.id}" のレンダリング済みWAVが存在しません。先に render_vocal を完了するか mute を指定してください。`,
          },
        };
      }
    }
    for (const it of manifest.instrument_tracks) {
      if (manifest.mix_settings.tracks[it.id]?.mute) continue;
      if (!it.stem_wav_path || !fs.existsSync(it.stem_wav_path)) {
        return {
          isError: true,
          payload: {
            status: "failed",
            song_id: songId,
            reason_code: "missing_instrument_stem",
            reason: `伴奏トラック "${it.id}" のステムWAVが見つかりません。`,
          },
        };
      }
    }

    const masterPath = path.join(songDir, "master.wav");
    const instrumentalPath = path.join(songDir, "instrumental.wav");
    const vocalBusPath = path.join(songDir, "vocal.wav");
    let mixRes: ReturnType<typeof mixAndMasterSong>;
    try {
      mixRes = mixAndMasterSong(manifest, masterPath, 2.5, {
        outputInstrumentalWavPath: instrumentalPath,
        outputVocalBusWavPath: vocalBusPath,
      });
    } catch (err) {
      const code = err instanceof WavValidationError ? err.code : "mix_execution_failed";
      const reason = err instanceof Error ? err.message : String(err);
      return {
        isError: true,
        payload: {
          status: "failed",
          song_id: songId,
          reason_code: code,
          reason,
        },
      };
    }
    commitManifestRevision(manifest, "mixed_and_mastered");
    saveSongManifest(manifest, manifestPath);

    return {
      isError: false,
      payload: {
        status: "mixed",
        song_id: songId,
        master_wav_path: mixRes.masterWavPath,
        instrumental_wav_path: mixRes.instrumentalWavPath,
        vocal_wav_path: mixRes.vocalBusWavPath,
        vocal_presence_advantage_db: mixRes.vocalPresenceAdvantageDb,
        duration_sec: mixRes.durationSec,
        included_tracks: mixRes.includedTracks,
        loudness_before_master: mixRes.loudnessBeforeMaster,
        loudness_after_master: mixRes.loudnessAfterMaster,
        applied_master_gain_db: mixRes.appliedMasterGainDb,
      },
    };
  }

  async listInstruments(rawArgs: unknown = {}): Promise<{
    isError: boolean;
    payload: {
      status: "completed" | "needs_user_action" | "failed";
      host_version?: string;
      scanned_binary_count?: number;
      instrument_count?: number;
      effect_count?: number;
      instruments?: Vst3PluginClassInfo[];
      effects?: Vst3PluginClassInfo[];
      other_plugins?: Vst3PluginClassInfo[];
      scan_diagnostics?: Vst3BinaryScanDiagnostic[];
      non_interference?: NonInterferenceTelemetry;
      reason_code?: string;
      reason?: string;
    };
  }> {
    const parsed = z.object({}).strict().safeParse(rawArgs ?? {});
    if (!parsed.success) {
      return {
        isError: true,
        payload: {
          status: "failed",
          reason_code: "invalid_arguments",
          reason: `未許可の引数が指定されました（任意パス指定は禁止されています）: ${parsed.error.issues.map((i) => i.path.join(".") || "(root)").join(", ")}`,
        },
      };
    }
    if (!this.instrumentBackend) {
      return {
        isError: true,
        payload: {
          status: "failed",
          reason_code: "instrument_backend_unconfigured",
          reason: "楽器VST3ホストバックエンドが設定されていません。",
        },
      };
    }

    return this.lock.runExclusive(async () => {
      const jobId = crypto.randomUUID();
      const res = await this.instrumentBackend!.listPlugins({ jobId });
      if (res.status === "completed" || res.nonInterference !== undefined) {
        const niCheck = verifyNonInterferenceTelemetry(
          res.nonInterference,
          this.instrumentBackend!.requiresNonInterferenceProof,
          { allowNonZeroChildExit: res.status !== "completed" }
        );
        if (!niCheck.ok) {
          return {
            isError: true,
            payload: {
              status: "failed",
              reason_code: niCheck.reasonCode,
              reason: niCheck.reason,
              non_interference: res.nonInterference,
            },
          };
        }
      }
      if (res.status !== "completed" || !res.plugins) {
        return {
          isError: true,
          payload: {
            status: res.status === "needs_user_action" ? "needs_user_action" : "failed",
            reason_code: res.reasonCode ?? "list_instruments_failed",
            reason: res.reason ?? "VST3一覧取得に失敗しました。",
            non_interference: res.nonInterference,
          },
        };
      }

      this.instrumentRegistry.updatePlugins(res.plugins);
      const instruments = res.plugins.filter((p) => p.kind === "instrument");
      const effects = res.plugins.filter((p) => p.kind === "effect");
      const otherPlugins = res.plugins.filter((p) => p.kind === "other");

      return {
        isError: false,
        payload: {
          status: "completed",
          host_version: res.hostVersion,
          scanned_binary_count: res.scannedBinaryCount ?? res.plugins.length,
          instrument_count: instruments.length,
          effect_count: effects.length,
          instruments,
          effects,
          other_plugins: otherPlugins,
          scan_diagnostics: res.scanDiagnostics ?? [],
          non_interference: res.nonInterference,
        },
      };
    });
  }

  async inspectInstrument(rawArgs: unknown): Promise<{
    isError: boolean;
    payload: {
      status: "completed" | "needs_user_action" | "failed";
      plugin?: Vst3PluginClassInfo;
      non_interference?: NonInterferenceTelemetry;
      reason_code?: string;
      reason?: string;
    };
  }> {
    const schema = z.object({ plugin_id: z.string() }).strict();
    const parsed = schema.safeParse(rawArgs);
    if (!parsed.success) {
      return {
        isError: true,
        payload: {
          status: "failed",
          reason_code: "invalid_arguments",
          reason: `入力スキーマ検証エラー（任意ファイルパス指定禁止）: ${parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ")}`,
        },
      };
    }
    const rawId = parsed.data.plugin_id.trim();
    if (!STRICT_PLUGIN_ID_RE.test(rawId)) {
      return {
        isError: true,
        payload: {
          status: "failed",
          reason_code: "invalid_plugin_id",
          reason: "plugin_id は登録済み32桁16進数CIDのみ許可されます（DLLパスやファイルパスは指定できません）。",
        },
      };
    }
    const pluginId = rawId.toUpperCase();
    if (!this.instrumentRegistry.getPlugin(pluginId)) {
      return {
        isError: true,
        payload: {
          status: "failed",
          reason_code: "unregistered_plugin_id",
          reason: `plugin_id "${pluginId}" は未登録です。先に list_instruments を実行して登録済みプラグインを確認してください。`,
        },
      };
    }
    if (!this.instrumentBackend) {
      return {
        isError: true,
        payload: {
          status: "failed",
          reason_code: "instrument_backend_unconfigured",
          reason: "楽器VST3ホストバックエンドが設定されていません。",
        },
      };
    }

    return this.lock.runExclusive(async () => {
      const jobId = crypto.randomUUID();
      const res = await this.instrumentBackend!.inspectPlugin({ jobId, pluginId });
      if (res.status === "completed" || res.nonInterference !== undefined) {
        const niCheck = verifyNonInterferenceTelemetry(
          res.nonInterference,
          this.instrumentBackend!.requiresNonInterferenceProof,
          { allowNonZeroChildExit: res.status !== "completed" }
        );
        if (!niCheck.ok) {
          return {
            isError: true,
            payload: {
              status: "failed",
              reason_code: niCheck.reasonCode,
              reason: niCheck.reason,
              non_interference: res.nonInterference,
            },
          };
        }
      }
      if (res.status !== "completed" || !res.plugin) {
        return {
          isError: true,
          payload: {
            status: res.status === "needs_user_action" ? "needs_user_action" : "failed",
            reason_code: res.reasonCode ?? "inspect_instrument_failed",
            reason: res.reason ?? "VST3検査に失敗しました。",
            non_interference: res.nonInterference,
          },
        };
      }

      this.instrumentRegistry.upsertSinglePlugin(res.plugin);
      return {
        isError: false,
        payload: {
          status: "completed",
          plugin: res.plugin,
          non_interference: res.nonInterference,
        },
      };
    });
  }

  async listInstrumentPresets(rawArgs: unknown): Promise<{
    isError: boolean;
    payload: {
      status: "completed" | "needs_user_action" | "failed";
      plugin_id?: string;
      plugin_name?: string;
      preset_count?: number;
      presets?: PublicInstrumentPresetEntry[];
      non_interference?: NonInterferenceTelemetry;
      reason_code?: string;
      reason?: string;
    };
  }> {
    const schema = z.object({ plugin_id: z.string() }).strict();
    const parsed = schema.safeParse(rawArgs);
    if (!parsed.success) {
      return {
        isError: true,
        payload: {
          status: "failed",
          reason_code: "invalid_arguments",
          reason: `入力スキーマ検証エラー: ${parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ")}`,
        },
      };
    }
    const rawId = parsed.data.plugin_id.trim();
    if (!STRICT_PLUGIN_ID_RE.test(rawId)) {
      return {
        isError: true,
        payload: {
          status: "failed",
          reason_code: "invalid_plugin_id",
          reason: "plugin_id は32桁16進数CIDのみ許可されます。",
        },
      };
    }
    const pluginId = rawId.toUpperCase();
    if (!this.instrumentRegistry.getPlugin(pluginId)) {
      return {
        isError: true,
        payload: {
          status: "failed",
          reason_code: "unregistered_plugin_id",
          reason: `plugin_id "${pluginId}" は未登録です。先に list_instruments を実行してください。`,
        },
      };
    }
    if (!this.instrumentBackend) {
      return {
        isError: true,
        payload: {
          status: "failed",
          reason_code: "instrument_backend_unconfigured",
          reason: "楽器VST3ホストバックエンドが設定されていません。",
        },
      };
    }

    return this.lock.runExclusive(async () => {
      const jobId = crypto.randomUUID();
      const res = await this.instrumentBackend!.listPresets({ jobId, pluginId });
      if (res.status === "completed" || res.nonInterference !== undefined) {
        const niCheck = verifyNonInterferenceTelemetry(
          res.nonInterference,
          this.instrumentBackend!.requiresNonInterferenceProof,
          { allowNonZeroChildExit: res.status !== "completed" }
        );
        if (!niCheck.ok) {
          return {
            isError: true,
            payload: {
              status: "failed",
              reason_code: niCheck.reasonCode,
              reason: niCheck.reason,
              non_interference: res.nonInterference,
            },
          };
        }
      }
      if (res.status !== "completed" || !res.presets) {
        return {
          isError: true,
          payload: {
            status: res.status === "needs_user_action" ? "needs_user_action" : "failed",
            reason_code: res.reasonCode ?? "list_presets_failed",
            reason: res.reason ?? "プリセット一覧取得に失敗しました。",
            non_interference: res.nonInterference,
          },
        };
      }

      const publicPresets = this.instrumentRegistry.registerPresets(pluginId, res.presets);
      return {
        isError: false,
        payload: {
          status: "completed",
          plugin_id: pluginId,
          plugin_name: res.pluginName,
          preset_count: publicPresets.length,
          presets: publicPresets,
          non_interference: res.nonInterference,
        },
      };
    });
  }

  async renderInstrument(rawArgs: unknown): Promise<{
    isError: boolean;
    payload: {
      status: "completed" | "needs_user_action" | "failed";
      job_id: string | null;
      plugin_id?: string;
      plugin_name?: string;
      wav_path: string | null;
      aux_outputs?: AuxBusRenderedOutput[];
      duration_sec?: number;
      sample_rate?: number;
      channels?: number;
      bits_per_sample?: number;
      peak_dbfs?: number;
      rms_dbfs?: number;
      latency_compensated_samples?: number;
      process_mode?: string;
      wall_time_ms?: number;
      cpu_time_ms?: number;
      peak_working_set_mb?: number;
      warnings?: string[];
      non_interference?: NonInterferenceTelemetry;
      reason_code?: string;
      reason?: string;
    };
  }> {
    const RenderInstSchema = z
      .object({
        plugin_id: z.string(),
        preset_id: z.string().optional(),
        program: z.number().int().min(0).max(127).optional(),
        initial_params: z
          .array(
            z.object({
              param_id: z.number().int().nonnegative(),
              normalized_value: z.number().min(0).max(1),
            }).strict()
          )
          .optional(),
        bpm: z.number().min(20).max(300),
        tempo_map: z
          .array(z.object({ tick: z.number().int().nonnegative(), bpm: z.number().min(20).max(300) }).strict())
          .optional(),
        time_signature: z
          .object({ numerator: z.number().int().min(1).max(16), denominator: z.number().int().refine((d) => [2, 4, 8, 16].includes(d)) })
          .strict()
          .optional(),
        loops: z
          .array(
            z.object({
              start_tick: z.number().int().nonnegative(),
              end_tick: z.number().int().positive(),
              repeat_count: z.number().int().min(1).max(64),
            }).strict()
          )
          .optional(),
        notes: z
          .array(
            z.object({
              start_tick: z.number().int().nonnegative(),
              duration_ticks: z.number().int().positive(),
              pitch: z.number().int().min(0).max(127),
              velocity: z.number().int().min(1).max(127),
              channel: z.number().int().min(0).max(15).optional(),
              tuning_cents: z.number().min(-200).max(200).optional(),
            }).strict()
          )
          .min(1),
        keyswitches: z
          .array(
            z.object({
              tick: z.number().int().nonnegative(),
              pitch: z.number().int().min(0).max(127),
              duration_ticks: z.number().int().positive().optional(),
              velocity: z.number().int().min(1).max(127).optional(),
              channel: z.number().int().min(0).max(15).optional(),
            }).strict()
          )
          .optional(),
        midi_cc: z
          .array(
            z.object({
              tick: z.number().int().nonnegative(),
              cc: z.number().int().min(0).max(127),
              value: z.number().int().min(0).max(127),
              channel: z.number().int().min(0).max(15).optional(),
            }).strict()
          )
          .optional(),
        pitch_bends: z
          .array(
            z.object({
              tick: z.number().int().nonnegative(),
              value: z.number().int().min(-8192).max(8191),
              channel: z.number().int().min(0).max(15).optional(),
            }).strict()
          )
          .optional(),
        aftertouch: z
          .array(
            z.object({
              tick: z.number().int().nonnegative(),
              pressure: z.number().int().min(0).max(127),
              channel: z.number().int().min(0).max(15).optional(),
            }).strict()
          )
          .optional(),
        poly_pressure: z
          .array(
            z.object({
              tick: z.number().int().nonnegative(),
              pitch: z.number().int().min(0).max(127),
              pressure: z.number().int().min(0).max(127),
              channel: z.number().int().min(0).max(15).optional(),
            }).strict()
          )
          .optional(),
        program_changes: z
          .array(
            z.object({
              tick: z.number().int().nonnegative(),
              program: z.number().int().min(0).max(127),
              channel: z.number().int().min(0).max(15).optional(),
            }).strict()
          )
          .optional(),
        parameter_automation: z
          .array(
            z.object({
              tick: z.number().int().nonnegative(),
              param_id: z.number().int().nonnegative(),
              normalized_value: z.number().min(0).max(1),
            }).strict()
          )
          .optional(),
        min_duration_sec: z.number().min(0).max(900).optional(),
        export_aux_buses: z.boolean().optional(),
        strict_controls: z.boolean().optional(),
      })
      .strict();

    const parsed = RenderInstSchema.safeParse(rawArgs);
    if (!parsed.success) {
      return {
        isError: true,
        payload: {
          status: "failed",
          job_id: null,
          wav_path: null,
          reason_code: "invalid_arguments",
          reason: `入力スキーマ検証エラー（任意ファイルパスやコマンドの指定は禁止されています）: ${parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ")}`,
        },
      };
    }

    const d = parsed.data;
    const rawId = d.plugin_id.trim();
    if (!STRICT_PLUGIN_ID_RE.test(rawId)) {
      return {
        isError: true,
        payload: {
          status: "failed",
          job_id: null,
          wav_path: null,
          reason_code: "invalid_plugin_id",
          reason: "plugin_id は32桁16進数CIDのみ許可されます（DLLパス指定禁止）。",
        },
      };
    }
    const pluginId = rawId.toUpperCase();
    const regPlugin = this.instrumentRegistry.getPlugin(pluginId);
    if (!regPlugin) {
      return {
        isError: true,
        payload: {
          status: "failed",
          job_id: null,
          wav_path: null,
          reason_code: "unregistered_plugin_id",
          reason: `plugin_id "${pluginId}" は未登録です。先に list_instruments で登録済みプラグインを取得してください。`,
        },
      };
    }
    if (regPlugin.kind !== "instrument") {
      return {
        isError: true,
        payload: {
          status: "failed",
          job_id: null,
          wav_path: null,
          reason_code: "plugin_not_instrument",
          reason: `plugin_id "${pluginId}" (${regPlugin.name}) は kind="${regPlugin.kind}" であり楽器プラグインではありません。`,
        },
      };
    }

    let resolvedRemotePresetPath: string | undefined;
    if (d.preset_id !== undefined) {
      if (!STRICT_PRESET_ID_RE.test(d.preset_id)) {
        return {
          isError: true,
          payload: {
            status: "failed",
            job_id: null,
            wav_path: null,
            reason_code: "invalid_preset_id",
            reason: "preset_id の形式が不正です（任意ファイルパス指定禁止）。",
          },
        };
      }
      const presetMapping = this.instrumentRegistry.resolvePresetPath(pluginId, d.preset_id);
      if (!presetMapping) {
        return {
          isError: true,
          payload: {
            status: "failed",
            job_id: null,
            wav_path: null,
            reason_code: "unregistered_preset_id",
            reason: `preset_id "${d.preset_id}" はプラグイン "${pluginId}" に登録されていません。先に list_instrument_presets を実行してください。`,
          },
        };
      }
      resolvedRemotePresetPath = presetMapping.remote_preset_path;
    }

    if (!this.instrumentBackend) {
      return {
        isError: true,
        payload: {
          status: "failed",
          job_id: null,
          wav_path: null,
          reason_code: "instrument_backend_unconfigured",
          reason: "楽器VST3ホストバックエンドが設定されていません。",
        },
      };
    }

    return this.lock.runExclusive(async () => {
      const jobId = crypto.randomUUID();
      const jobDir = path.join(this.instrumentJobsDir, jobId);
      fs.mkdirSync(jobDir, { recursive: true });
      const localWavPath = path.join(jobDir, "instrument.wav");

      const maxEndTick = Math.max(480, ...d.notes.map((n) => n.start_tick + n.duration_ticks));
      const tempoEvents = d.tempo_map && d.tempo_map.length > 0 ? d.tempo_map : [{ tick: 0, bpm: d.bpm }];
      const expectedSec = Math.max(
        d.min_duration_sec ?? 0,
        computeDurationSecFromTempoMap(maxEndTick, tempoEvents, d.bpm)
      );

      const res = await this.instrumentBackend!.renderInstrument({
        jobId,
        jobSpec: {
          plugin_id: pluginId,
          preset_path: resolvedRemotePresetPath,
          initial_program: d.program,
          initial_params: d.initial_params,
          bpm: d.bpm,
          tempo_map: d.tempo_map,
          time_signature: d.time_signature,
          loops: d.loops,
          notes: d.notes,
          keyswitches: d.keyswitches,
          midi_cc: d.midi_cc,
          pitch_bends: d.pitch_bends,
          aftertouch: d.aftertouch,
          poly_pressure: d.poly_pressure,
          program_changes: d.program_changes,
          parameter_automation: d.parameter_automation,
          min_duration_sec: d.min_duration_sec,
          export_aux_buses: d.export_aux_buses,
          strict_controls: d.strict_controls,
        },
        localOutputWavPath: localWavPath,
        expectedDurationSec: expectedSec,
      });

      if (res.status === "completed" || res.nonInterference !== undefined) {
        const niCheck = verifyNonInterferenceTelemetry(
          res.nonInterference,
          this.instrumentBackend!.requiresNonInterferenceProof,
          { allowNonZeroChildExit: res.status !== "completed" }
        );
        if (!niCheck.ok) {
          try {
            if (fs.existsSync(localWavPath)) fs.unlinkSync(localWavPath);
          } catch {}
          return {
            isError: true,
            payload: {
              status: "failed",
              job_id: jobId,
              wav_path: null,
              reason_code: niCheck.reasonCode,
              reason: niCheck.reason,
              non_interference: res.nonInterference,
            },
          };
        }
      }


      if (res.status !== "completed") {
        try {
          if (fs.existsSync(localWavPath)) fs.unlinkSync(localWavPath);
        } catch {}
        return {
          isError: true,
          payload: {
            status: res.status === "needs_user_action" ? "needs_user_action" : "failed",
            job_id: jobId,
            wav_path: null,
            warnings: res.warnings,
            non_interference: res.nonInterference,
            reason_code: res.reasonCode ?? "render_instrument_failed",
            reason: res.reason ?? "楽器レンダリングに失敗しました。",
          },
        };
      }

      let wavMetrics: ReturnType<typeof inspectWavFile>;
      try {
        wavMetrics = inspectWavFile(localWavPath, {
          minDurationSec: Math.max(0.15, expectedSec * 0.8),
          silencePeakThreshold: this.silencePeakThreshold,
        });
      } catch (err) {
        try {
          if (fs.existsSync(localWavPath)) fs.unlinkSync(localWavPath);
        } catch {}
        const code = err instanceof WavValidationError ? err.code : "wav_validation_failed";
        return {
          isError: true,
          payload: {
            status: "failed",
            job_id: jobId,
            wav_path: null,
            non_interference: res.nonInterference,
            reason_code: code,
            reason: (err as Error).message,
          },
        };
      }

      return {
        isError: false,
        payload: {
          status: "completed",
          job_id: jobId,
          plugin_id: pluginId,
          plugin_name: res.pluginName ?? regPlugin.name,
          wav_path: localWavPath,
          aux_outputs: res.auxOutputs,
          duration_sec: wavMetrics.durationSec,
          sample_rate: wavMetrics.sampleRate,
          channels: wavMetrics.channels,
          bits_per_sample: wavMetrics.bitsPerSample,
          peak_dbfs: wavMetrics.peakDbfs,
          rms_dbfs: wavMetrics.rmsDbfs,
          latency_compensated_samples: res.latencyCompensatedSamples ?? 0,
          process_mode: res.processMode,
          wall_time_ms: res.wallTimeMs,
          cpu_time_ms: res.cpuTimeMs,
          peak_working_set_mb: res.peakWorkingSetMb,
          warnings: res.warnings,
          non_interference: res.nonInterference,
        },
      };
    });
  }

  async renderSongInstruments(rawArgs: unknown): Promise<{
    isError: boolean;
    payload: {
      status: "completed" | "failed";
      song_id: string;
      rendered_tracks?: Array<{
        track_id: string;
        plugin_id: string;
        plugin_name?: string;
        stem_wav_path: string;
        duration_sec: number;
      }>;
      accompaniment_wav_path?: string;
      reason_code?: string;
      reason?: string;
    };
  }> {
    const schema = z
      .object({
        song_id: z.string(),
        strict_controls: z.boolean().optional(),
      })
      .strict();

    const parsed = schema.safeParse(rawArgs);
    if (!parsed.success) {
      return {
        isError: true,
        payload: {
          status: "failed",
          song_id: "invalid",
          reason_code: "invalid_arguments",
          reason: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
        },
      };
    }

    const { song_id: songId, strict_controls: strictControls } = parsed.data;
    if (!STRICT_UUID_RE.test(songId)) {
      return {
        isError: true,
        payload: {
          status: "failed",
          song_id: songId,
          reason_code: "invalid_song_id",
          reason: "song_id がUUIDv4形式ではありません。",
        },
      };
    }

    const songDir = path.resolve(this.songsDir, songId);
    const manifestPath = path.join(songDir, "manifest.json");
    if (!fs.existsSync(manifestPath)) {
      return {
        isError: true,
        payload: {
          status: "failed",
          song_id: songId,
          reason_code: "unknown_song",
          reason: `指定された song_id (${songId}) が存在しません。`,
        },
      };
    }

    const manifest = loadSongManifest(manifestPath);
    const vstTracks = manifest.instrument_tracks.filter((t) => Boolean(t.vst3_plugin_id));
    if (vstTracks.length === 0) {
      return {
        isError: true,
        payload: {
          status: "failed",
          song_id: songId,
          reason_code: "no_vst3_tracks",
          reason: "この楽曲プロジェクトには vst3_plugin_id が指定された伴奏トラックがありません。",
        },
      };
    }

    const stemsDir = path.join(songDir, "stems");
    fs.mkdirSync(stemsDir, { recursive: true });
    const renderedSummary: Array<{
      track_id: string;
      plugin_id: string;
      plugin_name?: string;
      stem_wav_path: string;
      duration_sec: number;
    }> = [];

    // Compute full song timeline duration so all stems share aligned tail coverage
    let maxSongTick = 480;
    for (const s of manifest.sections) if (s.end_tick > maxSongTick) maxSongTick = s.end_tick;
    for (const vt of manifest.vocal_tracks) for (const n of vt.notes) if (n.start + n.duration > maxSongTick) maxSongTick = n.start + n.duration;
    for (const it of manifest.instrument_tracks) for (const n of it.notes) if (n.start + n.duration > maxSongTick) maxSongTick = n.start + n.duration;
    const minSongDurSec = computeDurationSecFromTempoMap(maxSongTick, manifest.tempo_map, manifest.bpm) + 1.0;

    for (const tr of vstTracks) {
      if (tr.notes.length === 0) continue;
      const ch = tr.midi_channel & 0x0f;
      const renderRes = await this.renderInstrument({
        plugin_id: tr.vst3_plugin_id!,
        ...(tr.vst3_preset_id ? { preset_id: tr.vst3_preset_id } : {}),
        program: tr.vst3_program ?? (ch === 9 ? undefined : tr.gm_program),
        ...(tr.vst3_params ? { initial_params: tr.vst3_params } : {}),
        bpm: manifest.bpm,
        tempo_map: manifest.tempo_map,
        time_signature: manifest.time_signature,
        notes: tr.notes.map((n) => ({
          start_tick: n.start,
          duration_ticks: n.duration,
          pitch: n.pitch,
          velocity: n.velocity,
          channel: ch,
        })),
        ...(tr.keyswitches
          ? {
              keyswitches: tr.keyswitches.map((ks) => ({
                tick: ks.tick,
                pitch: ks.pitch,
                duration_ticks: ks.duration,
                velocity: ks.velocity,
                channel: ch,
              })),
            }
          : {}),
        ...(tr.midi_cc
          ? {
              midi_cc: tr.midi_cc.map((c) => ({
                tick: c.tick,
                cc: c.cc,
                value: c.value,
                channel: ch,
              })),
            }
          : {}),
        ...(tr.pitch_bends
          ? {
              pitch_bends: tr.pitch_bends.map((pb) => ({
                tick: pb.tick,
                value: pb.value,
                channel: ch,
              })),
            }
          : {}),
        min_duration_sec: minSongDurSec,
        strict_controls: strictControls,
      });

      if (renderRes.isError || !renderRes.payload.wav_path) {
        return {
          isError: true,
          payload: {
            status: "failed",
            song_id: songId,
            reason_code: renderRes.payload.reason_code ?? "track_render_failed",
            reason: `伴奏トラック "${tr.id}" のVST3レンダリングに失敗しました: ${renderRes.payload.reason ?? "unknown"}`,
          },
        };
      }

      const stemDest = path.join(stemsDir, `${tr.id}.wav`);
      fs.copyFileSync(renderRes.payload.wav_path, stemDest);
      tr.stem_wav_path = stemDest;
      renderedSummary.push({
        track_id: tr.id,
        plugin_id: tr.vst3_plugin_id!,
        plugin_name: renderRes.payload.plugin_name,
        stem_wav_path: stemDest,
        duration_sec: renderRes.payload.duration_sec ?? 0,
      });
    }

    // Recompute combined accompaniment.wav from all active instrument stems (for evaluate_vocal masking ratio)
    const decodedStems = manifest.instrument_tracks
      .filter((t) => t.stem_wav_path && fs.existsSync(t.stem_wav_path))
      .map((t) => decodeWavToStereo(t.stem_wav_path!, STUDIO_SAMPLE_RATE));

    let accompanimentWavPath = manifest.artifacts.accompaniment_wav_path;
    if (decodedStems.length > 0) {
      const maxLen = Math.max(...decodedStems.map((b) => b.left.length));
      const sumL = new Float64Array(maxLen);
      const sumR = new Float64Array(maxLen);
      for (const b of decodedStems) {
        for (let i = 0; i < b.left.length; i++) {
          sumL[i]! += b.left[i]! * 0.7;
          sumR[i]! += b.right[i]! * 0.7;
        }
      }
      let peak = 0;
      for (let i = 0; i < maxLen; i++) {
        const a = Math.max(Math.abs(sumL[i]!), Math.abs(sumR[i]!));
        if (a > peak) peak = a;
      }
      if (peak > 0.92) {
        const g = 0.92 / peak;
        for (let i = 0; i < maxLen; i++) {
          sumL[i]! *= g;
          sumR[i]! *= g;
        }
      }
      accompanimentWavPath = path.join(songDir, "accompaniment.wav");
      writeStereoPcm24Wav(accompanimentWavPath, { sampleRate: STUDIO_SAMPLE_RATE, left: sumL, right: sumR });
      manifest.artifacts.accompaniment_wav_path = accompanimentWavPath;
    }

    commitManifestRevision(manifest, "rendered_vst3_instrument_stems");
    saveSongManifest(manifest, manifestPath);

    return {
      isError: false,
      payload: {
        status: "completed",
        song_id: songId,
        rendered_tracks: renderedSummary,
        accompaniment_wav_path: accompanimentWavPath,
      },
    };
  }

}
