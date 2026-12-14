using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.Json.Serialization;

namespace PiaproInstCli {

public sealed class TempoPointSpec {
    [JsonPropertyName("tick")] public long Tick { get; set; }
    [JsonPropertyName("bpm")] public double Bpm { get; set; }
}

public sealed class TimeSignatureSpec {
    [JsonPropertyName("numerator")] public int Numerator { get; set; } = 4;
    [JsonPropertyName("denominator")] public int Denominator { get; set; } = 4;
}

public sealed class LoopRegionSpec {
    [JsonPropertyName("start_tick")] public long StartTick { get; set; }
    [JsonPropertyName("end_tick")] public long EndTick { get; set; }
    [JsonPropertyName("repeat_count")] public int RepeatCount { get; set; } = 1; // number of EXTRA repeats (>=1)
}

public sealed class NoteEventSpec {
    [JsonPropertyName("start_tick")] public long StartTick { get; set; }
    [JsonPropertyName("duration_ticks")] public long DurationTicks { get; set; }
    [JsonPropertyName("pitch")] public int Pitch { get; set; }
    [JsonPropertyName("velocity")] public int Velocity { get; set; } = 100; // 1..127
    [JsonPropertyName("channel")] public int Channel { get; set; } = 0;    // 0..15
    [JsonPropertyName("tuning_cents")] public float TuningCents { get; set; } = 0f;
    [JsonPropertyName("note_id")] public int NoteId { get; set; } = -1;
}

public sealed class KeyswitchEventSpec {
    [JsonPropertyName("tick")] public long Tick { get; set; }
    [JsonPropertyName("pitch")] public int Pitch { get; set; }
    [JsonPropertyName("duration_ticks")] public long DurationTicks { get; set; } = 30;
    [JsonPropertyName("velocity")] public int Velocity { get; set; } = 100;
    [JsonPropertyName("channel")] public int Channel { get; set; } = 0;
}

public sealed class MidiCcEventSpec {
    [JsonPropertyName("tick")] public long Tick { get; set; }
    [JsonPropertyName("cc")] public int Cc { get; set; }         // 0..127 (1=Mod, 7=Vol, 10=Pan, 11=Expr, 64=Sustain)
    [JsonPropertyName("value")] public int Value { get; set; }   // 0..127
    [JsonPropertyName("channel")] public int Channel { get; set; } = 0;
}

public sealed class PitchBendEventSpec {
    [JsonPropertyName("tick")] public long Tick { get; set; }
    [JsonPropertyName("value")] public int Value { get; set; }   // -8192 .. +8191 (0 = center)
    [JsonPropertyName("channel")] public int Channel { get; set; } = 0;
}

public sealed class AftertouchEventSpec {
    [JsonPropertyName("tick")] public long Tick { get; set; }
    [JsonPropertyName("pressure")] public int Pressure { get; set; } // 0..127
    [JsonPropertyName("channel")] public int Channel { get; set; } = 0;
}

public sealed class PolyPressureEventSpec {
    [JsonPropertyName("tick")] public long Tick { get; set; }
    [JsonPropertyName("pitch")] public int Pitch { get; set; }
    [JsonPropertyName("pressure")] public int Pressure { get; set; } // 0..127
    [JsonPropertyName("channel")] public int Channel { get; set; } = 0;
    [JsonPropertyName("note_id")] public int NoteId { get; set; } = -1;
}

public sealed class ProgramChangeEventSpec {
    [JsonPropertyName("tick")] public long Tick { get; set; }
    [JsonPropertyName("program")] public int Program { get; set; } // 0..127
    [JsonPropertyName("channel")] public int Channel { get; set; } = 0;
}

public sealed class ParamAutomationPointSpec {
    [JsonPropertyName("tick")] public long Tick { get; set; }
    [JsonPropertyName("param_id")] public uint ParamId { get; set; }
    [JsonPropertyName("normalized_value")] public double NormalizedValue { get; set; } // 0.0 .. 1.0
}

public sealed class InitialParamValueSpec {
    [JsonPropertyName("param_id")] public uint ParamId { get; set; }
    [JsonPropertyName("normalized_value")] public double NormalizedValue { get; set; }
}

public sealed class InstrumentRenderJobSpec {
    [JsonPropertyName("plugin_id")] public string PluginId { get; set; }
    [JsonPropertyName("search_dirs")] public List<string> SearchDirs { get; set; } = new List<string>();
    [JsonPropertyName("preset_path")] public string PresetPath { get; set; }
    [JsonPropertyName("component_state_base64")] public string ComponentStateBase64 { get; set; }
    [JsonPropertyName("controller_state_base64")] public string ControllerStateBase64 { get; set; }
    [JsonPropertyName("initial_program")] public int? InitialProgram { get; set; }
    [JsonPropertyName("initial_params")] public List<InitialParamValueSpec> InitialParams { get; set; } = new List<InitialParamValueSpec>();

