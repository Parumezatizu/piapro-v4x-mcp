// PiaproTestSynth.vst3 — Deterministic Reference VST3 Instrument (C++20 + Official Steinberg vst3_c_api.h)
// Built with Clang/LLVM (zig c++ -target x86_64-windows-gnu) independently from the .NET 8 C# Host.

#include "vst3_c_api.h"
#include <atomic>
#include <cmath>
#include <cstring>
#include <algorithm>

namespace {

constexpr double kTwoPi = 6.28318530717958647692;

// Windows COM_COMPATIBLE=1 TUID builder
constexpr void MakeComUid(uint32_t l1, uint32_t l2, uint32_t l3, uint32_t l4, Steinberg_TUID out) {
    out[0]  = static_cast<char>(l1 & 0xFF);
    out[1]  = static_cast<char>((l1 >> 8) & 0xFF);
    out[2]  = static_cast<char>((l1 >> 16) & 0xFF);
    out[3]  = static_cast<char>((l1 >> 24) & 0xFF);
    out[4]  = static_cast<char>((l2 >> 16) & 0xFF);
    out[5]  = static_cast<char>((l2 >> 24) & 0xFF);
    out[6]  = static_cast<char>(l2 & 0xFF);
    out[7]  = static_cast<char>((l2 >> 8) & 0xFF);
    out[8]  = static_cast<char>((l3 >> 24) & 0xFF);
    out[9]  = static_cast<char>((l3 >> 16) & 0xFF);
    out[10] = static_cast<char>((l3 >> 8) & 0xFF);
    out[11] = static_cast<char>(l3 & 0xFF);
    out[12] = static_cast<char>((l4 >> 24) & 0xFF);
    out[13] = static_cast<char>((l4 >> 16) & 0xFF);
    out[14] = static_cast<char>((l4 >> 8) & 0xFF);
    out[15] = static_cast<char>(l4 & 0xFF);
}

bool UidEq(const Steinberg_TUID a, uint32_t l1, uint32_t l2, uint32_t l3, uint32_t l4) {
    Steinberg_TUID b{};
    MakeComUid(l1, l2, l3, l4, b);
    return std::memcmp(a, b, 16) == 0;
}

void WriteU16(Steinberg_char16* dst, int maxChars, const char* ascii) {
    int i = 0;
    for (; ascii[i] != 0 && i < maxChars - 1; ++i) {
        dst[i] = static_cast<Steinberg_char16>(static_cast<unsigned char>(ascii[i]));
    }
    dst[i] = 0;
}

// Class ID: A101B202C303D404E505F60607080910
constexpr uint32_t kCid1 = 0xA101B202, kCid2 = 0xC303D404, kCid3 = 0xE505F606, kCid4 = 0x07080910;

enum ParamIds : Steinberg_Vst_ParamID {
    kParamMasterGain  = 100,
    kParamWaveform    = 101, // 0=Sine, 1=Saw, 2=Square, 3=BellFM
    kParamAuxSend     = 102,
    kParamLatency256  = 103, // >= 0.5 enables 256-sample delay line & reports getLatencySamples()=256
    kParamProgram     = 104, // kIsProgramChange (0..3)
    kParamModWheel    = 201,
    kParamVolume      = 207,
    kParamPan         = 210,
    kParamExpression  = 211,
    kParamSustain     = 264,
    kParamAftertouch  = 328,
    kParamPitchBend   = 329,
};

struct Voice {
    bool active = false;
    bool keyHeld = false;
    bool sustained = false;
    int16_t channel = 0;
    int16_t pitch = 60;
    int32_t noteId = -1;
    float velocity = 0.8f;
    float tuningCents = 0.0f;
    float polyPressure = 0.0f;
    double phase = 0.0;
    double env = 0.0;
    bool releasing = false;
};

struct PresetBlob {
    uint32_t magic = 0x50545331; // 'PTS1'
    double masterGain = 0.8;
    double waveform = 0.0;
    double auxSend = 0.25;
    double latency256 = 0.0;
    double program = 0.0;
    double volume = 1.0;
    double pan = 0.5;
    double expression = 1.0;
};

struct TestSynthInstance {
    // Multiple COM interface facets inside single C++ struct (pointer-offset Thunks)
    const Steinberg_Vst_IComponentVtbl* lpVtblComp;
    const Steinberg_Vst_IAudioProcessorVtbl* lpVtblProc;
    const Steinberg_Vst_IEditControllerVtbl* lpVtblCtrl;
    const Steinberg_Vst_IMidiMappingVtbl* lpVtblMidi;
    const Steinberg_Vst_IUnitInfoVtbl* lpVtblUnit;
    const Steinberg_Vst_IKeyswitchControllerVtbl* lpVtblKs;

    std::atomic<uint32_t> refCount{1};
    double sampleRate = 48000.0;
    bool bus0Active = true;
    bool bus1Active = false;

    double pMasterGain = 0.8;
    double pWaveform   = 0.0; // 0..1 mapped to 0..3
    double pAuxSend    = 0.25;
    double pLatency256 = 0.0;
    double pProgram    = 0.0;
    double pModWheel   = 0.0;
    double pVolume     = 1.0;
    double pPan        = 0.5;
    double pExpression = 1.0;
    double pSustain    = 0.0;
    double pAftertouch = 0.0;
    double pPitchBend  = 0.5;
    double lfoPhase    = 0.0;

    int activeWaveOverride = -1; // set by keyswitches 24..26
    Voice voices[32]{};
    float delayL[256]{};
    float delayR[256]{};
    int delayIdx = 0;

    static TestSynthInstance* FromComp(void* p) { return reinterpret_cast<TestSynthInstance*>(p); }
    static TestSynthInstance* FromProc(void* p) { return reinterpret_cast<TestSynthInstance*>(reinterpret_cast<char*>(p) - offsetof(TestSynthInstance, lpVtblProc)); }
    static TestSynthInstance* FromCtrl(void* p) { return reinterpret_cast<TestSynthInstance*>(reinterpret_cast<char*>(p) - offsetof(TestSynthInstance, lpVtblCtrl)); }
    static TestSynthInstance* FromMidi(void* p) { return reinterpret_cast<TestSynthInstance*>(reinterpret_cast<char*>(p) - offsetof(TestSynthInstance, lpVtblMidi)); }
    static TestSynthInstance* FromUnit(void* p) { return reinterpret_cast<TestSynthInstance*>(reinterpret_cast<char*>(p) - offsetof(TestSynthInstance, lpVtblUnit)); }
    static TestSynthInstance* FromKs(void* p)   { return reinterpret_cast<TestSynthInstance*>(reinterpret_cast<char*>(p) - offsetof(TestSynthInstance, lpVtblKs)); }

