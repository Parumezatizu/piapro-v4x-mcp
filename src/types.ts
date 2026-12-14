export interface VibratoCurvePoint {
  pos: number;   // 0..65536 (normalized position within vibrato span in vsq4)
  value: number; // 0..127
}

export interface NoteVibratoInput {
  type?: number;   // 0 = none, 1..4 = Normal, 5..8 = Extreme, 9..12 = Fast, 13..16 = Slight
  length?: number; // 0..100 (% of note duration)
  depth?: number | VibratoCurvePoint[]; // 0..127 scalar or curve
  rate?: number | VibratoCurvePoint[];  // 0..127 scalar or curve
}

export interface NoteEvecInput {
  color?: "soft" | "power";       // MIKU_V4X_EVEC.txt: Soft -> #2, Power -> #6
  consonant?: "mild" | "strong";  // CTop Pronunciation Extension: Mild -> #2, Strong -> #6
  release?: "short" | "long";     // VSil Breath Release: Short -> *#1, Long -> *#2
}

export interface VocalNoteInput {
  start: number;
  duration: number;
  pitch: number;
  lyric: string;
  velocity?: number;         // VEL: 0..127 (default 64)
  phoneme?: string;          // Explicit X-SAMPA override (writes lock="1")
  accent?: number;           // 0..100 (default 50)
  decay?: number;            // 0..100 (default 50)
  bend_depth?: number;       // 0..100 (default 8)
  bend_length?: number;      // 0..100 (default 0)
  opening?: number;          // OPE: 0..127 (default 127)
  rise_portamento?: boolean; // 0 | 1
  fall_portamento?: boolean; // 0 | 1
  vibrato?: NoteVibratoInput;
  evec?: NoteEvecInput;
}

export interface ControlPointInput {
  tick: number;  // >= 0 (relative to singing start 0)
  value: number;
}

export interface VocalControlCurvesInput {
  dynamics?: ControlPointInput[];        // D = DYN (0..127, default 64)
  breathiness?: ControlPointInput[];     // B = BRE (0..127, default 0)
  brightness?: ControlPointInput[];      // R = BRI (0..127, default 64)
  clearness?: ControlPointInput[];       // C = CLE (0..127, default 0)
  gender?: ControlPointInput[];          // G = GEN (0..127, default 64)
  portamento?: ControlPointInput[];      // T = POR (0..127, default 64)
  pitch_bend?: ControlPointInput[];      // P = PIT (-8192..8191, default 0)
  pitch_bend_sens?: ControlPointInput[]; // S = PBS (0..24, default 2)
  growl?: ControlPointInput[];           // W = GWL (0..127, default 0, VOCALOID4 only)
  cross_synthesis?: ControlPointInput[]; // X = XSY (0..127, default 0, VOCALOID4 only)
}

export interface TempoEventInput {
  tick: number; // >= 0
  bpm: number;  // 20..300
}

export interface TimeSignatureInput {
  numerator: number;   // 1..16
  denominator: number; // 2 | 4 | 8 | 16
}

export interface VocalScoreInput {
  bpm: number;
  notes: VocalNoteInput[];
  singer?: string;        // Original | Soft | Solid | Dark | Sweet | English (or compID / name)
  xsy_singer?: string;    // Secondary voicebank for Cross-Synthesis (XSY)
  time_signature?: TimeSignatureInput;
  tempo_map?: TempoEventInput[];
  control_curves?: VocalControlCurvesInput;
}

export interface ResolvedNoteStyle {
  accent: number;
  bendDep: number;
  bendLen: number;
  decay: number;
  fallPort: 0 | 1;
  opening: number;
  risePort: 0 | 1;
  vibLen: number;
  vibType: number;
  vibDep: VibratoCurvePoint[];
  vibRate: VibratoCurvePoint[];
}

export interface ResolvedVocalNote extends VocalNoteInput {
  index: number;
  normalizedLyric: string;
  phoneme: string;
  phonemeLocked: boolean;
  resolvedVelocity: number;
  resolvedStyle: ResolvedNoteStyle;
}