    [JsonPropertyName("sample_rate")] public int SampleRate { get; set; } = 48000;
    [JsonPropertyName("block_size")] public int BlockSize { get; set; } = 512;
    [JsonPropertyName("ppq")] public int Ppq { get; set; } = 480;
    [JsonPropertyName("bpm")] public double Bpm { get; set; } = 120.0;
    [JsonPropertyName("tempo_map")] public List<TempoPointSpec> TempoMap { get; set; } = new List<TempoPointSpec>();
    [JsonPropertyName("time_signature")] public TimeSignatureSpec TimeSignature { get; set; } = new TimeSignatureSpec();
    [JsonPropertyName("loops")] public List<LoopRegionSpec> Loops { get; set; } = new List<LoopRegionSpec>();

    [JsonPropertyName("notes")] public List<NoteEventSpec> Notes { get; set; } = new List<NoteEventSpec>();
    [JsonPropertyName("keyswitches")] public List<KeyswitchEventSpec> Keyswitches { get; set; } = new List<KeyswitchEventSpec>();
    [JsonPropertyName("midi_cc")] public List<MidiCcEventSpec> MidiCc { get; set; } = new List<MidiCcEventSpec>();
    [JsonPropertyName("pitch_bends")] public List<PitchBendEventSpec> PitchBends { get; set; } = new List<PitchBendEventSpec>();
    [JsonPropertyName("aftertouch")] public List<AftertouchEventSpec> Aftertouch { get; set; } = new List<AftertouchEventSpec>();
    [JsonPropertyName("poly_pressure")] public List<PolyPressureEventSpec> PolyPressure { get; set; } = new List<PolyPressureEventSpec>();
    [JsonPropertyName("program_changes")] public List<ProgramChangeEventSpec> ProgramChanges { get; set; } = new List<ProgramChangeEventSpec>();
    [JsonPropertyName("parameter_automation")] public List<ParamAutomationPointSpec> ParameterAutomation { get; set; } = new List<ParamAutomationPointSpec>();

    [JsonPropertyName("min_duration_sec")] public double MinDurationSec { get; set; } = 0.0;
    [JsonPropertyName("min_tail_sec")] public double MinTailSec { get; set; } = 1.5;
    [JsonPropertyName("max_tail_sec")] public double MaxTailSec { get; set; } = 4.0;
    [JsonPropertyName("tail_silence_dbfs")] public double TailSilenceDbfs { get; set; } = -84.0;
    [JsonPropertyName("warmup_blocks")] public int WarmupBlocks { get; set; } = 8;
    [JsonPropertyName("export_aux_buses")] public bool ExportAuxBuses { get; set; } = false;
    [JsonPropertyName("strict_controls")] public bool StrictControls { get; set; } = false;
    [JsonPropertyName("allow_silent")] public bool AllowSilent { get; set; } = false;
    [JsonPropertyName("save_state_preset_path")] public string SaveStatePresetPath { get; set; }
}

internal sealed class PiecewiseTempoMap {
    private struct Segment {
        public long StartTick;
        public double StartSec;
        public double Bpm;
    }

    public int Ppq { get; }
    public int Numerator { get; }
    public int Denominator { get; }
    private readonly List<Segment> _segments = new List<Segment>();

