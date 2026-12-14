using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

// Zero-Console Session-1 Supervisor & Verified SetWinEventHook Non-Interference Monitor
// Compiled with /platform:x64 /target:winexe (IMAGE_SUBSYSTEM_WINDOWS_GUI = 2):
// - Validates SetWinEventHook return handles BEFORE launching child; refuses unmonitored execution on failure
// - Separately proves monitor lifecycle health (hooksInstalled, childLaunched, childExited, postExitDrainCompleted, monitorHealthy)
//   from interference counts (console, Explorer, #32770 dialog, focus/foreground to tracked tool/DAW processes)
// - Distinguishes MCP/tool focus theft from normal user switching between pre-existing/unrelated user apps
// - Never reads user keystrokes, clipboard text, or personal window titles
public static class PiaproJobRunner {
    private const uint CREATE_NO_WINDOW = 0x08000000;
    private const uint CREATE_UNICODE_ENVIRONMENT = 0x00000400;
    private const uint STARTF_USESHOWWINDOW = 0x00000001;
    private const uint STARTF_FORCEOFFFEEDBACK = 0x00000080;
    private const short SW_HIDE = 0;

    private const uint EVENT_SYSTEM_FOREGROUND = 0x0003;
    private const uint EVENT_SYSTEM_MENUSTART = 0x0004;
    private const uint EVENT_SYSTEM_CAPTURESTART = 0x0008;
    private const uint EVENT_OBJECT_CREATE = 0x8000;
    private const uint EVENT_OBJECT_SHOW = 0x8002;
    private const uint EVENT_OBJECT_FOCUS = 0x8005;
    private const uint WINEVENT_OUTOFCONTEXT = 0x0000;
    private const uint WINEVENT_SKIPOWNPROCESS = 0x0002;
    private const int OBJID_WINDOW = 0;

    private const uint SWP_NOSIZE = 0x0001;
    private const uint SWP_NOZORDER = 0x0004;
    private const uint SWP_NOACTIVATE = 0x0010;
    private const uint SWP_NOOWNERZORDER = 0x0200;

    private delegate void WinEventDelegate(
        IntPtr hWinEventHook, uint eventType, IntPtr hwnd, int idObject, int idChild, uint dwEventThread, uint dwmsEventTime);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct STARTUPINFOW {
        public int cb;
        public string lpReserved, lpDesktop, lpTitle;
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

    [StructLayout(LayoutKind.Sequential)]
    private struct MSG {
        public IntPtr hwnd;
        public uint message;
        public IntPtr wParam, lParam;
        public uint time;
        public int pt_x, pt_y;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct LASTINPUTINFO {
        public uint cbSize;
        public uint dwTime;
    }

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

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr hObject);

    [DllImport("kernel32.dll")]
    private static extern uint GetTickCount();

    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr SetWinEventHook(
        uint eventMin, uint eventMax, IntPtr hmodWinEventProc, WinEventDelegate lpfnWinEventProc,
        uint idProcess, uint idThread, uint dwFlags);

    [DllImport("user32.dll")] private static extern bool UnhookWinEvent(IntPtr hWinEventHook);
    [DllImport("user32.dll")] private static extern bool PeekMessageW(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax, uint wRemoveMsg);
    [DllImport("user32.dll")] private static extern bool TranslateMessage(ref MSG lpMsg);
    [DllImport("user32.dll")] private static extern IntPtr DispatchMessageW(ref MSG lpMsg);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern bool IsWindow(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassNameW(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);
    [DllImport("user32.dll")] private static extern uint GetClipboardSequenceNumber();
    [DllImport("user32.dll")] private static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);
    [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] private static extern IntPtr GetWindowLongPtrW(IntPtr hWnd, int nIndex);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")] private static extern IntPtr SetWindowLongPtrW(IntPtr hWnd, int nIndex, IntPtr dwNewLong);

    private const int GWL_EXSTYLE = -20;
    private const long WS_EX_TOOLWINDOW = 0x00000080L;
    private const long WS_EX_NOACTIVATE = 0x08000000L;
    private static readonly Dictionary<IntPtr, IntPtr> s_origExStyles = new Dictionary<IntPtr, IntPtr>();

    private static readonly Stopwatch s_sw = new Stopwatch();
    private static uint s_myPid;
    private static volatile uint s_trackedChildPid = 0;
    private static IntPtr s_initialFgHwnd;
    private static uint s_initialFgPid;
    private static uint s_initialClipSeq;
    private static uint s_userIdleMsAtStart;
    private static bool s_cloakDawDialogs = false;

    private static readonly HashSet<int> s_dawPids = new HashSet<int>();
    private static readonly HashSet<int> s_alwaysTrackedPids = new HashSet<int>();
    private static readonly HashSet<int> s_preExistingUserPids = new HashSet<int>();
    private static readonly HashSet<IntPtr> s_spawnedInterferenceHwnds = new HashSet<IntPtr>();
    private static readonly HashSet<IntPtr> s_cloakedDialogs = new HashSet<IntPtr>();

    private static int s_consoleEventCount = 0;
    private static int s_explorerShowCount = 0;
    private static int s_dialog32770ShowCount = 0;
    private static int s_dialog32770CloakedCount = 0;
    private static int s_foregroundDepartureCount = 0;
    private static int s_foregroundToTrackedProcessCount = 0;
    private static int s_userAppForegroundSwitchCount = 0;
    private static int s_focusToTrackedProcessCount = 0;
    private static int s_menuOrCaptureToTrackedProcessCount = 0;
    private static long s_fgDepartureStartUs = -1;
    private static long s_maxFgDepartureUs = 0;
    private static long s_trackedFgStartUs = -1;
    private static long s_maxTrackedFgUs = 0;
    private static readonly List<string> s_eventsJson = new List<string>();
    private static WinEventDelegate s_procKeepAlive;

    private static readonly HashSet<string> s_alwaysTrackedToolNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
        "piapro-cli", "piapro-job-runner", "piapro-silent-launcher", "piapro-event-monitor",
        "UpdateChecker", "taskeng"
    };