    Steinberg_tresult QueryCommon(const Steinberg_TUID iid, void** obj) {
        if (!obj) return Steinberg_kInvalidArgument;
        if (UidEq(iid, 0x00000000, 0x00000000, 0xC0000000, 0x00000046) ||
            UidEq(iid, 0x22888DDB, 0x156E45AE, 0x8358B348, 0x08190625) ||
            UidEq(iid, 0xE831FF31, 0xF2D54301, 0x928EBBEE, 0x25697802)) {
            refCount.fetch_add(1);
            *obj = &lpVtblComp;
            return Steinberg_kResultOk;
        }
        if (UidEq(iid, 0x42043F99, 0xB7DA453C, 0xA569E79D, 0x9AAEC33D)) {
            refCount.fetch_add(1);
            *obj = &lpVtblProc;
            return Steinberg_kResultOk;
        }
        if (UidEq(iid, 0xDCD7BBE3, 0x7742448D, 0xA874AACC, 0x979C759E)) {
            refCount.fetch_add(1);
            *obj = &lpVtblCtrl;
            return Steinberg_kResultOk;
        }
        if (UidEq(iid, 0xDF0FF9F7, 0x49B74669, 0xB63AB732, 0x7ADBF5E5)) {
            refCount.fetch_add(1);
            *obj = &lpVtblMidi;
            return Steinberg_kResultOk;
        }
        if (UidEq(iid, 0x3D4BD6B5, 0x913A4FD2, 0xA886E768, 0xA5EB92C1)) {
            refCount.fetch_add(1);
            *obj = &lpVtblUnit;
            return Steinberg_kResultOk;
        }
        if (UidEq(iid, 0x1F2F76D3, 0xBFFB4B96, 0xB99527A5, 0x5EBCCEF4)) {
            refCount.fetch_add(1);
            *obj = &lpVtblKs;
            return Steinberg_kResultOk;
        }
        *obj = nullptr;
        return Steinberg_kNoInterface;
    }

    uint32_t AddRefCommon() { return refCount.fetch_add(1) + 1; }
    uint32_t ReleaseCommon() {
        uint32_t r = refCount.fetch_sub(1) - 1;
        if (r == 0) delete this;
        return r;
    }

    void ApplyProgram(int progIdx) {
        progIdx = std::clamp(progIdx, 0, 3);
        pProgram = progIdx / 3.0;
        if (progIdx == 0) { pWaveform = 0.0; pLatency256 = 0.0; }
        else if (progIdx == 1) { pWaveform = 1.0 / 3.0; pLatency256 = 0.0; }
        else if (progIdx == 2) { pWaveform = 2.0 / 3.0; pLatency256 = 0.0; }
        else if (progIdx == 3) { pWaveform = 0.0; pLatency256 = 1.0; } // Latency-256 test program
    }

    void SetParam(Steinberg_Vst_ParamID id, double v) {
        v = std::clamp(v, 0.0, 1.0);
        switch (id) {
            case kParamMasterGain: pMasterGain = v; break;
            case kParamWaveform:   pWaveform = v; activeWaveOverride = -1; break;
            case kParamAuxSend:    pAuxSend = v; break;
            case kParamLatency256: pLatency256 = v; break;
            case kParamProgram:    ApplyProgram(static_cast<int>(std::round(v * 3.0))); break;
            case kParamModWheel:   pModWheel = v; break;
            case kParamVolume:     pVolume = v; break;
            case kParamPan:        pPan = v; break;
            case kParamExpression: pExpression = v; break;
            case kParamSustain: {
                bool wasDown = pSustain >= 0.5;
                pSustain = v;
                bool nowDown = pSustain >= 0.5;
                if (wasDown && !nowDown) {
                    for (auto& vc : voices) {
                        if (vc.active && vc.sustained && !vc.keyHeld) {
                            vc.sustained = false;
                            vc.releasing = true;
                        }
                    }
                }
                break;
            }
            case kParamAftertouch: pAftertouch = v; break;
            case kParamPitchBend:  pPitchBend = v; break;
            default: break;
        }
    }

    double GetParam(Steinberg_Vst_ParamID id) const {
        switch (id) {
            case kParamMasterGain: return pMasterGain;
            case kParamWaveform:   return pWaveform;
            case kParamAuxSend:    return pAuxSend;
            case kParamLatency256: return pLatency256;
            case kParamProgram:    return pProgram;
            case kParamModWheel:   return pModWheel;
            case kParamVolume:     return pVolume;
            case kParamPan:        return pPan;
            case kParamExpression: return pExpression;
            case kParamSustain:    return pSustain;
            case kParamAftertouch: return pAftertouch;
            case kParamPitchBend:  return pPitchBend;
            default: return 0.0;
        }
    }

    void ResetDsp() {
        for (auto& v : voices) v = Voice{};
        std::memset(delayL, 0, sizeof(delayL));
        std::memset(delayR, 0, sizeof(delayR));
        delayIdx = 0;
        lfoPhase = 0.0;
    }

