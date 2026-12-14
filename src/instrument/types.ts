import type { NonInterferenceTelemetry, TempoEventInput, TimeSignatureInput } from "../types.js";

export const STRICT_PLUGIN_ID_RE = /^[0-9A-Fa-f]{32}$/;
export const STRICT_PRESET_ID_RE = /^preset_[0-9a-f]{16}$/;

export interface Vst3BusSummary {
  index: number;
  name: string;
  channel_count: number;
  bus_type: string;
  default_active: boolean;
}

export interface Vst3ParameterSummary {
  id: number;
  title: string;
  short_title: string;
  units: string;
  step_count: number;
  default_normalized: number;
  unit_id: number;
  can_automate: boolean;
  is_read_only: boolean;
  is_program_change: boolean;
  is_bypass: boolean;
}

export interface Vst3KeyswitchSummary {
  title: string;
  keyswitch_min: number;
  keyswitch_max: number;
  unit_id: number;
}

export interface Vst3ProgramListSummary {
  list_id: number;
  name: string;
  program_count: number;
  programs: string[];
}

export interface Vst3SupportedControls {
  note_on_off: boolean;
  velocity: boolean;
  poly_pressure: boolean;
  pitch_bend: boolean;
  aftertouch: boolean;
  modulation_cc1: boolean;
  volume_cc7: boolean;
  pan_cc10: boolean;
  expression_cc11: boolean;
  sustain_cc64: boolean;
  program_change: boolean;
  keyswitch_declared: boolean;
  parameter_automation: boolean;
}

export interface Vst3PluginClassInfo {
  plugin_id: string;
  controller_cid?: string;
  name: string;
  vendor: string;
  version: string;
  sdk_version: string;
  category: string;
  sub_categories: string;
  kind: "instrument" | "effect" | "other";
  single_component: boolean;
  supports_sample32: boolean;
  supports_sample64: boolean;
  supports_offline_processing: boolean;
  latency_samples: number;
  tail_samples: number;
  audio_inputs: Vst3BusSummary[];
  audio_outputs: Vst3BusSummary[];
  event_inputs: Vst3BusSummary[];
  event_outputs: Vst3BusSummary[];
  supported_controls?: Vst3SupportedControls;
  parameters: Vst3ParameterSummary[];
  keyswitches: Vst3KeyswitchSummary[];
  program_lists: Vst3ProgramListSummary[];
  warnings: string[];
}

export interface Vst3BinaryScanDiagnostic {
  status: string;
  error?: string;
  class_count: number;
}

export interface RawVst3PresetEntry {
  source: "vstpreset_file" | "program_list";
  name: string;
  preset_path?: string | null;
  program_list_id?: number | null;
  program_index?: number | null;
}

export interface PublicInstrumentPresetEntry {
  preset_id?: string;
  source: "vstpreset_file" | "program_list";
  name: string;
  program_list_id?: number | null;
  program_index?: number | null;
}

export interface InstrumentNoteEventSpec {
  start_tick: number;
  duration_ticks: number;
  pitch: number;
  velocity: number;
  channel?: number;
  tuning_cents?: number;
  note_id?: number;
}

export interface InstrumentKeyswitchEventSpec {
  tick: number;
  pitch: number;
  duration_ticks?: number;
  velocity?: number;
  channel?: number;
}

export interface InstrumentMidiCcEventSpec {
  tick: number;
  cc: number;
  value: number;
  channel?: number;
}

export interface InstrumentPitchBendEventSpec {
  tick: number;
  value: number; // -8192 .. +8191
  channel?: number;
}

export interface InstrumentAftertouchEventSpec {
  tick: number;
  pressure: number;
  channel?: number;
}

export interface InstrumentPolyPressureEventSpec {
  tick: number;
  pitch: number;
  pressure: number;
  channel?: number;
  note_id?: number;
}

export interface InstrumentProgramChangeEventSpec {
  tick: number;
  program: number;
  channel?: number;
}

export interface InstrumentParamAutomationPointSpec {
  tick: number;
  param_id: number;
  normalized_value: number;
}

