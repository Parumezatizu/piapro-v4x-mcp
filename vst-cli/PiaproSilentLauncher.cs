using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

// Step 1: Zero-Console Native GUI-Subsystem Launcher (/target:winexe -> IMAGE_SUBSYSTEM_WINDOWS_GUI = 2)
// Eliminates console allocation (conhost.exe / OpenConsole.exe / WindowsTerminal.exe) from process birth,
// suppresses cursor app-starting feedback (STARTF_FORCEOFFFEEDBACK), and optionally isolates child execution
// onto a dedicated offscreen Win32 desktop (CreateDesktopW) so zero windows/dialogs ever appear on WinSta0\Default.
public static class PiaproSilentLauncher {
    private const uint CREATE_NO_WINDOW = 0x08000000;
    private const uint CREATE_UNICODE_ENVIRONMENT = 0x00000400;
    private const uint STARTF_USESHOWWINDOW = 0x00000001;
    private const uint STARTF_FORCEOFFFEEDBACK = 0x00000080;
    private const short SW_HIDE = 0;
    private const uint INFINITE = 0xFFFFFFFF;
    private const uint GENERIC_ALL = 0x10000000;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct STARTUPINFOW {
        public int cb;
        public string lpReserved;
        public string lpDesktop;
        public string lpTitle;
        public int dwX;
        public int dwY;
        public int dwXSize;
        public int dwYSize;
        public int dwXCountChars;
        public int dwYCountChars;
        public int dwFillAttribute;
        public uint dwFlags;
        public short wShowWindow;
        public short cbReserved2;
        public IntPtr lpReserved2;
        public IntPtr hStdInput;
        public IntPtr hStdOutput;
        public IntPtr hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PROCESS_INFORMATION {
        public IntPtr hProcess;
        public IntPtr hThread;
        public uint dwProcessId;
        public uint dwThreadId;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CreateProcessW(
        string lpApplicationName,
        StringBuilder lpCommandLine,
        IntPtr lpProcessAttributes,
        IntPtr lpThreadAttributes,
        bool bInheritHandles,
        uint dwCreationFlags,
        IntPtr lpEnvironment,
        string lpCurrentDirectory,
        ref STARTUPINFOW lpStartupInfo,
        out PROCESS_INFORMATION lpProcessInformation);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool TerminateProcess(IntPtr hProcess, uint uExitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr hObject);

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateDesktopW(
        string lpszDesktop,
        IntPtr lpszDevice,
        IntPtr pDevmode,
        uint dwFlags,
        uint dwDesiredAccess,
        IntPtr lpsa);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool CloseDesktop(IntPtr hDesktop);

    // Usage:
    // piapro-silent-launcher.exe [--desktop PiaproBgDesktop] [--timeout-ms 100000] [--status-file path.json] -- <command line...>
    [STAThread]
    public static int Main(string[] args) {
        string desktopName = null;
        uint timeoutMs = 120000;
        string statusFile = null;

        string rawCmd = Environment.CommandLine;
        int sepIdx = rawCmd.IndexOf(" -- ", StringComparison.Ordinal);
        if (sepIdx < 0) {
            return 2;
        }
        string childCmdLine = rawCmd.Substring(sepIdx + 4).Trim();

        for (int i = 0; i < args.Length; i++) {
            if (args[i] == "--") break;
            if (args[i] == "--desktop" && i + 1 < args.Length) {
                desktopName = args[++i];
            } else if (args[i] == "--timeout-ms" && i + 1 < args.Length) {
                uint.TryParse(args[++i], out timeoutMs);
            } else if (args[i] == "--status-file" && i + 1 < args.Length) {
                statusFile = args[++i];
            }
        }

        IntPtr hDesk = IntPtr.Zero;
        try {
            if (!string.IsNullOrEmpty(desktopName)) {
                hDesk = CreateDesktopW(desktopName, IntPtr.Zero, IntPtr.Zero, 0, GENERIC_ALL, IntPtr.Zero);
                if (hDesk == IntPtr.Zero) {
                    int err = Marshal.GetLastWin32Error();
                    if (!string.IsNullOrEmpty(statusFile)) {
                        File.WriteAllText(statusFile, "{\"ok\":false,\"stage\":\"CreateDesktopW\",\"win32Error\":" + err + "}", Encoding.UTF8);
                    }
                    return 3;
                }
            }

            var si = new STARTUPINFOW();
            si.cb = Marshal.SizeOf(typeof(STARTUPINFOW));
            si.dwFlags = STARTF_USESHOWWINDOW | STARTF_FORCEOFFFEEDBACK;
            si.wShowWindow = SW_HIDE;
            if (!string.IsNullOrEmpty(desktopName)) {
                si.lpDesktop = @"WinSta0\" + desktopName;
            }

            var cmdSb = new StringBuilder(childCmdLine);
            PROCESS_INFORMATION pi;
            bool started = CreateProcessW(
                null,
                cmdSb,
                IntPtr.Zero,
                IntPtr.Zero,
                false,
                CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT,
                IntPtr.Zero,
                null,
                ref si,
                out pi);

            if (!started) {
                int err = Marshal.GetLastWin32Error();
                if (!string.IsNullOrEmpty(statusFile)) {
                    File.WriteAllText(statusFile, "{\"ok\":false,\"stage\":\"CreateProcessW\",\"win32Error\":" + err + "}", Encoding.UTF8);
                }
                return 4;
            }

            CloseHandle(pi.hThread);
            uint waitRc = WaitForSingleObject(pi.hProcess, timeoutMs);
            bool timedOut = false;
            uint exitCode = 0;
            if (waitRc == 0x00000102) { // WAIT_TIMEOUT
                timedOut = true;
                TerminateProcess(pi.hProcess, 124);
                WaitForSingleObject(pi.hProcess, 2000);
                exitCode = 124;
            } else {
                GetExitCodeProcess(pi.hProcess, out exitCode);
            }
            CloseHandle(pi.hProcess);

            if (!string.IsNullOrEmpty(statusFile)) {
                File.WriteAllText(
                    statusFile,
                    string.Format("{{\"ok\":true,\"childPid\":{0},\"timedOut\":{1},\"exitCode\":{2},\"desktop\":\"{3}\"}}",
                        pi.dwProcessId,
                        timedOut ? "true" : "false",
                        exitCode,
                        desktopName ?? "WinSta0\\Default"),
                    Encoding.UTF8);
            }
            return (int)exitCode;
        } finally {
            if (hDesk != IntPtr.Zero) {
                CloseDesktop(hDesk);
            }
        }
    }
}