    void HandleEvent(const Steinberg_Vst_Event& e) {
        if (e.type == Steinberg_Vst_Event_EventTypes_kNoteOnEvent) {
            int16_t pitch = e.Steinberg_Vst_Event_noteOn.pitch;
            float vel = e.Steinberg_Vst_Event_noteOn.velocity;
            if (pitch >= 24 && pitch <= 26) {
                activeWaveOverride = pitch - 24; // Keyswitches C1=Sine, C#1=Saw, D1=Square
                return;
            }
            if (vel <= 0.0f) {
                NoteOff(e.Steinberg_Vst_Event_noteOn.channel, pitch, e.Steinberg_Vst_Event_noteOn.noteId);
                return;
            }
            int slot = -1;
            for (int i = 0; i < 32; ++i) {
                if (!voices[i].active) { slot = i; break; }
            }
            if (slot < 0) slot = 0;
            Voice& v = voices[slot];
            v.active = true;
            v.keyHeld = true;
            v.sustained = false;
            v.releasing = false;
            v.channel = e.Steinberg_Vst_Event_noteOn.channel;
            v.pitch = pitch;
            v.noteId = e.Steinberg_Vst_Event_noteOn.noteId;
            v.velocity = std::clamp(vel, 0.001f, 1.0f);
            v.tuningCents = e.Steinberg_Vst_Event_noteOn.tuning;
            v.polyPressure = 0.0f;
            v.phase = 0.0;
            v.env = 1.0; // instant clean phase start for exact mathematical onset verification
        } else if (e.type == Steinberg_Vst_Event_EventTypes_kNoteOffEvent) {
            NoteOff(e.Steinberg_Vst_Event_noteOff.channel, e.Steinberg_Vst_Event_noteOff.pitch, e.Steinberg_Vst_Event_noteOff.noteId);
        } else if (e.type == Steinberg_Vst_Event_EventTypes_kPolyPressureEvent) {
            for (auto& v : voices) {
                if (v.active && v.pitch == e.Steinberg_Vst_Event_polyPressure.pitch) {
                    v.polyPressure = std::clamp(e.Steinberg_Vst_Event_polyPressure.pressure, 0.0f, 1.0f);
                }
            }
        }
    }