export interface ValidationIssue {
  code:
    | "invalid_bpm"
    | "invalid_time_signature"
    | "invalid_tempo_map"
    | "unknown_singer"
    | "invalid_xsy_singer"
    | "invalid_tuning_parameter"
    | "invalid_phoneme"
    | "empty_notes"
    | "negative_start"
    | "non_integer_tick"
    | "invalid_duration"
    | "invalid_midi_pitch"
    | "empty_lyric"
    | "unsupported_lyric"
    | "note_overlap";
  message: string;
  note_index?: number;
  start?: number;
  lyric?: string;
}

export interface ScoreWarning {
  code:
    | "katakana_normalized"
    | "particle_pronunciation_ambiguous"
    | "pitch_extreme_range"
    | "baseline_vsqx_fallback"
    | "hatsuon_assimilated"
    | "sokuon_applied"
    | "evec_ignored_non_evec_voicebank"
    | "evec_mapped_to_vsq4_controls"
    | "evec_release_recorded"
    | "english_g2p_rule_fallback"
    | "vsq3_v4_curve_dropped";
  message: string;
  note_index?: number;
  start?: number;
  lyric?: string;
}

export interface ParsedVsqxNote {
  index: number;
  start: number;
  rawPartTick: number;
  duration: number;
  pitch: number;
  velocity: number;
  lyric: string;
  phoneme: string;
  phonemeLocked: boolean;
  style?: Partial<ResolvedNoteStyle>;
}

export interface ParsedVsqxSummary {
  schemaVersion: "vsq4" | "vsq3";
  vender: string;
  editorVersion: string;
  singer: {
    bs: number;
    pc: number;
    id: string;
    name: string;
    id2?: string;
  };
  resolution: number;
  preMeasure: number;
  preMeasureTicks: number;
  timeSignature: {
    numerator: number;
    denominator: number;
  };
  bpm: number;
  tempoMap?: TempoEventInput[];
  partStartTick: number;
  partPlayTimeTicks: number;
  controlCurves?: Record<string, ControlPointInput[]>;
  notes: ParsedVsqxNote[];
}

export interface WavInspection {
  formatTag: number;
  formatName: "PCM" | "IEEE_FLOAT" | "EXTENSIBLE_PCM" | "EXTENSIBLE_FLOAT";
  channels: number;
  sampleRate: number;
  bitsPerSample: number;
  frameCount: number;
  dataBytes: number;
  durationSec: number;
  peak: number;
  peakDbfs: number;
  rms: number;
  rmsDbfs: number;
}

export interface DecodedWavMono {
  formatTag: number;
  formatName: "PCM" | "IEEE_FLOAT" | "EXTENSIBLE_PCM" | "EXTENSIBLE_FLOAT";
  channels: number;
  sampleRate: number;
  bitsPerSample: number;
  frameCount: number;
  dataBytes: number;
  durationSec: number;
  peak: number;
  rms: number;
  clippedSamples?: number;
  samples: Float64Array;
}

export interface DecodedWavStereo {
  formatTag: number;
  formatName: "PCM" | "IEEE_FLOAT" | "EXTENSIBLE_PCM" | "EXTENSIBLE_FLOAT";
  channels: number;
  sampleRate: number;
  bitsPerSample: number;
  frameCount: number;
  dataBytes: number;
  durationSec: number;
  peak: number;
  rms: number;
  clippedSamples: number;
  left: Float64Array;
  right: Float64Array;
}

export interface TerminalPitchOptions {
  minFreqHz?: number;
  maxFreqHz?: number;
  yinThreshold?: number;
  yinWindowSec?: number;
  yinHopSec?: number;
  rmsWindowSec?: number;
  rmsHopSec?: number;
  rmsRelativeDbThreshold?: number;
  rmsAbsoluteThreshold?: number;
  terminalSpanSec?: number;
  releaseTrimSec?: number;
  silencePeakThreshold?: number;
}

export interface WavTerminalPitchAnalysis {
  sampleRate: number;
  durationSec: number;
  voicedStartSec: number;
  voicedEndSec: number;
  terminalStartSec: number;
  terminalEndSec: number;
  medianF0Hz: number;
  midiNote: number;
  nearestMidiNote: number;
  centsOffset: number;
  totalFrames: number;
  voicedFrameCount: number;
  voicedFrameRatio: number;
  meanCmndMin: number;
  confidence: number;
  frameF0Hz: number[];
}

