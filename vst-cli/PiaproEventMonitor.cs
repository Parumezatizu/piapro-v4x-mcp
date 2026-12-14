using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

// Event-Based Non-Interference Monitor (/target:winexe -> IMAGE_SUBSYSTEM_WINDOWS_GUI = 2)
// Validates SetWinEventHook return handles and proves full pre-start to post-stop drain span.
public static class PiaproEventMonitor {
    private const uint EVENT_SYSTEM_FOREGROUND = 0x0003;
    private const uint EVENT_SYSTEM_MENUSTART = 0x0004;
    private const uint EVENT_SYSTEM_CAPTURESTART = 0x0008;
    private const uint EVENT_OBJECT_CREATE = 0x8000;
    private const uint EVENT_OBJECT_SHOW = 0x8002;
    private const uint EVENT_OBJECT_FOCUS = 0x8005;
    private const uint WINEVENT_OUTOFCONTEXT = 0x0000;
    private const uint WINEVENT_SKIPOWNPROCESS = 0x0002;
    private const int OBJID_WINDOW = 0;

    private delegate void WinEventDelegate(
        IntPtr hWinEventHook, uint eventType, IntPtr hwnd, int idObject, int idChild, uint dwEventThread, uint dwmsEventTime);

    [StructLayout(LayoutKind.Sequential)]
    private struct MSG {
        public IntPtr hwnd;
        public uint message;
        public IntPtr wParam;
        public IntPtr lParam;
        public uint time;
        public int pt_x;
        public int pt_y;
    }

    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr SetWinEventHook(
        uint eventMin, uint eventMax, IntPtr hmodWinEventProc, WinEventDelegate lpfnWinEventProc,
        uint idProcess, uint idThread, uint dwFlags);

    [DllImport("user32.dll")] private static extern bool UnhookWinEvent(IntPtr hWinEventHook);
    [DllImport("user32.dll")] private static extern bool PeekMessageW(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax, uint wRemoveMsg);
    [DllImport("user32.dll")] private static extern bool TranslateMessage(ref MSG lpMsg);
    [DllImport("user32.dll")] private static extern IntPtr DispatchMessageW(ref MSG lpMsg);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassNameW(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);
    [DllImport("user32.dll")] private static extern uint GetClipboardSequenceNumber();

    private static readonly Stopwatch s_sw = new Stopwatch();
    private static IntPtr s_initialFgHwnd;
    private static uint s_initialFgPid;
    private static uint s_initialClipSeq;

    private static int s_consoleEventCount = 0;
    private static int s_explorerShowCount = 0;
    private static int s_dialog32770ShowCount = 0;
    private static int s_foregroundDepartureCount = 0;
    private static int s_foregroundToTrackedProcessCount = 0;
    private static int s_userAppForegroundSwitchCount = 0;
    private static int s_focusToTrackedProcessCount = 0;
    private static long s_fgDepartureStartUs = -1;
    private static long s_maxFgDepartureUs = 0;
    private static readonly HashSet<IntPtr> s_spawnedExplorerHwnds = new HashSet<IntPtr>();
    private static readonly List<string> s_eventsJson = new List<string>();
    private static WinEventDelegate s_procKeepAlive;

