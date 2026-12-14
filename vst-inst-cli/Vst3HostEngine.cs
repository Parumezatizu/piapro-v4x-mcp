using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace PiaproInstCli {

public sealed class BusSummaryDto {
    [JsonPropertyName("index")] public int Index { get; set; }
    [JsonPropertyName("name")] public string Name { get; set; }
    [JsonPropertyName("channel_count")] public int ChannelCount { get; set; }
    [JsonPropertyName("bus_type")] public string BusType { get; set; }
    [JsonPropertyName("default_active")] public bool DefaultActive { get; set; }
}

public sealed class ParameterSummaryDto {
    [JsonPropertyName("id")] public uint Id { get; set; }
    [JsonPropertyName("title")] public string Title { get; set; }
    [JsonPropertyName("short_title")] public string ShortTitle { get; set; }
    [JsonPropertyName("units")] public string Units { get; set; }
    [JsonPropertyName("step_count")] public int StepCount { get; set; }
    [JsonPropertyName("default_normalized")] public double DefaultNormalized { get; set; }
    [JsonPropertyName("unit_id")] public int UnitId { get; set; }
    [JsonPropertyName("can_automate")] public bool CanAutomate { get; set; }
    [JsonPropertyName("is_read_only")] public bool IsReadOnly { get; set; }
    [JsonPropertyName("is_program_change")] public bool IsProgramChange { get; set; }
    [JsonPropertyName("is_bypass")] public bool IsBypass { get; set; }
}

public sealed class KeyswitchSummaryDto {
    [JsonPropertyName("title")] public string Title { get; set; }
    [JsonPropertyName("keyswitch_min")] public int KeyswitchMin { get; set; }
    [JsonPropertyName("keyswitch_max")] public int KeyswitchMax { get; set; }
    [JsonPropertyName("unit_id")] public int UnitId { get; set; }
}

public sealed class ProgramListSummaryDto {
    [JsonPropertyName("list_id")] public int ListId { get; set; }
    [JsonPropertyName("name")] public string Name { get; set; }
    [JsonPropertyName("program_count")] public int ProgramCount { get; set; }
    [JsonPropertyName("programs")] public List<string> Programs { get; set; } = new List<string>();
}

public sealed class SupportedControlsDto {
    [JsonPropertyName("note_on_off")] public bool NoteOnOff { get; set; }
    [JsonPropertyName("velocity")] public bool Velocity { get; set; }
    [JsonPropertyName("poly_pressure")] public bool PolyPressure { get; set; }
    [JsonPropertyName("pitch_bend")] public bool PitchBend { get; set; }
    [JsonPropertyName("aftertouch")] public bool Aftertouch { get; set; }
    [JsonPropertyName("modulation_cc1")] public bool ModulationCc1 { get; set; }
    [JsonPropertyName("volume_cc7")] public bool VolumeCc7 { get; set; }
    [JsonPropertyName("pan_cc10")] public bool PanCc10 { get; set; }
    [JsonPropertyName("expression_cc11")] public bool ExpressionCc11 { get; set; }
    [JsonPropertyName("sustain_cc64")] public bool SustainCc64 { get; set; }
    [JsonPropertyName("program_change")] public bool ProgramChange { get; set; }
    [JsonPropertyName("keyswitch_declared")] public bool KeyswitchDeclared { get; set; }
    [JsonPropertyName("parameter_automation")] public bool ParameterAutomation { get; set; }
}

public sealed class Vst3PluginClassInfoDto {
    [JsonPropertyName("plugin_id")] public string PluginId { get; set; }
    [JsonPropertyName("controller_cid")] public string ControllerCid { get; set; }
    [JsonPropertyName("name")] public string Name { get; set; }
    [JsonPropertyName("vendor")] public string Vendor { get; set; }
    [JsonPropertyName("version")] public string Version { get; set; }
    [JsonPropertyName("sdk_version")] public string SdkVersion { get; set; }
    [JsonPropertyName("category")] public string Category { get; set; }
    [JsonPropertyName("sub_categories")] public string SubCategories { get; set; }
    [JsonPropertyName("kind")] public string Kind { get; set; } // instrument | effect | other
    [JsonPropertyName("bundle_path")] public string BundlePath { get; set; }
    [JsonPropertyName("binary_path")] public string BinaryPath { get; set; }
    [JsonPropertyName("single_component")] public bool SingleComponent { get; set; }
    [JsonPropertyName("supports_sample32")] public bool SupportsSample32 { get; set; }
    [JsonPropertyName("supports_sample64")] public bool SupportsSample64 { get; set; }
    [JsonPropertyName("supports_offline_processing")] public bool SupportsOfflineProcessing { get; set; }
    [JsonPropertyName("latency_samples")] public uint LatencySamples { get; set; }
    [JsonPropertyName("tail_samples")] public uint TailSamples { get; set; }
    [JsonPropertyName("audio_inputs")] public List<BusSummaryDto> AudioInputs { get; set; } = new List<BusSummaryDto>();
    [JsonPropertyName("audio_outputs")] public List<BusSummaryDto> AudioOutputs { get; set; } = new List<BusSummaryDto>();
    [JsonPropertyName("event_inputs")] public List<BusSummaryDto> EventInputs { get; set; } = new List<BusSummaryDto>();
    [JsonPropertyName("event_outputs")] public List<BusSummaryDto> EventOutputs { get; set; } = new List<BusSummaryDto>();
    [JsonPropertyName("supported_controls")] public SupportedControlsDto SupportedControls { get; set; }
    [JsonPropertyName("parameters")] public List<ParameterSummaryDto> Parameters { get; set; } = new List<ParameterSummaryDto>();
    [JsonPropertyName("keyswitches")] public List<KeyswitchSummaryDto> Keyswitches { get; set; } = new List<KeyswitchSummaryDto>();
    [JsonPropertyName("program_lists")] public List<ProgramListSummaryDto> ProgramLists { get; set; } = new List<ProgramListSummaryDto>();
    [JsonPropertyName("warnings")] public List<string> Warnings { get; set; } = new List<string>();
}

public sealed class BinaryScanEntryDto {
    [JsonPropertyName("binary_path")] public string BinaryPath { get; set; }
    [JsonPropertyName("status")] public string Status { get; set; } // ok | load_failed | timeout
    [JsonPropertyName("error")] public string Error { get; set; }
    [JsonPropertyName("classes")] public List<Vst3PluginClassInfoDto> Classes { get; set; } = new List<Vst3PluginClassInfoDto>();
}

public sealed class PresetEntryDto {
    [JsonPropertyName("source")] public string Source { get; set; } // vstpreset_file | program_list
    [JsonPropertyName("name")] public string Name { get; set; }
    [JsonPropertyName("preset_path")] public string PresetPath { get; set; }
    [JsonPropertyName("program_list_id")] public int? ProgramListId { get; set; }
    [JsonPropertyName("program_index")] public int? ProgramIndex { get; set; }
}

internal static unsafe class Vst3ModuleDiscovery {
    public static List<(string BundlePath, string BinaryPath)> FindVst3Binaries(IEnumerable<string> extraDirs) {
        var roots = new List<string> { @"C:\Program Files\Common Files\VST3" };
        if (extraDirs != null) {
            foreach (var d in extraDirs) {
                if (!string.IsNullOrWhiteSpace(d)) roots.Add(d.Trim());
            }
        }

        var results = new List<(string, string)>();
        var seenBin = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        foreach (var root in roots) {
            if (!Directory.Exists(root) && !File.Exists(root)) continue;
            if (File.Exists(root) && root.EndsWith(".vst3", StringComparison.OrdinalIgnoreCase)) {
                string full = Path.GetFullPath(root);
                if (seenBin.Add(full)) results.Add((full, full));
                continue;
            }
            ScanDirRecursive(root, results, seenBin);
        }
        return results;
    }

    private static void ScanDirRecursive(string dir, List<(string, string)> results, HashSet<string> seenBin) {
        try {
            foreach (var f in Directory.GetFiles(dir, "*.vst3")) {
                string full = Path.GetFullPath(f);
                if (seenBin.Add(full)) results.Add((full, full));
            }
            foreach (var sub in Directory.GetDirectories(dir)) {
                if (sub.EndsWith(".vst3", StringComparison.OrdinalIgnoreCase)) {
                    string win64Dir = Path.Combine(sub, "Contents", "x86_64-win");
                    if (Directory.Exists(win64Dir)) {
                        foreach (var bf in Directory.GetFiles(win64Dir, "*.vst3")) {
                            string full = Path.GetFullPath(bf);
                            if (seenBin.Add(full)) results.Add((Path.GetFullPath(sub), full));
                        }
                    }
                } else {
                    ScanDirRecursive(sub, results, seenBin);
                }
            }
        } catch {}
    }

    public static List<string> DefaultPresetDirs(IEnumerable<string> extraPresetDirs) {
        var dirs = new List<string>();
        string appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
        string docs = Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments);
        string progData = Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData);
        if (!string.IsNullOrEmpty(appData)) dirs.Add(Path.Combine(appData, "VST3 Presets"));
        if (!string.IsNullOrEmpty(docs)) dirs.Add(Path.Combine(docs, "VST3 Presets"));
        if (!string.IsNullOrEmpty(progData)) dirs.Add(Path.Combine(progData, "VST3 Presets"));
        if (extraPresetDirs != null) {
            foreach (var d in extraPresetDirs) {
                if (!string.IsNullOrWhiteSpace(d)) dirs.Add(d.Trim());
            }
        }
        return dirs;
    }
}

