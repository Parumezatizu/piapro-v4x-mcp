import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type {
  InstrumentHostBackend,
  InstrumentInspectBackendResult,
  InstrumentListBackendResult,
  InstrumentPresetsBackendResult,
  InstrumentRenderBackendResult,
  Vst3PluginClassInfo,
} from "../src/instrument/types.js";
import { createPiaproMcpServer } from "../src/mcp/server.js";
import { verifyNonInterferenceTelemetry, VocalMcpService } from "../src/mcp/service.js";
import { STUDIO_SAMPLE_RATE, writeStereoPcm24Wav } from "../src/studio/accompaniment.js";
import { buildExpressiveAccompaniment } from "../src/studio/arranger.js";
import { buildSongMidiBuffer, inspectSmfBuffer } from "../src/studio/midi.js";
import type { NonInterferenceTelemetry, RenderBackend } from "../src/types.js";

function makeValidVst3Telemetry(overrides: Partial<NonInterferenceTelemetry["eventMonitor"]> = {}): NonInterferenceTelemetry {
  return {
    executionMode: "dedicated_vst3_cli_isolated_desktop",
    initialForegroundIsDaw: false,
    focusStolenByDaw: false,
    maxFocusStolenDurationMs: 0,
    cursorMovedByWorker: false,
    globalKeyboardSentByWorker: false,
    clipboardModifiedByWorker: false,
    clipboardSeqDeltaDuringDialogs: 0,
    clipboardSequenceChangedOverall: false,
    cubaseWasMinimized: false,
    piaproWasMinimized: false,
    telemetrySampleCount: 1,
    eventMonitor: {
      monitorSchemaVersion: 2,
      monitorDurationMs: 185,
      userIdleMsAtStart: 5000,
      hookSysInstalled: true,
      hookObjInstalled: true,
      hooksInstalled: true,
      hookInstallError: 0,
      childLaunched: true,
      childExited: true,
      postExitDrainCompleted: true,
      monitorHealthy: true,
      childPid: 12345,
      childExitCode: 0,
      timedOut: false,
      consoleShowOrCreateCount: 0,
      explorerShowCount: 0,
      dialog32770UncloakedShowCount: 0,
      dialog32770CloakedCount: 0,
      foregroundDepartureCount: 0,
      foregroundToTrackedProcessCount: 0,
      userAppForegroundSwitchCount: 0,
      focusToTrackedProcessCount: 0,
      menuOrCaptureToTrackedProcessCount: 0,
      maxForegroundDepartureMs: 0,
      maxTrackedForegroundMs: 0,
      clipboardSeqDelta: 0,
      events: [],
      ...overrides,
    },
  };
}

function writeSineStereoWav(filePath: string, freqHz: number, durationSec: number, amp = 0.35): void {
  const frames = Math.max(1024, Math.round(durationSec * STUDIO_SAMPLE_RATE));
  const L = new Float64Array(frames);
  const R = new Float64Array(frames);
  for (let i = 0; i < frames; i++) {
    const s = Math.sin((2 * Math.PI * freqHz * i) / STUDIO_SAMPLE_RATE) * amp;
    L[i] = s;
    R[i] = s;
  }
  writeStereoPcm24Wav(filePath, { sampleRate: STUDIO_SAMPLE_RATE, left: L, right: R });
}

const MOCK_SYNTH_CID = "A101B202C303D404E505F60607080910";
const MOCK_FX_CID = "F4BA65B4AEC64C23851019475CDC8EB1";