    private static readonly HashSet<string> s_knownToolProcs = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
        "piapro-cli", "piapro-silent-launcher", "piapro-job-runner", "UpdateChecker", "taskeng", "Cubase15"
    };

    private static bool ClassifyProc(uint pid, IntPtr hwnd, out string cat) {
        if (hwnd != IntPtr.Zero && s_spawnedExplorerHwnds.Contains(hwnd)) {
            cat = "spawned_explorer_window";
            return true;
        }
        if (pid == 0) { cat = "pid_0"; return false; }
        if (pid == s_initialFgPid) { cat = "initial_user_fg_app"; return false; }
        try {
            using (var p = Process.GetProcessById((int)pid)) {
                string n = p.ProcessName ?? "";
                if (s_knownToolProcs.Contains(n) || n.StartsWith("piapro", StringComparison.OrdinalIgnoreCase) || n.StartsWith("Cubase", StringComparison.OrdinalIgnoreCase)) {
                    cat = n;
                    return true;
                }
                cat = "other_user_app";
                return false;
            }
        } catch {
            cat = "exited_proc";
            return false;
        }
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
            string procCat;
            bool isTracked = ClassifyProc(pid, hwnd, out procCat);

            if (isExplorer && eventType == EVENT_OBJECT_SHOW) {
                s_explorerShowCount++;
                s_spawnedExplorerHwnds.Add(hwnd);
                isTracked = true;
            }
            if (isConsole && isTracked && (eventType == EVENT_OBJECT_SHOW || IsWindowVisible(hwnd))) s_consoleEventCount++;
            if (isDialog && isTracked && eventType == EVENT_OBJECT_SHOW) s_dialog32770ShowCount++;

            if ((isTracked || isExplorer) && s_eventsJson.Count < 300) {
                s_eventsJson.Add(string.Format(
                    CultureInfo.InvariantCulture,
                    "{{\"us\":{0},\"ev\":\"{1}\",\"hwnd\":\"0x{2:X}\",\"cls\":\"{3}\",\"proc\":\"{4}\",\"vis\":{5}}}",
                    nowUs,
                    eventType == EVENT_OBJECT_CREATE ? "OBJ_CREATE" : "OBJ_SHOW",
                    hwnd.ToInt64(),
                    EscapeJson(cls),
                    EscapeJson(procCat),
                    IsWindowVisible(hwnd) ? "true" : "false"));
            }
            return;
        }

        if (eventType == EVENT_SYSTEM_FOREGROUND) {
            uint pid = 0;
            if (hwnd != IntPtr.Zero) GetWindowThreadProcessId(hwnd, out pid);
            string cls = GetWinClass(hwnd);
            string procCat;
            bool isTracked = ClassifyProc(pid, hwnd, out procCat);

            if (hwnd != s_initialFgHwnd) {
                s_foregroundDepartureCount++;
                if (isTracked) s_foregroundToTrackedProcessCount++;
                else s_userAppForegroundSwitchCount++;
                if (s_fgDepartureStartUs < 0) s_fgDepartureStartUs = nowUs;
            } else if (s_fgDepartureStartUs >= 0) {
                long dur = nowUs - s_fgDepartureStartUs;
                if (dur > s_maxFgDepartureUs) s_maxFgDepartureUs = dur;
                s_fgDepartureStartUs = -1;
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
            string procCat;
            if (!ClassifyProc(pid, hwnd, out procCat)) return;
            if (eventType == EVENT_OBJECT_FOCUS) s_focusToTrackedProcessCount++;
            if (s_eventsJson.Count < 300) {
                string evName = eventType == EVENT_OBJECT_FOCUS ? "OBJ_FOCUS" :
                                eventType == EVENT_SYSTEM_MENUSTART ? "MENUSTART" : "CAPTURESTART";
                s_eventsJson.Add(string.Format(
                    CultureInfo.InvariantCulture,
                    "{{\"us\":{0},\"ev\":\"{1}\",\"hwnd\":\"0x{2:X}\",\"cls\":\"{3}\",\"proc\":\"{4}\"}}",
                    nowUs,
                    evName,
                    hwnd.ToInt64(),
                    EscapeJson(GetWinClass(hwnd)),
                    EscapeJson(procCat)));
            }
        }
    }

    [STAThread]
    public static int Main(string[] args) {
        if (args.Length < 3) return 2;
        string readyFile = args[0];
        string stopFile = args[1];
        string reportFile = args[2];
        int maxMs = 90000;
        if (args.Length >= 4) int.TryParse(args[3], NumberStyles.Integer, CultureInfo.InvariantCulture, out maxMs);

        s_initialFgHwnd = GetForegroundWindow();
        if (s_initialFgHwnd != IntPtr.Zero) {
            GetWindowThreadProcessId(s_initialFgHwnd, out s_initialFgPid);
        }
        s_initialClipSeq = GetClipboardSequenceNumber();
        s_procKeepAlive = new WinEventDelegate(OnWinEvent);
        s_sw.Start();

        IntPtr hHookSys = SetWinEventHook(
            EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_CAPTURESTART, IntPtr.Zero, s_procKeepAlive,
            0, 0, WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS);
        int errSys = (hHookSys == IntPtr.Zero) ? Marshal.GetLastWin32Error() : 0;
        IntPtr hHookObj = SetWinEventHook(
            EVENT_OBJECT_CREATE, EVENT_OBJECT_FOCUS, IntPtr.Zero, s_procKeepAlive,
            0, 0, WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS);
        int errObj = (hHookObj == IntPtr.Zero) ? Marshal.GetLastWin32Error() : 0;

        bool hookSysInstalled = (hHookSys != IntPtr.Zero);
        bool hookObjInstalled = (hHookObj != IntPtr.Zero);
        bool hooksInstalled = hookSysInstalled && hookObjInstalled;
        int hookErr = !hookSysInstalled ? (errSys != 0 ? errSys : -1) : (!hookObjInstalled ? (errObj != 0 ? errObj : -1) : 0);
        bool postExitDrainCompleted = false;
        bool timedOut = false;

        if (!hooksInstalled) {
            if (hHookSys != IntPtr.Zero) UnhookWinEvent(hHookSys);
            if (hHookObj != IntPtr.Zero) UnhookWinEvent(hHookObj);
        } else {
            File.WriteAllText(readyFile, "ready", Encoding.UTF8);
            try {
                MSG msg;
                while (true) {
                    while (PeekMessageW(out msg, IntPtr.Zero, 0, 0, 1)) {
                        TranslateMessage(ref msg);
                        DispatchMessageW(ref msg);
                    }
                    if (File.Exists(stopFile)) {
                        var tailSw = Stopwatch.StartNew();
                        while (tailSw.ElapsedMilliseconds < 120) {
                            while (PeekMessageW(out msg, IntPtr.Zero, 0, 0, 1)) {
                                TranslateMessage(ref msg);
                                DispatchMessageW(ref msg);
                            }
                            System.Threading.Thread.Sleep(10);
                        }
                        postExitDrainCompleted = true;
                        break;
                    }
                    if (s_sw.ElapsedMilliseconds >= maxMs) {
                        timedOut = true;
                        break;
                    }
                    System.Threading.Thread.Sleep(15);
                }
            } finally {
                if (hHookSys != IntPtr.Zero) UnhookWinEvent(hHookSys);
                if (hHookObj != IntPtr.Zero) UnhookWinEvent(hHookObj);
            }
        }

        long endUs = (s_sw.ElapsedTicks * 1000000L) / Stopwatch.Frequency;
        if (s_fgDepartureStartUs >= 0) {
            long dur = endUs - s_fgDepartureStartUs;
            if (dur > s_maxFgDepartureUs) s_maxFgDepartureUs = dur;
        }
        uint endClipSeq = GetClipboardSequenceNumber();
        bool monitorHealthy = hooksInstalled && postExitDrainCompleted && !timedOut;

        string report = string.Format(
            CultureInfo.InvariantCulture,
            "{{\n" +
            "  \"monitorSchemaVersion\": 2,\n" +
            "  \"monitorDurationMs\": {0},\n" +
            "  \"hookSysInstalled\": {1},\n" +
            "  \"hookObjInstalled\": {2},\n" +
            "  \"hooksInstalled\": {3},\n" +
            "  \"hookInstallError\": {4},\n" +
            "  \"postExitDrainCompleted\": {5},\n" +
            "  \"monitorHealthy\": {6},\n" +
            "  \"timedOut\": {7},\n" +
            "  \"consoleShowOrCreateCount\": {8},\n" +
            "  \"explorerShowCount\": {9},\n" +
            "  \"dialog32770ShowCount\": {10},\n" +
            "  \"foregroundDepartureCount\": {11},\n" +
            "  \"foregroundToTrackedProcessCount\": {12},\n" +
            "  \"userAppForegroundSwitchCount\": {13},\n" +
            "  \"focusToTrackedProcessCount\": {14},\n" +
            "  \"maxForegroundDepartureMs\": {15:F3},\n" +
            "  \"clipboardSeqDelta\": {16},\n" +
            "  \"events\": [\n    {17}\n  ]\n" +
            "}}",
            Math.Max(1L, s_sw.ElapsedMilliseconds),
            hookSysInstalled ? "true" : "false",
            hookObjInstalled ? "true" : "false",
            hooksInstalled ? "true" : "false",
            hookErr,
            postExitDrainCompleted ? "true" : "false",
            monitorHealthy ? "true" : "false",
            timedOut ? "true" : "false",
            s_consoleEventCount,
            s_explorerShowCount,
            s_dialog32770ShowCount,
            s_foregroundDepartureCount,
            s_foregroundToTrackedProcessCount,
            s_userAppForegroundSwitchCount,
            s_focusToTrackedProcessCount,
            s_maxFgDepartureUs / 1000.0,
            (int)(endClipSeq - s_initialClipSeq),
            string.Join(",\n    ", s_eventsJson));

        File.WriteAllText(reportFile, report, Encoding.UTF8);
        return monitorHealthy ? 0 : 5;
    }
}