internal sealed unsafe class LoadedVst3Module : IDisposable {
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr LoadLibraryExW(string lpLibFileName, IntPtr hFile, uint dwFlags);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool FreeLibrary(IntPtr hModule);

    [DllImport("kernel32.dll", CharSet = CharSet.Ansi, SetLastError = true)]
    private static extern IntPtr GetProcAddress(IntPtr hModule, string procName);

    public string BundlePath { get; }
    public string BinaryPath { get; }
    public IntPtr ModuleHandle { get; private set; }
    public void* Factory { get; private set; }
    public void* Factory2 { get; private set; }
    public void* Factory3 { get; private set; }
    private delegate* unmanaged[Stdcall]<byte> _exitDll;
    private bool _initDllCalled;

    public LoadedVst3Module(string bundlePath, string binaryPath, HostApplicationCom hostApp) {
        BundlePath = bundlePath;
        BinaryPath = binaryPath;
        // LOAD_WITH_ALTERED_SEARCH_PATH = 0x00000008
        ModuleHandle = LoadLibraryExW(binaryPath, IntPtr.Zero, 0x00000008u);
        if (ModuleHandle == IntPtr.Zero) {
            int err = Marshal.GetLastWin32Error();
            throw new InvalidOperationException("LoadLibraryExW failed for '" + Path.GetFileName(binaryPath) + "' (Win32 error " + err + ").");
        }

        IntPtr pInit = GetProcAddress(ModuleHandle, "InitDll");
        IntPtr pExit = GetProcAddress(ModuleHandle, "ExitDll");
        IntPtr pGetFactory = GetProcAddress(ModuleHandle, "GetPluginFactory");
        if (pGetFactory == IntPtr.Zero) {
            FreeLibrary(ModuleHandle);
            ModuleHandle = IntPtr.Zero;
            throw new InvalidOperationException("Binary does not export GetPluginFactory.");
        }

        if (pExit != IntPtr.Zero) {
            _exitDll = (delegate* unmanaged[Stdcall]<byte>)pExit;
        }
        if (pInit != IntPtr.Zero) {
            var initFn = (delegate* unmanaged[Stdcall]<byte>)pInit;
            byte ok = initFn();
            if (ok == 0) {
                FreeLibrary(ModuleHandle);
                ModuleHandle = IntPtr.Zero;
                throw new InvalidOperationException("InitDll() returned false.");
            }
            _initDllCalled = true;
        }

        var getFactoryFn = (delegate* unmanaged[Stdcall]<void*>)pGetFactory;
        Factory = getFactoryFn();
        if (Factory == null) {
            Dispose();
            throw new InvalidOperationException("GetPluginFactory() returned null.");
        }

        if (VstComCall.QueryInterface(Factory, Vst3Iids.IPluginFactory2, out void* f2) == Vst3Constants.kResultOk) {
            Factory2 = f2;
        }
        if (VstComCall.QueryInterface(Factory, Vst3Iids.IPluginFactory3, out void* f3) == Vst3Constants.kResultOk) {
            Factory3 = f3;
            if (hostApp != null) {
                VstComCall.SetHostContext(Factory3, hostApp.Ptr);
            }
        }
    }

    public void Dispose() {
        if (Factory3 != null) { VstComCall.Release(Factory3); Factory3 = null; }
        if (Factory2 != null) { VstComCall.Release(Factory2); Factory2 = null; }
        if (Factory != null)  { VstComCall.Release(Factory);  Factory = null; }
        if (_initDllCalled && _exitDll != null) {
            try { _exitDll(); } catch {}
            _initDllCalled = false;
        }
        if (ModuleHandle != IntPtr.Zero) {
            FreeLibrary(ModuleHandle);
            ModuleHandle = IntPtr.Zero;
        }
    }
}

internal sealed unsafe class LoadedVst3PluginInstance : IDisposable {
    public VstTuid ComponentCid;
    public VstTuid ControllerCid;
    public void* Component;
    public void* AudioProcessor;
    public void* Controller;
    public void* CompConnPt;
    public void* CtrlConnPt;
    public void* MidiMapping;
    public void* UnitInfo;
    public void* ProgramListData;
    public void* KeyswitchCtrl;
    public bool IsSingleComponent;
    public bool ComponentInitialized;
    public bool ControllerInitialized;
    public bool Connected;
    public bool Active;
    public bool Processing;

    public static LoadedVst3PluginInstance Instantiate(LoadedVst3Module mod, in VstTuid cid, HostApplicationCom hostApp, ComponentHandlerCom compHandler, List<string> warnings) {
        var inst = new LoadedVst3PluginInstance { ComponentCid = cid };
        try {
            int hr = VstComCall.CreateInstance(mod.Factory, cid, Vst3Iids.IComponent, out inst.Component);
            if (hr != Vst3Constants.kResultOk || inst.Component == null) {
                throw new InvalidOperationException("Factory.createInstance(IComponent) failed (hr=0x" + hr.ToString("X8") + ").");
            }

            hr = VstComCall.Initialize(inst.Component, hostApp.Ptr);
            if (hr != Vst3Constants.kResultOk) {
                throw new InvalidOperationException("IComponent.initialize failed (hr=0x" + hr.ToString("X8") + ").");
            }
            inst.ComponentInitialized = true;
            DesktopIsolation.PumpWin32Messages(20);

            hr = VstComCall.QueryInterface(inst.Component, Vst3Iids.IAudioProcessor, out inst.AudioProcessor);
            if (hr != Vst3Constants.kResultOk || inst.AudioProcessor == null) {
                throw new InvalidOperationException("IComponent does not expose IAudioProcessor (hr=0x" + hr.ToString("X8") + ").");
            }

            // Single-component vs split controller discovery
            if (VstComCall.QueryInterface(inst.Component, Vst3Iids.IEditController, out inst.Controller) == Vst3Constants.kResultOk && inst.Controller != null) {
                inst.IsSingleComponent = true;
                inst.ControllerCid = cid;
            } else {
                inst.Controller = null;
                if (VstComCall.GetControllerClassId(inst.Component, out VstTuid ctrlCid) == Vst3Constants.kResultOk) {
                    inst.ControllerCid = ctrlCid;
                    if (VstComCall.CreateInstance(mod.Factory, ctrlCid, Vst3Iids.IEditController, out inst.Controller) == Vst3Constants.kResultOk && inst.Controller != null) {
                        int chr = VstComCall.Initialize(inst.Controller, hostApp.Ptr);
                        if (chr == Vst3Constants.kResultOk) {
                            inst.ControllerInitialized = true;
                        } else {
                            warnings?.Add("controller_init_failed:0x" + chr.ToString("X8"));
                            VstComCall.Release(inst.Controller);
                            inst.Controller = null;
                        }
                    }
                }
            }

            if (inst.Controller != null) {
                VstComCall.SetComponentHandler(inst.Controller, compHandler.Ptr);

                if (!inst.IsSingleComponent) {
                    if (VstComCall.QueryInterface(inst.Component, Vst3Iids.IConnectionPoint, out inst.CompConnPt) == Vst3Constants.kResultOk &&
                        VstComCall.QueryInterface(inst.Controller, Vst3Iids.IConnectionPoint, out inst.CtrlConnPt) == Vst3Constants.kResultOk &&
                        inst.CompConnPt != null && inst.CtrlConnPt != null) {
                        VstComCall.Connect(inst.CompConnPt, inst.CtrlConnPt);
                        VstComCall.Connect(inst.CtrlConnPt, inst.CompConnPt);
                        inst.Connected = true;
                    }

                    using (var syncStream = new MemoryBStreamCom()) {
                        if (VstComCall.ComponentGetState(inst.Component, syncStream.Ptr) == Vst3Constants.kResultOk) {
                            syncStream.Rewind();
                            VstComCall.SetComponentState(inst.Controller, syncStream.Ptr);
                        }
                    }
                }

                VstComCall.QueryInterface(inst.Controller, Vst3Iids.IMidiMapping, out inst.MidiMapping);
                VstComCall.QueryInterface(inst.Controller, Vst3Iids.IUnitInfo, out inst.UnitInfo);
                VstComCall.QueryInterface(inst.Controller, Vst3Iids.IProgramListData, out inst.ProgramListData);
                VstComCall.QueryInterface(inst.Controller, Vst3Iids.IKeyswitchController, out inst.KeyswitchCtrl);
            }

            DesktopIsolation.PumpWin32Messages(20);
            return inst;
        } catch {
            inst.Dispose();
            throw;
        }
    }

