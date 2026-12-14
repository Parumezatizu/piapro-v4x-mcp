using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace PiaproInstCli {

internal static class DesktopIsolation {
    public const string IsolatedDesktopName = "PiaproInstDesktop";

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct STARTUPINFOW {
        public int cb;
        public string lpReserved;
        public string lpDesktop;
        public string lpTitle;
        public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
        public short wShowWindow, cbReserved2;
        public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PROCESS_INFORMATION {
        public IntPtr hProcess, hThread;
        public uint dwProcessId, dwThreadId;
    }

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
        public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount;
        public ulong ReadTransferCount, WriteTransferCount, OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct MSG {
        public IntPtr hwnd;
        public uint message;
        public IntPtr wParam;
        public IntPtr lParam;
        public uint time;
        public int pt_x;
        public int pt_y;
    }

    private delegate bool EnumWinProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateDesktopW(string lpszDesktop, IntPtr lpszDevice, IntPtr pDevmode, uint dwFlags, uint dwDesiredAccess, IntPtr lpsa);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool CloseDesktop(IntPtr hDesktop);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern bool PeekMessageW(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax, uint wRemoveMsg);

    [DllImport("user32.dll")]
    private static extern bool TranslateMessage(ref MSG lpMsg);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr DispatchMessageW(ref MSG lpMsg);

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWinProc fn, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool EnumChildWindows(IntPtr hParent, EnumWinProc fn, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassNameW(IntPtr hWnd, StringBuilder sb, int max);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowTextW(IntPtr hWnd, StringBuilder sb, int max);

    [DllImport("user32.dll")]
    private static extern int GetDlgCtrlID(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool PostMessageW(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CreateProcessW(
        string lpAppName, StringBuilder lpCmdLine, IntPtr lpProcAttr, IntPtr lpThreadAttr,
        bool bInheritHandles, uint dwCreationFlags, IntPtr lpEnv, string lpCurDir,
        ref STARTUPINFOW lpSi, out PROCESS_INFORMATION lpPi);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool TerminateProcess(IntPtr hProcess, uint uExitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr hObject);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateJobObjectW(IntPtr lpJobAttributes, string lpName);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(IntPtr hJob, int infoClass, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION lpInfo, uint cbInfoLength);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

    public sealed class IsolatedChildResult {
        public int ExitCode;
        public bool TimedOut;
        public string ErrorCode;
        public string ErrorMessage;
    }

    /// <summary>
    /// Pumps pending Win32 messages on the current STA thread without blocking.
    /// Many JUCE / Steinberg VST3 plugins use Win32 timer messages during initialize() / setState().
    /// </summary>
    public static void PumpWin32Messages(int durationMs = 0) {
        MSG msg;
        while (PeekMessageW(out msg, IntPtr.Zero, 0, 0, 1)) {
            TranslateMessage(ref msg);
            DispatchMessageW(ref msg);
        }
        if (durationMs <= 0) return;
        var sw = Stopwatch.StartNew();
        while (sw.ElapsedMilliseconds < durationMs) {
            while (PeekMessageW(out msg, IntPtr.Zero, 0, 0, 1)) {
                TranslateMessage(ref msg);
                DispatchMessageW(ref msg);
            }
            Thread.Sleep(5);
        }
    }

    /// <summary>
    /// Spawns a child command strictly inside WinSta0\PiaproInstDesktop bound to a KILL_ON_JOB_CLOSE Job Object.
    /// Never falls back to WinSta0\Default if CreateDesktopW fails in an interactive session.
    /// </summary>
    public static IsolatedChildResult RunChildOnIsolatedDesktop(string childCommandLine, int timeoutMs) {
        int mySession = Process.GetCurrentProcess().SessionId;
        IntPtr hDesk = IntPtr.Zero;
        string targetDesktop = null;

        if (mySession != 0) {
            hDesk = CreateDesktopW(IsolatedDesktopName, IntPtr.Zero, IntPtr.Zero, 0, 0x10000000u, IntPtr.Zero);
            if (hDesk == IntPtr.Zero) {
                int err = Marshal.GetLastWin32Error();
                return new IsolatedChildResult {
                    ExitCode = 3,
                    ErrorCode = "create_desktop_failed",
                    ErrorMessage = "Failed to create isolated desktop WinSta0\\" + IsolatedDesktopName + " (Win32 error " + err + "). Refusing fallback to WinSta0\\Default."
                };
            }
            targetDesktop = @"WinSta0\" + IsolatedDesktopName;
        }

        IntPtr hJob = CreateJobObjectW(IntPtr.Zero, null);
        if (hJob == IntPtr.Zero) {
            int err = Marshal.GetLastWin32Error();
            if (hDesk != IntPtr.Zero) CloseDesktop(hDesk);
            return new IsolatedChildResult {
                ExitCode = 3,
                ErrorCode = "create_job_object_failed",
                ErrorMessage = "Failed to create Win32 Job Object (Win32 error " + err + ")."
            };
        }

        var jeli = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
        jeli.BasicLimitInformation.LimitFlags = 0x00002000u; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        if (!SetInformationJobObject(hJob, 9, ref jeli, (uint)Marshal.SizeOf<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>())) {
            int err = Marshal.GetLastWin32Error();
            CloseHandle(hJob);
            if (hDesk != IntPtr.Zero) CloseDesktop(hDesk);
            return new IsolatedChildResult {
                ExitCode = 3,
                ErrorCode = "job_object_config_failed",
                ErrorMessage = "Failed to configure KILL_ON_JOB_CLOSE on Win32 Job Object (Win32 error " + err + ")."
            };
        }

        try {
            var si = new STARTUPINFOW();
            si.cb = Marshal.SizeOf<STARTUPINFOW>();
            si.dwFlags = 0x00000001 | 0x00000080; // STARTF_USESHOWWINDOW | STARTF_FORCEOFFFEEDBACK
            si.wShowWindow = 0; // SW_HIDE
            si.lpDesktop = targetDesktop;

            var cmdSb = new StringBuilder(childCommandLine);
            PROCESS_INFORMATION pi;
            // CREATE_NO_WINDOW (0x08000000) | CREATE_UNICODE_ENVIRONMENT (0x00000400) | CREATE_SUSPENDED (0x00000004)
            if (!CreateProcessW(null, cmdSb, IntPtr.Zero, IntPtr.Zero, false, 0x08000404u, IntPtr.Zero, null, ref si, out pi)) {
                int err = Marshal.GetLastWin32Error();
                return new IsolatedChildResult {
                    ExitCode = 4,
                    ErrorCode = "spawn_on_desktop_failed",
                    ErrorMessage = "CreateProcessW failed (Win32 error " + err + ")."
                };
            }

            if (!AssignProcessToJobObject(hJob, pi.hProcess)) {
                int err = Marshal.GetLastWin32Error();
                TerminateProcess(pi.hProcess, 4);
                CloseHandle(pi.hThread);
                CloseHandle(pi.hProcess);
                return new IsolatedChildResult {
                    ExitCode = 4,
                    ErrorCode = "assign_job_object_failed",
                    ErrorMessage = "AssignProcessToJobObject failed (Win32 error " + err + ")."
                };
            }

            ResumeThread(pi.hThread);
            CloseHandle(pi.hThread);

            var sw = Stopwatch.StartNew();
            uint exitCode = 0;
            bool timedOut = false;
            while (true) {
                PumpWin32Messages(0);
                uint w = WaitForSingleObject(pi.hProcess, 15);
                if (w == 0) {
                    GetExitCodeProcess(pi.hProcess, out exitCode);
                    break;
                }
                if (sw.ElapsedMilliseconds >= timeoutMs) {
                    timedOut = true;
                    TerminateProcess(pi.hProcess, 124);
                    WaitForSingleObject(pi.hProcess, 2000);
                    exitCode = 124;
                    break;
                }
            }
            CloseHandle(pi.hProcess);

            if (timedOut) {
                return new IsolatedChildResult {
                    ExitCode = 124,
                    TimedOut = true,
                    ErrorCode = "plugin_process_timeout",
                    ErrorMessage = "Isolated VST3 child process exceeded timeout (" + timeoutMs + " ms) and was terminated."
                };
            }

            return new IsolatedChildResult {
                ExitCode = (int)exitCode,
                TimedOut = false
            };
        } finally {
            CloseHandle(hJob);
            if (hDesk != IntPtr.Zero) CloseDesktop(hDesk);
        }
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint ResumeThread(IntPtr hThread);

    /// <summary>
    /// Starts a background watchdog strictly confined to the current PID on the isolated desktop
    /// to capture and dismiss unexpected modal #32770 alerts so broken plugins fail fast instead of hanging.
    /// </summary>
    public static Thread StartIsolatedModalAlertGuard(List<string> capturedAlerts, Func<bool> shouldStop) {
        int myPid = Process.GetCurrentProcess().Id;
        var t = new Thread(() => {
            while (!shouldStop()) {
                Thread.Sleep(100);
                try {
                    EnumWindows((h, _) => {
                        if (!IsWindowVisible(h)) return true;
                        uint pid;
                        GetWindowThreadProcessId(h, out pid);
                        if ((int)pid != myPid) return true;
                        var clsSb = new StringBuilder(64);
                        GetClassNameW(h, clsSb, clsSb.Capacity);
                        if (clsSb.ToString() != "#32770") return true;

                        var texts = new List<string>();
                        IntPtr dismissBtn = IntPtr.Zero;
                        EnumChildWindows(h, (ch, __) => {
                            var ccls = new StringBuilder(64);
                            GetClassNameW(ch, ccls, ccls.Capacity);
                            string cn = ccls.ToString();
                            if (cn == "Static") {
                                var tsb = new StringBuilder(512);
                                GetWindowTextW(ch, tsb, tsb.Capacity);
                                string st = tsb.ToString().Trim();
                                if (st.Length > 0) texts.Add(st);
                            } else if (cn == "Button") {
                                int cid = GetDlgCtrlID(ch);
                                if ((cid == 1 || cid == 2) && dismissBtn == IntPtr.Zero) dismissBtn = ch;
                            }
                            return true;
                        }, IntPtr.Zero);

                        string alertMsg = texts.Count > 0 ? string.Join(" ", texts) : "Modal #32770 dialog detected";
                        lock (capturedAlerts) {
                            if (!capturedAlerts.Contains(alertMsg)) capturedAlerts.Add(alertMsg);
                        }
                        if (dismissBtn != IntPtr.Zero) {
                            PostMessageW(dismissBtn, 0x00F5, IntPtr.Zero, IntPtr.Zero);
                        }
                        return true;
                    }, IntPtr.Zero);
                } catch {}
            }
        });
        t.IsBackground = true;
        t.Start();
        return t;
    }
}

}