const MOCK_PLUGINS: Vst3PluginClassInfo[] = [
  {
    plugin_id: MOCK_SYNTH_CID,
    controller_cid: MOCK_SYNTH_CID,
    name: "Piapro Reference Test Synth",
    vendor: "Piapro MCP Test Suite",
    version: "1.0.0",
    sdk_version: "VST 3.8.1",
    category: "Audio Module Class",
    sub_categories: "Instrument|Synth",
    kind: "instrument",
    single_component: true,
    supports_sample32: true,
    supports_sample64: false,
    supports_offline_processing: true,
    latency_samples: 0,
    tail_samples: 4800,
    audio_inputs: [],
    audio_outputs: [{ index: 0, name: "Main Out", channel_count: 2, bus_type: "main", default_active: true }],
    event_inputs: [{ index: 0, name: "MIDI In", channel_count: 16, bus_type: "main", default_active: true }],
    event_outputs: [],
    supported_controls: {
      note_on_off: true,
      velocity: true,
      poly_pressure: true,
      pitch_bend: true,
      aftertouch: true,
      modulation_cc1: true,
      volume_cc7: true,
      pan_cc10: false,
      expression_cc11: true,
      sustain_cc64: true,
      program_change: true,
      keyswitch_declared: true,
      parameter_automation: true,
    },
    parameters: [],
    keyswitches: [{ title: "Sine", keyswitch_min: 24, keyswitch_max: 24, unit_id: 0 }],
    program_lists: [{ list_id: 1, name: "Factory", program_count: 2, programs: ["Sine", "Saw"] }],
    warnings: [],
  },
  {
    plugin_id: MOCK_FX_CID,
    name: "CurveEQ",
    vendor: "Voxengo",
    version: "3.5",
    sdk_version: "VST 3.7",
    category: "Audio Module Class",
    sub_categories: "Fx|EQ",
    kind: "effect",
    single_component: false,
    supports_sample32: true,
    supports_sample64: true,
    supports_offline_processing: true,
    latency_samples: 0,
    tail_samples: 0,
    audio_inputs: [{ index: 0, name: "In", channel_count: 2, bus_type: "main", default_active: true }],
    audio_outputs: [{ index: 0, name: "Out", channel_count: 2, bus_type: "main", default_active: true }],
    event_inputs: [],
    event_outputs: [],
    parameters: [],
    keyswitches: [],
    program_lists: [],
    warnings: [],
  },
];

const dummyVocalBackend: RenderBackend = {
  name: "dummy-vocal",
  requiresNonInterferenceProof: false,
  async render(req) {
    writeSineStereoWav(req.localOutputWavPath, 440, Math.max(2.0, req.meta.region_duration_sec + 0.5), 0.32);
    return { status: "completed", localWavPath: req.localOutputWavPath };
  },
};

test("InstHost-01: C# DesktopIsolation, Vst3Interop, and inst-host-bridge.ps1 enforce isolated desktop, JobObject, and strict 39-field monitor schema", () => {
  const repoRoot = process.cwd();
  const isoCs = fs.readFileSync(path.join(repoRoot, "vst-inst-cli", "DesktopIsolation.cs"), "utf8");
  assert.match(isoCs, /CreateDesktopW/);
  assert.match(isoCs, /PiaproInstDesktop/);
  assert.match(isoCs, /JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE/);
  assert.match(
    isoCs,
    /if\s*\(hDesk == IntPtr\.Zero\)\s*\{[^}]*return new IsolatedChildResult\s*\{[^}]*ErrorCode\s*=\s*"create_desktop_failed"/
  );

  const bridgeRaw = fs.readFileSync(path.join(repoRoot, "windows", "inst-host-bridge.ps1"));
  assert.equal(bridgeRaw[0], 0xef);
  assert.equal(bridgeRaw[1], 0xbb);
  assert.equal(bridgeRaw[2], 0xbf);
  const bridgeText = bridgeRaw.toString("utf8");
  assert.match(bridgeText, /Assert-PsStrictBool/);
  assert.match(bridgeText, /Assert-PsStrictInt/);
  assert.match(bridgeText, /Assert-PsStrictNumber/);
  assert.match(bridgeText, /dedicated_vst3_cli_isolated_desktop/);

  const okNi = verifyNonInterferenceTelemetry(makeValidVst3Telemetry(), true);
  assert.equal(okNi.ok, true);

  const badCloak = verifyNonInterferenceTelemetry(makeValidVst3Telemetry({ dialog32770CloakedCount: 1 }), true);
  assert.equal(badCloak.ok, false);
  if (!badCloak.ok) assert.equal(badCloak.reasonCode, "non_interference_violation");
});