    public void Dispose() {
        if (Processing && AudioProcessor != null) {
            try { VstComCall.SetProcessing(AudioProcessor, 0); } catch {}
            Processing = false;
        }
        if (Active && Component != null) {
            try { VstComCall.SetActive(Component, 0); } catch {}
            Active = false;
        }
        if (Connected && CompConnPt != null && CtrlConnPt != null) {
            try { VstComCall.Disconnect(CompConnPt, CtrlConnPt); } catch {}
            try { VstComCall.Disconnect(CtrlConnPt, CompConnPt); } catch {}
            Connected = false;
        }
        if (KeyswitchCtrl != null)   { VstComCall.Release(KeyswitchCtrl);   KeyswitchCtrl = null; }
        if (ProgramListData != null) { VstComCall.Release(ProgramListData); ProgramListData = null; }
        if (UnitInfo != null)        { VstComCall.Release(UnitInfo);        UnitInfo = null; }
        if (MidiMapping != null)     { VstComCall.Release(MidiMapping);     MidiMapping = null; }
        if (CtrlConnPt != null)      { VstComCall.Release(CtrlConnPt);      CtrlConnPt = null; }
        if (CompConnPt != null)      { VstComCall.Release(CompConnPt);      CompConnPt = null; }
        if (Controller != null) {
            try { VstComCall.SetComponentHandler(Controller, null); } catch {}
            if (!IsSingleComponent && ControllerInitialized) {
                try { VstComCall.Terminate(Controller); } catch {}
                ControllerInitialized = false;
            }
            VstComCall.Release(Controller);
            Controller = null;
        }
        if (AudioProcessor != null) {
            VstComCall.Release(AudioProcessor);
            AudioProcessor = null;
        }
        if (Component != null) {
            if (ComponentInitialized) {
                try { VstComCall.Terminate(Component); } catch {}
                ComponentInitialized = false;
            }
            VstComCall.Release(Component);
            Component = null;
        }
    }
}

public sealed class AuxBusOutputDto {
    [JsonPropertyName("bus_index")] public int BusIndex { get; set; }
    [JsonPropertyName("bus_name")] public string BusName { get; set; }
    [JsonPropertyName("wav_path")] public string WavPath { get; set; }
    [JsonPropertyName("peak_dbfs")] public double PeakDbfs { get; set; }
    [JsonPropertyName("rms_dbfs")] public double RmsDbfs { get; set; }
}

public sealed class RenderExecutionReportDto {
    [JsonPropertyName("status")] public string Status { get; set; }
    [JsonPropertyName("reason_code")] public string ReasonCode { get; set; }
    [JsonPropertyName("reason")] public string Reason { get; set; }
    [JsonPropertyName("plugin_id")] public string PluginId { get; set; }
    [JsonPropertyName("plugin_name")] public string PluginName { get; set; }
    [JsonPropertyName("output_wav_path")] public string OutputWavPath { get; set; }
    [JsonPropertyName("aux_outputs")] public List<AuxBusOutputDto> AuxOutputs { get; set; } = new List<AuxBusOutputDto>();
    [JsonPropertyName("sample_rate")] public int SampleRate { get; set; }
    [JsonPropertyName("bits_per_sample")] public int BitsPerSample { get; set; } = 24;
    [JsonPropertyName("channels")] public int Channels { get; set; } = 2;
    [JsonPropertyName("rendered_frames")] public long RenderedFrames { get; set; }
    [JsonPropertyName("duration_sec")] public double DurationSec { get; set; }
    [JsonPropertyName("latency_compensated_samples")] public uint LatencyCompensatedSamples { get; set; }
    [JsonPropertyName("process_mode")] public string ProcessMode { get; set; }
    [JsonPropertyName("peak_dbfs")] public double PeakDbfs { get; set; }
    [JsonPropertyName("rms_dbfs")] public double RmsDbfs { get; set; }
    [JsonPropertyName("max_abs_dc_offset")] public double MaxAbsDcOffset { get; set; }
    [JsonPropertyName("clipped_samples")] public long ClippedSamples { get; set; }
    [JsonPropertyName("nan_or_inf_samples")] public long NaNOrInfSamples { get; set; }
    [JsonPropertyName("wall_time_ms")] public long WallTimeMs { get; set; }
    [JsonPropertyName("cpu_time_ms")] public double CpuTimeMs { get; set; }
    [JsonPropertyName("peak_working_set_mb")] public double PeakWorkingSetMb { get; set; }
    [JsonPropertyName("desktop")] public string Desktop { get; set; }
    [JsonPropertyName("warnings")] public List<string> Warnings { get; set; } = new List<string>();
}

internal static unsafe class Vst3HostEngine {
    public static List<Vst3PluginClassInfoDto> ProbeSingleBinaryInProcess(string bundlePath, string binaryPath) {
        var list = new List<Vst3PluginClassInfoDto>();
        using (var hostApp = new HostApplicationCom())
        using (var compHandler = new ComponentHandlerCom())
        using (var mod = new LoadedVst3Module(bundlePath, binaryPath, hostApp)) {
            VstPFactoryInfo finfo = default;
            VstComCall.GetFactoryInfo(mod.Factory, &finfo);
            string factoryVendor = Vst3StringHelper.ReadAscii(finfo.vendor, 64);

            int count = VstComCall.CountClasses(mod.Factory);
            for (int i = 0; i < count; i++) {
                VstTuid cid;
                string category;
                string name;
                string subCategories = "";
                string vendor = factoryVendor;
                string version = "";
                string sdkVersion = "";

                if (mod.Factory3 != null) {
                    VstPClassInfoW ciw = default;
                    if (VstComCall.GetClassInfoUnicode(mod.Factory3, i, &ciw) != Vst3Constants.kResultOk) continue;
                    cid = ciw.cid;
                    category = Vst3StringHelper.ReadAscii(ciw.category, 32);
                    name = Vst3StringHelper.ReadUtf16(ciw.name, 64);
                    subCategories = Vst3StringHelper.ReadAscii(ciw.subCategories, 128);
                    string v = Vst3StringHelper.ReadUtf16(ciw.vendor, 64);
                    if (!string.IsNullOrEmpty(v)) vendor = v;
                    version = Vst3StringHelper.ReadUtf16(ciw.version, 64);
                    sdkVersion = Vst3StringHelper.ReadUtf16(ciw.sdkVersion, 64);
                } else if (mod.Factory2 != null) {
                    VstPClassInfo2 ci2 = default;
                    if (VstComCall.GetClassInfo2(mod.Factory2, i, &ci2) != Vst3Constants.kResultOk) continue;
                    cid = ci2.cid;
                    category = Vst3StringHelper.ReadAscii(ci2.category, 32);
                    name = Vst3StringHelper.ReadAscii(ci2.name, 64);
                    subCategories = Vst3StringHelper.ReadAscii(ci2.subCategories, 128);
                    string v = Vst3StringHelper.ReadAscii(ci2.vendor, 64);
                    if (!string.IsNullOrEmpty(v)) vendor = v;
                    version = Vst3StringHelper.ReadAscii(ci2.version, 64);
                    sdkVersion = Vst3StringHelper.ReadAscii(ci2.sdkVersion, 64);
                } else {
                    VstPClassInfo ci = default;
                    if (VstComCall.GetClassInfo(mod.Factory, i, &ci) != Vst3Constants.kResultOk) continue;
                    cid = ci.cid;
                    category = Vst3StringHelper.ReadAscii(ci.category, 32);
                    name = Vst3StringHelper.ReadAscii(ci.name, 64);
                }

                if (category != "Audio Module Class") continue;

                var dto = new Vst3PluginClassInfoDto {
                    PluginId = cid.ToCanonicalHex(),
                    Name = name,
                    Vendor = vendor,
                    Version = version,
                    SdkVersion = sdkVersion,
                    Category = category,
                    SubCategories = subCategories,
                    BundlePath = bundlePath,
                    BinaryPath = binaryPath
                };

                try {
                    using (var inst = LoadedVst3PluginInstance.Instantiate(mod, cid, hostApp, compHandler, dto.Warnings)) {
                        PopulateInstanceMetadata(inst, dto);
                    }
                } catch (Exception ex) {
                    dto.Kind = InferKindFromSubCategories(subCategories);
                    dto.Warnings.Add("instantiate_warning:" + ex.Message);
                }
                list.Add(dto);
            }
        }
        return list;
    }

    private static string InferKindFromSubCategories(string sub) {
        if (string.IsNullOrEmpty(sub)) return "other";
        var parts = sub.Split('|', StringSplitOptions.RemoveEmptyEntries);
        if (parts.Any(p => p.Equals("Instrument", StringComparison.OrdinalIgnoreCase))) return "instrument";
        if (parts.Any(p => p.Equals("Fx", StringComparison.OrdinalIgnoreCase))) return "effect";
        return "other";
    }