    void NoteOff(int16_t ch, int16_t pitch, int32_t noteId) {
        if (pitch >= 24 && pitch <= 26) return;
        for (auto& v : voices) {
            if (!v.active) continue;
            bool match = (noteId >= 0 && v.noteId == noteId) || (v.pitch == pitch && v.channel == ch && v.keyHeld);
            if (match) {
                v.keyHeld = false;
                if (pSustain >= 0.5) {
                    v.sustained = true;
                } else {
                    v.releasing = true;
                }
            }
        }
    }
};

// --- IComponent ---
Steinberg_tresult SMTG_STDMETHODCALLTYPE Comp_QI(void* self, const Steinberg_TUID iid, void** obj) { return TestSynthInstance::FromComp(self)->QueryCommon(iid, obj); }
Steinberg_uint32 SMTG_STDMETHODCALLTYPE Comp_AddRef(void* self) { return TestSynthInstance::FromComp(self)->AddRefCommon(); }
Steinberg_uint32 SMTG_STDMETHODCALLTYPE Comp_Release(void* self) { return TestSynthInstance::FromComp(self)->ReleaseCommon(); }
Steinberg_tresult SMTG_STDMETHODCALLTYPE Comp_Init(void*, Steinberg_FUnknown*) { return Steinberg_kResultOk; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE Comp_Term(void*) { return Steinberg_kResultOk; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE Comp_GetCtrlCid(void*, Steinberg_TUID cid) {
    MakeComUid(kCid1, kCid2, kCid3, kCid4, cid);
    return Steinberg_kResultOk;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE Comp_SetIoMode(void*, Steinberg_Vst_IoMode) { return Steinberg_kResultOk; }
Steinberg_int32 SMTG_STDMETHODCALLTYPE Comp_GetBusCount(void*, Steinberg_Vst_MediaType type, Steinberg_Vst_BusDirection dir) {
    if (type == Steinberg_Vst_MediaTypes_kAudio && dir == Steinberg_Vst_BusDirections_kOutput) return 2; // Main + Aux
    if (type == Steinberg_Vst_MediaTypes_kEvent && dir == Steinberg_Vst_BusDirections_kInput) return 1;
    return 0;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE Comp_GetBusInfo(void*, Steinberg_Vst_MediaType type, Steinberg_Vst_BusDirection dir, Steinberg_int32 idx, Steinberg_Vst_BusInfo* bus) {
    if (!bus) return Steinberg_kInvalidArgument;
    std::memset(bus, 0, sizeof(*bus));
    bus->mediaType = type;
    bus->direction = dir;
    if (type == Steinberg_Vst_MediaTypes_kAudio && dir == Steinberg_Vst_BusDirections_kOutput && (idx == 0 || idx == 1)) {
        bus->channelCount = 2;
        WriteU16(bus->name, 128, idx == 0 ? "Main Out" : "Aux Sub Out");
        bus->busType = idx == 0 ? Steinberg_Vst_BusTypes_kMain : Steinberg_Vst_BusTypes_kAux;
        bus->flags = idx == 0 ? Steinberg_Vst_BusInfo_BusFlags_kDefaultActive : 0;
        return Steinberg_kResultOk;
    }
    if (type == Steinberg_Vst_MediaTypes_kEvent && dir == Steinberg_Vst_BusDirections_kInput && idx == 0) {
        bus->channelCount = 16;
        WriteU16(bus->name, 128, "MIDI Event In");
        bus->busType = Steinberg_Vst_BusTypes_kMain;
        bus->flags = Steinberg_Vst_BusInfo_BusFlags_kDefaultActive;
        return Steinberg_kResultOk;
    }
    return Steinberg_kInvalidArgument;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE Comp_GetRouting(void*, Steinberg_Vst_RoutingInfo*, Steinberg_Vst_RoutingInfo*) { return Steinberg_kNotImplemented; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE Comp_ActivateBus(void* self, Steinberg_Vst_MediaType type, Steinberg_Vst_BusDirection dir, Steinberg_int32 idx, Steinberg_TBool state) {
    auto* s = TestSynthInstance::FromComp(self);
    if (type == Steinberg_Vst_MediaTypes_kAudio && dir == Steinberg_Vst_BusDirections_kOutput) {
        if (idx == 0) s->bus0Active = (state != 0);
        else if (idx == 1) s->bus1Active = (state != 0);
    }
    return Steinberg_kResultOk;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE Comp_SetActive(void* self, Steinberg_TBool state) {
    if (state) TestSynthInstance::FromComp(self)->ResetDsp();
    return Steinberg_kResultOk;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE Comp_SetState(void* self, Steinberg_IBStream* stream) {
    if (!stream) return Steinberg_kInvalidArgument;
    PresetBlob b{};
    Steinberg_int32 nRead = 0;
    stream->lpVtbl->read(stream, &b, sizeof(b), &nRead);
    if (nRead == sizeof(b) && b.magic == 0x50545331) {
        auto* s = TestSynthInstance::FromComp(self);
        s->pMasterGain = std::clamp(b.masterGain, 0.0, 1.0);
        s->pWaveform   = std::clamp(b.waveform, 0.0, 1.0);
        s->pAuxSend    = std::clamp(b.auxSend, 0.0, 1.0);
        s->pLatency256 = std::clamp(b.latency256, 0.0, 1.0);
        s->pProgram    = std::clamp(b.program, 0.0, 1.0);
        s->pVolume     = std::clamp(b.volume, 0.0, 1.0);
        s->pPan        = std::clamp(b.pan, 0.0, 1.0);
        s->pExpression = std::clamp(b.expression, 0.0, 1.0);
        s->activeWaveOverride = -1;
        return Steinberg_kResultOk;
    }
    return Steinberg_kResultFalse;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE Comp_GetState(void* self, Steinberg_IBStream* stream) {
    if (!stream) return Steinberg_kInvalidArgument;
    auto* s = TestSynthInstance::FromComp(self);
    PresetBlob b{};
    b.masterGain = s->pMasterGain;
    b.waveform   = s->pWaveform;
    b.auxSend    = s->pAuxSend;
    b.latency256 = s->pLatency256;
    b.program    = s->pProgram;
    b.volume     = s->pVolume;
    b.pan        = s->pPan;
    b.expression = s->pExpression;
    Steinberg_int32 nWritten = 0;
    return stream->lpVtbl->write(stream, &b, sizeof(b), &nWritten);
}

// --- IAudioProcessor ---
Steinberg_tresult SMTG_STDMETHODCALLTYPE Proc_QI(void* self, const Steinberg_TUID iid, void** obj) { return TestSynthInstance::FromProc(self)->QueryCommon(iid, obj); }
Steinberg_uint32 SMTG_STDMETHODCALLTYPE Proc_AddRef(void* self) { return TestSynthInstance::FromProc(self)->AddRefCommon(); }
Steinberg_uint32 SMTG_STDMETHODCALLTYPE Proc_Release(void* self) { return TestSynthInstance::FromProc(self)->ReleaseCommon(); }
Steinberg_tresult SMTG_STDMETHODCALLTYPE Proc_SetBusArr(void*, Steinberg_Vst_SpeakerArrangement*, Steinberg_int32, Steinberg_Vst_SpeakerArrangement*, Steinberg_int32) { return Steinberg_kResultOk; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE Proc_GetBusArr(void*, Steinberg_Vst_BusDirection, Steinberg_int32, Steinberg_Vst_SpeakerArrangement* arr) {
    if (!arr) return Steinberg_kInvalidArgument;
    *arr = 3; // Stereo
    return Steinberg_kResultOk;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE Proc_CanSampleSize(void*, Steinberg_int32 sz) {
    return sz == Steinberg_Vst_SymbolicSampleSizes_kSample32 ? Steinberg_kResultOk : Steinberg_kResultFalse;
}
Steinberg_uint32 SMTG_STDMETHODCALLTYPE Proc_GetLatency(void* self) {
    return TestSynthInstance::FromProc(self)->pLatency256 >= 0.5 ? 256u : 0u;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE Proc_Setup(void* self, Steinberg_Vst_ProcessSetup* setup) {
    if (!setup) return Steinberg_kInvalidArgument;
    if (setup->symbolicSampleSize != Steinberg_Vst_SymbolicSampleSizes_kSample32) return Steinberg_kInvalidArgument;
    TestSynthInstance::FromProc(self)->sampleRate = setup->sampleRate > 1000.0 ? setup->sampleRate : 48000.0;
    return Steinberg_kResultOk;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE Proc_SetProcessing(void* self, Steinberg_TBool state) {
    if (state) TestSynthInstance::FromProc(self)->ResetDsp();
    return Steinberg_kResultOk;
}
Steinberg_uint32 SMTG_STDMETHODCALLTYPE Proc_GetTail(void* self) {
    return static_cast<Steinberg_uint32>(TestSynthInstance::FromProc(self)->sampleRate * 0.15);
}

Steinberg_tresult SMTG_STDMETHODCALLTYPE Proc_Process(void* self, Steinberg_Vst_ProcessData* data) {
    if (!data) return Steinberg_kInvalidArgument;
    auto* s = TestSynthInstance::FromProc(self);
    int32_t nFrames = data->numSamples;
    if (nFrames <= 0) return Steinberg_kResultOk;

    int32_t evCount = 0;
    if (data->inputEvents) evCount = data->inputEvents->lpVtbl->getEventCount(data->inputEvents);
    int32_t evIdx = 0;
    Steinberg_Vst_Event curEv{};
    bool hasEv = false;
    if (evIdx < evCount) {
        hasEv = (data->inputEvents->lpVtbl->getEvent(data->inputEvents, evIdx, &curEv) == Steinberg_kResultOk);
    }

    // Collect parameter queues
    struct ParamCursor {
        Steinberg_Vst_IParamValueQueue* q;
        Steinberg_Vst_ParamID id;
        int32_t count;
        int32_t nextIdx;
        int32_t nextOffset;
        double nextVal;
    };
    ParamCursor pCursors[16]{};
    int32_t numPCursors = 0;
    if (data->inputParameterChanges) {
        int32_t pCnt = std::min<int32_t>(16, data->inputParameterChanges->lpVtbl->getParameterCount(data->inputParameterChanges));
        for (int32_t i = 0; i < pCnt; ++i) {
            auto* q = data->inputParameterChanges->lpVtbl->getParameterData(data->inputParameterChanges, i);
            if (!q) continue;
            int32_t ptCnt = q->lpVtbl->getPointCount(q);
            if (ptCnt <= 0) continue;
            int32_t off = 0; double val = 0.0;
            q->lpVtbl->getPoint(q, 0, &off, &val);
            pCursors[numPCursors++] = { q, q->lpVtbl->getParameterId(q), ptCnt, 0, off, val };
        }
    }

    float* out0L = (data->numOutputs >= 1 && data->outputs[0].numChannels >= 1) ? data->outputs[0].Steinberg_Vst_AudioBusBuffers_channelBuffers32[0] : nullptr;
    float* out0R = (data->numOutputs >= 1 && data->outputs[0].numChannels >= 2) ? data->outputs[0].Steinberg_Vst_AudioBusBuffers_channelBuffers32[1] : out0L;
    float* out1L = (data->numOutputs >= 2 && data->outputs[1].numChannels >= 1) ? data->outputs[1].Steinberg_Vst_AudioBusBuffers_channelBuffers32[0] : nullptr;
    float* out1R = (data->numOutputs >= 2 && data->outputs[1].numChannels >= 2) ? data->outputs[1].Steinberg_Vst_AudioBusBuffers_channelBuffers32[1] : out1L;

    double sr = s->sampleRate;
    double relStep = 1.0 / (0.040 * sr); // 40ms smooth release

    for (int32_t f = 0; f < nFrames; ++f) {
        // Apply sample-accurate parameter changes at frame f
        for (int32_t pc = 0; pc < numPCursors; ++pc) {
            auto& cur = pCursors[pc];
            while (cur.nextIdx < cur.count && cur.nextOffset <= f) {
                s->SetParam(cur.id, cur.nextVal);
                cur.nextIdx++;
                if (cur.nextIdx < cur.count) {
                    cur.q->lpVtbl->getPoint(cur.q, cur.nextIdx, &cur.nextOffset, &cur.nextVal);
                }
            }
        }

        // Apply sample-accurate note/polyPressure events at frame f
        while (hasEv && curEv.sampleOffset <= f) {
            s->HandleEvent(curEv);
            evIdx++;
            if (evIdx < evCount) {
                hasEv = (data->inputEvents->lpVtbl->getEvent(data->inputEvents, evIdx, &curEv) == Steinberg_kResultOk);
            } else {
                hasEv = false;
            }
        }

        double bendSemis = (s->pPitchBend - 0.5) * 4.0; // +-2 semitones
        double vibSemis = std::sin(s->lfoPhase) * (s->pModWheel * 0.45);
        s->lfoPhase += kTwoPi * 5.5 / sr;
        if (s->lfoPhase >= kTwoPi) s->lfoPhase -= kTwoPi;

        int waveType = s->activeWaveOverride >= 0 ? s->activeWaveOverride : static_cast<int>(std::round(s->pWaveform * 3.0));
        double sum = 0.0;

        for (auto& v : s->voices) {
            if (!v.active) continue;
            if (v.releasing) {
                v.env -= relStep;
                if (v.env <= 0.0) {
                    v.env = 0.0;
                    v.active = false;
                    continue;
                }
            }
            double pitchSemis = v.pitch + (v.tuningCents / 100.0) + bendSemis + vibSemis;
            double freq = 440.0 * std::pow(2.0, (pitchSemis - 69.0) / 12.0);
            double osc = 0.0;
            if (waveType == 0) {
                osc = std::sin(v.phase);
            } else if (waveType == 1) {
                double u = v.phase / kTwoPi;
                osc = (2.0 * u - 1.0) * 0.75;
            } else if (waveType == 2) {
                osc = (v.phase < 3.141592653589793 ? 0.65 : -0.65);
            } else {
                osc = std::sin(v.phase + 1.4 * std::sin(v.phase * 2.0)) * 0.8;
            }
            v.phase += kTwoPi * freq / sr;
            if (v.phase >= kTwoPi) v.phase -= kTwoPi;

            double amp = std::pow(static_cast<double>(v.velocity), 1.2) * v.env * (1.0 + 0.25 * (s->pAftertouch + v.polyPressure));
            sum += osc * amp * 0.35;
        }

        double master = s->pMasterGain * s->pVolume * s->pExpression;
        double panAngle = s->pPan * 1.5707963267948966;
        float sigL = static_cast<float>(sum * master * std::cos(panAngle));
        float sigR = static_cast<float>(sum * master * std::sin(panAngle));

        if (s->pLatency256 >= 0.5) {
            float delayedL = s->delayL[s->delayIdx];
            float delayedR = s->delayR[s->delayIdx];
            s->delayL[s->delayIdx] = sigL;
            s->delayR[s->delayIdx] = sigR;
            s->delayIdx = (s->delayIdx + 1) & 255;
            sigL = delayedL;
            sigR = delayedR;
        }

        if (out0L) out0L[f] = sigL;
        if (out0R && out0R != out0L) out0R[f] = sigR;
        if (out1L) out1L[f] = static_cast<float>(sigL * s->pAuxSend);
        if (out1R && out1R != out1L) out1R[f] = static_cast<float>(sigR * s->pAuxSend);
    }
    return Steinberg_kResultOk;
}

// --- IEditController ---
struct ParamDef {
    uint32_t id;
    const char* title;
    const char* shortTitle;
    int32_t steps;
    double defVal;
    int32_t flags;
};

constexpr ParamDef kParams[] = {
    { kParamMasterGain, "Master Gain",  "Gain",  0, 0.8,  Steinberg_Vst_ParameterInfo_ParameterFlags_kCanAutomate },
    { kParamWaveform,   "Waveform",     "Wave",  3, 0.0,  Steinberg_Vst_ParameterInfo_ParameterFlags_kCanAutomate | Steinberg_Vst_ParameterInfo_ParameterFlags_kIsList },
    { kParamAuxSend,    "Aux Bus Send", "Aux",   0, 0.25, Steinberg_Vst_ParameterInfo_ParameterFlags_kCanAutomate },
    { kParamLatency256, "Latency 256",  "Lat",   1, 0.0,  Steinberg_Vst_ParameterInfo_ParameterFlags_kCanAutomate },
    { kParamProgram,    "Program",      "Prog",  3, 0.0,  Steinberg_Vst_ParameterInfo_ParameterFlags_kCanAutomate | Steinberg_Vst_ParameterInfo_ParameterFlags_kIsProgramChange | Steinberg_Vst_ParameterInfo_ParameterFlags_kIsList },
    { kParamModWheel,   "Mod Wheel",    "Mod",   0, 0.0,  Steinberg_Vst_ParameterInfo_ParameterFlags_kCanAutomate },
    { kParamVolume,     "Channel Vol",  "Vol",   0, 1.0,  Steinberg_Vst_ParameterInfo_ParameterFlags_kCanAutomate },
    { kParamPan,        "Channel Pan",  "Pan",   0, 0.5,  Steinberg_Vst_ParameterInfo_ParameterFlags_kCanAutomate },
    { kParamExpression, "Expression",   "Expr",  0, 1.0,  Steinberg_Vst_ParameterInfo_ParameterFlags_kCanAutomate },
    { kParamSustain,    "Sustain",      "Sus",   1, 0.0,  Steinberg_Vst_ParameterInfo_ParameterFlags_kCanAutomate },
    { kParamAftertouch, "Aftertouch",   "AT",    0, 0.0,  Steinberg_Vst_ParameterInfo_ParameterFlags_kCanAutomate },
    { kParamPitchBend,  "Pitch Bend",   "Bend",  0, 0.5,  Steinberg_Vst_ParameterInfo_ParameterFlags_kCanAutomate },
};
constexpr int32_t kNumParams = static_cast<int32_t>(sizeof(kParams) / sizeof(kParams[0]));

Steinberg_tresult SMTG_STDMETHODCALLTYPE Ctrl_QI(void* self, const Steinberg_TUID iid, void** obj) { return TestSynthInstance::FromCtrl(self)->QueryCommon(iid, obj); }
Steinberg_uint32 SMTG_STDMETHODCALLTYPE Ctrl_AddRef(void* self) { return TestSynthInstance::FromCtrl(self)->AddRefCommon(); }
Steinberg_uint32 SMTG_STDMETHODCALLTYPE Ctrl_Release(void* self) { return TestSynthInstance::FromCtrl(self)->ReleaseCommon(); }
Steinberg_tresult SMTG_STDMETHODCALLTYPE Ctrl_Init(void*, Steinberg_FUnknown*) { return Steinberg_kResultOk; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE Ctrl_Term(void*) { return Steinberg_kResultOk; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE Ctrl_SetCompState(void* self, Steinberg_IBStream* st) { return Comp_SetState(&TestSynthInstance::FromCtrl(self)->lpVtblComp, st); }
Steinberg_tresult SMTG_STDMETHODCALLTYPE Ctrl_SetState(void*, Steinberg_IBStream*) { return Steinberg_kResultOk; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE Ctrl_GetState(void*, Steinberg_IBStream*) { return Steinberg_kResultOk; }
Steinberg_int32 SMTG_STDMETHODCALLTYPE Ctrl_GetParamCount(void*) { return kNumParams; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE Ctrl_GetParamInfo(void*, Steinberg_int32 idx, Steinberg_Vst_ParameterInfo* info) {
    if (!info || idx < 0 || idx >= kNumParams) return Steinberg_kInvalidArgument;
    std::memset(info, 0, sizeof(*info));
    const auto& d = kParams[idx];
    info->id = d.id;
    WriteU16(info->title, 128, d.title);
    WriteU16(info->shortTitle, 128, d.shortTitle);
    info->stepCount = d.steps;
    info->defaultNormalizedValue = d.defVal;
    info->unitId = 0;
    info->flags = d.flags;
    return Steinberg_kResultOk;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE Ctrl_GetStrByVal(void*, Steinberg_Vst_ParamID, Steinberg_Vst_ParamValue, Steinberg_Vst_String128 str) {
    if (str) str[0] = 0;
    return Steinberg_kResultOk;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE Ctrl_GetValByStr(void*, Steinberg_Vst_ParamID, Steinberg_Vst_TChar*, Steinberg_Vst_ParamValue*) { return Steinberg_kNotImplemented; }
Steinberg_Vst_ParamValue SMTG_STDMETHODCALLTYPE Ctrl_NormToPlain(void*, Steinberg_Vst_ParamID, Steinberg_Vst_ParamValue v) { return v; }
Steinberg_Vst_ParamValue SMTG_STDMETHODCALLTYPE Ctrl_PlainToNorm(void*, Steinberg_Vst_ParamID, Steinberg_Vst_ParamValue v) { return v; }
Steinberg_Vst_ParamValue SMTG_STDMETHODCALLTYPE Ctrl_GetParamNorm(void* self, Steinberg_Vst_ParamID id) { return TestSynthInstance::FromCtrl(self)->GetParam(id); }
Steinberg_tresult SMTG_STDMETHODCALLTYPE Ctrl_SetParamNorm(void* self, Steinberg_Vst_ParamID id, Steinberg_Vst_ParamValue val) {
    TestSynthInstance::FromCtrl(self)->SetParam(id, val);
    return Steinberg_kResultOk;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE Ctrl_SetHandler(void*, Steinberg_Vst_IComponentHandler*) { return Steinberg_kResultOk; }
Steinberg_IPlugView* SMTG_STDMETHODCALLTYPE Ctrl_CreateView(void*, Steinberg_FIDString) { return nullptr; }

// --- IMidiMapping ---
Steinberg_tresult SMTG_STDMETHODCALLTYPE Midi_QI(void* self, const Steinberg_TUID iid, void** obj) { return TestSynthInstance::FromMidi(self)->QueryCommon(iid, obj); }
Steinberg_uint32 SMTG_STDMETHODCALLTYPE Midi_AddRef(void* self) { return TestSynthInstance::FromMidi(self)->AddRefCommon(); }
Steinberg_uint32 SMTG_STDMETHODCALLTYPE Midi_Release(void* self) { return TestSynthInstance::FromMidi(self)->ReleaseCommon(); }
Steinberg_tresult SMTG_STDMETHODCALLTYPE Midi_GetAssign(void*, Steinberg_int32, Steinberg_int16, Steinberg_Vst_CtrlNumber cc, Steinberg_Vst_ParamID* id) {
    if (!id) return Steinberg_kInvalidArgument;
    switch (cc) {
        case 1:   *id = kParamModWheel;   return Steinberg_kResultOk;
        case 7:   *id = kParamVolume;     return Steinberg_kResultOk;
        case 10:  *id = kParamPan;        return Steinberg_kResultOk;
        case 11:  *id = kParamExpression; return Steinberg_kResultOk;
        case 64:  *id = kParamSustain;    return Steinberg_kResultOk;
        case 128: *id = kParamAftertouch; return Steinberg_kResultOk;
        case 129: *id = kParamPitchBend;  return Steinberg_kResultOk;
        case 130: *id = kParamProgram;    return Steinberg_kResultOk;
        default: return Steinberg_kResultFalse;
    }
}

// --- IUnitInfo ---
constexpr const char* kProgramNames[4] = { "Pure Sine 440", "Warm Saw", "Hollow Square", "Latency 256 Sine" };
Steinberg_tresult SMTG_STDMETHODCALLTYPE Unit_QI(void* self, const Steinberg_TUID iid, void** obj) { return TestSynthInstance::FromUnit(self)->QueryCommon(iid, obj); }
Steinberg_uint32 SMTG_STDMETHODCALLTYPE Unit_AddRef(void* self) { return TestSynthInstance::FromUnit(self)->AddRefCommon(); }
Steinberg_uint32 SMTG_STDMETHODCALLTYPE Unit_Release(void* self) { return TestSynthInstance::FromUnit(self)->ReleaseCommon(); }
Steinberg_int32 SMTG_STDMETHODCALLTYPE Unit_GetUnitCount(void*) { return 1; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE Unit_GetUnitInfo(void*, Steinberg_int32 idx, Steinberg_Vst_UnitInfo* info) {
    if (!info || idx != 0) return Steinberg_kInvalidArgument;
    std::memset(info, 0, sizeof(*info));
    info->id = 0; info->parentUnitId = -1; info->programListId = 1;
    WriteU16(info->name, 128, "Root");
    return Steinberg_kResultOk;
}
Steinberg_int32 SMTG_STDMETHODCALLTYPE Unit_GetPLCount(void*) { return 1; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE Unit_GetPLInfo(void*, Steinberg_int32 idx, Steinberg_Vst_ProgramListInfo* info) {
    if (!info || idx != 0) return Steinberg_kInvalidArgument;
    std::memset(info, 0, sizeof(*info));
    info->id = 1; info->programCount = 4;
    WriteU16(info->name, 128, "Factory Programs");
    return Steinberg_kResultOk;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE Unit_GetProgName(void*, Steinberg_Vst_ProgramListID lid, Steinberg_int32 pidx, Steinberg_Vst_String128 name) {
    if (!name || lid != 1 || pidx < 0 || pidx >= 4) return Steinberg_kInvalidArgument;
    WriteU16(name, 128, kProgramNames[pidx]);
    return Steinberg_kResultOk;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE Unit_GetProgInfo(void*, Steinberg_Vst_ProgramListID, Steinberg_int32, Steinberg_Vst_CString, Steinberg_Vst_String128) { return Steinberg_kNotImplemented; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE Unit_HasPitchNames(void*, Steinberg_Vst_ProgramListID, Steinberg_int32) { return Steinberg_kResultFalse; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE Unit_GetPitchName(void*, Steinberg_Vst_ProgramListID, Steinberg_int32, Steinberg_int16, Steinberg_Vst_String128) { return Steinberg_kNotImplemented; }
Steinberg_Vst_UnitID SMTG_STDMETHODCALLTYPE Unit_GetSel(void*) { return 0; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE Unit_Sel(void*, Steinberg_Vst_UnitID) { return Steinberg_kResultOk; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE Unit_GetByBus(void*, Steinberg_Vst_MediaType, Steinberg_Vst_BusDirection, Steinberg_int32, Steinberg_int32, Steinberg_Vst_UnitID* uid) {
    if (!uid) return Steinberg_kInvalidArgument;
    *uid = 0; return Steinberg_kResultOk;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE Unit_SetProgData(void*, Steinberg_int32, Steinberg_int32, Steinberg_IBStream*) { return Steinberg_kNotImplemented; }

// --- IKeyswitchController ---
Steinberg_tresult SMTG_STDMETHODCALLTYPE Ks_QI(void* self, const Steinberg_TUID iid, void** obj) { return TestSynthInstance::FromKs(self)->QueryCommon(iid, obj); }
Steinberg_uint32 SMTG_STDMETHODCALLTYPE Ks_AddRef(void* self) { return TestSynthInstance::FromKs(self)->AddRefCommon(); }
Steinberg_uint32 SMTG_STDMETHODCALLTYPE Ks_Release(void* self) { return TestSynthInstance::FromKs(self)->ReleaseCommon(); }
Steinberg_int32 SMTG_STDMETHODCALLTYPE Ks_GetCount(void*, Steinberg_int32, Steinberg_int16) { return 3; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE Ks_GetInfo(void*, Steinberg_int32, Steinberg_int16, Steinberg_int32 idx, Steinberg_Vst_KeyswitchInfo* info) {
    if (!info || idx < 0 || idx >= 3) return Steinberg_kInvalidArgument;
    std::memset(info, 0, sizeof(*info));
    const char* names[3] = { "Sine Wave", "Saw Wave", "Square Wave" };
    WriteU16(info->title, 128, names[idx]);
    WriteU16(info->shortTitle, 128, names[idx]);
    info->keyswitchMin = 24 + idx;
    info->keyswitchMax = 24 + idx;
    info->keyRemapped = -1;
    return Steinberg_kResultOk;
}

const Steinberg_Vst_IComponentVtbl kCompVtbl = {
    Comp_QI, Comp_AddRef, Comp_Release, Comp_Init, Comp_Term,
    Comp_GetCtrlCid, Comp_SetIoMode, Comp_GetBusCount, Comp_GetBusInfo,
    Comp_GetRouting, Comp_ActivateBus, Comp_SetActive, Comp_SetState, Comp_GetState
};
const Steinberg_Vst_IAudioProcessorVtbl kProcVtbl = {
    Proc_QI, Proc_AddRef, Proc_Release, Proc_SetBusArr, Proc_GetBusArr,
    Proc_CanSampleSize, Proc_GetLatency, Proc_Setup, Proc_SetProcessing, Proc_Process, Proc_GetTail
};
const Steinberg_Vst_IEditControllerVtbl kCtrlVtbl = {
    Ctrl_QI, Ctrl_AddRef, Ctrl_Release, Ctrl_Init, Ctrl_Term,
    Ctrl_SetCompState, Ctrl_SetState, Ctrl_GetState, Ctrl_GetParamCount, Ctrl_GetParamInfo,
    Ctrl_GetStrByVal, Ctrl_GetValByStr, Ctrl_NormToPlain, Ctrl_PlainToNorm,
    Ctrl_GetParamNorm, Ctrl_SetParamNorm, Ctrl_SetHandler, Ctrl_CreateView
};
const Steinberg_Vst_IMidiMappingVtbl kMidiVtbl = { Midi_QI, Midi_AddRef, Midi_Release, Midi_GetAssign };
const Steinberg_Vst_IUnitInfoVtbl kUnitVtbl = {
    Unit_QI, Unit_AddRef, Unit_Release, Unit_GetUnitCount, Unit_GetUnitInfo,
    Unit_GetPLCount, Unit_GetPLInfo, Unit_GetProgName, Unit_GetProgInfo,
    Unit_HasPitchNames, Unit_GetPitchName, Unit_GetSel, Unit_Sel, Unit_GetByBus, Unit_SetProgData
};
const Steinberg_Vst_IKeyswitchControllerVtbl kKsVtbl = { Ks_QI, Ks_AddRef, Ks_Release, Ks_GetCount, Ks_GetInfo };

// --- IPluginFactory2 ---
struct FactorySingleton {
    const Steinberg_IPluginFactory2Vtbl* lpVtbl;
};

Steinberg_tresult SMTG_STDMETHODCALLTYPE Fact_QI(void* self, const Steinberg_TUID iid, void** obj) {
    if (!obj) return Steinberg_kInvalidArgument;
    if (UidEq(iid, 0x00000000, 0x00000000, 0xC0000000, 0x00000046) ||
        UidEq(iid, 0x7A4D811C, 0x52114A1F, 0xAED9D2EE, 0x0B43BF9F) ||
        UidEq(iid, 0x0007B650, 0xF24B4C0B, 0xA464EDB9, 0xF00B2ABB)) {
        *obj = self;
        return Steinberg_kResultOk;
    }
    *obj = nullptr;
    return Steinberg_kNoInterface;
}
Steinberg_uint32 SMTG_STDMETHODCALLTYPE Fact_AddRef(void*) { return 1; }
Steinberg_uint32 SMTG_STDMETHODCALLTYPE Fact_Release(void*) { return 1; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE Fact_GetInfo(void*, Steinberg_PFactoryInfo* info) {
    if (!info) return Steinberg_kInvalidArgument;
    std::memset(info, 0, sizeof(*info));
    std::strncpy(info->vendor, "Piapro MCP Test Suite", 63);
    std::strncpy(info->url, "https://local.invalid", 255);
    std::strncpy(info->email, "noreply@local.invalid", 127);
    info->flags = 0x10; // kUnicode
    return Steinberg_kResultOk;
}
Steinberg_int32 SMTG_STDMETHODCALLTYPE Fact_Count(void*) { return 1; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE Fact_GetClassInfo(void*, Steinberg_int32 idx, Steinberg_PClassInfo* info) {
    if (!info || idx != 0) return Steinberg_kInvalidArgument;
    std::memset(info, 0, sizeof(*info));
    MakeComUid(kCid1, kCid2, kCid3, kCid4, info->cid);
    info->cardinality = 0x7FFFFFFF;
    std::strncpy(info->category, "Audio Module Class", 31);
    std::strncpy(info->name, "Piapro Reference Test Synth", 63);
    return Steinberg_kResultOk;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE Fact_GetClassInfo2(void*, Steinberg_int32 idx, Steinberg_PClassInfo2* info) {
    if (!info || idx != 0) return Steinberg_kInvalidArgument;
    std::memset(info, 0, sizeof(*info));
    MakeComUid(kCid1, kCid2, kCid3, kCid4, info->cid);
    info->cardinality = 0x7FFFFFFF;
    std::strncpy(info->category, "Audio Module Class", 31);
    std::strncpy(info->name, "Piapro Reference Test Synth", 63);
    info->classFlags = 0;
    std::strncpy(info->subCategories, "Instrument|Synth", 127);
    std::strncpy(info->vendor, "Piapro MCP Test Suite", 63);
    std::strncpy(info->version, "1.0.0", 63);
    std::strncpy(info->sdkVersion, "VST 3.8.1", 63);
    return Steinberg_kResultOk;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE Fact_Create(void*, Steinberg_FIDString cid, Steinberg_FIDString iid, void** obj) {
    if (!cid || !iid || !obj) return Steinberg_kInvalidArgument;
    if (!UidEq(cid, kCid1, kCid2, kCid3, kCid4)) return Steinberg_kNoInterface;
    auto* inst = new TestSynthInstance();
    inst->lpVtblComp = &kCompVtbl;
    inst->lpVtblProc = &kProcVtbl;
    inst->lpVtblCtrl = &kCtrlVtbl;
    inst->lpVtblMidi = &kMidiVtbl;
    inst->lpVtblUnit = &kUnitVtbl;
    inst->lpVtblKs   = &kKsVtbl;
    Steinberg_tresult hr = inst->QueryCommon(iid, obj);
    inst->ReleaseCommon(); // balance initial refCount=1
    return hr;
}

const Steinberg_IPluginFactory2Vtbl kFactVtbl = {
    Fact_QI, Fact_AddRef, Fact_Release, Fact_GetInfo, Fact_Count, Fact_GetClassInfo, Fact_Create, Fact_GetClassInfo2
};
FactorySingleton g_factory = { &kFactVtbl };

} // namespace

extern "C" {
__declspec(dllexport) bool SMTG_STDMETHODCALLTYPE InitDll() { return true; }
__declspec(dllexport) bool SMTG_STDMETHODCALLTYPE ExitDll() { return true; }
__declspec(dllexport) Steinberg_IPluginFactory* SMTG_STDMETHODCALLTYPE GetPluginFactory() {
    return reinterpret_cast<Steinberg_IPluginFactory*>(&g_factory);
}
}
