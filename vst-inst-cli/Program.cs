using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.Json;

namespace PiaproInstCli {

internal static class Program {
    public const string HostVersion = "2026-12-14.inst-host-v1";

    private static readonly JsonSerializerOptions JsonOpts = new JsonSerializerOptions {
        WriteIndented = true,
        PropertyNameCaseInsensitive = true
    };

    [STAThread]
    public static int Main(string[] args) {
        try {
            Vst3AbiVerifier.VerifyOrThrow();
        } catch (Exception ex) {
            return WriteJsonReportAndReturn(null, 2, new {
                status = "failed",
                reason_code = "abi_self_check_failed",
                reason = ex.Message,
                host_version = HostVersion
            });
        }

        if (args == null || args.Length == 0) {
            return WriteJsonReportAndReturn(null, 2, new {
                status = "failed",
                reason_code = "missing_args",
                reason = "Usage: piapro-inst-cli <list|inspect|presets|render> [options]",
                host_version = HostVersion
            });
        }

        string cmd = args[0].ToLowerInvariant();
        string positional1 = null;
        string outputWav = null;
        string reportPath = null;
        string bundlePathArg = null;
        var searchDirs = new List<string>();
        var presetDirs = new List<string>();
        int timeoutMs = 60000;
        int initTimeoutMs = 15000;
        bool onIsolatedDesktop = false;

        for (int i = 1; i < args.Length; i++) {
            string a = args[i];
            if ((a == "--output" || a == "-o") && i + 1 < args.Length) outputWav = args[++i];
            else if (a == "--report" && i + 1 < args.Length) reportPath = args[++i];
            else if (a == "--bundle" && i + 1 < args.Length) bundlePathArg = args[++i];
            else if (a == "--search-dir" && i + 1 < args.Length) searchDirs.Add(args[++i]);
            else if (a == "--preset-dir" && i + 1 < args.Length) presetDirs.Add(args[++i]);
            else if (a == "--timeout-ms" && i + 1 < args.Length) int.TryParse(args[++i], NumberStyles.Integer, CultureInfo.InvariantCulture, out timeoutMs);
            else if (a == "--init-timeout-ms" && i + 1 < args.Length) int.TryParse(args[++i], NumberStyles.Integer, CultureInfo.InvariantCulture, out initTimeoutMs);
            else if (a == "--on-isolated-desktop") onIsolatedDesktop = true;
            else if (!a.StartsWith("--", StringComparison.Ordinal) && positional1 == null) positional1 = a;
        }

        int mySession = Process.GetCurrentProcess().SessionId;
        string exeSelf = Process.GetCurrentProcess().MainModule?.FileName ?? Environment.ProcessPath;
        string activeDesktop = onIsolatedDesktop
            ? @"WinSta0\" + DesktopIsolation.IsolatedDesktopName
            : (mySession == 0 ? "Session0" : @"WinSta0\Default");

        // Internal single-binary probe worker (always invoked on isolated desktop by 'list')
        if (cmd == "--internal-probe-dll") {
            if (string.IsNullOrWhiteSpace(positional1) || !File.Exists(positional1)) {
                return WriteJsonReportAndReturn(reportPath, 2, new BinaryScanEntryDto {
                    BinaryPath = positional1,
                    Status = "load_failed",
                    Error = "Binary file does not exist."
                });
            }
            if (!onIsolatedDesktop && mySession != 0) {
                return RespawnSelfIsolated(exeSelf, args, reportPath, initTimeoutMs);
            }
            var alerts = new List<string>();
            bool stopAlerts = false;
            DesktopIsolation.StartIsolatedModalAlertGuard(alerts, () => stopAlerts);
            try {
                string bPath = !string.IsNullOrWhiteSpace(bundlePathArg) ? bundlePathArg : positional1;
                var classes = Vst3HostEngine.ProbeSingleBinaryInProcess(bPath, positional1);
                lock (alerts) {
                    if (alerts.Count > 0) {
                        foreach (var c in classes) {
                            foreach (var al in alerts) c.Warnings.Add("isolated_dialog_captured:" + al);
                        }
                    }
                }
                return WriteJsonReportAndReturn(reportPath, 0, new BinaryScanEntryDto {
                    BinaryPath = positional1,
                    Status = "ok",
                    Classes = classes
                });
            } catch (Exception ex) {
                return WriteJsonReportAndReturn(reportPath, 1, new BinaryScanEntryDto {
                    BinaryPath = positional1,
                    Status = "load_failed",
                    Error = ex.Message
                });
            } finally {
                stopAlerts = true;
            }
        }

        // 'list' orchestrates one isolated subprocess per .vst3 binary for 100% fault isolation
        if (cmd == "list") {
            var binaries = Vst3ModuleDiscovery.FindVst3Binaries(searchDirs);
            var plugins = new List<Vst3PluginClassInfoDto>();
            var scanDiagnostics = new List<BinaryScanEntryDto>();

            foreach (var (bundlePath, binPath) in binaries) {
                string tmpProbe = Path.Combine(Path.GetTempPath(), "piapro_inst_probe_" + Guid.NewGuid().ToString("N") + ".json");
                try {
                    string childCmd = QuoteArg(exeSelf) + " --internal-probe-dll " + QuoteArg(binPath) +
                                      " --bundle " + QuoteArg(bundlePath) +
                                      " --report " + QuoteArg(tmpProbe) +
                                      " --on-isolated-desktop";
                    var run = DesktopIsolation.RunChildOnIsolatedDesktop(childCmd, initTimeoutMs);
                    if (!string.IsNullOrEmpty(run.ErrorCode) && !run.TimedOut) {
                        return WriteJsonReportAndReturn(reportPath, run.ExitCode, new {
                            status = "failed",
                            reason_code = run.ErrorCode,
                            reason = run.ErrorMessage,
                            host_version = HostVersion
                        });
                    }
                    if (run.TimedOut) {
                        scanDiagnostics.Add(new BinaryScanEntryDto {
                            BinaryPath = binPath,
                            Status = "timeout",
                            Error = "Plugin probe timed out after " + initTimeoutMs + " ms."
                        });
                        continue;
                    }
                    if (File.Exists(tmpProbe)) {
                        var entry = JsonSerializer.Deserialize<BinaryScanEntryDto>(File.ReadAllText(tmpProbe, Encoding.UTF8), JsonOpts);
                        if (entry != null) {
                            scanDiagnostics.Add(entry);
                            if (entry.Classes != null) plugins.AddRange(entry.Classes);
                            continue;
                        }
                    }
                    scanDiagnostics.Add(new BinaryScanEntryDto {
                        BinaryPath = binPath,
                        Status = "load_failed",
                        Error = "Plugin probe exited with code 0x" + run.ExitCode.ToString("X8") + " without producing metadata."
                    });
                } finally {
                    if (File.Exists(tmpProbe)) {
                        try { File.Delete(tmpProbe); } catch {}
                    }
                }
            }

            return WriteJsonReportAndReturn(reportPath, 0, new {
                status = "completed",
                host_version = HostVersion,
                isolated_desktop = @"WinSta0\" + DesktopIsolation.IsolatedDesktopName,
                scanned_binary_count = binaries.Count,
                plugin_count = plugins.Count,
                instrument_count = plugins.Count(p => p.Kind == "instrument"),
                effect_count = plugins.Count(p => p.Kind == "effect"),
                plugins = plugins,
                scan_diagnostics = scanDiagnostics
            });
        }

        // All plugin-touching commands ('inspect', 'presets', 'render') MUST run inside WinSta0\PiaproInstDesktop
        if (!onIsolatedDesktop && mySession != 0) {
            int effTimeout = cmd == "render" ? Math.Max(timeoutMs, 15000) : initTimeoutMs;
            return RespawnSelfIsolated(exeSelf, args, reportPath, effTimeout);
        }

        if (cmd == "inspect" || cmd == "presets") {
            if (string.IsNullOrWhiteSpace(positional1) || !VstTuid.TryFromCanonicalHex(positional1, out _)) {
                return WriteJsonReportAndReturn(reportPath, 2, new {
                    status = "failed",
                    reason_code = "invalid_plugin_id",
                    reason = "A valid 32-character hexadecimal plugin_id is required.",
                    host_version = HostVersion
                });
            }

            string targetId = positional1.Trim().ToUpperInvariant();
            Vst3PluginClassInfoDto found = null;
            foreach (var (bundlePath, binPath) in Vst3ModuleDiscovery.FindVst3Binaries(searchDirs)) {
                try {
                    var classes = Vst3HostEngine.ProbeSingleBinaryInProcess(bundlePath, binPath);
                    found = classes.FirstOrDefault(c => string.Equals(c.PluginId, targetId, StringComparison.OrdinalIgnoreCase));
                    if (found != null) break;
                } catch {}
            }

            if (found == null) {
                return WriteJsonReportAndReturn(reportPath, 4, new {
                    status = "failed",
                    reason_code = "plugin_not_found",
                    reason = "VST3 plugin '" + targetId + "' not found in allowed search directories.",
                    host_version = HostVersion
                });
            }

            if (cmd == "inspect") {
                return WriteJsonReportAndReturn(reportPath, 0, new {
                    status = "completed",
                    host_version = HostVersion,
                    desktop = activeDesktop,
                    plugin = found
                });
            } else {
                var presets = Vst3HostEngine.CollectPresetsForPlugin(found, presetDirs);
                return WriteJsonReportAndReturn(reportPath, 0, new {
                    status = "completed",
                    host_version = HostVersion,
                    desktop = activeDesktop,
                    plugin_id = found.PluginId,
                    plugin_name = found.Name,
                    preset_count = presets.Count,
                    presets = presets
                });
            }
        }

        if (cmd == "render") {
            if (string.IsNullOrWhiteSpace(positional1) || !File.Exists(positional1)) {
                return WriteJsonReportAndReturn(reportPath, 2, new {
                    status = "failed",
                    reason_code = "job_spec_missing",
                    reason = "Render job JSON file does not exist: " + positional1,
                    host_version = HostVersion
                });
            }
            if (string.IsNullOrWhiteSpace(outputWav)) {
                return WriteJsonReportAndReturn(reportPath, 2, new {
                    status = "failed",
                    reason_code = "output_missing",
                    reason = "--output <file.wav> is required for render.",
                    host_version = HostVersion
                });
            }

            InstrumentRenderJobSpec job;
            try {
                job = JsonSerializer.Deserialize<InstrumentRenderJobSpec>(File.ReadAllText(positional1, Encoding.UTF8), JsonOpts);
                if (job == null) throw new InvalidDataException("Deserialized job spec is null.");
            } catch (Exception ex) {
                return WriteJsonReportAndReturn(reportPath, 2, new {
                    status = "failed",
                    reason_code = "corrupt_job_spec",
                    reason = "Failed to parse render job JSON: " + ex.Message,
                    host_version = HostVersion
                });
            }

            foreach (var sd in searchDirs) {
                if (!job.SearchDirs.Contains(sd, StringComparer.OrdinalIgnoreCase)) job.SearchDirs.Add(sd);
            }

            var renderRep = Vst3HostEngine.RenderJobInProcess(job, outputWav, activeDesktop);
            int code = renderRep.Status == "completed" ? 0 : 1;
            return WriteJsonReportAndReturn(reportPath, code, renderRep);
        }

        return WriteJsonReportAndReturn(reportPath, 2, new {
            status = "failed",
            reason_code = "unknown_command",
            reason = "Unknown command '" + cmd + "'. Expected list, inspect, presets, or render.",
            host_version = HostVersion
        });
    }