    private static void PopulateInstanceMetadata(LoadedVst3PluginInstance inst, Vst3PluginClassInfoDto dto) {
        dto.SingleComponent = inst.IsSingleComponent;
        dto.ControllerCid = inst.ControllerCid.ToCanonicalHex();
        dto.AudioInputs = ReadBuses(inst.Component, Vst3Constants.kAudio, Vst3Constants.kInput);
        dto.AudioOutputs = ReadBuses(inst.Component, Vst3Constants.kAudio, Vst3Constants.kOutput);
        dto.EventInputs = ReadBuses(inst.Component, Vst3Constants.kEvent, Vst3Constants.kInput);
        dto.EventOutputs = ReadBuses(inst.Component, Vst3Constants.kEvent, Vst3Constants.kOutput);

        string subKind = InferKindFromSubCategories(dto.SubCategories);
        if (subKind != "other") {
            dto.Kind = subKind;
        } else if (dto.EventInputs.Count > 0 && dto.AudioOutputs.Count > 0 && dto.AudioInputs.Count == 0) {
            dto.Kind = "instrument";
        } else if (dto.AudioInputs.Count > 0 && dto.AudioOutputs.Count > 0) {
            dto.Kind = "effect";
        } else {
            dto.Kind = "other";
        }

        dto.SupportsSample32 = VstComCall.CanProcessSampleSize(inst.AudioProcessor, Vst3Constants.kSample32) == Vst3Constants.kResultOk;
        dto.SupportsSample64 = VstComCall.CanProcessSampleSize(inst.AudioProcessor, Vst3Constants.kSample64) == Vst3Constants.kResultOk;

        VstProcessSetup offlineSetup = new VstProcessSetup {
            processMode = Vst3Constants.kOffline,
            symbolicSampleSize = Vst3Constants.kSample32,
            maxSamplesPerBlock = 512,
            sampleRate = 48000.0
        };
        dto.SupportsOfflineProcessing = VstComCall.SetupProcessing(inst.AudioProcessor, &offlineSetup) == Vst3Constants.kResultOk;
        dto.LatencySamples = VstComCall.GetLatencySamples(inst.AudioProcessor);
        dto.TailSamples = VstComCall.GetTailSamples(inst.AudioProcessor);

        bool hasProgChangeParam = false;
        int automatableCount = 0;
        if (inst.Controller != null) {
            int pCount = VstComCall.GetParameterCount(inst.Controller);
            for (int p = 0; p < pCount; p++) {
                VstParameterInfo pi = default;
                if (VstComCall.GetParameterInfo(inst.Controller, p, &pi) != Vst3Constants.kResultOk) continue;
                bool canAuto = (pi.flags & Vst3Constants.kCanAutomate) != 0;
                bool isRo = (pi.flags & Vst3Constants.kIsReadOnly) != 0;
                bool isPc = (pi.flags & Vst3Constants.kIsProgramChange) != 0;
                bool isBp = (pi.flags & Vst3Constants.kIsBypass) != 0;
                if (canAuto && !isRo) automatableCount++;
                if (isPc) hasProgChangeParam = true;
                dto.Parameters.Add(new ParameterSummaryDto {
                    Id = pi.id,
                    Title = Vst3StringHelper.ReadUtf16(pi.title, 128),
                    ShortTitle = Vst3StringHelper.ReadUtf16(pi.shortTitle, 128),
                    Units = Vst3StringHelper.ReadUtf16(pi.units, 128),
                    StepCount = pi.stepCount,
                    DefaultNormalized = Math.Round(pi.defaultNormalizedValue, 6),
                    UnitId = pi.unitId,
                    CanAutomate = canAuto,
                    IsReadOnly = isRo,
                    IsProgramChange = isPc,
                    IsBypass = isBp
                });
            }
        }

        if (inst.KeyswitchCtrl != null) {
            int ksCount = VstComCall.GetKeyswitchCount(inst.KeyswitchCtrl, 0, 0);
            for (int k = 0; k < ksCount; k++) {
                VstKeyswitchInfo ksi = default;
                if (VstComCall.GetKeyswitchInfo(inst.KeyswitchCtrl, 0, 0, k, &ksi) == Vst3Constants.kResultOk) {
                    dto.Keyswitches.Add(new KeyswitchSummaryDto {
                        Title = Vst3StringHelper.ReadUtf16(ksi.title, 128),
                        KeyswitchMin = ksi.keyswitchMin,
                        KeyswitchMax = ksi.keyswitchMax,
                        UnitId = ksi.unitId
                    });
                }
            }
        }

        if (inst.UnitInfo != null) {
            int plCount = VstComCall.GetProgramListCount(inst.UnitInfo);
            ushort* nameBuf = stackalloc ushort[128];
            for (int l = 0; l < plCount; l++) {
                VstProgramListInfo pli = default;
                if (VstComCall.GetProgramListInfo(inst.UnitInfo, l, &pli) != Vst3Constants.kResultOk) continue;
                var plDto = new ProgramListSummaryDto {
                    ListId = pli.id,
                    Name = Vst3StringHelper.ReadUtf16(pli.name, 128),
                    ProgramCount = pli.programCount
                };
                int maxNames = Math.Min(pli.programCount, 256);
                for (int pi = 0; pi < maxNames; pi++) {
                    nameBuf[0] = 0;
                    if (VstComCall.GetProgramName(inst.UnitInfo, pli.id, pi, nameBuf) == Vst3Constants.kResultOk) {
                        plDto.Programs.Add(Vst3StringHelper.ReadUtf16(nameBuf, 128));
                    }
                }
                dto.ProgramLists.Add(plDto);
            }
        }

        bool hasEventIn = dto.EventInputs.Count > 0;
        dto.SupportedControls = new SupportedControlsDto {
            NoteOnOff = hasEventIn,
            Velocity = hasEventIn,
            PolyPressure = hasEventIn,
            PitchBend = HasMidiMapping(inst.MidiMapping, Vst3Constants.kPitchBend),
            Aftertouch = HasMidiMapping(inst.MidiMapping, Vst3Constants.kAfterTouch),
            ModulationCc1 = HasMidiMapping(inst.MidiMapping, Vst3Constants.kCtrlModWheel),
            VolumeCc7 = HasMidiMapping(inst.MidiMapping, Vst3Constants.kCtrlVolume),
            PanCc10 = HasMidiMapping(inst.MidiMapping, Vst3Constants.kCtrlPan),
            ExpressionCc11 = HasMidiMapping(inst.MidiMapping, Vst3Constants.kCtrlExpression),
            SustainCc64 = HasMidiMapping(inst.MidiMapping, Vst3Constants.kCtrlSustainOnOff),
            ProgramChange = hasProgChangeParam || HasMidiMapping(inst.MidiMapping, Vst3Constants.kCtrlProgramChange),
            KeyswitchDeclared = dto.Keyswitches.Count > 0,
            ParameterAutomation = automatableCount > 0
        };
    }

    private static bool HasMidiMapping(void* mm, short ctrlNum) {
        if (mm == null) return false;
        return VstComCall.GetMidiControllerAssignment(mm, 0, 0, ctrlNum, out _) == Vst3Constants.kResultOk;
    }

    private static List<BusSummaryDto> ReadBuses(void* comp, int mediaType, int dir) {
        var list = new List<BusSummaryDto>();
        int count = VstComCall.GetBusCount(comp, mediaType, dir);
        for (int i = 0; i < count; i++) {
            VstBusInfo bi = default;
            if (VstComCall.GetBusInfo(comp, mediaType, dir, i, &bi) == Vst3Constants.kResultOk) {
                list.Add(new BusSummaryDto {
                    Index = i,
                    Name = Vst3StringHelper.ReadUtf16(bi.name, 128),
                    ChannelCount = bi.channelCount,
                    BusType = bi.busType == Vst3Constants.kAux ? "aux" : "main",
                    DefaultActive = (bi.flags & Vst3Constants.kDefaultActive) != 0
                });
            }
        }
        return list;
    }

    public static List<PresetEntryDto> CollectPresetsForPlugin(Vst3PluginClassInfoDto pluginInfo, IEnumerable<string> extraPresetDirs) {
        var presets = new List<PresetEntryDto>();
        if (pluginInfo.ProgramLists != null) {
            foreach (var pl in pluginInfo.ProgramLists) {
                for (int i = 0; i < pl.Programs.Count; i++) {
                    presets.Add(new PresetEntryDto {
                        Source = "program_list",
                        Name = pl.Programs[i],
                        ProgramListId = pl.ListId,
                        ProgramIndex = i
                    });
                }
            }
        }

        foreach (var dir in Vst3ModuleDiscovery.DefaultPresetDirs(extraPresetDirs)) {
            if (!Directory.Exists(dir)) continue;
            try {
                foreach (var f in Directory.GetFiles(dir, "*.vstpreset", SearchOption.AllDirectories)) {
                    try {
                        var parsed = VstPresetBinary.Read(f);
                        if (string.Equals(parsed.ClassIdHex, pluginInfo.PluginId, StringComparison.OrdinalIgnoreCase)) {
                            presets.Add(new PresetEntryDto {
                                Source = "vstpreset_file",
                                Name = Path.GetFileNameWithoutExtension(f),
                                PresetPath = Path.GetFullPath(f)
                            });
                        }
                    } catch {}
                }
            } catch {}
        }
        return presets;
    }

    private struct ScheduledEventItem {
        public long SampleFrame;
        public int Priority; // 0 = NoteOff, 1 = KeyswitchOn, 2 = ParamChange, 3 = PolyPressure, 4 = NoteOn, 5 = KeyswitchOff
        public ushort EventType;
        public short Channel;
        public short Pitch;
        public float VelocityOrPressure;
        public float TuningCents;
        public int LengthSamples;
        public int NoteId;
        public double PpqPos;
        public bool IsParam;
        public uint ParamId;
        public double ParamVal;
    }