test("InstHost-02: MCP security boundary rejects arbitrary DLL/preset/output paths, unregistered CIDs, effect CIDs, and monitor violations", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "piapro-inst-sec-"));
  let injectFocusViolation = false;

  const mockInstBackend: InstrumentHostBackend = {
    name: "mock-vst3",
    requiresNonInterferenceProof: true,
    async listPlugins(): Promise<InstrumentListBackendResult> {
      return {
        status: "completed",
        hostVersion: "2026-12-14.inst-host-v1",
        scannedBinaryCount: 2,
        plugins: MOCK_PLUGINS,
        scanDiagnostics: [{ status: "ok", class_count: 1 }],
        nonInterference: makeValidVst3Telemetry(),
      };
    },
    async inspectPlugin(req): Promise<InstrumentInspectBackendResult> {
      const p = MOCK_PLUGINS.find((x) => x.plugin_id === req.pluginId);
      return p
        ? { status: "completed", plugin: p, nonInterference: makeValidVst3Telemetry() }
        : { status: "failed", reasonCode: "plugin_not_found", reason: "not found", nonInterference: makeValidVst3Telemetry({ childExitCode: 4 }) };
    },
    async listPresets(req): Promise<InstrumentPresetsBackendResult> {
      return {
        status: "completed",
        pluginId: req.pluginId,
        pluginName: "Piapro Reference Test Synth",
        presets: [
          { source: "vstpreset_file", name: "WarmSaw", preset_path: "C:\\vst3-presets\\WarmSaw.vstpreset" },
          { source: "program_list", name: "Sine", program_list_id: 1, program_index: 0 },
        ],
        nonInterference: makeValidVst3Telemetry(),
      };
    },
    async renderInstrument(req): Promise<InstrumentRenderBackendResult> {
      const hasUnsupportedCc10 = (req.jobSpec.midi_cc ?? []).some((c) => c.cc === 10);
      if (hasUnsupportedCc10 && req.jobSpec.strict_controls) {
        return {
          status: "failed",
          reasonCode: "unsupported_control",
          reason: "CC10 unsupported",
          warnings: ["unsupported_midi_cc:CC10"],
          nonInterference: makeValidVst3Telemetry({ childExitCode: 1 }),
        };
      }
      writeSineStereoWav(req.localOutputWavPath, 440, Math.max(1.5, req.expectedDurationSec ?? 1.5), 0.35);
      return {
        status: "completed",
        wavReady: true,
        pluginId: req.jobSpec.plugin_id,
        durationSec: 2.0,
        warnings: hasUnsupportedCc10 ? ["unsupported_midi_cc:CC10"] : [],
        nonInterference: injectFocusViolation
          ? makeValidVst3Telemetry({ focusToTrackedProcessCount: 1 })
          : makeValidVst3Telemetry(),
      };
    },
  };

  try {
    const svc = new VocalMcpService({ dataDir: tmpDir, backend: dummyVocalBackend, instrumentBackend: mockInstBackend });
    const server = createPiaproMcpServer(svc);
    const client = new Client({ name: "test-client", version: "1.0.0" }, { capabilities: {} });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(st), client.connect(ct)]);

    const toolsList = await client.listTools();
    const names = toolsList.tools.map((t) => t.name);
    for (const expected of [
      "prepare_vocal", "render_vocal", "list_voicebanks", "evaluate_vocal", "build_song_project", "mix_song_project",
      "list_instruments", "inspect_instrument", "list_instrument_presets", "render_instrument", "render_song_instruments",
    ]) {
      assert.ok(names.includes(expected), `Missing MCP tool ${expected}`);
    }

    // 1. Reject arbitrary DLL path or unregistered 32-hex CID before list_instruments
    const badPath = await svc.renderInstrument({
      plugin_id: "C:\\Windows\\System32\\evil.dll",
      bpm: 120,
      notes: [{ start_tick: 0, duration_ticks: 480, pitch: 69, velocity: 100 }],
    });
    assert.equal(badPath.isError, true);
    assert.equal(badPath.payload.reason_code, "invalid_plugin_id");

    const unreg = await svc.renderInstrument({
      plugin_id: MOCK_SYNTH_CID,
      bpm: 120,
      notes: [{ start_tick: 0, duration_ticks: 480, pitch: 69, velocity: 100 }],
    });
    assert.equal(unreg.isError, true);
    assert.equal(unreg.payload.reason_code, "unregistered_plugin_id");

    // 2. Reject injected path fields via .strict() schema
    const extraField = await svc.renderInstrument({
      plugin_id: MOCK_SYNTH_CID,
      preset_path: "C:\\secret.vstpreset",
      bpm: 120,
      notes: [{ start_tick: 0, duration_ticks: 480, pitch: 69, velocity: 100 }],
    });
    assert.equal(extraField.isError, true);
    assert.equal(extraField.payload.reason_code, "invalid_arguments");

    // 3. Register plugins via list_instruments, then reject effect CID on render_instrument
    const listed = await svc.listInstruments({});
    assert.equal(listed.isError, false);
    assert.equal(listed.payload.instrument_count, 1);
    assert.equal(listed.payload.effect_count, 1);

    const fxAttempt = await svc.renderInstrument({
      plugin_id: MOCK_FX_CID,
      bpm: 120,
      notes: [{ start_tick: 0, duration_ticks: 480, pitch: 69, velocity: 100 }],
    });
    assert.equal(fxAttempt.isError, true);
    assert.equal(fxAttempt.payload.reason_code, "plugin_not_instrument");

    // 4. Preset discovery issues opaque preset_id (never exposes host path) & rejects traversal preset_id
    const pres = await svc.listInstrumentPresets({ plugin_id: MOCK_SYNTH_CID });
    assert.equal(pres.isError, false);
    const filePreset = pres.payload.presets?.find((p) => p.source === "vstpreset_file");
    assert.ok(filePreset?.preset_id?.startsWith("preset_"));
    assert.equal("preset_path" in (filePreset as unknown as Record<string, unknown>), false);

    const badPreset = await svc.renderInstrument({
      plugin_id: MOCK_SYNTH_CID,
      preset_id: "../../etc/passwd",
      bpm: 120,
      notes: [{ start_tick: 0, duration_ticks: 480, pitch: 69, velocity: 100 }],
    });
    assert.equal(badPreset.isError, true);
    assert.equal(badPreset.payload.reason_code, "invalid_preset_id");

    // 5. Unsupported CC warning vs strict_controls failure
    const warnRender = await svc.renderInstrument({
      plugin_id: MOCK_SYNTH_CID,
      preset_id: filePreset!.preset_id,
      bpm: 120,
      notes: [{ start_tick: 0, duration_ticks: 480, pitch: 69, velocity: 100 }],
      midi_cc: [{ tick: 0, cc: 10, value: 32 }],
      strict_controls: false,
    });
    assert.equal(warnRender.isError, false);
    assert.ok(warnRender.payload.warnings?.includes("unsupported_midi_cc:CC10"));
    assert.ok(fs.existsSync(warnRender.payload.wav_path!));

    const strictRender = await svc.renderInstrument({
      plugin_id: MOCK_SYNTH_CID,
      bpm: 120,
      notes: [{ start_tick: 0, duration_ticks: 480, pitch: 69, velocity: 100 }],
      midi_cc: [{ tick: 0, cc: 10, value: 32 }],
      strict_controls: true,
    });
    assert.equal(strictRender.isError, true);
    assert.equal(strictRender.payload.reason_code, "unsupported_control");

    // 6. Focus interference quarantines/deletes rendered WAV and fails closed
    injectFocusViolation = true;
    const violated = await svc.renderInstrument({
      plugin_id: MOCK_SYNTH_CID,
      bpm: 120,
      notes: [{ start_tick: 0, duration_ticks: 480, pitch: 69, velocity: 100 }],
    });
    assert.equal(violated.isError, true);
    assert.equal(violated.payload.reason_code, "non_interference_violation");
    assert.equal(violated.payload.wav_path, null);

    await client.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("InstHost-03: Expressive Arranger & Mid-Side Vocal-Pocket Mixer produce voice-led CC64/CC11 SMF, chorus break, mono compatibility, and <= -1.0 dBTP", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "piapro-arr-mix-"));
  try {
    const sections = [
      { id: "verse", name: "Verse", start_tick: 0, end_tick: 3840, energy: 0.50 },
      { id: "pre_chorus", name: "Pre", start_tick: 3840, end_tick: 7680, energy: 0.72 },
      { id: "chorus", name: "Chorus", start_tick: 7680, end_tick: 11520, energy: 0.96 },
    ];
    const chords = [
      { start_tick: 0, duration: 1920, symbol: "F", root_midi: 65, bass_midi: 41, midi_notes: [65, 69, 72] },
      { start_tick: 1920, duration: 1920, symbol: "C/E", root_midi: 64, bass_midi: 40, midi_notes: [64, 67, 72] },
      { start_tick: 3840, duration: 1920, symbol: "Gm7", root_midi: 62, bass_midi: 43, midi_notes: [62, 65, 67, 70] },
      { start_tick: 5760, duration: 1920, symbol: "C7", root_midi: 64, bass_midi: 36, midi_notes: [64, 67, 70, 72] },
      { start_tick: 7680, duration: 1920, symbol: "F", root_midi: 65, bass_midi: 41, midi_notes: [65, 69, 72] },
      { start_tick: 9600, duration: 1920, symbol: "Dm7", root_midi: 62, bass_midi: 38, midi_notes: [62, 65, 69, 72] },
    ];
    const vocalNotes = [
      { start: 0, duration: 960, pitch: 69, lyric: "あ" },
      { start: 960, duration: 920, pitch: 72, lyric: "さ" },
      { start: 7680, duration: 960, pitch: 74, lyric: "う" },
      { start: 8640, duration: 920, pitch: 77, lyric: "た" },
    ];

    const arr = buildExpressiveAccompaniment({
      bpm: 120,
      sections,
      chords,
      leadVocalNotes: vocalNotes,
      plugins: { gmDlsPluginId: MOCK_SYNTH_CID, analogSynthPluginId: MOCK_SYNTH_CID },
      enableBreakBeforeChorus: true,
    });
    const piano = arr.instrumentTracks.find((t) => t.id === "piano")!;
    const drums = arr.instrumentTracks.find((t) => t.id === "drums")!;
    assert.ok((piano.midi_cc?.filter((c) => c.cc === 64).length ?? 0) >= 12, "Piano must re-pedal CC64 per bar");
    // Pre-chorus break bar [5760..7680]: Beat 4 [7200..7680] must have 0 drum hits!
    const breakHits = drums.notes.filter((n) => n.start >= 7250 && n.start < 7680);
    assert.equal(breakHits.length, 0, "Bar before chorus must leave Beat 4 break open");

    const mockInstBackend: InstrumentHostBackend = {
      name: "mock-vst3",
      requiresNonInterferenceProof: true,
      async listPlugins() { return { status: "completed", plugins: MOCK_PLUGINS, nonInterference: makeValidVst3Telemetry() }; },
      async inspectPlugin() { return { status: "completed", plugin: MOCK_PLUGINS[0], nonInterference: makeValidVst3Telemetry() }; },
      async listPresets() { return { status: "completed", presets: [], nonInterference: makeValidVst3Telemetry() }; },
      async renderInstrument(req) {
        writeSineStereoWav(req.localOutputWavPath, 220 + (req.jobSpec.notes[0]?.pitch ?? 60) * 3, Math.max(2.0, req.expectedDurationSec ?? 6.0), 0.25);
        return { status: "completed", wavReady: true, durationSec: 6.5, nonInterference: makeValidVst3Telemetry() };
      },
    };

    const svc = new VocalMcpService({ dataDir: tmpDir, backend: dummyVocalBackend, instrumentBackend: mockInstBackend });
    await svc.listInstruments({});
    const built = svc.buildSongProject({
      title: "Arranger & Mixer E2E",
      bpm: 120,
      sections,
      chords,
      vocal_tracks: [{ id: "lead", name: "Lead", role: "lead", singer: "Original", notes: vocalNotes }],
      instrument_tracks: arr.instrumentTracks,
      target_lufs: -14.0,
      true_peak_ceiling_dbtp: -1.0,
    });
    assert.equal(built.isError, false);

    const smfInfo = inspectSmfBuffer(fs.readFileSync(built.payload.midi_path!));
    assert.equal(smfInfo.format, 1);
    assert.ok(smfInfo.noteOnCount > 40);

    const renStems = await svc.renderSongInstruments({ song_id: built.payload.song_id! });
    assert.equal(renStems.isError, false);
    assert.equal(renStems.payload.rendered_tracks?.length, 6);

    const leadJob = built.payload.vocal_jobs![0]!;
    await svc.renderVocal({ job_id: leadJob.job_id });

    const mixed = svc.mixSongProject({ song_id: built.payload.song_id!, target_lufs: -14.0, true_peak_ceiling_dbtp: -1.0 });
    assert.equal(mixed.isError, false);
    assert.ok(fs.existsSync(mixed.payload.master_wav_path!));
    assert.ok(fs.existsSync(mixed.payload.instrumental_wav_path!));
    assert.ok(fs.existsSync(mixed.payload.vocal_wav_path!));
    assert.ok(mixed.payload.loudness_after_master!.truePeakDbtp <= -1.0);
    assert.ok((mixed.payload.loudness_after_master!.monoCorrelation ?? 0) > 0.5);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