    private static int RespawnSelfIsolated(string exeSelf, string[] args, string reportPath, int timeoutMs) {
        var sb = new StringBuilder();
        sb.Append(QuoteArg(exeSelf));
        foreach (var a in args) {
            sb.Append(' ').Append(QuoteArg(a));
        }
        sb.Append(" --on-isolated-desktop");

        var res = DesktopIsolation.RunChildOnIsolatedDesktop(sb.ToString(), timeoutMs);
        if (!string.IsNullOrEmpty(res.ErrorCode)) {
            return WriteJsonReportAndReturn(reportPath, res.ExitCode, new {
                status = "failed",
                reason_code = res.ErrorCode,
                reason = res.ErrorMessage,
                host_version = HostVersion
            });
        }
        if (!string.IsNullOrEmpty(reportPath) && File.Exists(reportPath)) {
            try { Console.Out.WriteLine(File.ReadAllText(reportPath, Encoding.UTF8)); } catch {}
        }
        return res.ExitCode;
    }

    private static int WriteJsonReportAndReturn<T>(string reportPath, int exitCode, T payload) {
        string json = JsonSerializer.Serialize(payload, JsonOpts);
        if (!string.IsNullOrWhiteSpace(reportPath)) {
            string dir = Path.GetDirectoryName(Path.GetFullPath(reportPath));
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            string tmp = reportPath + ".tmp_" + Environment.ProcessId;
            File.WriteAllText(tmp, json, new UTF8Encoding(false));
            File.Move(tmp, reportPath, true);
        }
        try {
            Console.Out.WriteLine(json);
        } catch {}
        return exitCode;
    }

    private static string QuoteArg(string arg) {
        if (string.IsNullOrEmpty(arg)) return "\"\"";
        if (!arg.Contains(' ') && !arg.Contains('"') && !arg.Contains('\t')) return arg;
        return "\"" + arg.Replace("\"", "\\\"") + "\"";
    }
}

}