    public static RenderExecutionReportDto RenderJobInProcess(
        InstrumentRenderJobSpec job,
        string outputWavPath,
        string activeDesktopLabel) {
        var sw = Stopwatch.StartNew();
        var proc = Process.GetCurrentProcess();
        TimeSpan cpuStart = proc.TotalProcessorTime;
        var alerts = new List<string>();
        bool stopAlerts = false;
        DesktopIsolation.StartIsolatedModalAlertGuard(alerts, () => stopAlerts);

        var rep = new RenderExecutionReportDto {
            PluginId = job.PluginId,
            OutputWavPath = Path.GetFullPath(outputWavPath),
            SampleRate = job.SampleRate > 0 ? job.SampleRate : 48000,
            Desktop = activeDesktopLabel
        };

        try {
            if (!VstTuid.TryFromCanonicalHex(job.PluginId, out VstTuid targetCid)) {
                rep.Status = "failed";
                rep.ReasonCode = "invalid_plugin_id";
                rep.Reason = "plugin_id must be a valid 32-character hexadecimal VST3 Class ID.";
                return rep;
            }

            // Locate binary strictly from discovered modules in allowed search directories
            string matchedBundle = null;
            string matchedBinary = null;
            string matchedName = null;
            using (var scanHostApp = new HostApplicationCom()) {
                foreach (var (bundlePath, binPath) in Vst3ModuleDiscovery.FindVst3Binaries(job.SearchDirs)) {
                    try {
                        using (var m = new LoadedVst3Module(bundlePath, binPath, scanHostApp)) {
                            int n = VstComCall.CountClasses(m.Factory);
                            for (int i = 0; i < n; i++) {
                                VstPClassInfo ci = default;
                                if (VstComCall.GetClassInfo(m.Factory, i, &ci) != Vst3Constants.kResultOk) continue;
                                string cat = Vst3StringHelper.ReadAscii(ci.category, 32);
                                if (cat != "Audio Module Class") continue;
                                if (ci.cid.EqualsUid(targetCid)) {
                                    matchedBundle = bundlePath;
                                    matchedBinary = binPath;
                                    matchedName = Vst3StringHelper.ReadAscii(ci.name, 64);
                                    break;
                                }
                            }
                        }
                    } catch {}
                    if (matchedBinary != null) break;
                }
            }

            if (matchedBinary == null) {
                rep.Status = "failed";
                rep.ReasonCode = "plugin_not_found";
                rep.Reason = "Registered VST3 Audio Module Class '" + job.PluginId + "' was not found in allowed search directories.";
                return rep;
            }
            rep.PluginName = matchedName;

            int sr = rep.SampleRate;
            int blockSize = Math.Max(64, Math.Min(4096, job.BlockSize > 0 ? job.BlockSize : 512));
            LoopUnroller.UnrollInPlace(job);
            var tempoMap = new PiecewiseTempoMap(job.Ppq, job.Bpm, job.TempoMap, job.TimeSignature);

            using (var hostApp = new HostApplicationCom())
            using (var compHandler = new ComponentHandlerCom())
            using (var mod = new LoadedVst3Module(matchedBundle, matchedBinary, hostApp))
            using (var inst = LoadedVst3PluginInstance.Instantiate(mod, targetCid, hostApp, compHandler, rep.Warnings)) {
                var dtoMeta = new Vst3PluginClassInfoDto { PluginId = job.PluginId, Name = matchedName, SubCategories = "" };
                PopulateInstanceMetadata(inst, dtoMeta);
                if (dtoMeta.AudioOutputs.Count == 0 || dtoMeta.AudioOutputs[0].ChannelCount == 0) {
                    rep.Status = "failed";
                    rep.ReasonCode = "no_audio_output_bus";
                    rep.Reason = "Plugin '" + matchedName + "' has no audio output channels.";
                    return rep;
                }

                // 1. Apply Preset / Component & Controller State
                if (!string.IsNullOrWhiteSpace(job.PresetPath)) {
                    if (!File.Exists(job.PresetPath)) {
                        rep.Status = "failed";
                        rep.ReasonCode = "preset_file_missing";
                        rep.Reason = "Preset file not found: " + job.PresetPath;
                        return rep;
                    }
                    var preset = VstPresetBinary.Read(job.PresetPath);
                    if (!string.Equals(preset.ClassIdHex, job.PluginId, StringComparison.OrdinalIgnoreCase)) {
                        rep.Status = "failed";
                        rep.ReasonCode = "preset_class_id_mismatch";
                        rep.Reason = ".vstpreset Class ID (" + preset.ClassIdHex + ") does not match plugin (" + job.PluginId + ").";
                        return rep;
                    }
                    ApplyStateChunks(inst, preset.ComponentState, preset.ControllerState, rep.Warnings);
                } else if (!string.IsNullOrWhiteSpace(job.ComponentStateBase64) || !string.IsNullOrWhiteSpace(job.ControllerStateBase64)) {
                    byte[] cBytes = !string.IsNullOrWhiteSpace(job.ComponentStateBase64) ? Convert.FromBase64String(job.ComponentStateBase64) : null;
                    byte[] eBytes = !string.IsNullOrWhiteSpace(job.ControllerStateBase64) ? Convert.FromBase64String(job.ControllerStateBase64) : null;
                    ApplyStateChunks(inst, cBytes, eBytes, rep.Warnings);
                }

                // Build Parameter & IMidiMapping Lookup Tables
                var knownParams = new Dictionary<uint, ParameterSummaryDto>();
                ParameterSummaryDto progChangeParam = null;
                foreach (var p in dtoMeta.Parameters) {
                    knownParams[p.Id] = p;
                    if (p.IsProgramChange && progChangeParam == null) progChangeParam = p;
                }

                var initialParamChanges = new List<(uint ParamId, double Val)>();
                if (job.InitialProgram.HasValue) {
                    if (TryResolveProgramChange(inst, progChangeParam, 0, job.InitialProgram.Value, out uint pcPid, out double pcNorm)) {
                        if (inst.Controller != null) VstComCall.SetParamNormalized(inst.Controller, pcPid, pcNorm);
                        initialParamChanges.Add((pcPid, pcNorm));
                    } else {
                        if (!RecordUnsupportedControl(job.StrictControls, rep, "unsupported_program_change")) return rep;
                    }
                }

                if (job.InitialParams != null) {
                    foreach (var ip in job.InitialParams) {
                        if (!knownParams.ContainsKey(ip.ParamId)) {
                            if (!RecordUnsupportedControl(job.StrictControls, rep, "unknown_initial_param_id:" + ip.ParamId)) return rep;
                            continue;
                        }
                        double v = Math.Max(0.0, Math.Min(1.0, ip.NormalizedValue));
                        if (inst.Controller != null) VstComCall.SetParamNormalized(inst.Controller, ip.ParamId, v);
                        initialParamChanges.Add((ip.ParamId, v));
                    }
                }

                DesktopIsolation.PumpWin32Messages(40);

                if (!string.IsNullOrWhiteSpace(job.SaveStatePresetPath)) {
                    byte[] savedComp = null;
                    byte[] savedCont = null;
                    using (var cs = new MemoryBStreamCom()) {
                        if (VstComCall.ComponentGetState(inst.Component, cs.Ptr) == Vst3Constants.kResultOk) savedComp = cs.ToArray();
                    }
                    if (inst.Controller != null && !inst.IsSingleComponent) {
                        using (var es = new MemoryBStreamCom()) {
                            if (VstComCall.ControllerGetState(inst.Controller, es.Ptr) == Vst3Constants.kResultOk) savedCont = es.ToArray();
                        }
                    }
                    VstPresetBinary.Write(job.SaveStatePresetPath, job.PluginId, savedComp, savedCont);
                }

                // 2. Schedule All Musical & Control Events onto Exact Sample Frames
                var scheduled = new List<ScheduledEventItem>();
                long maxScoreTick = 0L;
                int nextAutoNoteId = 1;

                if (job.Keyswitches != null) {
                    foreach (var ks in job.Keyswitches) {
                        long onFrame = tempoMap.TickToSampleFrame(ks.Tick, sr);
                        long offFrame = Math.Max(onFrame + 1, tempoMap.TickToSampleFrame(ks.Tick + Math.Max(10L, ks.DurationTicks), sr));
                        double ppqOn = ks.Tick / (double)tempoMap.Ppq;
                        double ppqOff = (ks.Tick + Math.Max(10L, ks.DurationTicks)) / (double)tempoMap.Ppq;
                        int nid = nextAutoNoteId++;
                        scheduled.Add(new ScheduledEventItem {
                            SampleFrame = onFrame, Priority = 1, EventType = Vst3Constants.kNoteOnEvent,
                            Channel = (short)ClampInt(ks.Channel, 0, 15), Pitch = (short)ClampInt(ks.Pitch, 0, 127),
                            VelocityOrPressure = ClampInt(ks.Velocity, 1, 127) / 127.0f,
                            LengthSamples = (int)Math.Min(int.MaxValue, offFrame - onFrame), NoteId = nid, PpqPos = ppqOn
                        });
                        scheduled.Add(new ScheduledEventItem {
                            SampleFrame = offFrame, Priority = 5, EventType = Vst3Constants.kNoteOffEvent,
                            Channel = (short)ClampInt(ks.Channel, 0, 15), Pitch = (short)ClampInt(ks.Pitch, 0, 127),
                            VelocityOrPressure = 0f, NoteId = nid, PpqPos = ppqOff
                        });
                        if (ks.Tick + ks.DurationTicks > maxScoreTick) maxScoreTick = ks.Tick + ks.DurationTicks;
                    }
                }

                if (job.Notes != null) {
                    foreach (var n in job.Notes) {
                        if (n.DurationTicks <= 0) continue;
                        long endTick = n.StartTick + n.DurationTicks;
                        if (endTick > maxScoreTick) maxScoreTick = endTick;
                        long onFrame = tempoMap.TickToSampleFrame(n.StartTick, sr);
                        long offFrame = Math.Max(onFrame + 1, tempoMap.TickToSampleFrame(endTick, sr));
                        int nid = n.NoteId >= 0 ? n.NoteId : nextAutoNoteId++;
                        short ch = (short)ClampInt(n.Channel, 0, 15);
                        short pitch = (short)ClampInt(n.Pitch, 0, 127);
                        float vel = ClampInt(n.Velocity, 1, 127) / 127.0f;

                        scheduled.Add(new ScheduledEventItem {
                            SampleFrame = onFrame, Priority = 4, EventType = Vst3Constants.kNoteOnEvent,
                            Channel = ch, Pitch = pitch, VelocityOrPressure = vel, TuningCents = n.TuningCents,
                            LengthSamples = (int)Math.Min(int.MaxValue, offFrame - onFrame), NoteId = nid,
                            PpqPos = n.StartTick / (double)tempoMap.Ppq
                        });
                        scheduled.Add(new ScheduledEventItem {
                            SampleFrame = offFrame, Priority = 0, EventType = Vst3Constants.kNoteOffEvent,
                            Channel = ch, Pitch = pitch, VelocityOrPressure = 0f, TuningCents = n.TuningCents,
                            NoteId = nid, PpqPos = endTick / (double)tempoMap.Ppq
                        });
                    }
                }

                if (job.PolyPressure != null && job.PolyPressure.Count > 0) {
                    if (!dtoMeta.SupportedControls.PolyPressure) {
                        if (!RecordUnsupportedControl(job.StrictControls, rep, "unsupported_poly_pressure")) return rep;
                    } else {
                        foreach (var pp in job.PolyPressure) {
                            if (pp.Tick > maxScoreTick) maxScoreTick = pp.Tick;
                            scheduled.Add(new ScheduledEventItem {
                                SampleFrame = tempoMap.TickToSampleFrame(pp.Tick, sr), Priority = 3,
                                EventType = Vst3Constants.kPolyPressureEvent,
                                Channel = (short)ClampInt(pp.Channel, 0, 15), Pitch = (short)ClampInt(pp.Pitch, 0, 127),
                                VelocityOrPressure = ClampInt(pp.Pressure, 0, 127) / 127.0f, NoteId = pp.NoteId,
                                PpqPos = pp.Tick / (double)tempoMap.Ppq
                            });
                        }
                    }
                }

                if (job.MidiCc != null) {
                    foreach (var cc in job.MidiCc) {
                        if (cc.Tick > maxScoreTick) maxScoreTick = cc.Tick;
                        short ch = (short)ClampInt(cc.Channel, 0, 15);
                        short ccNum = (short)ClampInt(cc.Cc, 0, 127);
                        if (inst.MidiMapping != null &&
                            VstComCall.GetMidiControllerAssignment(inst.MidiMapping, 0, ch, ccNum, out uint pid) == Vst3Constants.kResultOk) {
                            scheduled.Add(new ScheduledEventItem {
                                SampleFrame = tempoMap.TickToSampleFrame(cc.Tick, sr), Priority = 2,
                                IsParam = true, ParamId = pid, ParamVal = ClampInt(cc.Value, 0, 127) / 127.0
                            });
                        } else {
                            if (!RecordUnsupportedControl(job.StrictControls, rep, "unsupported_midi_cc:CC" + ccNum)) return rep;
                        }
                    }
                }

                if (job.PitchBends != null) {
                    foreach (var pb in job.PitchBends) {
                        if (pb.Tick > maxScoreTick) maxScoreTick = pb.Tick;
                        short ch = (short)ClampInt(pb.Channel, 0, 15);
                        if (inst.MidiMapping != null &&
                            VstComCall.GetMidiControllerAssignment(inst.MidiMapping, 0, ch, Vst3Constants.kPitchBend, out uint pid) == Vst3Constants.kResultOk) {
                            double norm = Math.Max(0.0, Math.Min(1.0, (pb.Value + 8192.0) / 16383.0));
                            scheduled.Add(new ScheduledEventItem {
                                SampleFrame = tempoMap.TickToSampleFrame(pb.Tick, sr), Priority = 2,
                                IsParam = true, ParamId = pid, ParamVal = norm
                            });
                        } else {
                            if (!RecordUnsupportedControl(job.StrictControls, rep, "unsupported_pitch_bend")) return rep;
                        }
                    }
                }

                if (job.Aftertouch != null) {
                    foreach (var at in job.Aftertouch) {
                        if (at.Tick > maxScoreTick) maxScoreTick = at.Tick;
                        short ch = (short)ClampInt(at.Channel, 0, 15);
                        if (inst.MidiMapping != null &&
                            VstComCall.GetMidiControllerAssignment(inst.MidiMapping, 0, ch, Vst3Constants.kAfterTouch, out uint pid) == Vst3Constants.kResultOk) {
                            scheduled.Add(new ScheduledEventItem {
                                SampleFrame = tempoMap.TickToSampleFrame(at.Tick, sr), Priority = 2,
                                IsParam = true, ParamId = pid, ParamVal = ClampInt(at.Pressure, 0, 127) / 127.0
                            });
                        } else {
                            if (!RecordUnsupportedControl(job.StrictControls, rep, "unsupported_aftertouch")) return rep;
                        }
                    }
                }

                if (job.ProgramChanges != null) {
                    foreach (var pc in job.ProgramChanges) {
                        if (pc.Tick > maxScoreTick) maxScoreTick = pc.Tick;
                        if (TryResolveProgramChange(inst, progChangeParam, (short)ClampInt(pc.Channel, 0, 15), pc.Program, out uint pid, out double norm)) {
                            scheduled.Add(new ScheduledEventItem {
                                SampleFrame = tempoMap.TickToSampleFrame(pc.Tick, sr), Priority = 2,
                                IsParam = true, ParamId = pid, ParamVal = norm
                            });
                        } else {
                            if (!RecordUnsupportedControl(job.StrictControls, rep, "unsupported_program_change")) return rep;
                        }
                    }
                }

                if (job.ParameterAutomation != null) {
                    foreach (var pa in job.ParameterAutomation) {
                        if (pa.Tick > maxScoreTick) maxScoreTick = pa.Tick;
                        if (!knownParams.TryGetValue(pa.ParamId, out var pmeta)) {
                            if (!RecordUnsupportedControl(job.StrictControls, rep, "unknown_param_id:" + pa.ParamId)) return rep;
                            continue;
                        }
                        if (pmeta.IsReadOnly) {
                            if (!RecordUnsupportedControl(job.StrictControls, rep, "readonly_param_id:" + pa.ParamId)) return rep;
                            continue;
                        }
                        scheduled.Add(new ScheduledEventItem {
                            SampleFrame = tempoMap.TickToSampleFrame(pa.Tick, sr), Priority = 2,
                            IsParam = true, ParamId = pa.ParamId, ParamVal = Math.Max(0.0, Math.Min(1.0, pa.NormalizedValue))
                        });
                    }
                }

                foreach (var (pid, val) in initialParamChanges) {
                    scheduled.Add(new ScheduledEventItem {
                        SampleFrame = 0L, Priority = 1, IsParam = true, ParamId = pid, ParamVal = val
                    });
                }

                scheduled.Sort((a, b) => {
                    int c = a.SampleFrame.CompareTo(b.SampleFrame);
                    if (c != 0) return c;
                    return a.Priority.CompareTo(b.Priority);
                });

                // 3. Configure Buses & Processing Mode
                int numOutBuses = job.ExportAuxBuses ? dtoMeta.AudioOutputs.Count : 1;
                var activeOutChannelCounts = new int[numOutBuses];
                var outSpeakerArrs = stackalloc ulong[numOutBuses];
                for (int b = 0; b < numOutBuses; b++) {
                    int chCnt = Math.Max(1, Math.Min(2, dtoMeta.AudioOutputs[b].ChannelCount));
                    activeOutChannelCounts[b] = dtoMeta.AudioOutputs[b].ChannelCount;
                    outSpeakerArrs[b] = chCnt == 1 ? Vst3Constants.kSpeakerMono : Vst3Constants.kSpeakerStereo;
                }
                VstComCall.SetBusArrangements(inst.AudioProcessor, null, 0, outSpeakerArrs, numOutBuses);

                for (int b = 0; b < dtoMeta.AudioOutputs.Count; b++) {
                    VstComCall.ActivateBus(inst.Component, Vst3Constants.kAudio, Vst3Constants.kOutput, b, (byte)(b < numOutBuses ? 1 : 0));
                }
                for (int e = 0; e < dtoMeta.EventInputs.Count; e++) {
                    VstComCall.ActivateBus(inst.Component, Vst3Constants.kEvent, Vst3Constants.kInput, e, (byte)(e == 0 ? 1 : 0));
                }

                int chosenMode = Vst3Constants.kOffline;
                VstProcessSetup setup = new VstProcessSetup {
                    processMode = Vst3Constants.kOffline,
                    symbolicSampleSize = Vst3Constants.kSample32,
                    maxSamplesPerBlock = blockSize,
                    sampleRate = sr
                };
                if (VstComCall.SetupProcessing(inst.AudioProcessor, &setup) != Vst3Constants.kResultOk) {
                    chosenMode = Vst3Constants.kRealtime;
                    setup.processMode = Vst3Constants.kRealtime;
                    int rhr = VstComCall.SetupProcessing(inst.AudioProcessor, &setup);
                    if (rhr != Vst3Constants.kResultOk) {
                        rep.Status = "failed";
                        rep.ReasonCode = "setup_processing_failed";
                        rep.Reason = "IAudioProcessor.setupProcessing failed (hr=0x" + rhr.ToString("X8") + ").";
                        return rep;
                    }
                    rep.Warnings.Add("offline_mode_fallback_to_realtime");
                }
                rep.ProcessMode = chosenMode == Vst3Constants.kOffline ? "kOffline" : "kRealtime";

                if (VstComCall.SetActive(inst.Component, 1) != Vst3Constants.kResultOk) {
                    rep.Status = "failed";
                    rep.ReasonCode = "set_active_failed";
                    rep.Reason = "IComponent.setActive(true) failed.";
                    return rep;
                }
                inst.Active = true;
                VstComCall.SetProcessing(inst.AudioProcessor, 1);
                inst.Processing = true;

                // Allocate native block buffers for all active output buses
                var nativeBusArray = (VstAudioBusBuffers*)NativeMemory.AllocZeroed((nuint)numOutBuses, (nuint)sizeof(VstAudioBusBuffers));
                var busChannelPtrArrays = new float**[numOutBuses];
                var busChannelSampleBufs = new float*[numOutBuses][];
                for (int b = 0; b < numOutBuses; b++) {
                    int chCnt = Math.Max(1, dtoMeta.AudioOutputs[b].ChannelCount);
                    busChannelPtrArrays[b] = (float**)NativeMemory.AllocZeroed((nuint)chCnt, (nuint)sizeof(float*));
                    busChannelSampleBufs[b] = new float*[chCnt];
                    for (int c = 0; c < chCnt; c++) {
                        busChannelSampleBufs[b][c] = (float*)NativeMemory.AllocZeroed((nuint)blockSize, sizeof(float));
                        busChannelPtrArrays[b][c] = busChannelSampleBufs[b][c];
                    }
                    nativeBusArray[b].numChannels = chCnt;
                    nativeBusArray[b].silenceFlags = 0;
                    nativeBusArray[b].channelBuffers32 = busChannelPtrArrays[b];
                }

                try {
                    using (var eventList = new HostEventListCom())
                    using (var paramChanges = new HostParameterChangesCom()) {
                        // Optional warmup pass for async sample preload, followed by clean DSP reset
                        if (job.WarmupBlocks > 0) {
                            VstProcessContext warmCtx = new VstProcessContext {
                                state = Vst3Constants.kTempoValid | Vst3Constants.kTimeSigValid,
                                sampleRate = sr,
                                tempo = job.Bpm > 0 ? job.Bpm : 120.0,
                                timeSigNumerator = tempoMap.Numerator,
                                timeSigDenominator = tempoMap.Denominator
                            };
                            for (int wb = 0; wb < job.WarmupBlocks; wb++) {
                                eventList.Clear();
                                paramChanges.Clear();
                                VstProcessData wpd = new VstProcessData {
                                    processMode = chosenMode,
                                    symbolicSampleSize = Vst3Constants.kSample32,
                                    numSamples = blockSize,
                                    numInputs = 0,
                                    numOutputs = numOutBuses,
                                    inputs = null,
                                    outputs = nativeBusArray,
                                    inputParameterChanges = paramChanges.Ptr,
                                    outputParameterChanges = null,
                                    inputEvents = eventList.Ptr,
                                    outputEvents = null,
                                    processContext = &warmCtx
                                };
                                VstComCall.Process(inst.AudioProcessor, &wpd);
                            }
                            DesktopIsolation.PumpWin32Messages(15);
                            VstComCall.SetProcessing(inst.AudioProcessor, 0);
                            VstComCall.SetActive(inst.Component, 0);
                            VstComCall.SetActive(inst.Component, 1);
                            VstComCall.SetProcessing(inst.AudioProcessor, 1);
                        }

                        uint latencySamples = VstComCall.GetLatencySamples(inst.AudioProcessor);
                        rep.LatencyCompensatedSamples = latencySamples;

                        double scoreEndSec = Math.Max(job.MinDurationSec, tempoMap.TickToSec(maxScoreTick));
                        long scoreEndFrames = Math.Max(blockSize, (long)Math.Ceiling(scoreEndSec * sr));
                        long minTailFrames = Math.Max(0L, (long)Math.Round(Math.Max(0.0, job.MinTailSec) * sr));
                        long maxTailFrames = Math.Max(minTailFrames, (long)Math.Round(Math.Max(job.MinTailSec, job.MaxTailSec) * sr));

                        uint pluginTail = VstComCall.GetTailSamples(inst.AudioProcessor);
                        if (pluginTail > 0 && pluginTail < 0xFFFFFFFFu) {
                            long pt = pluginTail;
                            if (pt > minTailFrames && pt <= sr * 15L) {
                                maxTailFrames = Math.Max(maxTailFrames, pt);
                            }
                        }

                        long maxTotalRawFrames = scoreEndFrames + latencySamples + maxTailFrames;
                        if (maxTotalRawFrames > sr * 900L) {
                            throw new InvalidOperationException("Requested render duration exceeds 900-second safety cap.");
                        }
                        int allocFrames = (int)maxTotalRawFrames + blockSize;

                        var capturedL = new float[numOutBuses][];
                        var capturedR = new float[numOutBuses][];
                        for (int b = 0; b < numOutBuses; b++) {
                            capturedL[b] = new float[allocFrames];
                            capturedR[b] = new float[allocFrames];
                        }

                        double silenceLinThresh = Math.Pow(10.0, (job.TailSilenceDbfs < -10 ? job.TailSilenceDbfs : -84.0) / 20.0);
                        int silenceWindowNeeded = Math.Max(blockSize, sr / 4); // 250ms continuous silence
                        int consecutiveSilentFrames = 0;
                        long minRequiredRawFrames = scoreEndFrames + latencySamples + minTailFrames;

                        int evCursor = 0;
                        long curFrame = 0;

                        while (curFrame < maxTotalRawFrames) {
                            int nFrames = (int)Math.Min(blockSize, maxTotalRawFrames - curFrame);
                            long blockEnd = curFrame + nFrames;

                            for (int b = 0; b < numOutBuses; b++) {
                                int chCnt = nativeBusArray[b].numChannels;
                                nativeBusArray[b].silenceFlags = 0;
                                for (int c = 0; c < chCnt; c++) {
                                    new Span<float>(busChannelSampleBufs[b][c], nFrames).Clear();
                                }
                            }

                            eventList.Clear();
                            paramChanges.Clear();

                            while (evCursor < scheduled.Count && scheduled[evCursor].SampleFrame < blockEnd) {
                                var item = scheduled[evCursor++];
                                int offset = (int)Math.Max(0L, Math.Min(nFrames - 1, item.SampleFrame - curFrame));
                                if (item.IsParam) {
                                    var q = paramChanges.GetOrAddQueue(item.ParamId, out _);
                                    q.AddPointDirect(offset, item.ParamVal);
                                } else {
                                    VstEvent ve = default;
                                    ve.busIndex = 0;
                                    ve.sampleOffset = offset;
                                    ve.ppqPosition = item.PpqPos;
                                    ve.flags = 0;
                                    ve.type = item.EventType;
                                    if (item.EventType == Vst3Constants.kNoteOnEvent) {
                                        ve.noteOn = new VstNoteOnEvent {
                                            channel = item.Channel,
                                            pitch = item.Pitch,
                                            tuning = item.TuningCents,
                                            velocity = item.VelocityOrPressure,
                                            length = item.LengthSamples,
                                            noteId = item.NoteId
                                        };
                                    } else if (item.EventType == Vst3Constants.kNoteOffEvent) {
                                        ve.noteOff = new VstNoteOffEvent {
                                            channel = item.Channel,
                                            pitch = item.Pitch,
                                            velocity = item.VelocityOrPressure,
                                            noteId = item.NoteId,
                                            tuning = item.TuningCents
                                        };
                                    } else if (item.EventType == Vst3Constants.kPolyPressureEvent) {
                                        ve.polyPressure = new VstPolyPressureEvent {
                                            channel = item.Channel,
                                            pitch = item.Pitch,
                                            pressure = item.VelocityOrPressure,
                                            noteId = item.NoteId
                                        };
                                    }
                                    eventList.Add(ve);
                                }
                            }

                            double curSec = curFrame / (double)sr;
                            double curQuarters = tempoMap.SecToQuarterNotes(curSec, out double curBpm);
                            double barStartQuarters = tempoMap.QuarterToBarStartQuarter(curQuarters);

                            VstProcessContext pctx = new VstProcessContext {
                                state = Vst3Constants.kPlaying | Vst3Constants.kProjectTimeMusicValid | Vst3Constants.kBarPositionValid |
                                        Vst3Constants.kTempoValid | Vst3Constants.kTimeSigValid,
                                sampleRate = sr,
                                projectTimeSamples = curFrame,
                                continousTimeSamples = curFrame,
                                projectTimeMusic = curQuarters,
                                barPositionMusic = barStartQuarters,
                                tempo = curBpm,
                                timeSigNumerator = tempoMap.Numerator,
                                timeSigDenominator = tempoMap.Denominator
                            };

                            VstProcessData pd = new VstProcessData {
                                processMode = chosenMode,
                                symbolicSampleSize = Vst3Constants.kSample32,
                                numSamples = nFrames,
                                numInputs = 0,
                                numOutputs = numOutBuses,
                                inputs = null,
                                outputs = nativeBusArray,
                                inputParameterChanges = paramChanges.Ptr,
                                outputParameterChanges = null,
                                inputEvents = eventList.Ptr,
                                outputEvents = null,
                                processContext = &pctx
                            };

                            int phr = VstComCall.Process(inst.AudioProcessor, &pd);
                            if (phr != Vst3Constants.kResultOk) {
                                rep.Status = "failed";
                                rep.ReasonCode = "audio_process_failed";
                                rep.Reason = "IAudioProcessor.process returned failure hr=0x" + phr.ToString("X8") + " at frame " + curFrame + ".";
                                return rep;
                            }

                            double blockPeak = 0.0;
                            for (int b = 0; b < numOutBuses; b++) {
                                int chCnt = nativeBusArray[b].numChannels;
                                float* srcL = busChannelSampleBufs[b][0];
                                float* srcR = chCnt >= 2 ? busChannelSampleBufs[b][1] : srcL;
                                var dstL = capturedL[b];
                                var dstR = capturedR[b];
                                int dstBase = (int)curFrame;
                                for (int s = 0; s < nFrames; s++) {
                                    float fl = srcL[s];
                                    float fr = srcR[s];
                                    dstL[dstBase + s] = fl;
                                    dstR[dstBase + s] = fr;
                                    double m = Math.Max(Math.Abs((double)fl), Math.Abs((double)fr));
                                    if (m > blockPeak) blockPeak = m;
                                }
                            }

                            curFrame += nFrames;
                            if (curFrame >= scoreEndFrames + latencySamples) {
                                if (blockPeak < silenceLinThresh) {
                                    consecutiveSilentFrames += nFrames;
                                    if (curFrame >= minRequiredRawFrames && consecutiveSilentFrames >= silenceWindowNeeded) {
                                        break;
                                    }
                                } else {
                                    consecutiveSilentFrames = 0;
                                }
                            }
                        }

                        // Latency compensation trim: drop leading latencySamples frames
                        int trimOffset = (int)Math.Min(curFrame, latencySamples);
                        int finalFrames = (int)Math.Max(0L, curFrame - trimOffset);

                        float[] mainL = new float[finalFrames];
                        float[] mainR = new float[finalFrames];
                        Array.Copy(capturedL[0], trimOffset, mainL, 0, finalFrames);
                        Array.Copy(capturedR[0], trimOffset, mainR, 0, finalFrames);

                        var mainIntegrity = WavWriter24.AnalyzeAndWriteAtomicPcm24Stereo(outputWavPath, mainL, mainR, finalFrames, sr, writeFile: false);
                        rep.RenderedFrames = finalFrames;
                        rep.DurationSec = Math.Round(finalFrames / (double)sr, 4);
                        rep.PeakDbfs = mainIntegrity.PeakDbfs;
                        rep.RmsDbfs = mainIntegrity.RmsDbfs;
                        rep.MaxAbsDcOffset = mainIntegrity.MaxAbsDcOffset;
                        rep.ClippedSamples = mainIntegrity.ClippedSampleCount;
                        rep.NaNOrInfSamples = mainIntegrity.NaNOrInfinityCount;

                        if (mainIntegrity.HasNaNOrInfinity) {
                            rep.Status = "failed";
                            rep.ReasonCode = "nan_or_infinity_detected";
                            rep.Reason = "Plugin output contained " + mainIntegrity.NaNOrInfinityCount + " NaN/Infinity samples; atomic WAV write aborted.";
                            return rep;
                        }

                        bool hasNotes = job.Notes != null && job.Notes.Any(n => n.DurationTicks > 0 && n.Velocity > 0);
                        if (hasNotes && !job.AllowSilent && mainIntegrity.PeakLinear < 1e-6) {
                            rep.Status = "failed";
                            rep.ReasonCode = "silent_output";
                            rep.Reason = "Plugin rendered near-total silence (peak=" + mainIntegrity.PeakDbfs + " dBFS) despite active MIDI notes.";
                            return rep;
                        }

                        WavWriter24.AnalyzeAndWriteAtomicPcm24Stereo(outputWavPath, mainL, mainR, finalFrames, sr, writeFile: true);

                        if (job.ExportAuxBuses && numOutBuses > 1) {
                            string outDir = Path.GetDirectoryName(Path.GetFullPath(outputWavPath)) ?? ".";
                            string stemBase = Path.GetFileNameWithoutExtension(outputWavPath);
                            for (int b = 1; b < numOutBuses; b++) {
                                float[] auxL = new float[finalFrames];
                                float[] auxR = new float[finalFrames];
                                Array.Copy(capturedL[b], trimOffset, auxL, 0, finalFrames);
                                Array.Copy(capturedR[b], trimOffset, auxR, 0, finalFrames);
                                string safeBusName = SanitizeFileToken(dtoMeta.AudioOutputs[b].Name);
                                string auxPath = Path.Combine(outDir, stemBase + "_aux" + b + "_" + safeBusName + ".wav");
                                var auxRep = WavWriter24.AnalyzeAndWriteAtomicPcm24Stereo(auxPath, auxL, auxR, finalFrames, sr, writeFile: true);
                                if (auxRep.HasNaNOrInfinity) {
                                    rep.Status = "failed";
                                    rep.ReasonCode = "aux_nan_or_infinity_detected";
                                    rep.Reason = "Aux bus " + b + " contained NaN/Infinity samples.";
                                    return rep;
                                }
                                rep.AuxOutputs.Add(new AuxBusOutputDto {
                                    BusIndex = b,
                                    BusName = dtoMeta.AudioOutputs[b].Name,
                                    WavPath = auxPath,
                                    PeakDbfs = auxRep.PeakDbfs,
                                    RmsDbfs = auxRep.RmsDbfs
                                });
                            }
                        }
                    }
                } finally {
                    for (int b = 0; b < numOutBuses; b++) {
                        int chCnt = nativeBusArray[b].numChannels;
                        for (int c = 0; c < chCnt; c++) {
                            NativeMemory.Free(busChannelSampleBufs[b][c]);
                        }
                        NativeMemory.Free(busChannelPtrArrays[b]);
                    }
                    NativeMemory.Free(nativeBusArray);
                }
            }

            lock (alerts) {
                foreach (var a in alerts) rep.Warnings.Add("isolated_dialog_captured:" + a);
            }
            rep.Status = "completed";
            rep.ReasonCode = "ok";
            rep.Reason = "VST3 offline render completed and verified.";
            return rep;
        } catch (Exception ex) {
            rep.Status = "failed";
            rep.ReasonCode = "render_exception";
            rep.Reason = ex.Message;
            return rep;
        } finally {
            stopAlerts = true;
            sw.Stop();
            rep.WallTimeMs = sw.ElapsedMilliseconds;
            proc.Refresh();
            rep.CpuTimeMs = Math.Round((proc.TotalProcessorTime - cpuStart).TotalMilliseconds, 2);
            rep.PeakWorkingSetMb = Math.Round(proc.PeakWorkingSet64 / (1024.0 * 1024.0), 2);
        }
    }