    public PiecewiseTempoMap(int ppq, double defaultBpm, IEnumerable<TempoPointSpec> rawMap, TimeSignatureSpec ts) {
        Ppq = ppq > 0 ? ppq : 480;
        Numerator = (ts != null && ts.Numerator > 0) ? ts.Numerator : 4;
        Denominator = (ts != null && ts.Denominator > 0) ? ts.Denominator : 4;
        double baseBpm = (defaultBpm > 1.0 && defaultBpm <= 999.0) ? defaultBpm : 120.0;

        var dedup = new SortedDictionary<long, double>();
        if (rawMap != null) {
            foreach (var pt in rawMap) {
                if (pt == null || double.IsNaN(pt.Bpm) || double.IsInfinity(pt.Bpm)) continue;
                long t = Math.Max(0L, pt.Tick);
                double b = Math.Max(5.0, Math.Min(960.0, pt.Bpm));
                dedup[t] = b;
            }
        }
        if (!dedup.ContainsKey(0L)) {
            dedup[0L] = baseBpm;
        }

        double curSec = 0.0;
        long prevTick = 0L;
        double prevBpm = dedup[0L];
        bool first = true;
        foreach (var kv in dedup) {
            if (first) {
                _segments.Add(new Segment { StartTick = 0L, StartSec = 0.0, Bpm = kv.Value });
                prevTick = 0L;
                prevBpm = kv.Value;
                first = false;
            } else {
                long dt = kv.Key - prevTick;
                curSec += (dt / (double)Ppq) * (60.0 / prevBpm);
                _segments.Add(new Segment { StartTick = kv.Key, StartSec = curSec, Bpm = kv.Value });
                prevTick = kv.Key;
                prevBpm = kv.Value;
            }
        }
    }

    public double TickToSec(long tick) {
        if (tick <= 0L) return 0.0;
        Segment seg = _segments[0];
        for (int i = 1; i < _segments.Count; i++) {
            if (_segments[i].StartTick <= tick) seg = _segments[i];
            else break;
        }
        long dt = tick - seg.StartTick;
        return seg.StartSec + (dt / (double)Ppq) * (60.0 / seg.Bpm);
    }

    public double SecToQuarterNotes(double sec, out double activeBpm) {
        if (sec <= 0.0) {
            activeBpm = _segments[0].Bpm;
            return 0.0;
        }
        Segment seg = _segments[0];
        for (int i = 1; i < _segments.Count; i++) {
            if (_segments[i].StartSec <= sec) seg = _segments[i];
            else break;
        }
        activeBpm = seg.Bpm;
        double dSec = sec - seg.StartSec;
        double startQuarters = seg.StartTick / (double)Ppq;
        return startQuarters + dSec * (seg.Bpm / 60.0);
    }

    public double QuarterToBarStartQuarter(double projectQuarters) {
        double quartersPerBar = Numerator * (4.0 / Denominator);
        if (quartersPerBar <= 0.0) quartersPerBar = 4.0;
        double barIndex = Math.Floor(projectQuarters / quartersPerBar);
        return barIndex * quartersPerBar;
    }

