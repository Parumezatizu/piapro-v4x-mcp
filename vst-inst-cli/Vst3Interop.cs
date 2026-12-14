using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace PiaproInstCli {

internal static unsafe class Vst3Constants {
    // Windows COM_COMPATIBLE=1 HRESULT tresult codes
    public const int kResultOk          = 0;
    public const int kResultTrue        = 0;
    public const int kResultFalse       = 1;
    public const int kNoInterface       = unchecked((int)0x80004002);
    public const int kInvalidArgument   = unchecked((int)0x80070057);
    public const int kNotImplemented    = unchecked((int)0x80004001);
    public const int kInternalError     = unchecked((int)0x80004005);
    public const int kNotInitialized    = unchecked((int)0x8000FFFF);
    public const int kOutOfMemory       = unchecked((int)0x8007000E);

    // MediaTypes / BusDirections / BusTypes
    public const int kAudio = 0;
    public const int kEvent = 1;
    public const int kInput = 0;
    public const int kOutput = 1;
    public const int kMain = 0;
    public const int kAux = 1;
    public const uint kDefaultActive = 1u << 0;

    // ProcessModes & SymbolicSampleSizes
    public const int kRealtime = 0;
    public const int kPrefetch = 1;
    public const int kOffline  = 2;
    public const int kSample32 = 0;
    public const int kSample64 = 1;

    // SpeakerArrangements
    public const ulong kSpeakerMono   = 1UL << 2; // kMono = 0x4 (Center) or 0x19? In VST3: kMono = 1<<19 (0x80000), kStereo = 1|2 = 3
    public const ulong kSpeakerStereo = 3UL;      // Speaker L (1<<0) | Speaker R (1<<1) = 3

    // ProcessContext state flags
    public const uint kPlaying                = 1u << 1;
    public const uint kProjectTimeMusicValid  = 1u << 9;
    public const uint kBarPositionValid       = 1u << 11;
    public const uint kCycleValid             = 1u << 12;
    public const uint kTempoValid             = 1u << 10;
    public const uint kTimeSigValid           = 1u << 13;
    public const uint kSystemTimeValid        = 1u << 8;

    // EventTypes
    public const ushort kNoteOnEvent       = 0;
    public const ushort kNoteOffEvent      = 1;
    public const ushort kDataEvent         = 2;
    public const ushort kPolyPressureEvent = 3;

    // ParameterInfo flags
    public const int kCanAutomate     = 1 << 0;
    public const int kIsReadOnly      = 1 << 1;
    public const int kIsWrapAround    = 1 << 2;
    public const int kIsList          = 1 << 3;
    public const int kIsHidden        = 1 << 4;
    public const int kIsProgramChange = 1 << 15;
    public const int kIsBypass        = 1 << 16;

    // ControllerNumbers (IMidiMapping)
    public const short kCtrlModWheel      = 1;
    public const short kCtrlVolume        = 7;
    public const short kCtrlPan           = 10;
    public const short kCtrlExpression    = 11;
    public const short kCtrlSustainOnOff  = 64;
    public const short kAfterTouch        = 128;
    public const short kPitchBend         = 129;
    public const short kCtrlProgramChange = 130;

    // IBStream seek modes
    public const int kIBSeekSet = 0;
    public const int kIBSeekCur = 1;
    public const int kIBSeekEnd = 2;
}

[StructLayout(LayoutKind.Sequential, Pack = 1)]
internal unsafe struct VstTuid {
    public fixed byte Bytes[16];

    /// <summary>
    /// Windows COM_COMPATIBLE=1 INLINE_UID(l1, l2, l3, l4) byte layout.
    /// </summary>
    public static VstTuid FromInline(uint l1, uint l2, uint l3, uint l4) {
        VstTuid u = default;
        u.Bytes[0]  = (byte)(l1 & 0xFF);
        u.Bytes[1]  = (byte)((l1 >> 8) & 0xFF);
        u.Bytes[2]  = (byte)((l1 >> 16) & 0xFF);
        u.Bytes[3]  = (byte)((l1 >> 24) & 0xFF);

        u.Bytes[4]  = (byte)((l2 >> 16) & 0xFF);
        u.Bytes[5]  = (byte)((l2 >> 24) & 0xFF);
        u.Bytes[6]  = (byte)(l2 & 0xFF);
        u.Bytes[7]  = (byte)((l2 >> 8) & 0xFF);

        u.Bytes[8]  = (byte)((l3 >> 24) & 0xFF);
        u.Bytes[9]  = (byte)((l3 >> 16) & 0xFF);
        u.Bytes[10] = (byte)((l3 >> 8) & 0xFF);
        u.Bytes[11] = (byte)(l3 & 0xFF);

        u.Bytes[12] = (byte)((l4 >> 24) & 0xFF);
        u.Bytes[13] = (byte)((l4 >> 16) & 0xFF);
        u.Bytes[14] = (byte)((l4 >> 8) & 0xFF);
        u.Bytes[15] = (byte)(l4 & 0xFF);
        return u;
    }

    private static readonly int[] CanonicalOrder = { 3, 2, 1, 0, 5, 4, 7, 6, 8, 9, 10, 11, 12, 13, 14, 15 };

    /// <summary>
    /// Formats Windows COM_COMPATIBLE=1 TUID as canonical 32-char uppercase hex matching FUID::toString / .vstpreset / moduleinfo.json.
    /// </summary>
    public string ToCanonicalHex() {
        var sb = new StringBuilder(32);
        fixed (byte* p = Bytes) {
            for (int i = 0; i < 16; i++) {
                sb.Append(p[CanonicalOrder[i]].ToString("X2", CultureInfo.InvariantCulture));
            }
        }
        return sb.ToString();
    }

    public static bool TryFromCanonicalHex(string hex, out VstTuid uid) {
        uid = default;
        if (string.IsNullOrWhiteSpace(hex)) return false;
        string clean = hex.Trim().Replace("-", "").Replace("{", "").Replace("}", "");
        if (clean.Length != 32) return false;
        if (!uint.TryParse(clean.Substring(0, 8), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out uint l1)) return false;
        if (!uint.TryParse(clean.Substring(8, 8), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out uint l2)) return false;
        if (!uint.TryParse(clean.Substring(16, 8), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out uint l3)) return false;
        if (!uint.TryParse(clean.Substring(24, 8), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out uint l4)) return false;
        uid = FromInline(l1, l2, l3, l4);
        return true;
    }

    public bool EqualsPtr(byte* other) {
        if (other == null) return false;
        fixed (byte* p = Bytes) {
            for (int i = 0; i < 16; i++) {
                if (p[i] != other[i]) return false;
            }
        }
        return true;
    }

    public bool EqualsUid(in VstTuid other) {
        for (int i = 0; i < 16; i++) {
            if (Bytes[i] != other.Bytes[i]) return false;
        }
        return true;
    }
}

internal static class Vst3Iids {
    public static readonly VstTuid FUnknown             = VstTuid.FromInline(0x00000000, 0x00000000, 0xC0000000, 0x00000046);
    public static readonly VstTuid IBStream             = VstTuid.FromInline(0xC3BF6EA2, 0x30994752, 0x9B6BF990, 0x1EE33E9B);
    public static readonly VstTuid ISizeableStream      = VstTuid.FromInline(0x04F9549E, 0xE02F4E6E, 0x87E86A87, 0x47F4E17F);
    public static readonly VstTuid IPluginBase          = VstTuid.FromInline(0x22888DDB, 0x156E45AE, 0x8358B348, 0x08190625);
    public static readonly VstTuid IPluginFactory       = VstTuid.FromInline(0x7A4D811C, 0x52114A1F, 0xAED9D2EE, 0x0B43BF9F);
    public static readonly VstTuid IPluginFactory2      = VstTuid.FromInline(0x0007B650, 0xF24B4C0B, 0xA464EDB9, 0xF00B2ABB);
    public static readonly VstTuid IPluginFactory3      = VstTuid.FromInline(0x4555A2AB, 0xC1234E57, 0x9B122910, 0x36878931);
    public static readonly VstTuid IComponent           = VstTuid.FromInline(0xE831FF31, 0xF2D54301, 0x928EBBEE, 0x25697802);
    public static readonly VstTuid IAudioProcessor      = VstTuid.FromInline(0x42043F99, 0xB7DA453C, 0xA569E79D, 0x9AAEC33D);
    public static readonly VstTuid IEditController      = VstTuid.FromInline(0xDCD7BBE3, 0x7742448D, 0xA874AACC, 0x979C759E);
    public static readonly VstTuid IComponentHandler    = VstTuid.FromInline(0x93A0BEA3, 0x0BD045DB, 0x8E890B0C, 0xC1E46AC6);
    public static readonly VstTuid IConnectionPoint     = VstTuid.FromInline(0x70A4156F, 0x6E6E4026, 0x989148BF, 0xAA60D8D1);
    public static readonly VstTuid IMidiMapping         = VstTuid.FromInline(0xDF0FF9F7, 0x49B74669, 0xB63AB732, 0x7ADBF5E5);
    public static readonly VstTuid IUnitInfo            = VstTuid.FromInline(0x3D4BD6B5, 0x913A4FD2, 0xA886E768, 0xA5EB92C1);
    public static readonly VstTuid IProgramListData     = VstTuid.FromInline(0x8683B01F, 0x7B354F70, 0xA2651DEC, 0x353AF4FF);
    public static readonly VstTuid IKeyswitchController = VstTuid.FromInline(0x1F2F76D3, 0xBFFB4B96, 0xB99527A5, 0x5EBCCEF4);
    public static readonly VstTuid IHostApplication     = VstTuid.FromInline(0x58E595CC, 0xDB2D4969, 0x8B6AAF8C, 0x36A664E5);
    public static readonly VstTuid IMessage             = VstTuid.FromInline(0x936F033B, 0xC6C047DB, 0xBB0882F8, 0x13C1E613);
    public static readonly VstTuid IAttributeList       = VstTuid.FromInline(0x1E5F0AEB, 0xCC7F4533, 0xA2544011, 0x38AD5EE4);
    public static readonly VstTuid IEventList           = VstTuid.FromInline(0x3A2C4214, 0x346349FE, 0xB2C4F397, 0xB9695A44);
    public static readonly VstTuid IParameterChanges    = VstTuid.FromInline(0xA4779663, 0x0BB64A56, 0xB44384A8, 0x466FEB9D);
    public static readonly VstTuid IParamValueQueue     = VstTuid.FromInline(0x01263A18, 0xED074F6F, 0x98C9D356, 0x4686F9BA);
}

[StructLayout(LayoutKind.Sequential, Pack = 8)]
internal unsafe struct VstPFactoryInfo {
    public fixed byte vendor[64];
    public fixed byte url[256];
    public fixed byte email[128];
    public int flags;
}

[StructLayout(LayoutKind.Sequential, Pack = 8)]
internal unsafe struct VstPClassInfo {
    public VstTuid cid;
    public int cardinality;
    public fixed byte category[32];
    public fixed byte name[64];
}

[StructLayout(LayoutKind.Sequential, Pack = 8)]
internal unsafe struct VstPClassInfo2 {
    public VstTuid cid;
    public int cardinality;
    public fixed byte category[32];
    public fixed byte name[64];
    public uint classFlags;
    public fixed byte subCategories[128];
    public fixed byte vendor[64];
    public fixed byte version[64];
    public fixed byte sdkVersion[64];
}

[StructLayout(LayoutKind.Sequential, Pack = 8)]
internal unsafe struct VstPClassInfoW {
    public VstTuid cid;
    public int cardinality;
    public fixed byte category[32];
    public fixed ushort name[64];
    public uint classFlags;
    public fixed byte subCategories[128];
    public fixed ushort vendor[64];
    public fixed ushort version[64];
    public fixed ushort sdkVersion[64];
}

[StructLayout(LayoutKind.Sequential, Pack = 8)]
internal unsafe struct VstBusInfo {
    public int mediaType;
    public int direction;
    public int channelCount;
    public fixed ushort name[128];
    public int busType;
    public uint flags;
}

[StructLayout(LayoutKind.Sequential, Pack = 8)]
internal struct VstRoutingInfo {
    public int mediaType;
    public int busIndex;
    public int channel;
}

[StructLayout(LayoutKind.Sequential, Pack = 8)]
internal unsafe struct VstParameterInfo {
    public uint id;
    public fixed ushort title[128];
    public fixed ushort shortTitle[128];
    public fixed ushort units[128];
    public int stepCount;
    public double defaultNormalizedValue;
    public int unitId;
    public int flags;
}

[StructLayout(LayoutKind.Sequential, Pack = 8)]
internal struct VstProcessSetup {
    public int processMode;
    public int symbolicSampleSize;
    public int maxSamplesPerBlock;
    public double sampleRate;
}

[StructLayout(LayoutKind.Sequential, Pack = 8)]
internal unsafe struct VstAudioBusBuffers {
    public int numChannels;
    public ulong silenceFlags;
    public float** channelBuffers32;
}

[StructLayout(LayoutKind.Sequential, Pack = 8)]
internal unsafe struct VstProcessData {
    public int processMode;
    public int symbolicSampleSize;
    public int numSamples;
    public int numInputs;
    public int numOutputs;
    public VstAudioBusBuffers* inputs;
    public VstAudioBusBuffers* outputs;
    public void* inputParameterChanges;
    public void* outputParameterChanges;
    public void* inputEvents;
    public void* outputEvents;
    public VstProcessContext* processContext;
}

[StructLayout(LayoutKind.Sequential, Pack = 8)]
internal struct VstChord {
    public byte keyNote;
    public byte rootNote;
    public short chordMask;
}

[StructLayout(LayoutKind.Sequential, Pack = 8)]
internal struct VstFrameRate {
    public uint framesPerSecond;
    public uint flags;
}

[StructLayout(LayoutKind.Sequential, Pack = 8)]
internal struct VstProcessContext {
    public uint state;
    public double sampleRate;
    public long projectTimeSamples;
    public long systemTime;
    public long continousTimeSamples;
    public double projectTimeMusic;
    public double barPositionMusic;
    public double cycleStartMusic;
    public double cycleEndMusic;
    public double tempo;
    public int timeSigNumerator;
    public int timeSigDenominator;
    public VstChord chord;
    public int smpteOffsetSubframes;
    public VstFrameRate frameRate;
    public int samplesToNextClock;
}

[StructLayout(LayoutKind.Sequential, Pack = 8)]
internal struct VstNoteOnEvent {
    public short channel;
    public short pitch;
    public float tuning;
    public float velocity;
    public int length;
    public int noteId;
}

[StructLayout(LayoutKind.Sequential, Pack = 8)]
internal struct VstNoteOffEvent {
    public short channel;
    public short pitch;
    public float velocity;
    public int noteId;
    public float tuning;
}

[StructLayout(LayoutKind.Sequential, Pack = 8)]
internal struct VstPolyPressureEvent {
    public short channel;
    public short pitch;
    public float pressure;
    public int noteId;
}

[StructLayout(LayoutKind.Explicit, Size = 48)]
internal struct VstEvent {
    [FieldOffset(0)]  public int busIndex;
    [FieldOffset(4)]  public int sampleOffset;
    [FieldOffset(8)]  public double ppqPosition;
    [FieldOffset(16)] public ushort flags;
    [FieldOffset(18)] public ushort type;
    [FieldOffset(24)] public VstNoteOnEvent noteOn;
    [FieldOffset(24)] public VstNoteOffEvent noteOff;
    [FieldOffset(24)] public VstPolyPressureEvent polyPressure;
}

[StructLayout(LayoutKind.Sequential, Pack = 8)]
internal unsafe struct VstUnitInfo {
    public int id;
    public int parentUnitId;
    public fixed ushort name[128];
    public int programListId;
}

[StructLayout(LayoutKind.Sequential, Pack = 8)]
internal unsafe struct VstProgramListInfo {
    public int id;
    public fixed ushort name[128];
    public int programCount;
}

[StructLayout(LayoutKind.Sequential, Pack = 8)]
internal unsafe struct VstKeyswitchInfo {
    public uint typeId;
    public fixed ushort title[128];
    public fixed ushort shortTitle[128];
    public int keyswitchMin;
    public int keyswitchMax;
    public int keyRemapped;
    public int unitId;
    public int flags;
}

internal static unsafe class Vst3StringHelper {
    public static string ReadAscii(byte* ptr, int maxBytes) {
        if (ptr == null) return "";
        int len = 0;
        while (len < maxBytes && ptr[len] != 0) len++;
        return Encoding.UTF8.GetString(ptr, len).Trim();
    }

    public static string ReadUtf16(ushort* ptr, int maxChars) {
        if (ptr == null) return "";
        int len = 0;
        while (len < maxChars && ptr[len] != 0) len++;
        return new string((char*)ptr, 0, len).Trim();
    }

    public static void WriteUtf16(ushort* dst, int maxChars, string value) {
        if (dst == null || maxChars <= 0) return;
        string s = value ?? "";
        int copyLen = Math.Min(s.Length, maxChars - 1);
        for (int i = 0; i < copyLen; i++) dst[i] = s[i];
        dst[copyLen] = 0;
    }
}

internal static unsafe class Vst3AbiVerifier {
    public static void VerifyOrThrow() {
        AssertSize<VstPFactoryInfo>(452);
        AssertSize<VstPClassInfo>(116);
        AssertSize<VstPClassInfo2>(440);
        AssertSize<VstPClassInfoW>(696);
        AssertSize<VstBusInfo>(276);
        AssertSize<VstRoutingInfo>(12);
        AssertSize<VstParameterInfo>(792);
        AssertSize<VstProcessSetup>(24);
        AssertSize<VstAudioBusBuffers>(24);
        AssertSize<VstProcessData>(80);
        AssertSize<VstProcessContext>(112);
        AssertSize<VstEvent>(48);
        AssertSize<VstUnitInfo>(268);
        AssertSize<VstProgramListInfo>(264);
        AssertSize<VstKeyswitchInfo>(536);

        if (Vst3Iids.IComponent.ToCanonicalHex() != "E831FF31F2D54301928EBBEE25697802") {
            throw new InvalidOperationException("VstTuid canonical hex permutation failed self-check.");
        }
    }

    private static void AssertSize<T>(int expected) where T : unmanaged {
        int actual = sizeof(T);
        if (actual != expected) {
            throw new InvalidOperationException("VST3 x64 ABI size mismatch for " + typeof(T).Name + ": expected " + expected + ", got " + actual);
        }
    }
}

internal static unsafe class VstComCall {
    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    private static void** Vtbl(void* obj) => *(void***)obj;

    // FUnknown (0..2)
    public static int QueryInterface(void* self, in VstTuid iid, out void* target) {
        void* outPtr = null;
        fixed (byte* pIid = iid.Bytes) {
            var fn = (delegate* unmanaged[Stdcall]<void*, byte*, void**, int>)Vtbl(self)[0];
            int hr = fn(self, pIid, &outPtr);
            target = outPtr;
            return hr;
        }
    }
    public static uint AddRef(void* self) => ((delegate* unmanaged[Stdcall]<void*, uint>)Vtbl(self)[1])(self);
    public static uint Release(void* self) => self == null ? 0u : ((delegate* unmanaged[Stdcall]<void*, uint>)Vtbl(self)[2])(self);

    // IPluginBase (3..4)
    public static int Initialize(void* self, void* hostContext) =>
        ((delegate* unmanaged[Stdcall]<void*, void*, int>)Vtbl(self)[3])(self, hostContext);
    public static int Terminate(void* self) =>
        ((delegate* unmanaged[Stdcall]<void*, int>)Vtbl(self)[4])(self);

    // IPluginFactory (3..6), IPluginFactory2 (7), IPluginFactory3 (8..9)
    public static int GetFactoryInfo(void* factory, VstPFactoryInfo* info) =>
        ((delegate* unmanaged[Stdcall]<void*, VstPFactoryInfo*, int>)Vtbl(factory)[3])(factory, info);
    public static int CountClasses(void* factory) =>
        ((delegate* unmanaged[Stdcall]<void*, int>)Vtbl(factory)[4])(factory);
    public static int GetClassInfo(void* factory, int index, VstPClassInfo* info) =>
        ((delegate* unmanaged[Stdcall]<void*, int, VstPClassInfo*, int>)Vtbl(factory)[5])(factory, index, info);
    public static int CreateInstance(void* factory, in VstTuid cid, in VstTuid iid, out void* obj) {
        void* res = null;
        fixed (byte* pCid = cid.Bytes)
        fixed (byte* pIid = iid.Bytes) {
            var fn = (delegate* unmanaged[Stdcall]<void*, byte*, byte*, void**, int>)Vtbl(factory)[6];
            int hr = fn(factory, pCid, pIid, &res);
            obj = res;
            return hr;
        }
    }
    public static int GetClassInfo2(void* factory2, int index, VstPClassInfo2* info) =>
        ((delegate* unmanaged[Stdcall]<void*, int, VstPClassInfo2*, int>)Vtbl(factory2)[7])(factory2, index, info);
    public static int GetClassInfoUnicode(void* factory3, int index, VstPClassInfoW* info) =>
        ((delegate* unmanaged[Stdcall]<void*, int, VstPClassInfoW*, int>)Vtbl(factory3)[8])(factory3, index, info);
    public static int SetHostContext(void* factory3, void* hostContext) =>
        ((delegate* unmanaged[Stdcall]<void*, void*, int>)Vtbl(factory3)[9])(factory3, hostContext);

    // IComponent (5..13)
    public static int GetControllerClassId(void* comp, out VstTuid cid) {
        VstTuid tmp = default;
        int hr = ((delegate* unmanaged[Stdcall]<void*, byte*, int>)Vtbl(comp)[5])(comp, tmp.Bytes);
        cid = tmp;
        return hr;
    }
    public static int SetIoMode(void* comp, int mode) =>
        ((delegate* unmanaged[Stdcall]<void*, int, int>)Vtbl(comp)[6])(comp, mode);
    public static int GetBusCount(void* comp, int mediaType, int dir) =>
        ((delegate* unmanaged[Stdcall]<void*, int, int, int>)Vtbl(comp)[7])(comp, mediaType, dir);
    public static int GetBusInfo(void* comp, int mediaType, int dir, int index, VstBusInfo* info) =>
        ((delegate* unmanaged[Stdcall]<void*, int, int, int, VstBusInfo*, int>)Vtbl(comp)[8])(comp, mediaType, dir, index, info);
    public static int ActivateBus(void* comp, int mediaType, int dir, int index, byte state) =>
        ((delegate* unmanaged[Stdcall]<void*, int, int, int, byte, int>)Vtbl(comp)[10])(comp, mediaType, dir, index, state);
    public static int SetActive(void* comp, byte state) =>
        ((delegate* unmanaged[Stdcall]<void*, byte, int>)Vtbl(comp)[11])(comp, state);
    public static int ComponentSetState(void* comp, void* bstream) =>
        ((delegate* unmanaged[Stdcall]<void*, void*, int>)Vtbl(comp)[12])(comp, bstream);
    public static int ComponentGetState(void* comp, void* bstream) =>
        ((delegate* unmanaged[Stdcall]<void*, void*, int>)Vtbl(comp)[13])(comp, bstream);

    // IAudioProcessor (3..10)
    public static int SetBusArrangements(void* proc, ulong* ins, int numIns, ulong* outs, int numOuts) =>
        ((delegate* unmanaged[Stdcall]<void*, ulong*, int, ulong*, int, int>)Vtbl(proc)[3])(proc, ins, numIns, outs, numOuts);
    public static int GetBusArrangement(void* proc, int dir, int index, ulong* arr) =>
        ((delegate* unmanaged[Stdcall]<void*, int, int, ulong*, int>)Vtbl(proc)[4])(proc, dir, index, arr);
    public static int CanProcessSampleSize(void* proc, int symbolicSampleSize) =>
        ((delegate* unmanaged[Stdcall]<void*, int, int>)Vtbl(proc)[5])(proc, symbolicSampleSize);
    public static uint GetLatencySamples(void* proc) =>
        ((delegate* unmanaged[Stdcall]<void*, uint>)Vtbl(proc)[6])(proc);
    public static int SetupProcessing(void* proc, VstProcessSetup* setup) =>
        ((delegate* unmanaged[Stdcall]<void*, VstProcessSetup*, int>)Vtbl(proc)[7])(proc, setup);
    public static int SetProcessing(void* proc, byte state) =>
        ((delegate* unmanaged[Stdcall]<void*, byte, int>)Vtbl(proc)[8])(proc, state);
    public static int Process(void* proc, VstProcessData* data) =>
        ((delegate* unmanaged[Stdcall]<void*, VstProcessData*, int>)Vtbl(proc)[9])(proc, data);
    public static uint GetTailSamples(void* proc) =>
        ((delegate* unmanaged[Stdcall]<void*, uint>)Vtbl(proc)[10])(proc);

    // IEditController (5..17)
    public static int SetComponentState(void* ctrl, void* bstream) =>
        ((delegate* unmanaged[Stdcall]<void*, void*, int>)Vtbl(ctrl)[5])(ctrl, bstream);
    public static int ControllerSetState(void* ctrl, void* bstream) =>
        ((delegate* unmanaged[Stdcall]<void*, void*, int>)Vtbl(ctrl)[6])(ctrl, bstream);
    public static int ControllerGetState(void* ctrl, void* bstream) =>
        ((delegate* unmanaged[Stdcall]<void*, void*, int>)Vtbl(ctrl)[7])(ctrl, bstream);
    public static int GetParameterCount(void* ctrl) =>
        ((delegate* unmanaged[Stdcall]<void*, int>)Vtbl(ctrl)[8])(ctrl);
    public static int GetParameterInfo(void* ctrl, int index, VstParameterInfo* info) =>
        ((delegate* unmanaged[Stdcall]<void*, int, VstParameterInfo*, int>)Vtbl(ctrl)[9])(ctrl, index, info);
    public static double GetParamNormalized(void* ctrl, uint id) =>
        ((delegate* unmanaged[Stdcall]<void*, uint, double>)Vtbl(ctrl)[14])(ctrl, id);
    public static int SetParamNormalized(void* ctrl, uint id, double val) =>
        ((delegate* unmanaged[Stdcall]<void*, uint, double, int>)Vtbl(ctrl)[15])(ctrl, id, val);
    public static int SetComponentHandler(void* ctrl, void* handler) =>
        ((delegate* unmanaged[Stdcall]<void*, void*, int>)Vtbl(ctrl)[16])(ctrl, handler);

    // IConnectionPoint (3..5)
    public static int Connect(void* cp, void* other) =>
        ((delegate* unmanaged[Stdcall]<void*, void*, int>)Vtbl(cp)[3])(cp, other);
    public static int Disconnect(void* cp, void* other) =>
        ((delegate* unmanaged[Stdcall]<void*, void*, int>)Vtbl(cp)[4])(cp, other);

    // IMidiMapping (3)
    public static int GetMidiControllerAssignment(void* mm, int busIndex, short channel, short ccNumber, out uint paramId) {
        uint pid = 0;
        int hr = ((delegate* unmanaged[Stdcall]<void*, int, short, short, uint*, int>)Vtbl(mm)[3])(mm, busIndex, channel, ccNumber, &pid);
        paramId = pid;
        return hr;
    }

    // IUnitInfo (3..7)
    public static int GetUnitCount(void* ui) =>
        ((delegate* unmanaged[Stdcall]<void*, int>)Vtbl(ui)[3])(ui);
    public static int GetUnitInfo(void* ui, int idx, VstUnitInfo* info) =>
        ((delegate* unmanaged[Stdcall]<void*, int, VstUnitInfo*, int>)Vtbl(ui)[4])(ui, idx, info);
    public static int GetProgramListCount(void* ui) =>
        ((delegate* unmanaged[Stdcall]<void*, int>)Vtbl(ui)[5])(ui);
    public static int GetProgramListInfo(void* ui, int idx, VstProgramListInfo* info) =>
        ((delegate* unmanaged[Stdcall]<void*, int, VstProgramListInfo*, int>)Vtbl(ui)[6])(ui, idx, info);
    public static int GetProgramName(void* ui, int listId, int progIdx, ushort* name128) =>
        ((delegate* unmanaged[Stdcall]<void*, int, int, ushort*, int>)Vtbl(ui)[7])(ui, listId, progIdx, name128);

    // IKeyswitchController (3..4)
    public static int GetKeyswitchCount(void* ks, int busIndex, short channel) =>
        ((delegate* unmanaged[Stdcall]<void*, int, short, int>)Vtbl(ks)[3])(ks, busIndex, channel);
    public static int GetKeyswitchInfo(void* ks, int busIndex, short channel, int idx, VstKeyswitchInfo* info) =>
        ((delegate* unmanaged[Stdcall]<void*, int, short, int, VstKeyswitchInfo*, int>)Vtbl(ks)[4])(ks, busIndex, channel, idx, info);
}

// Common native wrapper layout: [ void** lpVtbl; IntPtr gcHandle; int refCount ]
[StructLayout(LayoutKind.Sequential)]
internal unsafe struct NativeComHeader {
    public void** LpVtbl;
    public IntPtr Handle;
    public int RefCount;
}

internal sealed unsafe class MemoryBStreamCom : IDisposable {
    private static readonly void** s_vtblBStream;
    private static readonly void** s_vtblSizeable;

    [StructLayout(LayoutKind.Sequential)]
    private struct DualObj {
        public void** LpVtblBStream;
        public void** LpVtblSizeable;
        public IntPtr Handle;
        public int RefCount;
    }

    static MemoryBStreamCom() {
        s_vtblBStream = (void**)NativeMemory.AllocZeroed(7, (nuint)sizeof(void*));
        s_vtblBStream[0] = (delegate* unmanaged[Stdcall]<void*, byte*, void**, int>)&QiBStream;
        s_vtblBStream[1] = (delegate* unmanaged[Stdcall]<void*, uint>)&AddRefBStream;
        s_vtblBStream[2] = (delegate* unmanaged[Stdcall]<void*, uint>)&ReleaseBStream;
        s_vtblBStream[3] = (delegate* unmanaged[Stdcall]<void*, void*, int, int*, int>)&Read;
        s_vtblBStream[4] = (delegate* unmanaged[Stdcall]<void*, void*, int, int*, int>)&Write;
        s_vtblBStream[5] = (delegate* unmanaged[Stdcall]<void*, long, int, long*, int>)&Seek;
        s_vtblBStream[6] = (delegate* unmanaged[Stdcall]<void*, long*, int>)&Tell;

        s_vtblSizeable = (void**)NativeMemory.AllocZeroed(5, (nuint)sizeof(void*));
        s_vtblSizeable[0] = (delegate* unmanaged[Stdcall]<void*, byte*, void**, int>)&QiSizeable;
        s_vtblSizeable[1] = (delegate* unmanaged[Stdcall]<void*, uint>)&AddRefSizeable;
        s_vtblSizeable[2] = (delegate* unmanaged[Stdcall]<void*, uint>)&ReleaseSizeable;
        s_vtblSizeable[3] = (delegate* unmanaged[Stdcall]<void*, long*, int>)&GetStreamSize;
        s_vtblSizeable[4] = (delegate* unmanaged[Stdcall]<void*, long, int>)&SetStreamSize;
    }

    private readonly MemoryStream _ms;
    private DualObj* _native;
    private GCHandle _gch;

    public void* Ptr => _native;

    public MemoryBStreamCom(byte[] initialData = null) {
        _ms = new MemoryStream();
        if (initialData != null && initialData.Length > 0) {
            _ms.Write(initialData, 0, initialData.Length);
            _ms.Position = 0;
        }
        _gch = GCHandle.Alloc(this);
        _native = (DualObj*)NativeMemory.AllocZeroed(1, (nuint)sizeof(DualObj));
        _native->LpVtblBStream = s_vtblBStream;
        _native->LpVtblSizeable = s_vtblSizeable;
        _native->Handle = GCHandle.ToIntPtr(_gch);
        _native->RefCount = 1;
    }

    public byte[] ToArray() => _ms.ToArray();
    public void Rewind() => _ms.Position = 0;

    private static DualObj* FromSizeable(void* p) => (DualObj*)((byte*)p - sizeof(void*));
    private static MemoryBStreamCom Self(DualObj* d) => (MemoryBStreamCom)GCHandle.FromIntPtr(d->Handle).Target;

    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int QiBStream(void* self, byte* iid, void** obj) => QiCore((DualObj*)self, iid, obj);
    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int QiSizeable(void* self, byte* iid, void** obj) => QiCore(FromSizeable(self), iid, obj);

    private static int QiCore(DualObj* d, byte* iid, void** obj) {
        if (obj == null) return Vst3Constants.kInvalidArgument;
        if (Vst3Iids.FUnknown.EqualsPtr(iid) || Vst3Iids.IBStream.EqualsPtr(iid)) {
            Interlocked.Increment(ref d->RefCount);
            *obj = d;
            return Vst3Constants.kResultOk;
        }
        if (Vst3Iids.ISizeableStream.EqualsPtr(iid)) {
            Interlocked.Increment(ref d->RefCount);
            *obj = &d->LpVtblSizeable;
            return Vst3Constants.kResultOk;
        }
        *obj = null;
        return Vst3Constants.kNoInterface;
    }

    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static uint AddRefBStream(void* self) => (uint)Interlocked.Increment(ref ((DualObj*)self)->RefCount);
    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static uint ReleaseBStream(void* self) {
        int r = Interlocked.Decrement(ref ((DualObj*)self)->RefCount);
        return (uint)Math.Max(0, r);
    }
    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static uint AddRefSizeable(void* self) => (uint)Interlocked.Increment(ref FromSizeable(self)->RefCount);
    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static uint ReleaseSizeable(void* self) {
        int r = Interlocked.Decrement(ref FromSizeable(self)->RefCount);
        return (uint)Math.Max(0, r);
    }

    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int Read(void* self, void* buffer, int numBytes, int* numBytesRead) {
        if (numBytes < 0 || (numBytes > 0 && buffer == null)) return Vst3Constants.kInvalidArgument;
        var s = Self((DualObj*)self);
        int n = s._ms.Read(new Span<byte>(buffer, numBytes));
        if (numBytesRead != null) *numBytesRead = n;
        return Vst3Constants.kResultOk;
    }

    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int Write(void* self, void* buffer, int numBytes, int* numBytesWritten) {
        if (numBytes < 0 || (numBytes > 0 && buffer == null)) return Vst3Constants.kInvalidArgument;
        var s = Self((DualObj*)self);
        s._ms.Write(new ReadOnlySpan<byte>(buffer, numBytes));
        if (numBytesWritten != null) *numBytesWritten = numBytes;
        return Vst3Constants.kResultOk;
    }

    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int Seek(void* self, long pos, int mode, long* result) {
        var s = Self((DualObj*)self);
        SeekOrigin origin = mode == Vst3Constants.kIBSeekCur ? SeekOrigin.Current :
                            mode == Vst3Constants.kIBSeekEnd ? SeekOrigin.End : SeekOrigin.Begin;
        long next = s._ms.Seek(pos, origin);
        if (result != null) *result = next;
        return Vst3Constants.kResultOk;
    }

    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int Tell(void* self, long* pos) {
        if (pos == null) return Vst3Constants.kInvalidArgument;
        *pos = Self((DualObj*)self)._ms.Position;
        return Vst3Constants.kResultOk;
    }

    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int GetStreamSize(void* self, long* size) {
        if (size == null) return Vst3Constants.kInvalidArgument;
        *size = Self(FromSizeable(self))._ms.Length;
        return Vst3Constants.kResultOk;
    }

    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int SetStreamSize(void* self, long size) {
        if (size < 0) return Vst3Constants.kInvalidArgument;
        Self(FromSizeable(self))._ms.SetLength(size);
        return Vst3Constants.kResultOk;
    }

    public void Dispose() {
        if (_native != null) {
            NativeMemory.Free(_native);
            _native = null;
        }
        if (_gch.IsAllocated) _gch.Free();
        _ms.Dispose();
    }
}

internal sealed unsafe class HostAttributeListCom {
    private static readonly void** s_vtbl;
    static HostAttributeListCom() {
        s_vtbl = (void**)NativeMemory.AllocZeroed(11, (nuint)sizeof(void*));
        s_vtbl[0]  = (delegate* unmanaged[Stdcall]<void*, byte*, void**, int>)&Qi;
        s_vtbl[1]  = (delegate* unmanaged[Stdcall]<void*, uint>)&AddRef;
        s_vtbl[2]  = (delegate* unmanaged[Stdcall]<void*, uint>)&Release;
        s_vtbl[3]  = (delegate* unmanaged[Stdcall]<void*, byte*, long, int>)&SetInt;
        s_vtbl[4]  = (delegate* unmanaged[Stdcall]<void*, byte*, long*, int>)&GetInt;
        s_vtbl[5]  = (delegate* unmanaged[Stdcall]<void*, byte*, double, int>)&SetFloat;
        s_vtbl[6]  = (delegate* unmanaged[Stdcall]<void*, byte*, double*, int>)&GetFloat;
        s_vtbl[7]  = (delegate* unmanaged[Stdcall]<void*, byte*, ushort*, int>)&SetString;
        s_vtbl[8]  = (delegate* unmanaged[Stdcall]<void*, byte*, ushort*, uint, int>)&GetString;
        s_vtbl[9]  = (delegate* unmanaged[Stdcall]<void*, byte*, void*, uint, int>)&SetBinary;
        s_vtbl[10] = (delegate* unmanaged[Stdcall]<void*, byte*, void**, uint*, int>)&GetBinary;
    }

    private readonly Dictionary<string, long> _ints = new Dictionary<string, long>();
    private readonly Dictionary<string, double> _floats = new Dictionary<string, double>();
    private readonly Dictionary<string, string> _strings = new Dictionary<string, string>();
    private readonly Dictionary<string, IntPtr> _bins = new Dictionary<string, IntPtr>();
    private readonly Dictionary<string, uint> _binSizes = new Dictionary<string, uint>();
    private NativeComHeader* _native;
    private GCHandle _gch;
    public void* Ptr => _native;

    public HostAttributeListCom() {
        _gch = GCHandle.Alloc(this);
        _native = (NativeComHeader*)NativeMemory.AllocZeroed(1, (nuint)sizeof(NativeComHeader));
        _native->LpVtbl = s_vtbl;
        _native->Handle = GCHandle.ToIntPtr(_gch);
        _native->RefCount = 1;
    }

    private static HostAttributeListCom Self(void* p) => (HostAttributeListCom)GCHandle.FromIntPtr(((NativeComHeader*)p)->Handle).Target;
    private static string Key(byte* k) => Marshal.PtrToStringUTF8((IntPtr)k) ?? "";

    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int Qi(void* self, byte* iid, void** obj) {
        if (Vst3Iids.FUnknown.EqualsPtr(iid) || Vst3Iids.IAttributeList.EqualsPtr(iid)) {
            Interlocked.Increment(ref ((NativeComHeader*)self)->RefCount);
            *obj = self;
            return Vst3Constants.kResultOk;
        }
        *obj = null;
        return Vst3Constants.kNoInterface;
    }
    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static uint AddRef(void* self) => (uint)Interlocked.Increment(ref ((NativeComHeader*)self)->RefCount);
    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static uint Release(void* self) {
        var h = (NativeComHeader*)self;
        int r = Interlocked.Decrement(ref h->RefCount);
        if (r <= 0) {
            var inst = (HostAttributeListCom)GCHandle.FromIntPtr(h->Handle).Target;
            foreach (var ptr in inst._bins.Values) Marshal.FreeHGlobal(ptr);
            inst._gch.Free();
            NativeMemory.Free(h);
            return 0;
        }
        return (uint)r;
    }
    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int SetInt(void* self, byte* id, long val) { Self(self)._ints[Key(id)] = val; return Vst3Constants.kResultOk; }
    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int GetInt(void* self, byte* id, long* val) {
        if (Self(self)._ints.TryGetValue(Key(id), out long v)) { *val = v; return Vst3Constants.kResultOk; }
        return Vst3Constants.kResultFalse;
    }
    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int SetFloat(void* self, byte* id, double val) { Self(self)._floats[Key(id)] = val; return Vst3Constants.kResultOk; }
    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int GetFloat(void* self, byte* id, double* val) {
        if (Self(self)._floats.TryGetValue(Key(id), out double v)) { *val = v; return Vst3Constants.kResultOk; }
        return Vst3Constants.kResultFalse;
    }
    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int SetString(void* self, byte* id, ushort* str) {
        Self(self)._strings[Key(id)] = Vst3StringHelper.ReadUtf16(str, 4096);
        return Vst3Constants.kResultOk;
    }
    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int GetString(void* self, byte* id, ushort* str, uint sizeInBytes) {
        if (Self(self)._strings.TryGetValue(Key(id), out string v)) {
            Vst3StringHelper.WriteUtf16(str, (int)(sizeInBytes / 2), v);
            return Vst3Constants.kResultOk;
        }
        return Vst3Constants.kResultFalse;
    }
    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int SetBinary(void* self, byte* id, void* data, uint size) {
        var s = Self(self);
        string k = Key(id);
        if (s._bins.TryGetValue(k, out IntPtr old)) Marshal.FreeHGlobal(old);
        IntPtr copy = Marshal.AllocHGlobal((int)Math.Max(1u, size));
        if (size > 0 && data != null) Buffer.MemoryCopy(data, (void*)copy, size, size);
        s._bins[k] = copy;
        s._binSizes[k] = size;
        return Vst3Constants.kResultOk;
    }
    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int GetBinary(void* self, byte* id, void** data, uint* size) {
        var s = Self(self);
        string k = Key(id);
        if (s._bins.TryGetValue(k, out IntPtr ptr)) {
            *data = (void*)ptr;
            *size = s._binSizes[k];
            return Vst3Constants.kResultOk;
        }
        return Vst3Constants.kResultFalse;
    }
}

internal sealed unsafe class HostMessageCom {
    private static readonly void** s_vtbl;
    static HostMessageCom() {
        s_vtbl = (void**)NativeMemory.AllocZeroed(6, (nuint)sizeof(void*));
        s_vtbl[0] = (delegate* unmanaged[Stdcall]<void*, byte*, void**, int>)&Qi;
        s_vtbl[1] = (delegate* unmanaged[Stdcall]<void*, uint>)&AddRef;
        s_vtbl[2] = (delegate* unmanaged[Stdcall]<void*, uint>)&Release;
        s_vtbl[3] = (delegate* unmanaged[Stdcall]<void*, byte*>)&GetMessageId;
        s_vtbl[4] = (delegate* unmanaged[Stdcall]<void*, byte*, void>)&SetMessageId;
        s_vtbl[5] = (delegate* unmanaged[Stdcall]<void*, void*>)&GetAttributes;
    }

    private IntPtr _msgIdUtf8 = IntPtr.Zero;
    private readonly HostAttributeListCom _attrs = new HostAttributeListCom();
    private NativeComHeader* _native;
    private GCHandle _gch;
    public void* Ptr => _native;

    public HostMessageCom() {
        _gch = GCHandle.Alloc(this);
        _native = (NativeComHeader*)NativeMemory.AllocZeroed(1, (nuint)sizeof(NativeComHeader));
        _native->LpVtbl = s_vtbl;
        _native->Handle = GCHandle.ToIntPtr(_gch);
        _native->RefCount = 1;
    }

    private static HostMessageCom Self(void* p) => (HostMessageCom)GCHandle.FromIntPtr(((NativeComHeader*)p)->Handle).Target;

    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int Qi(void* self, byte* iid, void** obj) {
        if (Vst3Iids.FUnknown.EqualsPtr(iid) || Vst3Iids.IMessage.EqualsPtr(iid)) {
            Interlocked.Increment(ref ((NativeComHeader*)self)->RefCount);
            *obj = self;
            return Vst3Constants.kResultOk;
        }
        *obj = null;
        return Vst3Constants.kNoInterface;
    }
    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static uint AddRef(void* self) => (uint)Interlocked.Increment(ref ((NativeComHeader*)self)->RefCount);
    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static uint Release(void* self) {
        var h = (NativeComHeader*)self;
        int r = Interlocked.Decrement(ref h->RefCount);
        if (r <= 0) {
            var inst = (HostMessageCom)GCHandle.FromIntPtr(h->Handle).Target;
            if (inst._msgIdUtf8 != IntPtr.Zero) Marshal.FreeCoTaskMem(inst._msgIdUtf8);
            VstComCall.Release(inst._attrs.Ptr);
            inst._gch.Free();
            NativeMemory.Free(h);
            return 0;
        }
        return (uint)r;
    }
    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static byte* GetMessageId(void* self) => (byte*)Self(self)._msgIdUtf8;
    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static void SetMessageId(void* self, byte* id) {
        var s = Self(self);
        if (s._msgIdUtf8 != IntPtr.Zero) Marshal.FreeCoTaskMem(s._msgIdUtf8);
        string str = id != null ? Marshal.PtrToStringUTF8((IntPtr)id) ?? "" : "";
        s._msgIdUtf8 = Marshal.StringToCoTaskMemUTF8(str);
    }
    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static void* GetAttributes(void* self) => Self(self)._attrs.Ptr;
}

internal sealed unsafe class HostApplicationCom : IDisposable {
    private static readonly void** s_vtbl;
    static HostApplicationCom() {
        s_vtbl = (void**)NativeMemory.AllocZeroed(5, (nuint)sizeof(void*));
        s_vtbl[0] = (delegate* unmanaged[Stdcall]<void*, byte*, void**, int>)&Qi;
        s_vtbl[1] = (delegate* unmanaged[Stdcall]<void*, uint>)&AddRef;
        s_vtbl[2] = (delegate* unmanaged[Stdcall]<void*, uint>)&Release;
        s_vtbl[3] = (delegate* unmanaged[Stdcall]<void*, ushort*, int>)&GetName;
        s_vtbl[4] = (delegate* unmanaged[Stdcall]<void*, byte*, byte*, void**, int>)&CreateInstance;
    }

    private NativeComHeader* _native;
    private GCHandle _gch;
    public void* Ptr => _native;

    public HostApplicationCom() {
        _gch = GCHandle.Alloc(this);
        _native = (NativeComHeader*)NativeMemory.AllocZeroed(1, (nuint)sizeof(NativeComHeader));
        _native->LpVtbl = s_vtbl;
        _native->Handle = GCHandle.ToIntPtr(_gch);
        _native->RefCount = 1;
    }

    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int Qi(void* self, byte* iid, void** obj) {
        if (Vst3Iids.FUnknown.EqualsPtr(iid) || Vst3Iids.IHostApplication.EqualsPtr(iid)) {
            Interlocked.Increment(ref ((NativeComHeader*)self)->RefCount);
            *obj = self;
            return Vst3Constants.kResultOk;
        }
        *obj = null;
        return Vst3Constants.kNoInterface;
    }
    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static uint AddRef(void* self) => (uint)Interlocked.Increment(ref ((NativeComHeader*)self)->RefCount);
    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static uint Release(void* self) => (uint)Math.Max(1, Interlocked.Decrement(ref ((NativeComHeader*)self)->RefCount));

    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int GetName(void* self, ushort* name128) {
        Vst3StringHelper.WriteUtf16(name128, 128, "PiaproInstCli");
        return Vst3Constants.kResultOk;
    }

    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int CreateInstance(void* self, byte* cid, byte* iid, void** obj) {
        if (obj == null) return Vst3Constants.kInvalidArgument;
        if (Vst3Iids.IMessage.EqualsPtr(cid) && (Vst3Iids.IMessage.EqualsPtr(iid) || Vst3Iids.FUnknown.EqualsPtr(iid))) {
            var msg = new HostMessageCom();
            *obj = msg.Ptr;
            return Vst3Constants.kResultOk;
        }
        if (Vst3Iids.IAttributeList.EqualsPtr(cid) && (Vst3Iids.IAttributeList.EqualsPtr(iid) || Vst3Iids.FUnknown.EqualsPtr(iid))) {
            var al = new HostAttributeListCom();
            *obj = al.Ptr;
            return Vst3Constants.kResultOk;
        }
        *obj = null;
        return Vst3Constants.kNoInterface;
    }

    public void Dispose() {
        if (_native != null) { NativeMemory.Free(_native); _native = null; }
        if (_gch.IsAllocated) _gch.Free();
    }
}

internal sealed unsafe class ComponentHandlerCom : IDisposable {
    private static readonly void** s_vtbl;
    static ComponentHandlerCom() {
        s_vtbl = (void**)NativeMemory.AllocZeroed(7, (nuint)sizeof(void*));
        s_vtbl[0] = (delegate* unmanaged[Stdcall]<void*, byte*, void**, int>)&Qi;
        s_vtbl[1] = (delegate* unmanaged[Stdcall]<void*, uint>)&AddRef;
        s_vtbl[2] = (delegate* unmanaged[Stdcall]<void*, uint>)&Release;
        s_vtbl[3] = (delegate* unmanaged[Stdcall]<void*, uint, int>)&BeginEdit;
        s_vtbl[4] = (delegate* unmanaged[Stdcall]<void*, uint, double, int>)&PerformEdit;
        s_vtbl[5] = (delegate* unmanaged[Stdcall]<void*, uint, int>)&EndEdit;
        s_vtbl[6] = (delegate* unmanaged[Stdcall]<void*, int, int>)&RestartComponent;
    }

    public int RestartFlagsObserved;
    private NativeComHeader* _native;
    private GCHandle _gch;
    public void* Ptr => _native;

    public ComponentHandlerCom() {
        _gch = GCHandle.Alloc(this);
        _native = (NativeComHeader*)NativeMemory.AllocZeroed(1, (nuint)sizeof(NativeComHeader));
        _native->LpVtbl = s_vtbl;
        _native->Handle = GCHandle.ToIntPtr(_gch);
        _native->RefCount = 1;
    }

    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int Qi(void* self, byte* iid, void** obj) {
        if (Vst3Iids.FUnknown.EqualsPtr(iid) || Vst3Iids.IComponentHandler.EqualsPtr(iid)) {
            Interlocked.Increment(ref ((NativeComHeader*)self)->RefCount);
            *obj = self;
            return Vst3Constants.kResultOk;
        }
        *obj = null;
        return Vst3Constants.kNoInterface;
    }
    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static uint AddRef(void* self) => (uint)Interlocked.Increment(ref ((NativeComHeader*)self)->RefCount);
    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static uint Release(void* self) => (uint)Math.Max(1, Interlocked.Decrement(ref ((NativeComHeader*)self)->RefCount));
    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int BeginEdit(void* self, uint id) => Vst3Constants.kResultOk;
    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int PerformEdit(void* self, uint id, double val) => Vst3Constants.kResultOk;
    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int EndEdit(void* self, uint id) => Vst3Constants.kResultOk;
    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int RestartComponent(void* self, int flags) {
        var inst = (ComponentHandlerCom)GCHandle.FromIntPtr(((NativeComHeader*)self)->Handle).Target;
        inst.RestartFlagsObserved |= flags;
        return Vst3Constants.kResultOk;
    }

    public void Dispose() {
        if (_native != null) { NativeMemory.Free(_native); _native = null; }
        if (_gch.IsAllocated) _gch.Free();
    }
}

internal sealed unsafe class HostEventListCom : IDisposable {
    private static readonly void** s_vtbl;
    static HostEventListCom() {
        s_vtbl = (void**)NativeMemory.AllocZeroed(6, (nuint)sizeof(void*));
        s_vtbl[0] = (delegate* unmanaged[Stdcall]<void*, byte*, void**, int>)&Qi;
        s_vtbl[1] = (delegate* unmanaged[Stdcall]<void*, uint>)&AddRef;
        s_vtbl[2] = (delegate* unmanaged[Stdcall]<void*, uint>)&Release;
        s_vtbl[3] = (delegate* unmanaged[Stdcall]<void*, int>)&GetEventCount;
        s_vtbl[4] = (delegate* unmanaged[Stdcall]<void*, int, VstEvent*, int>)&GetEvent;
        s_vtbl[5] = (delegate* unmanaged[Stdcall]<void*, VstEvent*, int>)&AddEvent;
    }

    private readonly List<VstEvent> _events = new List<VstEvent>(128);
    private NativeComHeader* _native;
    private GCHandle _gch;
    public void* Ptr => _native;

    public HostEventListCom() {
        _gch = GCHandle.Alloc(this);
        _native = (NativeComHeader*)NativeMemory.AllocZeroed(1, (nuint)sizeof(NativeComHeader));
        _native->LpVtbl = s_vtbl;
        _native->Handle = GCHandle.ToIntPtr(_gch);
        _native->RefCount = 1;
    }

    public void Clear() => _events.Clear();
    public void Add(in VstEvent ev) => _events.Add(ev);

    private static HostEventListCom Self(void* p) => (HostEventListCom)GCHandle.FromIntPtr(((NativeComHeader*)p)->Handle).Target;

    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int Qi(void* self, byte* iid, void** obj) {
        if (Vst3Iids.FUnknown.EqualsPtr(iid) || Vst3Iids.IEventList.EqualsPtr(iid)) {
            Interlocked.Increment(ref ((NativeComHeader*)self)->RefCount);
            *obj = self;
            return Vst3Constants.kResultOk;
        }
        *obj = null;
        return Vst3Constants.kNoInterface;
    }
    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static uint AddRef(void* self) => (uint)Interlocked.Increment(ref ((NativeComHeader*)self)->RefCount);
    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static uint Release(void* self) => (uint)Math.Max(1, Interlocked.Decrement(ref ((NativeComHeader*)self)->RefCount));
    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int GetEventCount(void* self) => Self(self)._events.Count;
    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int GetEvent(void* self, int index, VstEvent* e) {
        var list = Self(self)._events;
        if (e == null || index < 0 || index >= list.Count) return Vst3Constants.kInvalidArgument;
        *e = list[index];
        return Vst3Constants.kResultOk;
    }
    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int AddEvent(void* self, VstEvent* e) {
        if (e == null) return Vst3Constants.kInvalidArgument;
        Self(self)._events.Add(*e);
        return Vst3Constants.kResultOk;
    }

    public void Dispose() {
        if (_native != null) { NativeMemory.Free(_native); _native = null; }
        if (_gch.IsAllocated) _gch.Free();
    }
}

internal sealed unsafe class HostParamValueQueueCom : IDisposable {
    private static readonly void** s_vtbl;
    static HostParamValueQueueCom() {
        s_vtbl = (void**)NativeMemory.AllocZeroed(7, (nuint)sizeof(void*));
        s_vtbl[0] = (delegate* unmanaged[Stdcall]<void*, byte*, void**, int>)&Qi;
        s_vtbl[1] = (delegate* unmanaged[Stdcall]<void*, uint>)&AddRef;
        s_vtbl[2] = (delegate* unmanaged[Stdcall]<void*, uint>)&Release;
        s_vtbl[3] = (delegate* unmanaged[Stdcall]<void*, uint>)&GetParamId;
        s_vtbl[4] = (delegate* unmanaged[Stdcall]<void*, int>)&GetPointCount;
        s_vtbl[5] = (delegate* unmanaged[Stdcall]<void*, int, int*, double*, int>)&GetPoint;
        s_vtbl[6] = (delegate* unmanaged[Stdcall]<void*, int, double, int*, int>)&AddPoint;
    }

    public uint ParamId;
    private readonly List<(int Offset, double Value)> _points = new List<(int, double)>(16);
    private NativeComHeader* _native;
    private GCHandle _gch;
    public void* Ptr => _native;

    public HostParamValueQueueCom(uint paramId) {
        ParamId = paramId;
        _gch = GCHandle.Alloc(this);
        _native = (NativeComHeader*)NativeMemory.AllocZeroed(1, (nuint)sizeof(NativeComHeader));
        _native->LpVtbl = s_vtbl;
        _native->Handle = GCHandle.ToIntPtr(_gch);
        _native->RefCount = 1;
    }

    public void Reset(uint paramId) {
        ParamId = paramId;
        _points.Clear();
    }

    public int AddPointDirect(int offset, double val) {
        double clamped = Math.Max(0.0, Math.Min(1.0, val));
        int idx = _points.Count;
        while (idx > 0 && _points[idx - 1].Offset > offset) idx--;
        if (idx > 0 && _points[idx - 1].Offset == offset) {
            _points[idx - 1] = (offset, clamped);
            return idx - 1;
        }
        _points.Insert(idx, (offset, clamped));
        return idx;
    }

    private static HostParamValueQueueCom Self(void* p) => (HostParamValueQueueCom)GCHandle.FromIntPtr(((NativeComHeader*)p)->Handle).Target;

    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int Qi(void* self, byte* iid, void** obj) {
        if (Vst3Iids.FUnknown.EqualsPtr(iid) || Vst3Iids.IParamValueQueue.EqualsPtr(iid)) {
            Interlocked.Increment(ref ((NativeComHeader*)self)->RefCount);
            *obj = self;
            return Vst3Constants.kResultOk;
        }
        *obj = null;
        return Vst3Constants.kNoInterface;
    }
    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static uint AddRef(void* self) => (uint)Interlocked.Increment(ref ((NativeComHeader*)self)->RefCount);
    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static uint Release(void* self) => (uint)Math.Max(1, Interlocked.Decrement(ref ((NativeComHeader*)self)->RefCount));
    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static uint GetParamId(void* self) => Self(self).ParamId;
    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int GetPointCount(void* self) => Self(self)._points.Count;
    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int GetPoint(void* self, int index, int* sampleOffset, double* value) {
        var pts = Self(self)._points;
        if (index < 0 || index >= pts.Count || sampleOffset == null || value == null) return Vst3Constants.kInvalidArgument;
        *sampleOffset = pts[index].Offset;
        *value = pts[index].Value;
        return Vst3Constants.kResultOk;
    }
    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int AddPoint(void* self, int sampleOffset, double value, int* index) {
        int i = Self(self).AddPointDirect(sampleOffset, value);
        if (index != null) *index = i;
        return Vst3Constants.kResultOk;
    }

    public void Dispose() {
        if (_native != null) { NativeMemory.Free(_native); _native = null; }
        if (_gch.IsAllocated) _gch.Free();
    }
}

internal sealed unsafe class HostParameterChangesCom : IDisposable {
    private static readonly void** s_vtbl;
    static HostParameterChangesCom() {
        s_vtbl = (void**)NativeMemory.AllocZeroed(6, (nuint)sizeof(void*));
        s_vtbl[0] = (delegate* unmanaged[Stdcall]<void*, byte*, void**, int>)&Qi;
        s_vtbl[1] = (delegate* unmanaged[Stdcall]<void*, uint>)&AddRef;
        s_vtbl[2] = (delegate* unmanaged[Stdcall]<void*, uint>)&Release;
        s_vtbl[3] = (delegate* unmanaged[Stdcall]<void*, int>)&GetParamCount;
        s_vtbl[4] = (delegate* unmanaged[Stdcall]<void*, int, void*>)&GetParamData;
        s_vtbl[5] = (delegate* unmanaged[Stdcall]<void*, uint*, int*, void*>)&AddParamData;
    }

    private readonly List<HostParamValueQueueCom> _pool = new List<HostParamValueQueueCom>(32);
    private int _activeCount = 0;
    private NativeComHeader* _native;
    private GCHandle _gch;
    public void* Ptr => _native;

    public HostParameterChangesCom() {
        _gch = GCHandle.Alloc(this);
        _native = (NativeComHeader*)NativeMemory.AllocZeroed(1, (nuint)sizeof(NativeComHeader));
        _native->LpVtbl = s_vtbl;
        _native->Handle = GCHandle.ToIntPtr(_gch);
        _native->RefCount = 1;
    }

    public void Clear() => _activeCount = 0;

    public HostParamValueQueueCom GetOrAddQueue(uint paramId, out int index) {
        for (int i = 0; i < _activeCount; i++) {
            if (_pool[i].ParamId == paramId) {
                index = i;
                return _pool[i];
            }
        }
        if (_activeCount >= _pool.Count) {
            _pool.Add(new HostParamValueQueueCom(paramId));
        } else {
            _pool[_activeCount].Reset(paramId);
        }
        index = _activeCount;
        return _pool[_activeCount++];
    }

    private static HostParameterChangesCom Self(void* p) => (HostParameterChangesCom)GCHandle.FromIntPtr(((NativeComHeader*)p)->Handle).Target;

    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int Qi(void* self, byte* iid, void** obj) {
        if (Vst3Iids.FUnknown.EqualsPtr(iid) || Vst3Iids.IParameterChanges.EqualsPtr(iid)) {
            Interlocked.Increment(ref ((NativeComHeader*)self)->RefCount);
            *obj = self;
            return Vst3Constants.kResultOk;
        }
        *obj = null;
        return Vst3Constants.kNoInterface;
    }
    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static uint AddRef(void* self) => (uint)Interlocked.Increment(ref ((NativeComHeader*)self)->RefCount);
    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static uint Release(void* self) => (uint)Math.Max(1, Interlocked.Decrement(ref ((NativeComHeader*)self)->RefCount));
    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int GetParamCount(void* self) => Self(self)._activeCount;
    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static void* GetParamData(void* self, int index) {
        var s = Self(self);
        if (index < 0 || index >= s._activeCount) return null;
        return s._pool[index].Ptr;
    }
    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static void* AddParamData(void* self, uint* id, int* index) {
        if (id == null) return null;
        var q = Self(self).GetOrAddQueue(*id, out int idx);
        if (index != null) *index = idx;
        return q.Ptr;
    }

    public void Dispose() {
        foreach (var q in _pool) q.Dispose();
        _pool.Clear();
        if (_native != null) { NativeMemory.Free(_native); _native = null; }
        if (_gch.IsAllocated) _gch.Free();
    }
}

internal sealed class ParsedVstPreset {
    public string ClassIdHex;
    public byte[] ComponentState;
    public byte[] ControllerState;
}

internal static class VstPresetBinary {
    // .vstpreset binary header:
    // 0..3: "VST3"
    // 4..7: int32 version (1)
    // 8..39: 32 ASCII hex chars of Component Class ID
    // 40..47: int64 chunk list offset
    // ... chunk payloads ...
    // at chunkListOffset: "List" (4B) + int32 count (4B) + count * [ char[4] id + int64 offset + int64 size ]
    public static ParsedVstPreset Read(string filePath) {
        byte[] raw = File.ReadAllBytes(filePath);
        if (raw.Length < 56) throw new InvalidDataException(".vstpreset file is too small (" + raw.Length + " bytes).");
        if (Encoding.ASCII.GetString(raw, 0, 4) != "VST3") throw new InvalidDataException(".vstpreset missing 'VST3' magic header.");
        int ver = BitConverter.ToInt32(raw, 4);
        if (ver < 1) throw new InvalidDataException("Unsupported .vstpreset format version: " + ver);
        string classId = Encoding.ASCII.GetString(raw, 8, 32).Trim().ToUpperInvariant();
        long listOffset = BitConverter.ToInt64(raw, 40);
        if (listOffset < 48 || listOffset + 8 > raw.Length) throw new InvalidDataException("Invalid .vstpreset chunk list offset: " + listOffset);
        if (Encoding.ASCII.GetString(raw, (int)listOffset, 4) != "List") throw new InvalidDataException(".vstpreset missing 'List' chunk marker.");
        int entryCount = BitConverter.ToInt32(raw, (int)listOffset + 4);
        if (entryCount < 0 || entryCount > 64 || listOffset + 8 + entryCount * 20L > raw.Length) {
            throw new InvalidDataException("Invalid .vstpreset chunk entry count: " + entryCount);
        }

        var res = new ParsedVstPreset { ClassIdHex = classId };
        int pos = (int)listOffset + 8;
        for (int i = 0; i < entryCount; i++) {
            string cid = Encoding.ASCII.GetString(raw, pos, 4);
            long cOff = BitConverter.ToInt64(raw, pos + 4);
            long cSize = BitConverter.ToInt64(raw, pos + 12);
            pos += 20;
            if (cOff < 48 || cSize < 0 || cOff + cSize > raw.Length) {
                throw new InvalidDataException("Corrupt .vstpreset chunk bounds for '" + cid + "'.");
            }
            if (cid == "Comp") {
                res.ComponentState = new byte[cSize];
                Buffer.BlockCopy(raw, (int)cOff, res.ComponentState, 0, (int)cSize);
            } else if (cid == "Cont") {
                res.ControllerState = new byte[cSize];
                Buffer.BlockCopy(raw, (int)cOff, res.ControllerState, 0, (int)cSize);
            }
        }
        return res;
    }

    public static void Write(string filePath, string classIdHex32, byte[] compState, byte[] contState) {
        if (string.IsNullOrWhiteSpace(classIdHex32) || classIdHex32.Length != 32) {
            throw new ArgumentException("classIdHex32 must be 32 uppercase hex characters.");
        }
        compState = compState ?? Array.Empty<byte>();
        var entries = new List<(string Id, long Offset, long Size)>();
        using (var ms = new MemoryStream())
        using (var bw = new BinaryWriter(ms, Encoding.ASCII, true)) {
            bw.Write(Encoding.ASCII.GetBytes("VST3"));
            bw.Write(1);
            bw.Write(Encoding.ASCII.GetBytes(classIdHex32.ToUpperInvariant()));
            bw.Write(0L); // placeholder for listOffset at 40

            long compOff = ms.Position;
            bw.Write(compState);
            entries.Add(("Comp", compOff, compState.Length));

            if (contState != null && contState.Length > 0) {
                long contOff = ms.Position;
                bw.Write(contState);
                entries.Add(("Cont", contOff, contState.Length));
            }

            long listOff = ms.Position;
            bw.Write(Encoding.ASCII.GetBytes("List"));
            bw.Write(entries.Count);
            foreach (var e in entries) {
                bw.Write(Encoding.ASCII.GetBytes(e.Id.PadRight(4).Substring(0, 4)));
                bw.Write(e.Offset);
                bw.Write(e.Size);
            }
            bw.Flush();
            ms.Position = 40;
            bw.Write(listOff);
            bw.Flush();

            string dir = Path.GetDirectoryName(Path.GetFullPath(filePath));
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            File.WriteAllBytes(filePath, ms.ToArray());
        }
    }
}

}
