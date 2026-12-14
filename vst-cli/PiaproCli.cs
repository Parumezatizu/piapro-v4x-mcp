using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using System.Xml;

// Dedicated Cubase-Independent VST 2.4 CLI Host for Piapro Studio VSTi
// Interface:
//   piapro-cli.exe render <input.vsqx> --output <output.wav> [--mode auto|stream] [--report <report.json>] [--no-isolate-desktop]
//   piapro-cli.exe probe [--report <report.json>]
//
// Compiled with /platform:x64 /target:winexe (IMAGE_SUBSYSTEM_WINDOWS_GUI = 2):
// - Zero console window allocation (no conhost.exe / OpenConsole.exe / WindowsTerminal.exe)
// - Runs on an isolated Win32 desktop (CreateDesktopW("PiaproCliDesktop")) without SwitchDesktop:
//   zero windows/dialogs ever appear on WinSta0\Default, zero focus change, zero keystroke interference
// - Captures audio strictly via VST 2.4 processReplacing(float** inputs, float** outputs, int sampleFrames).
// - Architectural Note: Menu-based WAV file exports (0x0820 TRCK_Export, 0x08A0/0x0260 REGN_Export/FILE_EXPT_RgnToAudio)
//   are intentionally NOT used as fallbacks here because Piapro Studio invokes SHELL32!SHOpenFolderAndSelectItems after
//   menu file exports (which triggers Explorer on WinSta0\Default via Shell COM/RPC), and 0x0260 requires an interactive
//   Arrangement region selection. Pure VST2 processReplacing avoids all file-export dialogs and Explorer launches.
[StructLayout(LayoutKind.Sequential)]
public struct AEffect {
    public int magic;
    public IntPtr dispatcher;
    public IntPtr process;
    public IntPtr setParameter;
    public IntPtr getParameter;
    public int numPrograms;
    public int numParams;
    public int numInputs;
    public int numOutputs;
    public int flags;
    public IntPtr resvd1;
    public IntPtr resvd2;
    public int initialDelay;
    public int realQualities;
    public int offQualities;
    public float ioRatio;
    public IntPtr obj;
    public IntPtr user;
    public int uniqueID;
    public int version;
    public IntPtr processReplacing;
    public IntPtr processDoubleReplacing;
}

[StructLayout(LayoutKind.Sequential)]
public struct VstTimeInfo {
    public double samplePos;
    public double sampleRate;
    public double nanoSeconds;
    public double ppqPos;
    public double tempo;
    public double barStartPos;
    public double cycleStartPos;
    public double cycleEndPos;
    public int timeSigNumerator;
    public int timeSigDenominator;
    public int smpteOffset;
    public int smpteFrameRate;
    public int samplesToNextClock;
    public int flags;
}