    public long TickToSampleFrame(long tick, int sampleRate) {
        double sec = TickToSec(tick);
        return Math.Max(0L, (long)Math.Round(sec * sampleRate));
    }
}

internal static class LoopUnroller {
    public static void UnrollInPlace(InstrumentRenderJobSpec job) {
        if (job.Loops == null || job.Loops.Count == 0) return;
        var validLoops = job.Loops
            .Where(l => l != null && l.EndTick > l.StartTick && l.RepeatCount >= 1)
            .OrderBy(l => l.StartTick)
            .ToList();
        if (validLoops.Count == 0) return;

        foreach (var lp in validLoops) {
            long span = lp.EndTick - lp.StartTick;
            long totalInsert = span * lp.RepeatCount;

            // Notes
            var newNotes = new List<NoteEventSpec>();
            foreach (var n in job.Notes) {
                if (n.StartTick < lp.StartTick) {
                    newNotes.Add(n);
                } else if (n.StartTick >= lp.StartTick && n.StartTick < lp.EndTick) {
                    long clampedDur = Math.Min(n.DurationTicks, lp.EndTick - n.StartTick);
                    for (int r = 0; r <= lp.RepeatCount; r++) {
                        newNotes.Add(new NoteEventSpec {
                            StartTick = n.StartTick + r * span,
                            DurationTicks = r < lp.RepeatCount ? clampedDur : n.DurationTicks + (r == lp.RepeatCount && n.StartTick + n.DurationTicks > lp.EndTick ? 0 : 0),
                            Pitch = n.Pitch,
                            Velocity = n.Velocity,
                            Channel = n.Channel,
                            TuningCents = n.TuningCents,
                            NoteId = n.NoteId
                        });
                    }
                } else {
                    newNotes.Add(new NoteEventSpec {
                        StartTick = n.StartTick + totalInsert,
                        DurationTicks = n.DurationTicks,
                        Pitch = n.Pitch,
                        Velocity = n.Velocity,
                        Channel = n.Channel,
                        TuningCents = n.TuningCents,
                        NoteId = n.NoteId
                    });
                }
            }
            job.Notes = newNotes;

            job.Keyswitches = UnrollPointList(job.Keyswitches, lp.StartTick, lp.EndTick, lp.RepeatCount,
                x => x.Tick, (x, t) => new KeyswitchEventSpec { Tick = t, Pitch = x.Pitch, DurationTicks = x.DurationTicks, Velocity = x.Velocity, Channel = x.Channel });
            job.MidiCc = UnrollPointList(job.MidiCc, lp.StartTick, lp.EndTick, lp.RepeatCount,
                x => x.Tick, (x, t) => new MidiCcEventSpec { Tick = t, Cc = x.Cc, Value = x.Value, Channel = x.Channel });
            job.PitchBends = UnrollPointList(job.PitchBends, lp.StartTick, lp.EndTick, lp.RepeatCount,
                x => x.Tick, (x, t) => new PitchBendEventSpec { Tick = t, Value = x.Value, Channel = x.Channel });
            job.Aftertouch = UnrollPointList(job.Aftertouch, lp.StartTick, lp.EndTick, lp.RepeatCount,
                x => x.Tick, (x, t) => new AftertouchEventSpec { Tick = t, Pressure = x.Pressure, Channel = x.Channel });
            job.PolyPressure = UnrollPointList(job.PolyPressure, lp.StartTick, lp.EndTick, lp.RepeatCount,
                x => x.Tick, (x, t) => new PolyPressureEventSpec { Tick = t, Pitch = x.Pitch, Pressure = x.Pressure, Channel = x.Channel, NoteId = x.NoteId });
            job.ProgramChanges = UnrollPointList(job.ProgramChanges, lp.StartTick, lp.EndTick, lp.RepeatCount,
                x => x.Tick, (x, t) => new ProgramChangeEventSpec { Tick = t, Program = x.Program, Channel = x.Channel });
            job.ParameterAutomation = UnrollPointList(job.ParameterAutomation, lp.StartTick, lp.EndTick, lp.RepeatCount,
                x => x.Tick, (x, t) => new ParamAutomationPointSpec { Tick = t, ParamId = x.ParamId, NormalizedValue = x.NormalizedValue });
        }
        job.Loops.Clear();
    }

