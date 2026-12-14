import { loadWindowsEnv } from "./load-env.mjs";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const outDir = path.join(repoRoot, "deliverables", "instrument-host-development");
const wavTmpDir = path.join(repoRoot, "data", "instrument-jobs", "phase4-verify");
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(wavTmpDir, { recursive: true });

const winEnv = loadWindowsEnv(repoRoot);
const WIN_HOST = winEnv.sshHost;
const WIN_ROOT = winEnv.remoteWorkspaceRoot;
const WIN_ROOT_SCP = WIN_ROOT.replace(/\\/g, "/");

const CID_TEST = "A101B202C303D404E505F60607080910";
const CID_JX10 = "B201C302D403E504F605A70618293A4B";
const CID_GMDLS = "C301D402E503F604A705B806293A4B5C";

function runWinPs(psText) {
  const out = execFileSync("ssh", [WIN_HOST, "powershell -NoProfile -Command -"], {
    input: psText,
    encoding: "utf-8",
    maxBuffer: 32 * 1024 * 1024
  });
  const lines = out.trim().split(/\r?\n/).filter(Boolean);
  return JSON.parse(lines[lines.length - 1]);
}

function stageAndRender(jobId, jobSpec, pullWavName = null) {
  const localJobDir = path.join(wavTmpDir, jobId);
  fs.mkdirSync(localJobDir, { recursive: true });
  const localSpec = path.join(localJobDir, "job.json");
  fs.writeFileSync(localSpec, JSON.stringify(jobSpec, null, 2), "utf-8");

  execFileSync("ssh", [WIN_HOST, "powershell -NoProfile -Command -"], {
    input: `New-Item -ItemType Directory -Force -Path "${WIN_ROOT}\\inst-jobs\\${jobId}" | Out-Null`,
    encoding: "utf-8"
  });
  execFileSync("scp", ["-q", localSpec, `${WIN_HOST}:${WIN_ROOT_SCP}/inst-jobs/${jobId}/job.json`]);

  const rep = runWinPs(
    `& "${WIN_ROOT}\\scripts\\inst-host-bridge.ps1" -Command Render -WorkspaceRoot "${WIN_ROOT}" -JobId "${jobId}" -TimeoutSec 60`
  );

  let localWav = null;
  if (pullWavName && rep.status === "completed") {
    localWav = path.join(wavTmpDir, pullWavName);
    execFileSync("scp", ["-q", `${WIN_HOST}:${WIN_ROOT_SCP}/inst-jobs/${jobId}/output.wav`, localWav]);
  }
  console.log(`  [job ${jobId}] status=${rep.status} dur=${rep.duration_sec ?? 0}s wall=${rep.wall_time_ms ?? 0}ms`);
  return { rep, localWav };
}