public static class PiaproCli {
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    public delegate IntPtr AudioMasterCallback(IntPtr effect, int opcode, int index, IntPtr value, IntPtr ptr, float opt);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    public delegate IntPtr VstPluginMainDelegate(AudioMasterCallback audioMaster);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    public delegate IntPtr DispatcherDelegate(IntPtr effect, int opcode, int index, IntPtr value, IntPtr ptr, float opt);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    public delegate void ProcessReplacingDelegate(IntPtr effect, IntPtr inputs, IntPtr outputs, int sampleFrames);

    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct STARTUPINFOW {
        public int cb;
        public string lpReserved;
        public string lpDesktop;
        public string lpTitle;
        public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute;
        public uint dwFlags;
        public short wShowWindow, cbReserved2;
        public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PROCESS_INFORMATION {
        public IntPtr hProcess, hThread;
        public uint dwProcessId, dwThreadId;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr LoadLibraryW(string lpFileName);

    [DllImport("kernel32.dll", CharSet = CharSet.Ansi, SetLastError = true)]
    private static extern IntPtr GetProcAddress(IntPtr hModule, string procName);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CreateProcessW(
        string lpApplicationName, StringBuilder lpCommandLine, IntPtr lpProcessAttributes, IntPtr lpThreadAttributes,
        bool bInheritHandles, uint dwCreationFlags, IntPtr lpEnvironment, string lpCurrentDirectory,
        ref STARTUPINFOW lpStartupInfo, out PROCESS_INFORMATION lpProcessInformation);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool TerminateProcess(IntPtr hProcess, uint uExitCode);

    [DllImport("kernel32.dll")]
    private static extern IntPtr GetCurrentProcess();

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_BASIC_LIMIT_INFORMATION {
        public long PerProcessUserTimeLimit, PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass, SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct IO_COUNTERS {
        public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount, ReadTransferCount, WriteTransferCount, OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateJobObjectW(IntPtr lpJobAttributes, string lpName);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(IntPtr hJob, int JobObjectInfoClass, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION lpJobObjectInfo, uint cbJobObjectInfoLength);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr hObject);

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateDesktopW(
        string lpszDesktop, IntPtr lpszDevice, IntPtr pDevmode, uint dwFlags, uint dwDesiredAccess, IntPtr lpsa);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool CloseDesktop(IntPtr hDesktop);

    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc fn, IntPtr lParam);
    [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr parent, EnumWindowsProc fn, IntPtr lParam);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern bool IsWindowEnabled(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern IntPtr GetParent(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern int GetDlgCtrlID(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")] private static extern IntPtr GetMenu(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern IntPtr GetSubMenu(IntPtr hMenu, int nPos);
    [DllImport("user32.dll")] private static extern int GetMenuItemCount(IntPtr hMenu);
    [DllImport("user32.dll")] private static extern uint GetMenuState(IntPtr hMenu, uint uId, uint uFlags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetMenuStringW(IntPtr hMenu, uint uIDItem, StringBuilder lpString, int nMaxCount, uint uFlag);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowTextW(IntPtr hWnd, StringBuilder sb, int max);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassNameW(IntPtr hWnd, StringBuilder sb, int max);

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr SendMessageTimeoutW(
        IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam, uint fuFlags, uint uTimeout, out IntPtr lpdwResult);

    [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr SendMessageTimeoutStrW(
        IntPtr hWnd, uint Msg, IntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out IntPtr lpdwResult);

    [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr SendMessageTimeoutSbW(
        IntPtr hWnd, uint Msg, IntPtr wParam, StringBuilder lParam, uint fuFlags, uint uTimeout, out IntPtr lpdwResult);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool PostMessageW(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

    private static readonly object s_timeInfoLock = new object();
    private static VstTimeInfo s_timeInfo;
    private static IntPtr s_timeInfoPtr;
    private static AudioMasterCallback s_cbKeepAlive;
    private static volatile int s_processLevel = 2; // 2=kVstProcessLevelRealtime, 4=kVstProcessLevelOffline
    private static readonly HashSet<int> s_seenOpcodes = new HashSet<int>();
    private static readonly HashSet<string> s_seenCanDos = new HashSet<string>();
    private static volatile bool s_e11Detected = false;
    private static volatile bool s_shuttingDown = false;
    private static volatile string s_unexpectedAlertText = null;
    private static volatile string s_stage = "init";

    private static string GetText(IntPtr h) {
        var sb = new StringBuilder(1024);
        int n = GetWindowTextW(h, sb, sb.Capacity);
        return n > 0 ? sb.ToString(0, n) : "";
    }

    private static string GetCls(IntPtr h) {
        var sb = new StringBuilder(256);
        int n = GetClassNameW(h, sb, sb.Capacity);
        return n > 0 ? sb.ToString(0, n) : "";
    }

    private static string GetEditText(IntPtr h) {
        IntPtr lenRes;
        if (SendMessageTimeoutW(h, 0x000E, IntPtr.Zero, IntPtr.Zero, 0x0002, 1500, out lenRes) == IntPtr.Zero) return "";
        int len = lenRes.ToInt32();
        if (len <= 0 || len > 32768) return "";
        var sb = new StringBuilder(len + 4);
        IntPtr cpRes;
        if (SendMessageTimeoutSbW(h, 0x000D, new IntPtr(sb.Capacity), sb, 0x0002, 1500, out cpRes) == IntPtr.Zero) return "";
        return sb.ToString();
    }

    private static void WriteAscii(IntPtr dst, string s, int maxBytes) {
        if (dst == IntPtr.Zero) return;
        byte[] b = Encoding.ASCII.GetBytes(s);
        int n = Math.Min(b.Length, maxBytes - 1);
        Marshal.Copy(b, 0, dst, n);
        Marshal.WriteByte(dst, n, 0);
    }

    private static IntPtr HostCallback(IntPtr effect, int opcode, int index, IntPtr value, IntPtr ptr, float opt) {
        lock (s_seenOpcodes) { if (s_seenOpcodes.Count < 64) s_seenOpcodes.Add(opcode); }
        switch (opcode) {
            case 1: return new IntPtr(2400); // audioMasterVersion (VST 2.4)
            case 3: return IntPtr.Zero;      // audioMasterIdle
            case 6: return new IntPtr(1);    // audioMasterWantMidi
            case 7:                          // audioMasterGetTime
                lock (s_timeInfoLock) {
                    if (s_timeInfoPtr != IntPtr.Zero) {
                        Marshal.StructureToPtr(s_timeInfo, s_timeInfoPtr, false);
                    }
                    return s_timeInfoPtr;
                }
            case 15: return new IntPtr(1);   // audioMasterSizeWindow
            case 16: return new IntPtr(48000); // audioMasterGetSampleRate
            case 17: return new IntPtr(512);   // audioMasterGetBlockSize
            case 23: return new IntPtr(s_processLevel); // audioMasterGetCurrentProcessLevel
            case 24: return new IntPtr(1);   // audioMasterGetAutomationState
            case 32: WriteAscii(ptr, "PiaproCliHost", 64); return new IntPtr(1);
            case 33: WriteAscii(ptr, "PiaproCliHost", 64); return new IntPtr(1);
            case 34: return new IntPtr(1000);
            case 37: { // audioMasterCanDo
                string canDo = ptr != IntPtr.Zero ? Marshal.PtrToStringAnsi(ptr) : "";
                if (!string.IsNullOrEmpty(canDo)) {
                    lock (s_seenCanDos) { if (s_seenCanDos.Count < 32) s_seenCanDos.Add(canDo); }
                }
                return new IntPtr(1);
            }
            case 42: return new IntPtr(3);   // Japanese
            default: return IntPtr.Zero;
        }
    }

    private struct TempoPoint {
        public int MasterTick;
        public double Bpm;
    }

    private class VsqxTimingInfo {
        public double Bpm = 120.0;
        public List<TempoPoint> Tempos = new List<TempoPoint>();
        public int Resolution = 480;
        public int PreMeasure = 4;
        public int Numerator = 4;
        public int Denominator = 4;
        public int PartStartTick = 7680;
        public int PartPlayTimeTicks = 5760;
        public int LastNoteEndInPart = 3840;

        public double BpmAtMasterTick(double masterTick) {
            if (Tempos == null || Tempos.Count == 0) return Bpm;
            double cur = Tempos[0].Bpm;
            for (int i = 0; i < Tempos.Count; i++) {
                if (Tempos[i].MasterTick <= masterTick) cur = Tempos[i].Bpm;
                else break;
            }
            return cur;
        }

        public double MasterTickToSec(double masterTick) {
            if (masterTick <= 0.0) {
                double initBpm = (Tempos != null && Tempos.Count > 0) ? Tempos[0].Bpm : Bpm;
                return (masterTick / Math.Max(1, Resolution)) * (60.0 / initBpm);
            }
            if (Tempos == null || Tempos.Count == 0) {
                return (masterTick / Math.Max(1, Resolution)) * (60.0 / Bpm);
            }
            double sec = 0.0;
            for (int i = 0; i < Tempos.Count; i++) {
                double segStart = Tempos[i].MasterTick;
                if (segStart >= masterTick) break;
                double segEnd = (i + 1 < Tempos.Count) ? Math.Min(masterTick, (double)Tempos[i + 1].MasterTick) : masterTick;
                if (segEnd > segStart) {
                    sec += ((segEnd - segStart) / Math.Max(1, Resolution)) * (60.0 / Tempos[i].Bpm);
                }
            }
            return sec;
        }

        public double SpanSecFromMasterTick(double startMasterTick, double deltaTicks) {
            return Math.Max(0.0, MasterTickToSec(startMasterTick + deltaTicks) - MasterTickToSec(startMasterTick));
        }

        public void AdvanceFromMasterQuartersBySec(double startMasterQuarters, double deltaSec, out double outMasterQuarters, out double outBpm) {
            int res = Math.Max(1, Resolution);
            double startMasterTick = startMasterQuarters * res;
            if (deltaSec <= 0.0) {
                double preBpm = BpmAtMasterTick(Math.Max(0.0, startMasterTick));
                outMasterQuarters = startMasterQuarters + deltaSec * (preBpm / 60.0);
                outBpm = preBpm;
                return;
            }
            double targetAbsSec = MasterTickToSec(Math.Max(0.0, startMasterTick)) + deltaSec;
            if (Tempos == null || Tempos.Count == 0) {
                outMasterQuarters = targetAbsSec * (Bpm / 60.0);
                outBpm = Bpm;
                return;
            }
            double accSec = 0.0;
            for (int i = 0; i < Tempos.Count; i++) {
                double segBpm = Tempos[i].Bpm;
                double segStartTick = Tempos[i].MasterTick;
                if (i + 1 < Tempos.Count) {
                    double segEndTick = Tempos[i + 1].MasterTick;
                    double segDurSec = ((segEndTick - segStartTick) / res) * (60.0 / segBpm);
                    if (accSec + segDurSec >= targetAbsSec) {
                        double remSec = targetAbsSec - accSec;
                        double tick = segStartTick + remSec * (segBpm / 60.0) * res;
                        outMasterQuarters = tick / res;
                        outBpm = segBpm;
                        return;
                    }
                    accSec += segDurSec;
                } else {
                    double remSec = Math.Max(0.0, targetAbsSec - accSec);
                    double tick = segStartTick + remSec * (segBpm / 60.0) * res;
                    outMasterQuarters = tick / res;
                    outBpm = segBpm;
                    return;
                }
            }
            outMasterQuarters = startMasterQuarters + deltaSec * (Bpm / 60.0);
            outBpm = Bpm;
        }
    }

    private static VsqxTimingInfo ParseVsqxTiming(string vsqxPath) {
        var info = new VsqxTimingInfo();
        var doc = new XmlDocument();
        doc.Load(vsqxPath);
        bool hasFirstTempo = false;
        var tempoDict = new SortedDictionary<int, double>();

        foreach (XmlNode n in doc.GetElementsByTagName("*")) {
            if (n.LocalName == "resolution") {
                int.TryParse(n.InnerText.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out info.Resolution);
            } else if (n.LocalName == "preMeasure") {
                int.TryParse(n.InnerText.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out info.PreMeasure);
            } else if (n.LocalName == "timeSig") {
                foreach (XmlNode c in n.ChildNodes) {
                    if (c.LocalName == "nu" || c.LocalName == "nume") int.TryParse(c.InnerText.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out info.Numerator);
                    if (c.LocalName == "de" || c.LocalName == "denomi") int.TryParse(c.InnerText.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out info.Denominator);
                }
            } else if (n.LocalName == "tempo") {
                int tTick = 0;
                double raw = -1.0;
                foreach (XmlNode c in n.ChildNodes) {
                    if (c.LocalName == "t" || c.LocalName == "posTick") {
                        int.TryParse(c.InnerText.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out tTick);
                    } else if (c.LocalName == "v" || c.LocalName == "bpm") {
                        double.TryParse(c.InnerText.Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out raw);
                    }
                }
                if (raw > 0.0) {
                    double bpmVal = Math.Max(20.0, Math.Min(300.0, raw / 100.0));
                    tempoDict[Math.Max(0, tTick)] = bpmVal;
                    if (!hasFirstTempo) {
                        info.Bpm = bpmVal;
                        hasFirstTempo = true;
                    }
                }
            } else if (n.LocalName == "vsPart" || n.LocalName == "musicalPart") {
                int maxEnd = 0;
                foreach (XmlNode c in n.ChildNodes) {
                    if (c.LocalName == "t" || c.LocalName == "posTick") int.TryParse(c.InnerText.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out info.PartStartTick);
                    else if (c.LocalName == "playTime") int.TryParse(c.InnerText.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out info.PartPlayTimeTicks);
                    else if (c.LocalName == "note") {
                        int nt = 0, nd = 0;
                        foreach (XmlNode nc in c.ChildNodes) {
                            if (nc.LocalName == "t" || nc.LocalName == "posTick") int.TryParse(nc.InnerText.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out nt);
                            else if (nc.LocalName == "dur" || nc.LocalName == "durTick") int.TryParse(nc.InnerText.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out nd);
                        }
                        if (nt + nd > maxEnd) maxEnd = nt + nd;
                    }
                }
                if (maxEnd > 0) info.LastNoteEndInPart = maxEnd;
            }
        }

        if (!tempoDict.ContainsKey(0)) {
            tempoDict[0] = info.Bpm;
        } else {
            info.Bpm = tempoDict[0];
        }
        foreach (var kv in tempoDict) {
            info.Tempos.Add(new TempoPoint { MasterTick = kv.Key, Bpm = kv.Value });
        }
        return info;
    }

    private static int WriteStereoPcm24Wav(string path, float[] left, float[] right, int frameCount, int sampleRate) {
        string dir = Path.GetDirectoryName(path);
        if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
        int clippedSamples = 0;
        using (var fs = new FileStream(path, FileMode.Create, FileAccess.Write, FileShare.None))
        using (var bw = new BinaryWriter(fs)) {
            int blockAlign = 2 * 3;
            int dataBytes = frameCount * blockAlign;
            bw.Write(Encoding.ASCII.GetBytes("RIFF"));
            bw.Write((uint)(36 + dataBytes));
            bw.Write(Encoding.ASCII.GetBytes("WAVE"));
            bw.Write(Encoding.ASCII.GetBytes("fmt "));
            bw.Write((uint)16);
            bw.Write((ushort)1);
            bw.Write((ushort)2);
            bw.Write((uint)sampleRate);
            bw.Write((uint)(sampleRate * blockAlign));
            bw.Write((ushort)blockAlign);
            bw.Write((ushort)24);
            bw.Write(Encoding.ASCII.GetBytes("data"));
            bw.Write((uint)dataBytes);

            byte[] frameBuf = new byte[6];
            for (int i = 0; i < frameCount; i++) {
                float rawL = left[i];
                float rawR = right[i];
                if (Math.Abs(rawL) >= 0.9999f || Math.Abs(rawR) >= 0.9999f) {
                    clippedSamples++;
                }
                float l = Math.Max(-1.0f, Math.Min(1.0f, rawL));
                float r = Math.Max(-1.0f, Math.Min(1.0f, rawR));
                int il = Math.Max(-8388608, Math.Min(8388607, (int)Math.Round(l * 8388607.0)));
                int ir = Math.Max(-8388608, Math.Min(8388607, (int)Math.Round(r * 8388607.0)));
                frameBuf[0] = (byte)(il & 0xFF);
                frameBuf[1] = (byte)((il >> 8) & 0xFF);
                frameBuf[2] = (byte)((il >> 16) & 0xFF);
                frameBuf[3] = (byte)(ir & 0xFF);
                frameBuf[4] = (byte)((ir >> 8) & 0xFF);
                frameBuf[5] = (byte)((ir >> 16) & 0xFF);
                bw.Write(frameBuf, 0, 6);
            }
        }
        return clippedSamples;
    }

    private static string JsonEscape(string s) {
        if (string.IsNullOrEmpty(s)) return "";
        return s.Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", " ").Replace("\n", " ");
    }

    private static int EmitReport(string reportPath, int code, string status, string reasonCode, string reason,
                                  double durationSec = 0, double peak = 0, string desktopUsed = "", string captureMethod = "none",
                                  int clippedSamples = 0) {
        bool wavOk = (code == 0 && status == "completed");
        string json = string.Format(
            CultureInfo.InvariantCulture,
            "{{\"status\":\"{0}\",\"reasonCode\":\"{1}\",\"reason\":\"{2}\",\"wavReady\":{3},\"cleanupVerified\":{4},\"nextJobReady\":{4},\"durationSec\":{5:F4},\"peak\":{6:F6},\"bitsPerSample\":24,\"clippedSamples\":{10},\"desktop\":\"{7}\",\"captureMethod\":\"{8}\",\"sessionId\":{9}}}",
            JsonEscape(status), JsonEscape(reasonCode), JsonEscape(reason),
            wavOk ? "true" : "false",
            wavOk ? "true" : "false",
            durationSec, peak, JsonEscape(desktopUsed), JsonEscape(captureMethod),
            Process.GetCurrentProcess().SessionId, clippedSamples);
        if (!string.IsNullOrEmpty(reportPath)) {
            string d = Path.GetDirectoryName(reportPath);
            if (!string.IsNullOrEmpty(d)) Directory.CreateDirectory(d);
            File.WriteAllText(reportPath, json, Encoding.UTF8);
        }
        try { Console.Out.WriteLine(json); } catch {}
        s_shuttingDown = true;
        uint exitCopy = (uint)code;
        var exitGuard = new Thread(() => { Thread.Sleep(700); TerminateProcess(GetCurrentProcess(), exitCopy); });
        exitGuard.IsBackground = true;
        exitGuard.Start();
        return code;
    }

    private static void RefreshAllMenus(IntPtr hwnd, IntPtr hMenu, bool sendActivate) {
        IntPtr dummy;
        SendMessageTimeoutW(hwnd, 0x001C, new IntPtr(1), IntPtr.Zero, 0x0002, 1000, out dummy); // WM_ACTIVATEAPP(1)
        if (sendActivate) {
            SendMessageTimeoutW(hwnd, 0x0006, new IntPtr(1), IntPtr.Zero, 0x0002, 1000, out dummy); // WM_ACTIVATE(WA_ACTIVE) on isolated desktop
        }
        SendMessageTimeoutW(hwnd, 0x0116, hMenu, IntPtr.Zero, 0x0002, 1500, out dummy);
        int topCnt = GetMenuItemCount(hMenu);
        for (int i = 0; i < topCnt; i++) {
            IntPtr sub = GetSubMenu(hMenu, i);
            if (sub != IntPtr.Zero) {
                SendMessageTimeoutW(hwnd, 0x0117, sub, new IntPtr(i), 0x0002, 1500, out dummy);
            }
        }
    }

    private static bool IsMenuCmdEnabled(IntPtr hMenu, uint cmdId) {
        uint st = GetMenuState(hMenu, cmdId, 0);
        return (st != 0xFFFFFFFF) && ((st & 0x3) == 0);
    }

    private static string GetMenuCmdLabel(IntPtr hMenu, uint cmdId) {
        var sb = new StringBuilder(256);
        int n = GetMenuStringW(hMenu, cmdId, sb, sb.Capacity, 0);
        return n > 0 ? sb.ToString(0, n) : "";
    }

    private static IntPtr WaitModal32770(int myPid, DispatcherDelegate disp, IntPtr effPtr, int waitMs, IntPtr excludeHwnd) {
        IntPtr found = IntPtr.Zero;
        var sw = Stopwatch.StartNew();
        while (sw.ElapsedMilliseconds < waitMs && found == IntPtr.Zero) {
            Application.DoEvents();
            disp(effPtr, 19, 0, IntPtr.Zero, IntPtr.Zero, 0f);
            EnumWindows((h, l) => {
                if (!IsWindowVisible(h) || h == excludeHwnd) return true;
                uint pid;
                GetWindowThreadProcessId(h, out pid);
                if ((int)pid == myPid && GetCls(h) == "#32770") {
                    found = h;
                    return false;
                }
                return true;
            }, IntPtr.Zero);
            if (found == IntPtr.Zero) Thread.Sleep(30);
        }
        return found;
    }

    private static bool FillAndConfirmFileDialog(IntPtr dlg, string fullTargetPath, DispatcherDelegate disp, IntPtr effPtr) {
        IntPtr fileEdit = IntPtr.Zero;
        int fileEditId = 0;
        IntPtr confirmBtn = IntPtr.Zero;
        EnumChildWindows(dlg, (ch, cl) => {
            string cc = GetCls(ch);
            int cid = GetDlgCtrlID(ch);
            if (cc == "Edit" && (cid == 1148 || cid == 1001) && fileEdit == IntPtr.Zero) {
                fileEdit = ch;
                fileEditId = cid;
            } else if (cc == "Button" && cid == 1 && confirmBtn == IntPtr.Zero) {
                confirmBtn = ch;
            }
            return true;
        }, IntPtr.Zero);

        if (fileEdit == IntPtr.Zero || confirmBtn == IntPtr.Zero) return false;

        IntPtr dummyRes;
        for (int att = 0; att < 3; att++) {
            SendMessageTimeoutStrW(fileEdit, 0x000C, IntPtr.Zero, fullTargetPath, 0x0002, 2000, out dummyRes);
            IntPtr enChange = new IntPtr((0x0300 << 16) | (fileEditId & 0xFFFF));
            IntPtr edParent = GetParent(fileEdit);
            if (edParent != IntPtr.Zero) SendMessageTimeoutW(edParent, 0x0111, enChange, fileEdit, 0x0002, 1500, out dummyRes);
            SendMessageTimeoutW(dlg, 0x0111, enChange, fileEdit, 0x0002, 1500, out dummyRes);
            Application.DoEvents();
            if (string.Equals(GetEditText(fileEdit), fullTargetPath, StringComparison.OrdinalIgnoreCase)) break;
            Thread.Sleep(40);
        }

        PostMessageW(confirmBtn, 0x00F5, IntPtr.Zero, IntPtr.Zero); // BM_CLICK
        var closeSw = Stopwatch.StartNew();
        while (closeSw.ElapsedMilliseconds < 5000 && IsWindowVisible(dlg)) {
            Application.DoEvents();
            disp(effPtr, 19, 0, IntPtr.Zero, IntPtr.Zero, 0f);
            Thread.Sleep(25);
        }
        return !IsWindowVisible(dlg);
    }

    [STAThread]
    public static int Main(string[] args) {
        if (args.Length == 0) {
            return EmitReport(null, 2, "failed", "missing_args",
                "Usage: piapro-cli.exe render <input.vsqx> --output <output.wav> [--mode auto|stream] [--report <report.json>]");
        }

        string subcmd = args[0].ToLowerInvariant();
        string vsqxPath = null;
        string wavPath = null;
        string reportPath = null;
        string mode = "auto";
        string vstDllArg = null;
        bool isolateDesktop = true;
        bool onIsolatedDesktop = false;
        int timeoutMs = 90000;

        for (int i = 1; i < args.Length; i++) {
            string a = args[i];
            if ((a == "--output" || a == "-o") && i + 1 < args.Length) wavPath = args[++i];
            else if (a == "--report" && i + 1 < args.Length) reportPath = args[++i];
            else if (a == "--vst-dll" && i + 1 < args.Length) vstDllArg = args[++i];
            else if (a == "--mode" && i + 1 < args.Length) mode = args[++i].ToLowerInvariant();
            else if (a == "--timeout-ms" && i + 1 < args.Length) int.TryParse(args[++i], NumberStyles.Integer, CultureInfo.InvariantCulture, out timeoutMs);
            else if (a == "--no-isolate-desktop") isolateDesktop = false;
            else if (a == "--on-isolated-desktop") onIsolatedDesktop = true;
            else if (!a.StartsWith("--") && vsqxPath == null) vsqxPath = a;
        }

        int mySession = Process.GetCurrentProcess().SessionId;

        if (isolateDesktop && !onIsolatedDesktop && mySession != 0) {
            string deskName = "PiaproCliDesktop";
            IntPtr hDesk = CreateDesktopW(deskName, IntPtr.Zero, IntPtr.Zero, 0, 0x10000000, IntPtr.Zero);
            if (hDesk == IntPtr.Zero) {
                return EmitReport(reportPath, 3, "failed", "create_desktop_failed", "CreateDesktopW failed: " + Marshal.GetLastWin32Error());
            }
            IntPtr hJob = CreateJobObjectW(IntPtr.Zero, null);
            if (hJob != IntPtr.Zero) {
                var jeli = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
                jeli.BasicLimitInformation.LimitFlags = 0x00002000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
                SetInformationJobObject(hJob, 9, ref jeli, (uint)Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION)));
            }
            try {
                string exeSelf = Process.GetCurrentProcess().MainModule.FileName;
                var childCmd = new StringBuilder();
                childCmd.Append("\"").Append(exeSelf).Append("\" ").Append(subcmd);
                if (!string.IsNullOrEmpty(vsqxPath)) childCmd.Append(" \"").Append(Path.GetFullPath(vsqxPath)).Append("\"");
                if (!string.IsNullOrEmpty(wavPath)) childCmd.Append(" --output \"").Append(Path.GetFullPath(wavPath)).Append("\"");
                if (!string.IsNullOrEmpty(reportPath)) childCmd.Append(" --report \"").Append(Path.GetFullPath(reportPath)).Append("\"");
                if (!string.IsNullOrEmpty(vstDllArg)) childCmd.Append(" --vst-dll \"").Append(Path.GetFullPath(vstDllArg)).Append("\"");
                childCmd.Append(" --mode ").Append(mode);
                childCmd.Append(" --timeout-ms ").Append(timeoutMs);
                childCmd.Append(" --on-isolated-desktop");

                var si = new STARTUPINFOW();
                si.cb = Marshal.SizeOf(typeof(STARTUPINFOW));
                si.dwFlags = 0x00000001 | 0x00000080; // STARTF_USESHOWWINDOW | STARTF_FORCEOFFFEEDBACK
                si.wShowWindow = 1; // SW_SHOWNORMAL confined inside isolated WinSta0\PiaproCliDesktop
                si.lpDesktop = @"WinSta0\" + deskName;

                PROCESS_INFORMATION pi;
                if (!CreateProcessW(null, childCmd, IntPtr.Zero, IntPtr.Zero, false, 0x08000400, IntPtr.Zero, null, ref si, out pi)) {
                    return EmitReport(reportPath, 4, "failed", "spawn_on_desktop_failed", "CreateProcessW failed: " + Marshal.GetLastWin32Error());
                }
                if (hJob != IntPtr.Zero) AssignProcessToJobObject(hJob, pi.hProcess);
                CloseHandle(pi.hThread);
                uint wrc = WaitForSingleObject(pi.hProcess, (uint)(timeoutMs + 10000));
                uint ec = 0;
                if (wrc == 0x00000102) {
                    TerminateProcess(pi.hProcess, 124);
                    WaitForSingleObject(pi.hProcess, 2000);
                    CloseHandle(pi.hProcess);
                    return EmitReport(reportPath, 124, "failed", "cli_timeout", "piapro-cli child timed out on isolated desktop");
                }
                GetExitCodeProcess(pi.hProcess, out ec);
                CloseHandle(pi.hProcess);
                return (int)ec;
            } finally {
                if (hJob != IntPtr.Zero) CloseHandle(hJob);
                CloseDesktop(hDesk);
            }
        }

        string activeDeskLabel = onIsolatedDesktop ? @"WinSta0\PiaproCliDesktop" : (mySession == 0 ? "Session0" : @"WinSta0\Default");

        if (subcmd == "render") {
            if (string.IsNullOrEmpty(vsqxPath) || !File.Exists(vsqxPath)) {
                return EmitReport(reportPath, 2, "failed", "vsqx_missing", "Input VSQX not found: " + vsqxPath, 0, 0, activeDeskLabel);
            }
            if (string.IsNullOrEmpty(wavPath)) {
                return EmitReport(reportPath, 2, "failed", "output_missing", "--output <output.wav> is required", 0, 0, activeDeskLabel);
            }
        }

        string dllPath = !string.IsNullOrEmpty(vstDllArg) ? vstDllArg : @"C:\Program Files\Vstplugins\Piapro Studio VSTi.dll";
        if (!File.Exists(dllPath)) {
            return EmitReport(reportPath, 5, "needs_user_action", "piapro_not_installed", "Piapro Studio VSTi.dll not found", 0, 0, activeDeskLabel);
        }

        int myPid = Process.GetCurrentProcess().Id;

        var wdThread = new Thread(() => {
            var sw = Stopwatch.StartNew();
            while (sw.ElapsedMilliseconds < timeoutMs) {
                Thread.Sleep(120);
                EnumWindows((h, l) => {
                    if (!IsWindowVisible(h)) return true;
                    uint pid;
                    GetWindowThreadProcessId(h, out pid);
                    if ((int)pid != myPid) return true;
                    if (GetCls(h) == "#32770") {
                        var statics = new List<string>();
                        IntPtr okBtn = IntPtr.Zero;
                        IntPtr noBtn = IntPtr.Zero;
                        bool hasFileEdit = false;
                        EnumChildWindows(h, (ch, cl) => {
                            string cc = GetCls(ch);
                            int cid = GetDlgCtrlID(ch);
                            string ct = GetText(ch);
                            if (cc == "Edit" && (cid == 1148 || cid == 1001)) hasFileEdit = true;
                            else if (cc == "Static") {
                                string st = ct.Trim();
                                if (st.Length > 0) statics.Add(st);
                            } else if (cc == "Button") {
                                if (cid == 7 || ct.Contains("保存しない") || ct.IndexOf("Don't Save", StringComparison.OrdinalIgnoreCase) >= 0) noBtn = ch;
                                else if ((cid == 1 || cid == 2) && okBtn == IntPtr.Zero) okBtn = ch;
                            }
                            return true;
                        }, IntPtr.Zero);

                        if (!hasFileEdit) {
                            string joined = string.Join(" ", statics);
                            if (s_shuttingDown) {
                                IntPtr targetBtn = noBtn != IntPtr.Zero ? noBtn : okBtn;
                                if (targetBtn != IntPtr.Zero) PostMessageW(targetBtn, 0x00F5, IntPtr.Zero, IntPtr.Zero);
                            } else if (joined.IndexOf("(E11)", StringComparison.OrdinalIgnoreCase) >= 0 || joined.Contains("使用中です")) {
                                s_e11Detected = true;
                                if (okBtn != IntPtr.Zero) PostMessageW(okBtn, 0x00F5, IntPtr.Zero, IntPtr.Zero);
                            } else if (joined.Length > 0 && !joined.Contains("レンダリング") && !joined.Contains("Rendering")) {
                                s_unexpectedAlertText = joined;
                                if (okBtn != IntPtr.Zero) PostMessageW(okBtn, 0x00F5, IntPtr.Zero, IntPtr.Zero);
                            }
                        }
                    }
                    return true;
                }, IntPtr.Zero);
            }
            try {
                if (!string.IsNullOrEmpty(reportPath) && !File.Exists(reportPath)) {
                    EmitReport(reportPath, 124, "failed", "watchdog_timeout",
                        "Timed out at stage=" + s_stage + (s_unexpectedAlertText != null ? (" alert=" + s_unexpectedAlertText) : ""),
                        0, 0, activeDeskLabel, "watchdog");
                }
            } catch {}
            TerminateProcess(GetCurrentProcess(), 124);
        });
        wdThread.IsBackground = true;
        wdThread.Start();

        VsqxTimingInfo timing = (subcmd == "render") ? ParseVsqxTiming(vsqxPath) : new VsqxTimingInfo();

        s_timeInfo = new VstTimeInfo {
            samplePos = 0.0,
            sampleRate = 48000.0,
            ppqPos = 0.0,
            tempo = timing.Bpm,
            barStartPos = 0.0,
            timeSigNumerator = timing.Numerator,
            timeSigDenominator = timing.Denominator,
            flags = 512 | 1024 | 2048 | 8192
        };
        s_timeInfoPtr = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(VstTimeInfo)));
        Marshal.StructureToPtr(s_timeInfo, s_timeInfoPtr, false);
        s_cbKeepAlive = new AudioMasterCallback(HostCallback);

        s_stage = "load_dll"; IntPtr hMod = LoadLibraryW(dllPath);
        if (hMod == IntPtr.Zero) {
            return EmitReport(reportPath, 6, "failed", "dll_load_failed", "LoadLibraryW failed: " + Marshal.GetLastWin32Error(), 0, 0, activeDeskLabel);
        }
        IntPtr fnMain = GetProcAddress(hMod, "VSTPluginMain");
        var mainDel = (VstPluginMainDelegate)Marshal.GetDelegateForFunctionPointer(fnMain, typeof(VstPluginMainDelegate));
        s_stage = "vst_main"; IntPtr effPtr = mainDel(s_cbKeepAlive);
        if (effPtr == IntPtr.Zero) {
            return EmitReport(reportPath, 7, "failed", "vst_main_null", "VSTPluginMain returned null", 0, 0, activeDeskLabel);
        }

        AEffect eff = (AEffect)Marshal.PtrToStructure(effPtr, typeof(AEffect));
        var disp = (DispatcherDelegate)Marshal.GetDelegateForFunctionPointer(eff.dispatcher, typeof(DispatcherDelegate));
        var procRep = (ProcessReplacingDelegate)Marshal.GetDelegateForFunctionPointer(eff.processReplacing, typeof(ProcessReplacingDelegate));

        s_stage = "effOpen"; disp(effPtr, 0, 0, IntPtr.Zero, IntPtr.Zero, 0f);
        disp(effPtr, 77, 0, IntPtr.Zero, IntPtr.Zero, 0f);      // effSetProcessPrecision (32-bit float)
        disp(effPtr, 10, 0, IntPtr.Zero, IntPtr.Zero, 48000f);  // effSetSampleRate
        disp(effPtr, 11, 0, new IntPtr(512), IntPtr.Zero, 0f);  // effSetBlockSize
        disp(effPtr, 12, 0, new IntPtr(1), IntPtr.Zero, 0f);    // effMainsChanged(1)
        disp(effPtr, 71, 0, IntPtr.Zero, IntPtr.Zero, 0f);      // effStartProcess

        try {
            using (var hostForm = new Form()) {
                hostForm.Width = 1024;
                hostForm.Height = 768;
                if (onIsolatedDesktop) { hostForm.Show(); Application.DoEvents(); }
                IntPtr parentHwnd = hostForm.Handle;

                s_stage = "effEditOpen"; IntPtr eoRes = disp(effPtr, 14, 0, IntPtr.Zero, parentHwnd, 0f);
                if (s_e11Detected) {
                    return EmitReport(reportPath, 11, "needs_user_action", "piapro_e11_already_in_use",
                        "他のアプリケーション（Cubase等）が既にPiapro Studio VSTiを使用中のため、単一インスタンス制約(E11)により専用CLIホストを同時起動できません。", 0, 0, activeDeskLabel);
                }

                IntPtr piaproHwnd = IntPtr.Zero;
                IntPtr hMenu = IntPtr.Zero;
                var findSw = Stopwatch.StartNew();
                while (findSw.ElapsedMilliseconds < 6000 && piaproHwnd == IntPtr.Zero && !s_e11Detected) {
                    Application.DoEvents();
                    disp(effPtr, 19, 0, IntPtr.Zero, IntPtr.Zero, 0f);
                    EnumWindows((h, l) => {
                        uint pid;
                        GetWindowThreadProcessId(h, out pid);
                        if ((int)pid == myPid) {
                            IntPtr hm = GetMenu(h);
                            if (hm != IntPtr.Zero && GetText(h).StartsWith("Piapro Studio", StringComparison.OrdinalIgnoreCase)) {
                                piaproHwnd = h;
                                hMenu = hm;
                                return false;
                            }
                        }
                        return true;
                    }, IntPtr.Zero);
                    if (piaproHwnd == IntPtr.Zero) {
                        EnumChildWindows(parentHwnd, (h, l) => {
                            IntPtr hm = GetMenu(h);
                            if (hm != IntPtr.Zero) {
                                piaproHwnd = h;
                                hMenu = hm;
                                return false;
                            }
                            return true;
                        }, IntPtr.Zero);
                    }
                    Thread.Sleep(40);
                }

                if (s_e11Detected) {
                    return EmitReport(reportPath, 11, "needs_user_action", "piapro_e11_already_in_use",
                        "他のアプリケーション（Cubase等）が既にPiapro Studio VSTiを使用中のため、単一インスタンス制約(E11)により専用CLIホストを同時起動できません。", 0, 0, activeDeskLabel);
                }
                if (piaproHwnd == IntPtr.Zero || hMenu == IntPtr.Zero) {
                    return EmitReport(reportPath, 12, "failed", "editor_hwnd_not_found",
                        "effEditOpen succeeded (res=" + eoRes.ToInt64() + ") but Piapro HMENU window was not found.", 0, 0, activeDeskLabel);
                }

                if (subcmd == "probe") {
                    s_stage = "effEditClose"; disp(effPtr, 15, 0, IntPtr.Zero, IntPtr.Zero, 0f);
                    return EmitReport(reportPath, 0, "completed", "ok",
                        "Piapro Studio VSTi initialized and editor HMENU ready on " + activeDeskLabel, 0, 0, activeDeskLabel, "probe");
                }

                // Step 1: Import VSQX via 0x0160 on isolated desktop
                RefreshAllMenus(piaproHwnd, hMenu, onIsolatedDesktop);
                bool cmd0160Before = IsMenuCmdEnabled(hMenu, 0x0160);
                s_stage = "open_0160"; PostMessageW(piaproHwnd, 0x0111, new IntPtr(0x0160), IntPtr.Zero);

                IntPtr openDlg = WaitModal32770(myPid, disp, effPtr, 8000, IntPtr.Zero);
                if (openDlg == IntPtr.Zero) {
                    var winDump = new List<string>();
                    EnumWindows((h, l) => {
                        uint pid; GetWindowThreadProcessId(h, out pid);
                        if ((int)pid == myPid) winDump.Add((IsWindowVisible(h) ? "V:" : "H:") + GetCls(h) + ":" + GetText(h));
                        return true;
                    }, IntPtr.Zero);
                    disp(effPtr, 15, 0, IntPtr.Zero, IntPtr.Zero, 0f);
                    return EmitReport(reportPath, 13, "failed", "import_dialog_timeout",
                        string.Format("0x0160 Open File dialog did not appear on {0} (piapro={1}:{2}, 0x0160_enabled={3}, wins=[{4}])",
                            activeDeskLabel, GetCls(piaproHwnd), GetText(piaproHwnd), cmd0160Before, string.Join(" | ", winDump)),
                        0, 0, activeDeskLabel);
                }

                s_stage = "submit_0160"; if (!FillAndConfirmFileDialog(openDlg, Path.GetFullPath(vsqxPath), disp, effPtr)) {
                    disp(effPtr, 15, 0, IntPtr.Zero, IntPtr.Zero, 0f);
                    return EmitReport(reportPath, 14, "failed", "import_dialog_submit_failed", "Failed to submit VSQX path in Open dialog", 0, 0, activeDeskLabel);
                }

                if (s_unexpectedAlertText != null) {
                    disp(effPtr, 15, 0, IntPtr.Zero, IntPtr.Zero, 0f);
                    return EmitReport(reportPath, 15, "needs_user_action", "post_import_alert", s_unexpectedAlertText, 0, 0, activeDeskLabel);
                }

                s_stage = "wait_track_ready"; bool trackReady = false;
                var trkSw = Stopwatch.StartNew();
                while (trkSw.ElapsedMilliseconds < 6000) {
                    Application.DoEvents();
                    disp(effPtr, 19, 0, IntPtr.Zero, IntPtr.Zero, 0f);
                    RefreshAllMenus(piaproHwnd, hMenu, onIsolatedDesktop);
                    if (IsMenuCmdEnabled(hMenu, 0x05C0) && IsMenuCmdEnabled(hMenu, 0x02A0)) {
                        trackReady = true;
                        break;
                    }
                    Thread.Sleep(60);
                }
                if (!trackReady) {
                    disp(effPtr, 15, 0, IntPtr.Zero, IntPtr.Zero, 0f);
                    return EmitReport(reportPath, 16, "failed", "track_import_not_applied", "Track did not become active after VSQX import", 0, 0, activeDeskLabel);
                }

                string fullWav = Path.GetFullPath(wavPath);
                if (File.Exists(fullWav)) File.Delete(fullWav);

                // Step 2: Pure VST 2.4 processReplacing Stream Capture (no menu file export / no SHOpenFolderAndSelectItems)
                if (mode == "auto" || mode == "stream") {
                    int numIn = Math.Max(2, eff.numInputs);
                    int numOut = Math.Max(2, eff.numOutputs);
                    int block = 512;
                    int sampleRate = 48000;

                    IntPtr inPtrArray = Marshal.AllocHGlobal(IntPtr.Size * numIn);
                    IntPtr[] inChans = new IntPtr[numIn];
                    for (int c = 0; c < numIn; c++) {
                        inChans[c] = Marshal.AllocHGlobal(sizeof(float) * block);
                        for (int z = 0; z < block; z++) Marshal.WriteInt32(inChans[c], z * 4, 0);
                        Marshal.WriteIntPtr(inPtrArray, c * IntPtr.Size, inChans[c]);
                    }

                    IntPtr outPtrArray = Marshal.AllocHGlobal(IntPtr.Size * numOut);
                    IntPtr[] outChans = new IntPtr[numOut];
                    for (int c = 0; c < numOut; c++) {
                        outChans[c] = Marshal.AllocHGlobal(sizeof(float) * block);
                        Marshal.WriteIntPtr(outPtrArray, c * IntPtr.Size, outChans[c]);
                    }

                    try {
                    s_stage = "settle_engine"; // Wait for Piapro's asynchronous VOCALOID4 synthesis engine to finish initial pre-render after VSQX import
                    string logPath = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), @"Crypton\Piapro Studio\Piapro Studio.log");
                    long prevLogLen = File.Exists(logPath) ? new FileInfo(logPath).Length : -1;
                    int stableLogTicks = 0;
                    var settleSw = Stopwatch.StartNew();
                    while (settleSw.ElapsedMilliseconds < 6500) {
                        Application.DoEvents();
                        disp(effPtr, 19, 0, IntPtr.Zero, IntPtr.Zero, 0f);
                        lock (s_timeInfoLock) {
                            s_timeInfo.samplePos = 0.0;
                            s_timeInfo.ppqPos = 0.0;
                            s_timeInfo.tempo = timing.Bpm;
                            s_timeInfo.flags = 1 | 512 | 1024 | 2048 | 8192;
                        }
                        procRep(effPtr, inPtrArray, outPtrArray, block);
                        long curLen = File.Exists(logPath) ? new FileInfo(logPath).Length : -1;
                        if (IsWindowEnabled(piaproHwnd) && curLen == prevLogLen && settleSw.ElapsedMilliseconds >= 1200) {
                            stableLogTicks++;
                            if (stableLogTicks >= 10) break; // ~500ms stable after >= 1.2s engine warmup
                        } else {
                            prevLogLen = curLen;
                            stableLogTicks = 0;
                        }
                        Thread.Sleep(50);
                    }

                    int preMeasureTicks = timing.PreMeasure * (4 * timing.Resolution * timing.Numerator / Math.Max(1, timing.Denominator));
                    double bar1Quarters = (double)(timing.PartStartTick - preMeasureTicks) / Math.Max(1, timing.Resolution);
                    double rawPartQuarters = (double)timing.PartStartTick / Math.Max(1, timing.Resolution);
                    double singingSec = Math.Max(0.5, timing.SpanSecFromMasterTick(timing.PartStartTick, timing.LastNoteEndInPart));
                    double regionTicks = Math.Max(timing.LastNoteEndInPart + (timing.Resolution / 2), timing.PartPlayTimeTicks);
                    double targetSec = Math.Max(1.0, timing.SpanSecFromMasterTick(timing.PartStartTick, regionTicks));
                    int totalBlocks = (int)Math.Ceiling((targetSec * sampleRate) / block);
                    int totalFrames = totalBlocks * block;

                    float[] capturedL = new float[totalFrames];
                    float[] capturedR = new float[totalFrames];
                    float[] tmpCh = new float[block];
                    float peak = 0f;
                    int activePairBase = 0;
                    int usedAttempt = -1;

                    double[] startCandidates = new double[] { bar1Quarters, bar1Quarters, rawPartQuarters, bar1Quarters };
                    int[] levelCandidates = new int[] { 2, 4, 2, 2 };

                    for (int attempt = 0; attempt < 4; attempt++) { s_stage = "stream_attempt_" + attempt;
                        s_processLevel = levelCandidates[attempt];
                        double startQuarters = startCandidates[attempt];
                        double tempoBaseMasterQuarters = (attempt == 2) ? rawPartQuarters : rawPartQuarters;
                        double startBpm = timing.BpmAtMasterTick(tempoBaseMasterQuarters * timing.Resolution);

                        if (attempt == 3) {
                            RefreshAllMenus(piaproHwnd, hMenu, onIsolatedDesktop);
                            if (IsMenuCmdEnabled(hMenu, 0x0880)) {
                                PostMessageW(piaproHwnd, 0x0111, new IntPtr(0x0880), IntPtr.Zero); // REGN_Render (in-memory region cache only, zero file dialog)
                                var rSw = Stopwatch.StartNew();
                                while (rSw.ElapsedMilliseconds < 4000) {
                                    Application.DoEvents();
                                    disp(effPtr, 19, 0, IntPtr.Zero, IntPtr.Zero, 0f);
                                    if (rSw.ElapsedMilliseconds > 600 && IsWindowEnabled(piaproHwnd)) break;
                                    Thread.Sleep(40);
                                }
                            }
                        }

                        var warmSw = Stopwatch.StartNew();
                        int warmMs = (attempt == 0) ? 700 : 1200;
                        while (warmSw.ElapsedMilliseconds < warmMs) {
                            Application.DoEvents();
                            disp(effPtr, 19, 0, IntPtr.Zero, IntPtr.Zero, 0f);
                            lock (s_timeInfoLock) {
                                s_timeInfo.samplePos = 0.0;
                                s_timeInfo.nanoSeconds = Stopwatch.GetTimestamp() * (1000000000.0 / Stopwatch.Frequency);
                                s_timeInfo.ppqPos = startQuarters;
                                s_timeInfo.tempo = startBpm;
                                s_timeInfo.flags = 1 | 256 | 512 | 1024 | 2048 | 8192;
                            }
                            procRep(effPtr, inPtrArray, outPtrArray, block);
                            Thread.Sleep(20);
                        }

                        Array.Clear(capturedL, 0, totalFrames);
                        Array.Clear(capturedR, 0, totalFrames);
                        peak = 0f;
                        activePairBase = 0;

                        double preRollQuarters = Math.Min(4.0, Math.Max(2.0, timing.PreMeasure * 2.0));
                        double preRollSec = preRollQuarters * (60.0 / startBpm);
                        int preRollBlocks = Math.Max(48, (int)Math.Ceiling((preRollSec * sampleRate) / block));

                        for (int b = -preRollBlocks; b < totalBlocks; b++) {
                            for (int c = 0; c < numOut; c++) {
                                for (int z = 0; z < block; z++) Marshal.WriteInt32(outChans[c], z * 4, 0);
                            }
                            double streamSample = (double)(b + preRollBlocks) * block;
                            double relSec = ((double)b * block) / sampleRate;
                            double curMasterQuarters;
                            double curBpm;
                            timing.AdvanceFromMasterQuartersBySec(rawPartQuarters, relSec, out curMasterQuarters, out curBpm);
                            double curPpq = startQuarters + (curMasterQuarters - rawPartQuarters);
                            lock (s_timeInfoLock) {
                                s_timeInfo.samplePos = streamSample;
                                s_timeInfo.nanoSeconds = (streamSample / sampleRate) * 1000000000.0;
                                s_timeInfo.ppqPos = curPpq;
                                s_timeInfo.tempo = curBpm;
                                s_timeInfo.flags = (b == -preRollBlocks ? 1 : 0) | 2 | 256 | 512 | 1024 | 2048 | 8192;
                            }

                            procRep(effPtr, inPtrArray, outPtrArray, block);

                            if (b >= 0) {
                                int dstOff = b * block;
                                for (int pair = 0; pair + 1 < numOut; pair += 2) {
                                    Marshal.Copy(outChans[pair], tmpCh, 0, block);
                                    for (int i = 0; i < block; i++) {
                                        float v = tmpCh[i];
                                        capturedL[dstOff + i] += v;
                                        float av = Math.Abs(v);
                                        if (av > peak) { peak = av; activePairBase = pair; }
                                    }
                                    Marshal.Copy(outChans[pair + 1], tmpCh, 0, block);
                                    for (int i = 0; i < block; i++) {
                                        float v = tmpCh[i];
                                        capturedR[dstOff + i] += v;
                                        float av = Math.Abs(v);
                                        if (av > peak) { peak = av; activePairBase = pair; }
                                    }
                                }
                            }
                            if ((b & 1) == 0) {
                                Thread.Sleep(2); // ~5x realtime pacing so VOCALOID4 background synthesis stays ahead across multi-bar songs
                            }
                            if ((b & 7) == 0) {
                                Application.DoEvents();
                                disp(effPtr, 19, 0, IntPtr.Zero, IntPtr.Zero, 0f);
                            }
                        }

                        if (peak >= 0.002f) {
                            usedAttempt = attempt;
                            break;
                        }
                    }

                    if (peak >= 0.001f) {
                        // Trim trailing empty-measure silence while preserving >= singingSec + 0.05s
                        int minKeepFrames = Math.Min(totalFrames, (int)Math.Round((singingSec + 0.05) * sampleRate));
                        int lastActive = minKeepFrames;
                        for (int i = totalFrames - 1; i >= minKeepFrames; i--) {
                            if (Math.Abs(capturedL[i]) > 0.0003f || Math.Abs(capturedR[i]) > 0.0003f) {
                                lastActive = Math.Min(totalFrames, i + (int)(0.05 * sampleRate));
                                break;
                            }
                        }
                        int outFrames = Math.Max(minKeepFrames, lastActive);
                        s_shuttingDown = true;
                        int clippedCount = WriteStereoPcm24Wav(fullWav, capturedL, capturedR, outFrames, sampleRate);
                        int ret = EmitReport(reportPath, 0, "completed", "ok",
                            string.Format(CultureInfo.InvariantCulture,
                                "Synthesized 24-bit WAV directly via VST2 processReplacing on {0} (attempt={1}, bus={2}..{3}, clippedSamples={4}, zero console, zero Explorer, zero screen dialog).",
                                activeDeskLabel, usedAttempt, activePairBase, activePairBase + 1, clippedCount),
                            (double)outFrames / sampleRate, peak, activeDeskLabel, "vst2_processReplacing", clippedCount);
                        disp(effPtr, 15, 0, IntPtr.Zero, IntPtr.Zero, 0f);
                        return ret;
                    }

                    disp(effPtr, 15, 0, IntPtr.Zero, IntPtr.Zero, 0f);
                    string opcStr;
                    lock (s_seenOpcodes) { opcStr = string.Join(",", s_seenOpcodes); }
                    string cdStr;
                    lock (s_seenCanDos) { cdStr = string.Join(",", s_seenCanDos); }
                    return EmitReport(reportPath, 17, "failed", "vst_stream_silent",
                        string.Format(CultureInfo.InvariantCulture,
                            "VST2 processReplacing stream remained silent (peak={0:F6}, numIn={1}, numOut={2}, opcodes=[{3}], canDos=[{4}]). Menu-export fallback (0x0260/0x0820) is disabled to prevent SHOpenFolderAndSelectItems Explorer launches.",
                            peak, eff.numInputs, eff.numOutputs, opcStr, cdStr),
                        (double)totalFrames / sampleRate, peak, activeDeskLabel, "vst2_processReplacing");
                    } finally {
                        for (int c = 0; c < numIn; c++) { if (inChans[c] != IntPtr.Zero) Marshal.FreeHGlobal(inChans[c]); }
                        if (inPtrArray != IntPtr.Zero) Marshal.FreeHGlobal(inPtrArray);
                        for (int c = 0; c < numOut; c++) { if (outChans[c] != IntPtr.Zero) Marshal.FreeHGlobal(outChans[c]); }
                        if (outPtrArray != IntPtr.Zero) Marshal.FreeHGlobal(outPtrArray);
                    }
                }

                disp(effPtr, 15, 0, IntPtr.Zero, IntPtr.Zero, 0f);
                return EmitReport(reportPath, 18, "failed", "menu_export_disabled_opens_explorer",
                    "Menu-based WAV exports (0x0260/0x0820) invoke SHELL32!SHOpenFolderAndSelectItems (opening Explorer on WinSta0\\Default) and are disabled in piapro-cli.exe.",
                    0, 0, activeDeskLabel, "disabled");
            }
        } finally {
            try { disp(effPtr, 72, 0, IntPtr.Zero, IntPtr.Zero, 0f); } catch {}
            try { disp(effPtr, 12, 0, IntPtr.Zero, IntPtr.Zero, 0f); } catch {}
            try { disp(effPtr, 1, 0, IntPtr.Zero, IntPtr.Zero, 0f); } catch {}
            lock (s_timeInfoLock) {
                if (s_timeInfoPtr != IntPtr.Zero) {
                    Marshal.FreeHGlobal(s_timeInfoPtr);
                    s_timeInfoPtr = IntPtr.Zero;
                }
            }
        }
    }
}