export interface JobMetadata {
  job_id: string;
  created_at: string;
  bpm: number;
  singer_id?: string;
  singer_name?: string;
  note_count: number;
  singing_ticks: number;
  singing_duration_sec: number;
  part_play_time_ticks: number;
  region_duration_sec: number;
  pre_measure: number;
  pre_measure_ticks: number;
  template_source: "baseline_file" | "builtin_vsq4";
  vsqx_path: string;
  wav_path?: string;
  warnings: ScoreWarning[];
  status: "prepared" | "rendering" | "needs_user_action" | "completed" | "failed";
  last_attempt_started_at?: string;
  action_requested_at?: string;
  remote_job_dir?: string;
  remote_vsqx_path?: string;
  remote_wav_path?: string;
  last_reason_code?: string;
  last_reason?: string;
  required_action?: string[];
  wav_metrics?: {
    duration_sec: number;
    peak: number;
    peak_dbfs: number;
    rms_dbfs: number;
    sample_rate: number;
    channels: number;
    bits_per_sample: number;
  };
}

export interface BackendRenderRequest {
  jobId: string;
  localJobDir: string;
  localVsqxPath: string;
  localOutputWavPath: string;
  meta: JobMetadata;
  resumeManualExport: boolean;
}

export const EXPECTED_MONITOR_SCHEMA_VERSION = 2;

export interface EventMonitorReport {
  monitorSchemaVersion: number;
  monitorDurationMs: number;
  userIdleMsAtStart: number;
  hookSysInstalled: boolean;
  hookObjInstalled: boolean;
  hooksInstalled: boolean;
  hookInstallError: number;
  childLaunched: boolean;
  childExited: boolean;
  postExitDrainCompleted: boolean;
  monitorHealthy: boolean;
  childPid: number;
  childExitCode: number;
  timedOut: boolean;
  consoleShowOrCreateCount: number;
  explorerShowCount: number;
  dialog32770UncloakedShowCount: number;
  dialog32770CloakedCount: number;
  foregroundDepartureCount: number;
  foregroundToTrackedProcessCount: number;
  userAppForegroundSwitchCount: number;
  focusToTrackedProcessCount: number;
  menuOrCaptureToTrackedProcessCount: number;
  maxForegroundDepartureMs: number;
  maxTrackedForegroundMs: number;
  clipboardSeqDelta: number;
  events: Array<Record<string, unknown>>;
}

export interface NonInterferenceTelemetry {
  executionMode: string;
  initialForegroundIsDaw: boolean;
  focusStolenByDaw: boolean;
  maxFocusStolenDurationMs: number;
  cursorMovedByWorker: boolean;
  globalKeyboardSentByWorker: boolean;
  clipboardModifiedByWorker: boolean;
  clipboardSeqDeltaDuringDialogs?: number;
  clipboardSequenceChangedOverall: boolean;
  cubaseWasMinimized: boolean;
  piaproWasMinimized: boolean;
  telemetrySampleCount: number;
  eventMonitor?: EventMonitorReport;
}

export type BackendRenderResult =
  | {
      status: "completed";
      localWavPath: string;
      cleanupVerified?: boolean;
      nextJobReady?: boolean;
      workerVersion?: string;
      nonInterference?: NonInterferenceTelemetry;
      remoteJobDir?: string;
      remoteVsqxPath?: string;
      remoteWavPath?: string;
    }
  | {
      status: "needs_user_action";
      reasonCode: string;
      reason: string;
      requiredAction: string[];
      wavCollected?: boolean;
      localWavPath?: string;
      cleanupVerified?: boolean;
      nextJobReady?: boolean;
      workerVersion?: string;
      nonInterference?: NonInterferenceTelemetry;
      remoteJobDir?: string;
      remoteVsqxPath?: string;
      remoteWavPath?: string;
    }
  | {
      status: "failed";
      reasonCode: string;
      reason: string;
      nonInterference?: NonInterferenceTelemetry;
      remoteJobDir?: string;
      remoteVsqxPath?: string;
      remoteWavPath?: string;
    };

export interface RenderBackend {
  readonly name: string;
  readonly requiresNonInterferenceProof?: boolean;
  render(req: BackendRenderRequest): Promise<BackendRenderResult>;
}