    private static readonly HashSet<string> s_spawnedShellOrCompilerNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
        "powershell", "pwsh", "cmd", "conhost", "OpenConsole", "WindowsTerminal", "csc", "cvtres"
    };

    private static bool IsDawProcessName(string pn) {
        if (string.IsNullOrEmpty(pn)) return false;
        return pn.StartsWith("Cubase", StringComparison.OrdinalIgnoreCase) ||
               pn.StartsWith("SONAR", StringComparison.OrdinalIgnoreCase) ||
               pn.Equals("Studio One", StringComparison.OrdinalIgnoreCase) ||
               pn.Equals("reaper", StringComparison.OrdinalIgnoreCase) ||
               pn.Equals("Cakewalk", StringComparison.OrdinalIgnoreCase);
    }

    private static uint GetUserIdleMs() {
        var lii = new LASTINPUTINFO();
        lii.cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO));
        if (!GetLastInputInfo(ref lii)) return 0;
        return unchecked(GetTickCount() - lii.dwTime);
    }

    private static string GetWinClass(IntPtr hwnd) {
        if (hwnd == IntPtr.Zero) return "";
        var sb = new StringBuilder(256);
        int len = GetClassNameW(hwnd, sb, sb.Capacity);
        return len > 0 ? sb.ToString(0, len) : "";
    }

    private static string EscapeJson(string s) {
        if (string.IsNullOrEmpty(s)) return "";
        return s.Replace("\\", "\\\\").Replace("\"", "\\\"");
    }

    private static bool ClassifyTarget(uint pid, IntPtr hwnd, string cls, out string category) {
        if (hwnd != IntPtr.Zero && s_spawnedInterferenceHwnds.Contains(hwnd)) {
            category = "spawned_tool_or_explorer_window";
            return true;
        }
        if (pid == 0) {
            category = "pid_0";
            return false;
        }
        if (pid == s_myPid) {
            category = "piapro-job-runner";
            return true;
        }
        uint childSnap = s_trackedChildPid;
        if (childSnap != 0 && pid == childSnap) {
            category = "tracked_child_pid";
            return true;
        }
        if (s_dawPids.Contains((int)pid)) {
            category = "tracked_daw_pid";
            return true;
        }
        if (s_alwaysTrackedPids.Contains((int)pid)) {
            category = "tracked_tool_pid";
            return true;
        }
        bool wasPreExistingUser = s_preExistingUserPids.Contains((int)pid);
        try {
            using (var p = Process.GetProcessById((int)pid)) {
                string n = p.ProcessName ?? "";
                if (s_alwaysTrackedToolNames.Contains(n) || n.StartsWith("piapro", StringComparison.OrdinalIgnoreCase) || IsDawProcessName(n)) {
                    category = n;
                    return true;
                }
                if (!wasPreExistingUser && s_spawnedShellOrCompilerNames.Contains(n)) {
                    category = "spawned_" + n;
                    return true;
                }
                if (pid == s_initialFgPid) {
                    category = "initial_user_fg_app";
                    return false;
                }
                if (n.Equals("explorer", StringComparison.OrdinalIgnoreCase)) {
                    category = (cls == "Shell_TrayWnd" || cls == "Progman" || cls == "WorkerW") ? "user_shell_tray" : "preexisting_explorer";
                    return false;
                }
                category = "other_user_app";
                return false;
            }
        } catch {
            // Transient process exited before inspection: fail-closed if it was NOT a pre-existing user PID and showed a console/dialog
            if (!wasPreExistingUser && (cls == "ConsoleWindowClass" || cls == "PseudoConsoleWindow" || cls == "CASCADIA_HOSTING_WINDOW_CLASS" || cls == "#32770")) {
                category = "exited_transient_tool_proc";
                return true;
            }
            category = wasPreExistingUser ? "exited_user_proc" : "exited_proc";
            return false;
        }
    }

    private static void OnWinEvent(
        IntPtr hWinEventHook, uint eventType, IntPtr hwnd, int idObject, int idChild, uint dwEventThread, uint dwmsEventTime) {
        long nowUs = (s_sw.ElapsedTicks * 1000000L) / Stopwatch.Frequency;

        if (eventType == EVENT_OBJECT_CREATE || eventType == EVENT_OBJECT_SHOW) {
            if (idObject != OBJID_WINDOW || hwnd == IntPtr.Zero) return;
            string cls = GetWinClass(hwnd);
            bool isConsole = (cls == "ConsoleWindowClass" || cls == "CASCADIA_HOSTING_WINDOW_CLASS" || cls == "PseudoConsoleWindow");
            bool isExplorer = (cls == "CabinetWClass" || cls == "ExploreWClass");
            bool isDialog = (cls == "#32770");

            if (!isConsole && !isExplorer && !isDialog) return;

            uint pid;
            GetWindowThreadProcessId(hwnd, out pid);

            bool cloakedNow = false;
            if (isDialog && s_cloakDawDialogs && s_dawPids.Contains((int)pid)) {
                if (!s_origExStyles.ContainsKey(hwnd)) {
                    IntPtr origEx = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
                    s_origExStyles[hwnd] = origEx;
                    long patchedEx = origEx.ToInt64() | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW;
                    SetWindowLongPtrW(hwnd, GWL_EXSTYLE, new IntPtr(patchedEx));
                }
                SetWindowPos(hwnd, new IntPtr(1), -32000, -32000, 0, 0, SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER);
                if (s_cloakedDialogs.Add(hwnd)) {
                    s_dialog32770CloakedCount++;
                }
                cloakedNow = true;
            }

            string procCat;
            bool isTracked = ClassifyTarget(pid, hwnd, cls, out procCat);

            if (isExplorer && eventType == EVENT_OBJECT_SHOW) {
                s_explorerShowCount++;
                s_spawnedInterferenceHwnds.Add(hwnd);
                isTracked = true;
                procCat = "spawned_explorer_window";
            }
            if (isConsole && isTracked && (eventType == EVENT_OBJECT_SHOW || IsWindowVisible(hwnd))) {
                s_consoleEventCount++;
                s_spawnedInterferenceHwnds.Add(hwnd);
            }
            if (isDialog && isTracked && eventType == EVENT_OBJECT_SHOW && !cloakedNow) {
                s_dialog32770ShowCount++;
                s_spawnedInterferenceHwnds.Add(hwnd);
            }

            if ((isTracked || isExplorer) && s_eventsJson.Count < 300) {
                s_eventsJson.Add(string.Format(
                    CultureInfo.InvariantCulture,
                    "{{\"us\":{0},\"ev\":\"{1}\",\"hwnd\":\"0x{2:X}\",\"cls\":\"{3}\",\"proc\":\"{4}\",\"tracked\":{5},\"cloaked\":{6}}}",
                    nowUs,
                    eventType == EVENT_OBJECT_CREATE ? "OBJ_CREATE" : "OBJ_SHOW",
                    hwnd.ToInt64(),
                    EscapeJson(cls),
                    EscapeJson(procCat),
                    isTracked ? "true" : "false",
                    cloakedNow ? "true" : "false"));
            }
            return;
        }

        if (eventType == EVENT_SYSTEM_FOREGROUND) {
            uint pid = 0;
            if (hwnd != IntPtr.Zero) GetWindowThreadProcessId(hwnd, out pid);
            string cls = GetWinClass(hwnd);
            if (cls == "#32770" && s_cloakDawDialogs && s_dawPids.Contains((int)pid)) {
                SetWindowPos(hwnd, IntPtr.Zero, -32000, -32000, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER);
                s_cloakedDialogs.Add(hwnd);
            }

            string procCat;
            bool isTracked = ClassifyTarget(pid, hwnd, cls, out procCat);

            if (hwnd != s_initialFgHwnd) {
                s_foregroundDepartureCount++;
                if (s_fgDepartureStartUs < 0) s_fgDepartureStartUs = nowUs;
                if (isTracked) {
                    s_foregroundToTrackedProcessCount++;
                    if (s_trackedFgStartUs < 0) s_trackedFgStartUs = nowUs;
                } else {
                    s_userAppForegroundSwitchCount++;
                    if (s_trackedFgStartUs >= 0) {
                        long td = nowUs - s_trackedFgStartUs;
                        if (td > s_maxTrackedFgUs) s_maxTrackedFgUs = td;
                        s_trackedFgStartUs = -1;
                    }
                }
            } else {
                if (s_fgDepartureStartUs >= 0) {
                    long dur = nowUs - s_fgDepartureStartUs;
                    if (dur > s_maxFgDepartureUs) s_maxFgDepartureUs = dur;
                    s_fgDepartureStartUs = -1;
                }
                if (s_trackedFgStartUs >= 0) {
                    long td = nowUs - s_trackedFgStartUs;
                    if (td > s_maxTrackedFgUs) s_maxTrackedFgUs = td;
                    s_trackedFgStartUs = -1;
                }
            }

            if (s_eventsJson.Count < 300) {
                s_eventsJson.Add(string.Format(
                    CultureInfo.InvariantCulture,
                    "{{\"us\":{0},\"ev\":\"FOREGROUND\",\"hwnd\":\"0x{1:X}\",\"cls\":\"{2}\",\"proc\":\"{3}\",\"tracked\":{4},\"isInitialFg\":{5}}}",
                    nowUs,
                    hwnd.ToInt64(),
                    EscapeJson(cls),
                    EscapeJson(procCat),
                    isTracked ? "true" : "false",
                    (hwnd == s_initialFgHwnd) ? "true" : "false"));
            }
            return;
        }

        if (eventType == EVENT_OBJECT_FOCUS || eventType == EVENT_SYSTEM_MENUSTART || eventType == EVENT_SYSTEM_CAPTURESTART) {
            uint pid = 0;
            if (hwnd != IntPtr.Zero) GetWindowThreadProcessId(hwnd, out pid);
            string cls = GetWinClass(hwnd);
            string procCat;
            bool isTracked = ClassifyTarget(pid, hwnd, cls, out procCat);
            if (!isTracked) return;

            if (eventType == EVENT_OBJECT_FOCUS) s_focusToTrackedProcessCount++;
            else s_menuOrCaptureToTrackedProcessCount++;

            if (s_eventsJson.Count < 300) {
                string evName = eventType == EVENT_OBJECT_FOCUS ? "OBJ_FOCUS" :
                                eventType == EVENT_SYSTEM_MENUSTART ? "MENUSTART" : "CAPTURESTART";
                s_eventsJson.Add(string.Format(
                    CultureInfo.InvariantCulture,
                    "{{\"us\":{0},\"ev\":\"{1}\",\"hwnd\":\"0x{2:X}\",\"cls\":\"{3}\",\"proc\":\"{4}\",\"tracked\":true}}",
                    nowUs,
                    evName,
                    hwnd.ToInt64(),
                    EscapeJson(cls),
                    EscapeJson(procCat)));
            }
        }
    }

    private static void WriteMonitorReport(
        string monitorReportPath,
        bool hookSysInstalled,
        bool hookObjInstalled,
        int hookInstallError,
        bool childLaunched,
        bool childExited,
        bool postExitDrainCompleted,
        uint childPid,
        uint exitCode,
        bool timedOut,
        uint endClipSeq) {
        if (string.IsNullOrEmpty(monitorReportPath)) return;
        string d = Path.GetDirectoryName(monitorReportPath);
        if (!string.IsNullOrEmpty(d)) Directory.CreateDirectory(d);

        bool hooksInstalled = (hookSysInstalled && hookObjInstalled);
        long durMs = Math.Max(1L, s_sw.ElapsedMilliseconds);
        bool monitorHealthy = hooksInstalled && childLaunched && childExited && postExitDrainCompleted && !timedOut;

        string report = string.Format(
            CultureInfo.InvariantCulture,
            "{{\n" +
            "  \"monitorSchemaVersion\": 2,\n" +
            "  \"monitorDurationMs\": {0},\n" +
            "  \"userIdleMsAtStart\": {1},\n" +
            "  \"hookSysInstalled\": {2},\n" +
            "  \"hookObjInstalled\": {3},\n" +
            "  \"hooksInstalled\": {4},\n" +
            "  \"hookInstallError\": {5},\n" +
            "  \"childLaunched\": {6},\n" +
            "  \"childExited\": {7},\n" +
            "  \"postExitDrainCompleted\": {8},\n" +
            "  \"monitorHealthy\": {9},\n" +
            "  \"childPid\": {10},\n" +
            "  \"childExitCode\": {11},\n" +
            "  \"timedOut\": {12},\n" +
            "  \"consoleShowOrCreateCount\": {13},\n" +
            "  \"explorerShowCount\": {14},\n" +
            "  \"dialog32770UncloakedShowCount\": {15},\n" +
            "  \"dialog32770CloakedCount\": {16},\n" +
            "  \"foregroundDepartureCount\": {17},\n" +
            "  \"foregroundToTrackedProcessCount\": {18},\n" +
            "  \"userAppForegroundSwitchCount\": {19},\n" +
            "  \"focusToTrackedProcessCount\": {20},\n" +
            "  \"menuOrCaptureToTrackedProcessCount\": {21},\n" +
            "  \"maxForegroundDepartureMs\": {22:F3},\n" +
            "  \"maxTrackedForegroundMs\": {23:F3},\n" +
            "  \"clipboardSeqDelta\": {24},\n" +
            "  \"events\": [\n    {25}\n  ]\n" +
            "}}",
            durMs,
            s_userIdleMsAtStart,
            hookSysInstalled ? "true" : "false",
            hookObjInstalled ? "true" : "false",
            hooksInstalled ? "true" : "false",
            hookInstallError,
            childLaunched ? "true" : "false",
            childExited ? "true" : "false",
            postExitDrainCompleted ? "true" : "false",
            monitorHealthy ? "true" : "false",
            childPid,
            exitCode,
            timedOut ? "true" : "false",
            s_consoleEventCount,
            s_explorerShowCount,
            s_dialog32770ShowCount,
            s_dialog32770CloakedCount,
            s_foregroundDepartureCount,
            s_foregroundToTrackedProcessCount,
            s_userAppForegroundSwitchCount,
            s_focusToTrackedProcessCount,
            s_menuOrCaptureToTrackedProcessCount,
            s_maxFgDepartureUs / 1000.0,
            s_maxTrackedFgUs / 1000.0,
            (int)(endClipSeq - s_initialClipSeq),
            string.Join(",\n    ", s_eventsJson));

        string tmpPath = monitorReportPath + ".tmp";
        File.WriteAllText(tmpPath, report, Encoding.UTF8);
        if (File.Exists(monitorReportPath)) File.Delete(monitorReportPath);
        File.Move(tmpPath, monitorReportPath);
    }

    // Usage:
    // piapro-job-runner.exe --monitor-report <mon.json> --timeout-ms <ms> [--no-cloak|--cloak-daw-dialogs] [--simulate-hook-failure] -- <child command line...>
    [STAThread]
    public static int Main(string[] args) {
        string rawCmd = Environment.CommandLine;
        int sepIdx = rawCmd.IndexOf(" -- ", StringComparison.Ordinal);
        if (sepIdx < 0) return 2;
        string childCmdLine = rawCmd.Substring(sepIdx + 4).Trim();

        string monitorReportPath = null;
        uint timeoutMs = 100000;
        bool simulateHookFailure = false;

        for (int i = 0; i < args.Length; i++) {
            if (args[i] == "--") break;
            if (args[i] == "--monitor-report" && i + 1 < args.Length) monitorReportPath = args[++i];
            else if (args[i] == "--timeout-ms" && i + 1 < args.Length) uint.TryParse(args[++i], NumberStyles.Integer, CultureInfo.InvariantCulture, out timeoutMs);
            else if (args[i] == "--no-cloak") s_cloakDawDialogs = false;
            else if (args[i] == "--cloak-daw-dialogs") s_cloakDawDialogs = true;
            else if (args[i] == "--simulate-hook-failure") simulateHookFailure = true;
        }

        Process me = Process.GetCurrentProcess();
        s_myPid = (uint)me.Id;
        int mySession = me.SessionId;
        foreach (var p in Process.GetProcesses()) {
            try {
                if (p.SessionId == mySession && p.Id != (int)s_myPid) {
                    string pn = p.ProcessName ?? "";
                    if (IsDawProcessName(pn)) {
                        s_dawPids.Add(p.Id);
                    } else if (s_alwaysTrackedToolNames.Contains(pn) || pn.StartsWith("piapro", StringComparison.OrdinalIgnoreCase)) {
                        s_alwaysTrackedPids.Add(p.Id);
                    } else {
                        s_preExistingUserPids.Add(p.Id);
                    }
                }
            } catch {} finally {
                try { p.Dispose(); } catch {}
            }
        }

        s_userIdleMsAtStart = GetUserIdleMs();
        s_initialFgHwnd = GetForegroundWindow();
        if (s_initialFgHwnd != IntPtr.Zero) {
            GetWindowThreadProcessId(s_initialFgHwnd, out s_initialFgPid);
        }
        s_initialClipSeq = GetClipboardSequenceNumber();
        s_procKeepAlive = new WinEventDelegate(OnWinEvent);
        s_sw.Start();

        IntPtr hHookSys = IntPtr.Zero;
        IntPtr hHookObj = IntPtr.Zero;
        int errSys = 0;
        int errObj = 0;

        if (!simulateHookFailure) {
            hHookSys = SetWinEventHook(
                EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_CAPTURESTART, IntPtr.Zero, s_procKeepAlive,
                0, 0, WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS);
            if (hHookSys == IntPtr.Zero) errSys = Marshal.GetLastWin32Error();

            hHookObj = SetWinEventHook(
                EVENT_OBJECT_CREATE, EVENT_OBJECT_FOCUS, IntPtr.Zero, s_procKeepAlive,
                0, 0, WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS);
            if (hHookObj == IntPtr.Zero) errObj = Marshal.GetLastWin32Error();
        } else {
            errSys = 1455;
        }

        bool hookSysInstalled = (hHookSys != IntPtr.Zero);
        bool hookObjInstalled = (hHookObj != IntPtr.Zero);
        int hookInstallError = !hookSysInstalled ? (errSys != 0 ? errSys : -1) : (!hookObjInstalled ? (errObj != 0 ? errObj : -1) : 0);

        uint childPid = 0;
        bool childLaunched = false;
        bool childExited = false;
        bool postExitDrainCompleted = false;
        bool timedOut = false;
        uint exitCode = 0;

        // Fail-closed: NEVER spawn child if SetWinEventHook failed to initialize!
        if (!hookSysInstalled || !hookObjInstalled) {
            if (hHookSys != IntPtr.Zero) UnhookWinEvent(hHookSys);
            if (hHookObj != IntPtr.Zero) UnhookWinEvent(hHookObj);
            exitCode = 5;
            WriteMonitorReport(
                monitorReportPath, hookSysInstalled, hookObjInstalled, hookInstallError,
                false, false, false, 0, exitCode, false, GetClipboardSequenceNumber());
            return (int)exitCode;
        }

        try {
            var si = new STARTUPINFOW();
            si.cb = Marshal.SizeOf(typeof(STARTUPINFOW));
            si.dwFlags = STARTF_USESHOWWINDOW | STARTF_FORCEOFFFEEDBACK;
            si.wShowWindow = SW_HIDE;

            var cmdSb = new StringBuilder(childCmdLine);
            PROCESS_INFORMATION pi;
            if (!CreateProcessW(null, cmdSb, IntPtr.Zero, IntPtr.Zero, false,
                CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT, IntPtr.Zero, null, ref si, out pi)) {
                exitCode = 4;
            } else {
                childLaunched = true;
                childPid = pi.dwProcessId;
                s_trackedChildPid = childPid;
                CloseHandle(pi.hThread);

                MSG msg;
                var waitSw = Stopwatch.StartNew();
                while (true) {
                    while (PeekMessageW(out msg, IntPtr.Zero, 0, 0, 1)) {
                        TranslateMessage(ref msg);
                        DispatchMessageW(ref msg);
                    }
                    uint w = WaitForSingleObject(pi.hProcess, 15);
                    if (w == 0) {
                        GetExitCodeProcess(pi.hProcess, out exitCode);
                        childExited = true;
                        break;
                    }
                    if (waitSw.ElapsedMilliseconds >= timeoutMs) {
                        timedOut = true;
                        TerminateProcess(pi.hProcess, 124);
                        if (WaitForSingleObject(pi.hProcess, 2000) == 0) {
                            childExited = true;
                        }
                        exitCode = 124;
                        break;
                    }
                }
                CloseHandle(pi.hProcess);

                // Drain trailing 160ms of WinEvents after child exit BEFORE unhooking
                var tailSw = Stopwatch.StartNew();
                while (tailSw.ElapsedMilliseconds < 160) {
                    while (PeekMessageW(out msg, IntPtr.Zero, 0, 0, 1)) {
                        TranslateMessage(ref msg);
                        DispatchMessageW(ref msg);
                    }
                    Thread.Sleep(10);
                }
                if (childExited && !timedOut) {
                    postExitDrainCompleted = true;
                }
            }
        } finally {
            if (hHookSys != IntPtr.Zero) UnhookWinEvent(hHookSys);
            if (hHookObj != IntPtr.Zero) UnhookWinEvent(hHookObj);

            foreach (IntPtr hDlg in s_cloakedDialogs) {
                if (IsWindow(hDlg) && IsWindowVisible(hDlg)) {
                    IntPtr origEx;
                    if (s_origExStyles.TryGetValue(hDlg, out origEx)) {
                        SetWindowLongPtrW(hDlg, GWL_EXSTYLE, origEx);
                    }
                    SetWindowPos(hDlg, IntPtr.Zero, 240, 200, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER);
                }
            }
        }

        long endUs = (s_sw.ElapsedTicks * 1000000L) / Stopwatch.Frequency;
        if (s_fgDepartureStartUs >= 0) {
            long dur = endUs - s_fgDepartureStartUs;
            if (dur > s_maxFgDepartureUs) s_maxFgDepartureUs = dur;
        }
        if (s_trackedFgStartUs >= 0) {
            long td = endUs - s_trackedFgStartUs;
            if (td > s_maxTrackedFgUs) s_maxTrackedFgUs = td;
        }
        uint endClipSeq = GetClipboardSequenceNumber();

        WriteMonitorReport(
            monitorReportPath, hookSysInstalled, hookObjInstalled, hookInstallError,
            childLaunched, childExited, postExitDrainCompleted, childPid, exitCode, timedOut, endClipSeq);

        return (int)exitCode;
    }
}