    private static void ApplyStateChunks(LoadedVst3PluginInstance inst, byte[] compBytes, byte[] contBytes, List<string> warnings) {
        if (compBytes != null && compBytes.Length > 0) {
            using (var cs = new MemoryBStreamCom(compBytes)) {
                int hr = VstComCall.ComponentSetState(inst.Component, cs.Ptr);
                if (hr != Vst3Constants.kResultOk) {
                    warnings?.Add("component_set_state_hr:0x" + hr.ToString("X8"));
                }
                if (inst.Controller != null) {
                    cs.Rewind();
                    VstComCall.SetComponentState(inst.Controller, cs.Ptr);
                }
            }
        }
        if (contBytes != null && contBytes.Length > 0 && inst.Controller != null && !inst.IsSingleComponent) {
            using (var es = new MemoryBStreamCom(contBytes)) {
                int hr = VstComCall.ControllerSetState(inst.Controller, es.Ptr);
                if (hr != Vst3Constants.kResultOk) {
                    warnings?.Add("controller_set_state_hr:0x" + hr.ToString("X8"));
                }
            }
        }
    }

    private static bool TryResolveProgramChange(LoadedVst3PluginInstance inst, ParameterSummaryDto progParam, short channel, int programIndex, out uint paramId, out double normVal) {
        paramId = 0;
        normVal = 0.0;
        if (progParam != null) {
            paramId = progParam.Id;
            int steps = progParam.StepCount > 0 ? progParam.StepCount : 127;
            normVal = Math.Max(0.0, Math.Min(1.0, programIndex / (double)steps));
            return true;
        }
        if (inst.MidiMapping != null && VstComCall.GetMidiControllerAssignment(inst.MidiMapping, 0, channel, Vst3Constants.kCtrlProgramChange, out paramId) == Vst3Constants.kResultOk) {
            normVal = Math.Max(0.0, Math.Min(1.0, programIndex / 127.0));
            return true;
        }
        return false;
    }

    private static bool RecordUnsupportedControl(bool strict, RenderExecutionReportDto rep, string code) {
        if (strict) {
            rep.Status = "failed";
            rep.ReasonCode = "unsupported_control";
            rep.Reason = "Strict control mode rejected unsupported control: " + code;
            return false;
        }
        if (!rep.Warnings.Contains(code)) rep.Warnings.Add(code);
        return true;
    }

    private static int ClampInt(int val, int lo, int hi) => val < lo ? lo : (val > hi ? hi : val);

    private static string SanitizeFileToken(string s) {
        if (string.IsNullOrWhiteSpace(s)) return "bus";
        var sb = new StringBuilder();
        foreach (char c in s) {
            if (char.IsLetterOrDigit(c) || c == '_' || c == '-') sb.Append(c);
            else if (c == ' ') sb.Append('_');
        }
        return sb.Length > 0 ? sb.ToString() : "bus";
    }
}

}
