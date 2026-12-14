import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  TempoEventInput,
  TimeSignatureInput,
  VocalControlCurvesInput,
  VocalNoteInput,
} from "../types.js";
import { TICKS_PER_QUARTER } from "../vsqx/converter.js";

export type InstrumentPatch =
  | "drums"
  | "synth_bass"
  | "electric_piano"
  | "warm_pad"
  | "supersaw_lead"
  | "pluck_arp"
  | "strings";

export interface SongSection {
  id: string;
  name: string;
  start_tick: number;
  end_tick: number;
  energy: number; // 0.0 .. 1.0
}

export interface ChordEvent {
  start_tick: number;
  duration: number;
  symbol: string;
  root_midi: number;
  bass_midi: number;
  midi_notes: number[];
}

export interface InstrumentNote {
  start: number;
  duration: number;
  pitch: number;
  velocity: number; // 1..127
}

export interface SongVocalTrack {
  id: string;
  name: string;
  role: "lead" | "harmony" | "double";
  singer: string;
  xsy_singer?: string;
  notes: VocalNoteInput[];
  control_curves?: VocalControlCurvesInput;
  job_id?: string;
  vsqx_path?: string;
  wav_path?: string;
}

export interface InstrumentTrackMidiCc {
  tick: number;
  cc: number;
  value: number;
}

export interface InstrumentTrackPitchBend {
  tick: number;
  value: number; // -8192 .. +8191
}

export interface InstrumentTrackKeyswitch {
  tick: number;
  pitch: number;
  duration?: number;
  velocity?: number;
}

export interface InstrumentTrackVst3Param {
  param_id: number;
  normalized_value: number;
}

export interface SongInstrumentTrack {
  id: string;
  name: string;
  patch: InstrumentPatch;
  midi_channel: number; // 0..15 (9 = GM Drums Channel 10)
  gm_program: number;   // 0..127
  notes: InstrumentNote[];
  midi_cc?: InstrumentTrackMidiCc[];
  pitch_bends?: InstrumentTrackPitchBend[];
  keyswitches?: InstrumentTrackKeyswitch[];
  vst3_plugin_id?: string;
  vst3_preset_id?: string;
  vst3_program?: number;
  vst3_params?: InstrumentTrackVst3Param[];
  stem_wav_path?: string;
}

export interface TrackMixConfig {
  gain_db: number;
  pan: number; // -1.0 (L) .. 0.0 (C) .. +1.0 (R)
  mute?: boolean;
  hpf_hz?: number;
  mud_cut_db?: number;
  presence_db?: number;
  air_db?: number;
  comp_threshold_db?: number;
  comp_ratio?: number;
  reverb_send?: number; // 0..1
  delay_send?: number;  // 0..1
  sidechain_source?: boolean;
  sidechain_receive?: number; // 0..1 duck depth
  unmask_for_vocal?: boolean; // dynamically carve 2.6kHz when lead vocal is active
  unmask_mid_only?: boolean;  // carve vocal pocket (1.25kHz & 2.75kHz) in Mid channel while preserving Side width
  section_ride_db?: number;   // dynamic backing level ride across low/high energy sections
  stereo_width?: number;      // 0.0 (mono) .. 1.0 (normal) .. 1.5 (wide)
}

export interface SongMixSettings {
  target_lufs: number;
  true_peak_ceiling_dbtp: number;
  reverb_decay_sec?: number;
  delay_time_beats?: number;
  tracks: Record<string, TrackMixConfig>;
}

export interface SongRevisionEntry {
  revision: number;
  timestamp: string;
  action: string;
  sha256: string;
}

export interface SongManifest {
  schema: "piapro-song-manifest/v1";
  song_id: string;
  title: string;
  theme?: string;
  created_at: string;
  updated_at: string;
  revision: number;
  content_sha256: string;
  ppq: number;
  bpm: number;
  tempo_map: TempoEventInput[];
  time_signature: TimeSignatureInput;
  key: {
    tonic: string;
    scale: "major" | "minor";
  };
  sections: SongSection[];
  chords: ChordEvent[];
  vocal_tracks: SongVocalTrack[];
  instrument_tracks: SongInstrumentTrack[];
  mix_settings: SongMixSettings;
  artifacts: {
    midi_path?: string;
    accompaniment_wav_path?: string;
    master_wav_path?: string;
    integrated_lufs?: number;
    short_term_lufs_max?: number;
    true_peak_dbtp?: number;
    peak_dbfs?: number;
    duration_sec?: number;
    mono_correlation?: number;
    vocal_presence_advantage_db?: number;
  };
  history: SongRevisionEntry[];
}

export function computeManifestHash(manifest: Omit<SongManifest, "content_sha256" | "history">): string {
  const payload = JSON.stringify({
    title: manifest.title,
    bpm: manifest.bpm,
    tempo_map: manifest.tempo_map,
    time_signature: manifest.time_signature,
    key: manifest.key,
    sections: manifest.sections,
    chords: manifest.chords,
    vocal_tracks: manifest.vocal_tracks,
    instrument_tracks: manifest.instrument_tracks,
    mix_settings: manifest.mix_settings,
    artifacts: manifest.artifacts,
  });
  return crypto.createHash("sha256").update(payload, "utf8").digest("hex");
}

function sortedTempoMap(manifest: Pick<SongManifest, "bpm" | "tempo_map">): TempoEventInput[] {
  const events =
    manifest.tempo_map && manifest.tempo_map.length > 0
      ? [...manifest.tempo_map].sort((a, b) => a.tick - b.tick)
      : [{ tick: 0, bpm: manifest.bpm }];
  if (events[0]!.tick > 0) {
    events.unshift({ tick: 0, bpm: manifest.bpm });
  }
  return events;
}