export interface InstrumentInitialParamSpec {
  param_id: number;
  normalized_value: number;
}

export interface InstrumentLoopRegionSpec {
  start_tick: number;
  end_tick: number;
  repeat_count: number;
}

export interface InstrumentRenderJobSpec {
  plugin_id: string;
  preset_path?: string;
  initial_program?: number;
  initial_params?: InstrumentInitialParamSpec[];
  sample_rate?: number;
  block_size?: number;
  ppq?: number;
  bpm: number;
  tempo_map?: TempoEventInput[];
  time_signature?: TimeSignatureInput;
  loops?: InstrumentLoopRegionSpec[];
  notes: InstrumentNoteEventSpec[];
  keyswitches?: InstrumentKeyswitchEventSpec[];
  midi_cc?: InstrumentMidiCcEventSpec[];
  pitch_bends?: InstrumentPitchBendEventSpec[];
  aftertouch?: InstrumentAftertouchEventSpec[];
  poly_pressure?: InstrumentPolyPressureEventSpec[];
  program_changes?: InstrumentProgramChangeEventSpec[];
  parameter_automation?: InstrumentParamAutomationPointSpec[];
  min_duration_sec?: number;
  min_tail_sec?: number;
  max_tail_sec?: number;
  export_aux_buses?: boolean;
  strict_controls?: boolean;
  allow_silent?: boolean;
}

export interface AuxBusRenderedOutput {
  bus_index: number;
  bus_name: string;
  local_wav_path: string;
  peak_dbfs: number;
  rms_dbfs: number;
}

export interface InstrumentListBackendResult {
  status: "completed" | "needs_user_action" | "failed";
  reasonCode?: string;
  reason?: string;
  hostVersion?: string;
  scannedBinaryCount?: number;
  plugins?: Vst3PluginClassInfo[];
  scanDiagnostics?: Vst3BinaryScanDiagnostic[];
  nonInterference?: NonInterferenceTelemetry;
}

export interface InstrumentInspectBackendResult {
  status: "completed" | "needs_user_action" | "failed";
  reasonCode?: string;
  reason?: string;
  hostVersion?: string;
  plugin?: Vst3PluginClassInfo;
  nonInterference?: NonInterferenceTelemetry;
}

export interface InstrumentPresetsBackendResult {
  status: "completed" | "needs_user_action" | "failed";
  reasonCode?: string;
  reason?: string;
  hostVersion?: string;
  pluginId?: string;
  pluginName?: string;
  presets?: RawVst3PresetEntry[];
  nonInterference?: NonInterferenceTelemetry;
}

export interface InstrumentRenderBackendResult {
  status: "completed" | "needs_user_action" | "failed";
  reasonCode?: string;
  reason?: string;
  wavReady?: boolean;
  pluginId?: string;
  pluginName?: string;
  auxOutputs?: AuxBusRenderedOutput[];
  sampleRate?: number;
  bitsPerSample?: number;
  channels?: number;
  renderedFrames?: number;
  durationSec?: number;
  latencyCompensatedSamples?: number;
  processMode?: string;
  peakDbfs?: number;
  rmsDbfs?: number;
  maxAbsDcOffset?: number;
  clippedSamples?: number;
  nanOrInfSamples?: number;
  wallTimeMs?: number;
  cpuTimeMs?: number;
  peakWorkingSetMb?: number;
  warnings?: string[];
  nonInterference?: NonInterferenceTelemetry;
}

export interface InstrumentHostBackend {
  readonly name: string;
  readonly requiresNonInterferenceProof: boolean;
  listPlugins(req: { jobId: string }): Promise<InstrumentListBackendResult>;
  inspectPlugin(req: { jobId: string; pluginId: string }): Promise<InstrumentInspectBackendResult>;
  listPresets(req: { jobId: string; pluginId: string }): Promise<InstrumentPresetsBackendResult>;
  renderInstrument(req: {
    jobId: string;
    jobSpec: InstrumentRenderJobSpec;
    localOutputWavPath: string;
    expectedDurationSec?: number;
  }): Promise<InstrumentRenderBackendResult>;
}