    private static List<T> UnrollPointList<T>(List<T> list, long start, long end, int repeats, Func<T, long> getTick, Func<T, long, T> cloneAt) {
        if (list == null || list.Count == 0) return new List<T>();
        long span = end - start;
        long shift = span * repeats;
        var res = new List<T>();
        foreach (var item in list) {
            long t = getTick(item);
            if (t < start) res.Add(item);
            else if (t >= start && t < end) {
                for (int r = 0; r <= repeats; r++) res.Add(cloneAt(item, t + r * span));
            } else {
                res.Add(cloneAt(item, t + shift));
            }
        }
        return res;
    }
}

internal sealed class AudioBufferIntegrityReport {
    public long TotalFrames;
    public int Channels;
    public bool HasNaNOrInfinity;
    public long NaNOrInfinityCount;
    public long ClippedSampleCount;
    public double PeakLinear;
    public double PeakDbfs;
    public double RmsDbfs;
    public double MaxAbsDcOffset;
}

internal static class WavWriter24 {
    public static AudioBufferIntegrityReport AnalyzeAndWriteAtomicPcm24Stereo(
        string finalWavPath,
        float[] left,
        float[] right,
        int frameCount,
        int sampleRate,
        bool writeFile) {
        var rep = new AudioBufferIntegrityReport {
            TotalFrames = frameCount,
            Channels = 2
        };

        double sumSq = 0.0;
        double sumL = 0.0;
        double sumR = 0.0;
        double peak = 0.0;

        for (int i = 0; i < frameCount; i++) {
            float l = left[i];
            float r = right[i];
            if (float.IsNaN(l) || float.IsInfinity(l) || float.IsNaN(r) || float.IsInfinity(r)) {
                rep.HasNaNOrInfinity = true;
                rep.NaNOrInfinityCount++;
                continue;
            }
            float al = Math.Abs(l);
            float ar = Math.Abs(r);
            if (al >= 1.0f) rep.ClippedSampleCount++;
            if (ar >= 1.0f) rep.ClippedSampleCount++;
            if (al > peak) peak = al;
            if (ar > peak) peak = ar;
            sumSq += (double)l * l + (double)r * r;
            sumL += l;
            sumR += r;
        }

        rep.PeakLinear = peak;
        rep.PeakDbfs = peak > 1e-12 ? Math.Round(20.0 * Math.Log10(peak), 3) : -160.0;
        double meanSq = frameCount > 0 ? sumSq / (2.0 * frameCount) : 0.0;
        rep.RmsDbfs = meanSq > 1e-24 ? Math.Round(10.0 * Math.Log10(meanSq), 3) : -160.0;
        double dcL = frameCount > 0 ? Math.Abs(sumL / frameCount) : 0.0;
        double dcR = frameCount > 0 ? Math.Abs(sumR / frameCount) : 0.0;
        rep.MaxAbsDcOffset = Math.Round(Math.Max(dcL, dcR), 6);

        if (!writeFile || rep.HasNaNOrInfinity) {
            return rep;
        }

        string dir = Path.GetDirectoryName(Path.GetFullPath(finalWavPath));
        if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
        string tmpPath = finalWavPath + ".tmp_" + Environment.ProcessId + "_" + Guid.NewGuid().ToString("N").Substring(0, 8);

        try {
            int bytesPerSample = 3;
            int channels = 2;
            int blockAlign = channels * bytesPerSample;
            long dataSizeLong = (long)frameCount * blockAlign;
            if (dataSizeLong > int.MaxValue - 64) {
                throw new InvalidOperationException("WAV data payload exceeds 2GB RIFF limit.");
            }
            uint dataSize = (uint)dataSizeLong;
            uint riffSize = 36u + dataSize;

            using (var fs = new FileStream(tmpPath, FileMode.Create, FileAccess.Write, FileShare.None, 65536))
            using (var bw = new BinaryWriter(fs, Encoding.ASCII)) {
                bw.Write(Encoding.ASCII.GetBytes("RIFF"));
                bw.Write(riffSize);
                bw.Write(Encoding.ASCII.GetBytes("WAVE"));
                bw.Write(Encoding.ASCII.GetBytes("fmt "));
                bw.Write(16u);
                bw.Write((ushort)1); // PCM
                bw.Write((ushort)channels);
                bw.Write((uint)sampleRate);
                bw.Write((uint)(sampleRate * blockAlign));
                bw.Write((ushort)blockAlign);
                bw.Write((ushort)24);
                bw.Write(Encoding.ASCII.GetBytes("data"));
                bw.Write(dataSize);

                byte[] row = new byte[6];
                for (int i = 0; i < frameCount; i++) {
                    int ql = Quantize24(left[i]);
                    int qr = Quantize24(right[i]);
                    row[0] = (byte)(ql & 0xFF);
                    row[1] = (byte)((ql >> 8) & 0xFF);
                    row[2] = (byte)((ql >> 16) & 0xFF);
                    row[3] = (byte)(qr & 0xFF);
                    row[4] = (byte)((qr >> 8) & 0xFF);
                    row[5] = (byte)((qr >> 16) & 0xFF);
                    bw.Write(row);
                }
                bw.Flush();
                fs.Flush(true);
            }

            File.Move(tmpPath, finalWavPath, true);
        } finally {
            if (File.Exists(tmpPath)) {
                try { File.Delete(tmpPath); } catch {}
            }
        }

        return rep;
    }

    private static int Quantize24(float s) {
        if (s >= 1.0f) return 8388607;
        if (s <= -1.0f) return -8388608;
        int v = (int)Math.Round(s * 8388607.0);
        if (v > 8388607) return 8388607;
        if (v < -8388608) return -8388608;
        return v;
    }
}

}