export function tickToSec(tick: number, manifest: Pick<SongManifest, "ppq" | "bpm" | "tempo_map">): number {
  if (tick <= 0) return 0;
  const ppq = manifest.ppq || TICKS_PER_QUARTER;
  const events = sortedTempoMap(manifest);
  let sec = 0;
  for (let i = 0; i < events.length; i++) {
    const s = events[i]!.tick;
    if (s >= tick) break;
    const e = i + 1 < events.length ? Math.min(tick, events[i + 1]!.tick) : tick;
    if (e > s) {
      sec += ((e - s) / ppq) * (60 / events[i]!.bpm);
    }
  }
  return sec;
}

export function secToTick(sec: number, manifest: Pick<SongManifest, "ppq" | "bpm" | "tempo_map">): number {
  if (sec <= 0) return 0;
  const ppq = manifest.ppq || TICKS_PER_QUARTER;
  const events = sortedTempoMap(manifest);
  let remSec = sec;
  for (let i = 0; i < events.length; i++) {
    const curTick = events[i]!.tick;
    const bpm = events[i]!.bpm;
    const nextTick = i + 1 < events.length ? events[i + 1]!.tick : Infinity;
    if (nextTick === Infinity) {
      return Math.round(curTick + (remSec * bpm * ppq) / 60);
    }
    const segSec = ((nextTick - curTick) / ppq) * (60 / bpm);
    if (remSec <= segSec) {
      return Math.round(curTick + (remSec * bpm * ppq) / 60);
    }
    remSec -= segSec;
  }
  return 0;
}

export function measureToTick(
  measureIndexZeroBased: number,
  manifest: Pick<SongManifest, "ppq" | "time_signature">
): number {
  const ppq = manifest.ppq || TICKS_PER_QUARTER;
  const ticksPerMeasure = Math.round(
    ppq * 4 * (manifest.time_signature.numerator / manifest.time_signature.denominator)
  );
  return Math.round(measureIndexZeroBased * ticksPerMeasure);
}

export function getSongEndTick(manifest: SongManifest): number {
  let maxTick = 0;
  for (const s of manifest.sections) {
    if (s.end_tick > maxTick) maxTick = s.end_tick;
  }
  for (const vt of manifest.vocal_tracks) {
    for (const n of vt.notes) {
      if (n.start + n.duration > maxTick) maxTick = n.start + n.duration;
    }
  }
  for (const it of manifest.instrument_tracks) {
    for (const n of it.notes) {
      if (n.start + n.duration > maxTick) maxTick = n.start + n.duration;
    }
  }
  return maxTick;
}

export function createSongManifest(init: {
  song_id?: string;
  title: string;
  theme?: string;
  bpm: number;
  tempo_map?: TempoEventInput[];
  time_signature?: TimeSignatureInput;
  key?: { tonic: string; scale: "major" | "minor" };
  sections?: SongSection[];
  chords?: ChordEvent[];
  vocal_tracks?: SongVocalTrack[];
  instrument_tracks?: SongInstrumentTrack[];
  mix_settings?: Partial<SongMixSettings>;
}): SongManifest {
  const now = new Date().toISOString();
  const base: Omit<SongManifest, "content_sha256" | "history"> = {
    schema: "piapro-song-manifest/v1",
    song_id: init.song_id ?? crypto.randomUUID(),
    title: init.title,
    theme: init.theme,
    created_at: now,
    updated_at: now,
    revision: 1,
    ppq: TICKS_PER_QUARTER,
    bpm: init.bpm,
    tempo_map: init.tempo_map && init.tempo_map.length > 0 ? init.tempo_map : [{ tick: 0, bpm: init.bpm }],
    time_signature: init.time_signature ?? { numerator: 4, denominator: 4 },
    key: init.key ?? { tonic: "C", scale: "major" },
    sections: init.sections ?? [],
    chords: init.chords ?? [],
    vocal_tracks: init.vocal_tracks ?? [],
    instrument_tracks: init.instrument_tracks ?? [],
    mix_settings: {
      target_lufs: init.mix_settings?.target_lufs ?? -14.0,
      true_peak_ceiling_dbtp: init.mix_settings?.true_peak_ceiling_dbtp ?? -1.0,
      reverb_decay_sec: init.mix_settings?.reverb_decay_sec ?? 1.85,
      delay_time_beats: init.mix_settings?.delay_time_beats ?? 0.75,
      tracks: init.mix_settings?.tracks ?? {},
    },
    artifacts: {},
  };
  const sha = computeManifestHash(base);
  return {
    ...base,
    content_sha256: sha,
    history: [{ revision: 1, timestamp: now, action: "created", sha256: sha }],
  };
}

export function commitManifestRevision(manifest: SongManifest, action: string): SongManifest {
  const now = new Date().toISOString();
  manifest.updated_at = now;
  manifest.revision += 1;
  const sha = computeManifestHash(manifest);
  manifest.content_sha256 = sha;
  manifest.history.push({
    revision: manifest.revision,
    timestamp: now,
    action,
    sha256: sha,
  });
  return manifest;
}

export function saveSongManifest(manifest: SongManifest, filePath: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
}

export function loadSongManifest(filePath: string): SongManifest {
  return JSON.parse(fs.readFileSync(filePath, "utf8")) as SongManifest;
}