console.log("1. Verifying Steinberg shipping VST3 binary discovery + isolated crash guard...");
const extraDirs = (process.env.PIAPRO_VST3_EXTRA_DIRS || "").split(";").map((s) => s.trim()).filter(Boolean);
const steinbergDirsJson = JSON.stringify(extraDirs).replace(/'/g, "''");
const listSteinberg = runWinPs(
  `& "${WIN_ROOT}\\scripts\\inst-host-bridge.ps1" -Command List -WorkspaceRoot "${WIN_ROOT}" -JobId "p4_list_all" -ExtraSearchDirsJson '${steinbergDirsJson}'`
);

console.log("2. Rendering Phase 4 test cases on Windows...");

// Case 1: A4 = 440 Hz on PiaproTestSynth & MdaJX10 & WindowsGmDls
const c1Test = stageAndRender("p4_a4_test", {
  plugin_id: CID_TEST,
  bpm: 120,
  ppq: 480,
  notes: [{ start_tick: 0, duration_ticks: 960, pitch: 69, velocity: 100 }]
}, "c1_a4_test.wav");

const c1Jx10 = stageAndRender("p4_a4_jx10", {
  plugin_id: CID_JX10,
  initial_program: 4, // Soft Pluck (unison clean pitch)
  initial_params: [
    { param_id: 0, normalized_value: 0.0 },  // single osc1 only for unambiguous fundamental check
    { param_id: 20, normalized_value: 0.5 }  // zero vibrato
  ],
  bpm: 120,
  ppq: 480,
  notes: [{ start_tick: 0, duration_ticks: 960, pitch: 69, velocity: 100 }]
}, "c1_a4_jx10.wav");

// Case 2: MIDI 60 -> 64 -> 67 sequence
const c2Seq = stageAndRender("p4_seq_60_64_67", {
  plugin_id: CID_TEST,
  bpm: 120,
  ppq: 480,
  notes: [
    { start_tick: 0, duration_ticks: 440, pitch: 60, velocity: 100 },
    { start_tick: 480, duration_ticks: 440, pitch: 64, velocity: 100 },
    { start_tick: 960, duration_ticks: 440, pitch: 67, velocity: 100 }
  ]
}, "c2_seq.wav");

// Case 3: C Major Triad Polyphony (60 + 64 + 67)
const c3Chord = stageAndRender("p4_chord_poly", {
  plugin_id: CID_TEST,
  bpm: 120,
  ppq: 480,
  notes: [
    { start_tick: 0, duration_ticks: 960, pitch: 60, velocity: 95 },
    { start_tick: 0, duration_ticks: 960, pitch: 64, velocity: 95 },
    { start_tick: 0, duration_ticks: 960, pitch: 67, velocity: 95 }
  ]
}, "c3_chord.wav");

// Case 4: Leading rest (start_tick=480 -> frame 24000) + 256-sample latency compensation (Program 3)
const c4Latency = stageAndRender("p4_timing_latency", {
  plugin_id: CID_TEST,
  initial_program: 3, // Latency-256 mode
  bpm: 120,
  ppq: 480,
  notes: [{ start_tick: 480, duration_ticks: 480, pitch: 69, velocity: 100 }]
}, "c4_latency.wav");

// Case 5: Sustain Pedal CC64 (TestSynth & WindowsGmDls Strings/Piano)
const c5SustainTest = stageAndRender("p4_sustain_test", {
  plugin_id: CID_TEST,
  bpm: 120,
  ppq: 480,
  notes: [{ start_tick: 0, duration_ticks: 240, pitch: 69, velocity: 100 }],
  midi_cc: [
    { tick: 0, cc: 64, value: 127 },
    { tick: 1440, cc: 64, value: 0 }
  ]
}, "c5_sustain_test.wav");

const c5SustainGm = stageAndRender("p4_sustain_gm", {
  plugin_id: CID_GMDLS,
  initial_program: 48, // GM 48: Strings
  bpm: 120,
  ppq: 480,
  notes: [{ start_tick: 0, duration_ticks: 240, pitch: 60, velocity: 100 }],
  midi_cc: [
    { tick: 0, cc: 64, value: 127 },
    { tick: 1440, cc: 64, value: 0 }
  ]
}, "c5_sustain_gm.wav");

// Case 6: Velocity Scaling (vel 32 vs vel 120) on WindowsGmDls Piano
const c6VelGm = stageAndRender("p4_velocity_gm", {
  plugin_id: CID_GMDLS,
  initial_program: 0, // Piano 1
  bpm: 120,
  ppq: 480,
  notes: [
    { start_tick: 0, duration_ticks: 420, pitch: 60, velocity: 32 },
    { start_tick: 960, duration_ticks: 420, pitch: 60, velocity: 120 }
  ]
}, "c6_vel_gm.wav");

// Case 7: Multi-Tempo Map (120 BPM -> 60 BPM) + Loop Unrolling
const c7Tempo = stageAndRender("p4_tempo_map", {
  plugin_id: CID_TEST,
  bpm: 120,
  ppq: 480,
  tempo_map: [
    { tick: 0, bpm: 120 },
    { tick: 480, bpm: 60 }
  ],
  notes: [
    { start_tick: 0, duration_ticks: 400, pitch: 60, velocity: 100 },
    { start_tick: 480, duration_ticks: 400, pitch: 69, velocity: 100 }
  ]
}, "c7_tempo.wav");

const c7Loop = stageAndRender("p4_loop_unroll", {
  plugin_id: CID_TEST,
  bpm: 120,
  ppq: 480,
  loops: [{ start_tick: 0, end_tick: 480, repeat_count: 1 }],
  notes: [{ start_tick: 0, duration_ticks: 360, pitch: 69, velocity: 100 }]
}, "c7_loop.wav");

// Case 8: .vstpreset Save & Restore + Aux Bus Multi-Out
const remotePresetPath = `${WIN_ROOT}\\vst3-presets\\test_saw_state.vstpreset`;
const c8Save = stageAndRender("p4_preset_save", {
  plugin_id: CID_TEST,
  initial_params: [
    { param_id: 101, normalized_value: 1.0 / 3.0 }, // Sawtooth
    { param_id: 102, normalized_value: 0.5 }        // Aux Send 0.5
  ],
  export_aux_buses: true,
  save_state_preset_path: remotePresetPath,
  bpm: 120,
  ppq: 480,
  notes: [{ start_tick: 0, duration_ticks: 480, pitch: 69, velocity: 100 }]
}, "c8_save.wav");

const c8Load = stageAndRender("p4_preset_load", {
  plugin_id: CID_TEST,
  preset_path: remotePresetPath,
  bpm: 120,
  ppq: 480,
  notes: [{ start_tick: 0, duration_ticks: 480, pitch: 69, velocity: 100 }]
}, "c8_load.wav");

// Case 9: Unsupported Control Warning vs Strict Failure on MdaJX10 (CC10 Pan not mapped in JX10)
const c9Warn = stageAndRender("p4_jx10_warn", {
  plugin_id: CID_JX10,
  strict_controls: false,
  bpm: 120,
  ppq: 480,
  notes: [{ start_tick: 0, duration_ticks: 480, pitch: 60, velocity: 100 }],
  midi_cc: [{ tick: 0, cc: 10, value: 32 }]
});

const c9Strict = stageAndRender("p4_jx10_strict", {
  plugin_id: CID_JX10,
  strict_controls: true,
  bpm: 120,
  ppq: 480,
  notes: [{ start_tick: 0, duration_ticks: 480, pitch: 60, velocity: 100 }],
  midi_cc: [{ tick: 0, cc: 10, value: 32 }]
});

// Case 10: Long-Duration (66s+) Multi-Bar Ensemble Render on WindowsGmDls
const longNotes = [];
for (let bar = 0; bar < 32; bar++) {
  const base = bar * 1920;
  longNotes.push({ start_tick: base, duration_ticks: 1680, pitch: 48 + (bar % 4) * 2, velocity: 85, channel: 0 });
  longNotes.push({ start_tick: base, duration_ticks: 900, pitch: 60 + (bar % 3) * 2, velocity: 90, channel: 0 });
  longNotes.push({ start_tick: base + 960, duration_ticks: 900, pitch: 67, velocity: 94, channel: 0 });
  // Drum hits on channel 9 (Kick, Snare, Closed/Open Hat choke)
  longNotes.push({ start_tick: base, duration_ticks: 120, pitch: 36, velocity: 110, channel: 9 });
  longNotes.push({ start_tick: base + 480, duration_ticks: 240, pitch: 46, velocity: 90, channel: 9 }); // Open HH
  longNotes.push({ start_tick: base + 720, duration_ticks: 120, pitch: 42, velocity: 85, channel: 9 }); // Closed HH chokes Open HH!
  longNotes.push({ start_tick: base + 960, duration_ticks: 120, pitch: 38, velocity: 105, channel: 9 });
}
const c10Long = stageAndRender("p4_long_66s", {
  plugin_id: CID_GMDLS,
  initial_program: 0,
  bpm: 120,
  ppq: 480,
  min_duration_sec: 66.0,
  notes: longNotes
}, "c10_long.wav");

// Run independent SciPy / NumPy mathematical DSP verification on all pulled WAVs
const pyCode = `
import json, sys, wave
import numpy as np

wav_dir = sys.argv[1]

def read_wav(name):
    with wave.open(f"{wav_dir}/{name}", "rb") as wf:
        sr = wf.getframerate()
        ch = wf.getnchannels()
        sw = wf.getsampwidth()
        n = wf.getnframes()
        raw = wf.readframes(n)
    assert sw == 3 and sr == 48000 and ch == 2, f"Unexpected format: sr={sr} ch={ch} sw={sw}"
    b = np.frombuffer(raw, dtype=np.uint8).reshape(-1, 3)
    vals = (b[:,0].astype(np.int32) | (b[:,1].astype(np.int32) << 8) | (b[:,2].astype(np.int32) << 16))
    vals = np.where(vals >= 0x800000, vals - 0x1000000, vals)
    stereo = (vals.astype(np.float64) / 8388608.0).reshape(-1, 2)
    return sr, stereo

def dominant_freq(mono, sr=48000):
    win = np.hanning(len(mono))
    spec = np.abs(np.fft.rfft(mono * win))
    k = int(np.argmax(spec[1:])) + 1
    if 1 < k < len(spec) - 1:
        a, b, c = np.log(spec[k-1] + 1e-18), np.log(spec[k] + 1e-18), np.log(spec[k+1] + 1e-18)
        delta = 0.5 * (a - c) / (a - 2*b + c)
    else:
        delta = 0.0
    return (k + delta) * sr / len(mono)

def rms_db(x):
    m = np.mean(x**2)
    return float(10.0 * np.log10(m)) if m > 1e-20 else -160.0

results = {}

# 1. A4 = 440 Hz
_, s1 = read_wav("c1_a4_test.wav")
results["a4_test_freq_hz"] = round(dominant_freq(s1[2000:46000, 0]), 3)
_, s1j = read_wav("c1_a4_jx10.wav")
# Autocorrelation pitch period for rich saw/pulse waveform on JX10
seg_j = s1j[4000:24000, 0]
corr = np.correlate(seg_j, seg_j, mode="full")[len(seg_j)-1:]
# search around 440 Hz (period ~109.09 samples, window 80..150)
pk = 80 + int(np.argmax(corr[80:150]))
d_ac = 0.5 * (corr[pk-1] - corr[pk+1]) / (corr[pk-1] - 2*corr[pk] + corr[pk+1])
results["a4_jx10_autocorr_hz"] = round(48000.0 / (pk + d_ac), 2)

# 2. 60 -> 64 -> 67
_, s2 = read_wav("c2_seq.wav")
results["seq_60_64_67_hz"] = [
    round(dominant_freq(s2[2000:20000, 0]), 2),
    round(dominant_freq(s2[26000:44000, 0]), 2),
    round(dominant_freq(s2[50000:68000, 0]), 2),
]

# 3. Chord 60+64+67
_, s3 = read_wav("c3_chord.wav")
seg3 = s3[2000:46000, 0]
sp3 = np.abs(np.fft.rfft(seg3 * np.hanning(len(seg3)))) / (len(seg3) * 0.25)
freqs3 = np.fft.rfftfreq(len(seg3), 1.0/48000.0)
chord_peaks_db = {}
for target in [261.63, 329.63, 392.00]:
    mask = np.abs(freqs3 - target) < 4.0
    chord_peaks_db[str(target)] = round(float(20.0 * np.log10(np.max(sp3[mask]) + 1e-12)), 2)
results["chord_peaks_dbfs"] = chord_peaks_db

# 4. Timing & Latency Compensation (start_tick=480 -> frame 24000, end=48000)
_, s4 = read_wav("c4_latency.wav")
abs4 = np.abs(s4[:, 0])
nz4 = np.where(abs4 > 1e-3)[0]
results["latency_comp_onset_frame"] = int(nz4[0])
results["latency_comp_pre_rest_max"] = round(float(np.max(abs4[:23998])), 6)

# 5. Sustain Pedal CC64
_, s5t = read_wav("c5_sustain_test.wav")
results["sustain_test_rms_at_1s_db"] = round(rms_db(s5t[36000:60000, 0]), 2)
results["sustain_test_rms_after_release_db"] = round(rms_db(s5t[82000:96000, 0]), 2)
_, s5g = read_wav("c5_sustain_gm.wav")
results["sustain_gm_rms_at_1s_db"] = round(rms_db(s5g[36000:60000, 0]), 2)
results["sustain_gm_rms_after_release_db"] = round(rms_db(s5g[90000:105000, 0]), 2)

# 6. Velocity Scaling (vel 32 vs vel 120)
_, s6 = read_wav("c6_vel_gm.wav")
rms_low = rms_db(s6[1000:18000, :])
rms_high = rms_db(s6[49000:66000, :])
results["velocity_gm_low_db"] = round(rms_low, 2)
results["velocity_gm_high_db"] = round(rms_high, 2)
results["velocity_gm_delta_db"] = round(rms_high - rms_low, 2)

# 7. Multi-tempo map (note1 at 0, note2 at 0.50s = frame 24000, duration 400/480s at 60BPM = 40000 frames -> ends ~64000!)
_, s7 = read_wav("c7_tempo.wav")
nz7_second = np.where(np.abs(s7[23900:, 0]) > 1e-3)[0] + 23900
results["tempo_note2_onset_frame"] = int(nz7_second[0])
results["tempo_note2_freq_hz"] = round(dominant_freq(s7[26000:62000, 0]), 2)

_, s7l = read_wav("c7_loop.wav")
results["loop_pass1_rms_db"] = round(rms_db(s7l[2000:16000, 0]), 2)
results["loop_pass2_rms_db"] = round(rms_db(s7l[26000:40000, 0]), 2)

# 8. Preset save & restore (Sawtooth harmonics match!)
_, s8a = read_wav("c8_save.wav")
_, s8b = read_wav("c8_load.wav")
max_diff_preset = float(np.max(np.abs(s8a[:24000] - s8b[:24000])))
results["preset_restore_max_sample_diff"] = round(max_diff_preset, 7)

# 10. Long 66s render
_, s10 = read_wav("c10_long.wav")
results["long_duration_sec"] = round(len(s10) / 48000.0, 2)
results["long_rms_dbfs"] = round(rms_db(s10), 2)
results["long_peak_dbfs"] = round(float(20.0 * np.log10(np.max(np.abs(s10)) + 1e-12)), 2)

print(json.dumps(results))
`;

const dspOut = JSON.parse(
  execFileSync("python3", ["-c", pyCode, wavTmpDir], { encoding: "utf-8" }).trim()
);

const allReports = [
  listSteinberg,
  c1Test.rep, c1Jx10.rep, c2Seq.rep, c3Chord.rep, c4Latency.rep,
  c5SustainTest.rep, c5SustainGm.rep, c6VelGm.rep, c7Tempo.rep, c7Loop.rep,
  c8Save.rep, c8Load.rep, c9Warn.rep, c10Long.rep
];

const monitorSummary = {
  total_monitored_jobs: allReports.length,
  all_monitors_healthy: allReports.every((r) => r.nonInterference?.eventMonitor?.monitorHealthy === true),
  total_console_windows: allReports.reduce((a, r) => a + (r.nonInterference?.eventMonitor?.consoleShowOrCreateCount ?? 999), 0),
  total_explorer_windows: allReports.reduce((a, r) => a + (r.nonInterference?.eventMonitor?.explorerShowCount ?? 999), 0),
  total_dialogs: allReports.reduce((a, r) => a + (r.nonInterference?.eventMonitor?.dialog32770UncloakedShowCount ?? 999), 0),
  total_tracked_foreground: allReports.reduce((a, r) => a + (r.nonInterference?.eventMonitor?.foregroundToTrackedProcessCount ?? 999), 0),
  total_tracked_focus: allReports.reduce((a, r) => a + (r.nonInterference?.eventMonitor?.focusToTrackedProcessCount ?? 999), 0)
};

const finalReport = {
  generated_at: new Date().toISOString(),
  steinberg_and_custom_discovery: {
    scanned_binary_count: listSteinberg.scanned_binary_count,
    plugin_count: listSteinberg.plugin_count,
    instrument_count: listSteinberg.instrument_count,
    effect_count: listSteinberg.effect_count,
    isolated_faults: (listSteinberg.scan_diagnostics || []).filter((d) => d.status !== "ok")
  },
  dsp_verification: dspOut,
  latency_compensation_reported: c4Latency.rep.latency_compensated_samples,
  aux_outputs_reported: c8Save.rep.aux_outputs,
  unsupported_control_behavior: {
    non_strict_status: c9Warn.rep.status,
    non_strict_warnings: c9Warn.rep.warnings,
    strict_status: c9Strict.rep.status,
    strict_reason_code: c9Strict.rep.reason_code
  },
  long_render_performance: {
    duration_sec: c10Long.rep.duration_sec,
    wall_time_ms: c10Long.rep.wall_time_ms,
    cpu_time_ms: c10Long.rep.cpu_time_ms,
    peak_working_set_mb: c10Long.rep.peak_working_set_mb,
    clipped_samples: c10Long.rep.clipped_samples,
    nan_or_inf_samples: c10Long.rep.nan_or_inf_samples,
    max_abs_dc_offset: c10Long.rep.max_abs_dc_offset
  },
  non_interference_summary: monitorSummary
};

const reportPath = path.join(outDir, "phase4-host-verification-report.json");
fs.writeFileSync(reportPath, JSON.stringify(finalReport, null, 2), "utf-8");
console.log(JSON.stringify(finalReport, null, 2));
