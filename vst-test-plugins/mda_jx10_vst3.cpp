/*
 *  mda_jx10_vst3.cpp — Official Steinberg VST3 SDK Sample Instrument (mda-vst3 JX10)
 *  Adapted to Steinberg's official vst3_c_api.h (Split Processor + Controller + IConnectionPoint)
 *
 *  mda VST Plug-ins
 *  Copyright (c) 2008 Paul Kellett
 *
 *  Permission is hereby granted, free of charge, to any person obtaining a copy of this software
 *  and associated documentation files (the "Software"), to deal in the Software without restriction,
 *  including without limitation the rights to use, copy, modify, merge, publish, distribute,
 *  sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
 *  furnished to do so, subject to the following conditions: The above copyright notice and this
 *  permission notice shall be included in all copies or substantial portions of the Software.
 *  THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT
 *  NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
 *  NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
 *  DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 *  OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
 */

#include "vst3_c_api.h"
#include <atomic>
#include <cmath>
#include <cstring>
#include <algorithm>
#include <vector>

namespace {

constexpr float kPi = 3.1415926535897932f;
constexpr float kTwoPi = 6.2831853071795864f;
constexpr float kSilence = 0.0005f;
constexpr float kAnalog = 0.002f;
constexpr int kNumVoices = 8;
constexpr int kMaxK = 32;
constexpr int kNumParams = 24;
constexpr int kNumPrograms = 8;

enum SpecialParamIds : uint32_t {
    kPresetParam     = 1000,
    kModWheelParam   = 1001,
    kExpressionParam = 1011,
    kSustainParam    = 1064,
    kAftertouchParam = 1128,
    kPitchBendParam  = 1129,
};

// Split Processor & Controller Class IDs
// Processor:  B201C302D403E504F605A70618293A4B
// Controller: B201C302D403E504F605A70618293A4C
constexpr uint32_t kProc1 = 0xB201C302, kProc2 = 0xD403E504, kProc3 = 0xF605A706, kProc4 = 0x18293A4B;
constexpr uint32_t kCtrl1 = 0xB201C302, kCtrl2 = 0xD403E504, kCtrl3 = 0xF605A706, kCtrl4 = 0x18293A4C;

constexpr void MakeComUid(uint32_t l1, uint32_t l2, uint32_t l3, uint32_t l4, Steinberg_TUID out) {
    out[0] = static_cast<char>(l1 & 0xFF); out[1] = static_cast<char>((l1 >> 8) & 0xFF);
    out[2] = static_cast<char>((l1 >> 16) & 0xFF); out[3] = static_cast<char>((l1 >> 24) & 0xFF);
    out[4] = static_cast<char>((l2 >> 16) & 0xFF); out[5] = static_cast<char>((l2 >> 24) & 0xFF);
    out[6] = static_cast<char>(l2 & 0xFF); out[7] = static_cast<char>((l2 >> 8) & 0xFF);
    out[8] = static_cast<char>((l3 >> 24) & 0xFF); out[9] = static_cast<char>((l3 >> 16) & 0xFF);
    out[10] = static_cast<char>((l3 >> 8) & 0xFF); out[11] = static_cast<char>(l3 & 0xFF);
    out[12] = static_cast<char>((l4 >> 24) & 0xFF); out[13] = static_cast<char>((l4 >> 16) & 0xFF);
    out[14] = static_cast<char>((l4 >> 8) & 0xFF); out[15] = static_cast<char>(l4 & 0xFF);
}

bool UidEq(const Steinberg_TUID a, uint32_t l1, uint32_t l2, uint32_t l3, uint32_t l4) {
    Steinberg_TUID b{}; MakeComUid(l1, l2, l3, l4, b);
    return std::memcmp(a, b, 16) == 0;
}

void WriteU16(Steinberg_char16* dst, int maxChars, const char* ascii) {
    int i = 0;
    for (; ascii[i] != 0 && i < maxChars - 1; ++i) dst[i] = static_cast<Steinberg_char16>(static_cast<unsigned char>(ascii[i]));
    dst[i] = 0;
}

constexpr const char* kParamTitles[kNumParams] = {
    "OSC Mix", "OSC Tune", "OSC Fine", "Glide", "Gld Rate", "Gld Bend",
    "VCF Freq", "VCF Reso", "VCF Env", "VCF LFO", "VCF Vel", "VCF Att",
    "VCF Dec", "VCF Sus", "VCF Rel", "ENV Att", "ENV Dec", "ENV Sus",
    "ENV Rel", "LFO Rate", "Vibrato", "Noise", "Octave", "Tuning"
};

constexpr const char* kPresetNames[kNumPrograms] = {
    "5th Sweep Pad", "Warm Analog Strings", "Bright Brass", "Deep Synth Bass",
    "Soft Pluck", "Glass Bell", "PWM Poly Lead", "Velvet Choir"
};

constexpr float kPrograms[kNumPrograms][kNumParams] = {
    {0.88f, 0.51f, 0.50f, 0.00f, 0.35f, 0.50f, 0.58f, 0.38f, 0.65f, 0.08f, 0.69f, 0.25f, 0.70f, 0.76f, 0.57f, 0.12f, 0.70f, 0.78f, 0.55f, 0.79f, 0.52f, 0.05f, 0.50f, 0.50f},
    {0.84f, 0.51f, 0.35f, 0.00f, 0.41f, 0.50f, 0.54f, 0.15f, 0.58f, 0.12f, 0.67f, 0.20f, 0.50f, 0.85f, 0.45f, 0.22f, 0.85f, 0.92f, 0.48f, 0.80f, 0.53f, 0.02f, 0.50f, 0.50f},
    {0.97f, 0.51f, 0.30f, 0.00f, 0.35f, 0.50f, 0.66f, 0.32f, 0.62f, 0.00f, 0.65f, 0.06f, 0.62f, 0.55f, 0.30f, 0.04f, 0.55f, 0.88f, 0.30f, 0.81f, 0.50f, 0.00f, 0.50f, 0.50f},
    {1.00f, 0.26f, 0.22f, 0.00f, 0.25f, 0.50f, 0.38f, 0.42f, 0.72f, 0.00f, 0.75f, 0.00f, 0.45f, 0.20f, 0.22f, 0.00f, 0.52f, 0.65f, 0.20f, 0.81f, 0.50f, 0.00f, 0.25f, 0.50f},
    {0.48f, 0.51f, 0.22f, 0.00f, 0.00f, 0.50f, 0.52f, 0.35f, 0.73f, 0.05f, 0.80f, 0.00f, 0.28f, 0.05f, 0.22f, 0.00f, 0.42f, 0.05f, 0.28f, 0.50f, 0.51f, 0.04f, 0.50f, 0.50f},
    {0.29f, 0.76f, 0.26f, 0.00f, 0.18f, 0.50f, 0.48f, 0.20f, 0.77f, 0.10f, 0.54f, 0.00f, 0.48f, 0.15f, 0.35f, 0.00f, 0.58f, 0.10f, 0.42f, 0.40f, 0.54f, 0.05f, 0.72f, 0.50f},
    {0.75f, 0.51f, 0.29f, 0.00f, 0.30f, 0.50f, 0.62f, 0.26f, 0.69f, 0.08f, 0.55f, 0.10f, 0.50f, 0.76f, 0.40f, 0.05f, 0.70f, 0.90f, 0.35f, 0.79f, 0.32f, 0.00f, 0.50f, 0.50f},
    {0.68f, 0.50f, 0.62f, 0.00f, 0.31f, 0.50f, 0.44f, 0.18f, 0.60f, 0.06f, 0.60f, 0.28f, 0.75f, 0.82f, 0.55f, 0.26f, 0.75f, 0.88f, 0.52f, 0.76f, 0.45f, 0.08f, 0.50f, 0.50f},
};

struct JX10StateBlob {
    uint32_t magic = 0x4A583130; // 'JX10'
    int32_t currentProgram = 0;
    float params[kNumParams]{};
};

struct JX10Voice {
    float period = 100.0f, p = 0.0f, pmax = 100.0f, dp = 1.0f, sin0 = 0.0f, sin1 = 0.0f, sinx = 0.0f, dc = 0.0f;
    float detune = 1.0f, p2 = 0.0f, pmax2 = 100.0f, dp2 = 1.0f, sin02 = 0.0f, sin12 = 0.0f, sinx2 = 0.0f, dc2 = 0.0f;
    float fc = 0.1f, ff = 0.1f, f0 = 0.0f, f1 = 0.0f, f2 = 0.0f;
    float saw = 0.0f, env = 0.0f, envd = 0.0f, envl = 0.0f, fenv = 0.0f, fenvd = 0.0f, fenvl = 0.0f;
    float lev = 0.0f, lev2 = 0.0f, target = 100.0f;
    int32_t note = 0;
    int32_t noteId = -1;
    bool sustained = false;
};

// ===================== SPLIT PROCESSOR =====================
struct JX10ProcessorObj {
    const Steinberg_Vst_IComponentVtbl* lpVtblComp;
    const Steinberg_Vst_IAudioProcessorVtbl* lpVtblProc;
    const Steinberg_Vst_IConnectionPointVtbl* lpVtblConn;

    std::atomic<uint32_t> refCount{1};
    Steinberg_Vst_IConnectionPoint* peerConn = nullptr;
    double sampleRate = 48000.0;
    int32_t currentProgram = 0;
    float params[kNumParams]{};

    JX10Voice voices[kNumVoices]{};
    int32_t sustain = 0, activeVoices = 0, lastNote = 60, K = 0, mode = 0, veloff = 0;
    uint32_t noise = 22222;
    float volume = 0.0005f, voltrim = 1.0f, oscmix = 0.8f, noisemix = 0.0f;
    float semi = 0.0f, cent = 0.0f, detune = 1.0f, tune = 48000.0f;
    float vibrato = 0.0f, pwmdep = 0.0f, lfoHz = 4.0f, lfo = 0.0f, dlfo = 0.01f;
    float filtf = 2.0f, filtq = 0.5f, filtlfo = 0.0f, filtenv = 1.0f, filtvel = 0.02f, fzip = 0.0f;
    float att = 0.01f, dec = 0.01f, sus = 0.8f, rel = 0.01f;
    float fatt = 0.01f, fdec = 0.01f, fsus = 0.5f, frel = 0.01f;
    float glide = 1.0f, glidedisp = 0.0f;
    float modwhl = 0.0f, filtwhl = 0.0f, press = 0.0f, rezwhl = 1.0f, pbend = 1.0f, ipbend = 1.0f;

    JX10ProcessorObj() {
        std::memcpy(params, kPrograms[0], sizeof(params));
        InitVoices();
        Recalculate();
    }

    static JX10ProcessorObj* FromComp(void* p) { return reinterpret_cast<JX10ProcessorObj*>(p); }
    static JX10ProcessorObj* FromProc(void* p) { return reinterpret_cast<JX10ProcessorObj*>(reinterpret_cast<char*>(p) - offsetof(JX10ProcessorObj, lpVtblProc)); }
    static JX10ProcessorObj* FromConn(void* p) { return reinterpret_cast<JX10ProcessorObj*>(reinterpret_cast<char*>(p) - offsetof(JX10ProcessorObj, lpVtblConn)); }

    void InitVoices() {
        for (int i = 0; i < kNumVoices; ++i) {
            voices[i] = JX10Voice{};
            voices[i].dp = voices[i].dp2 = 1.0f;
        }
        lfo = fzip = 0.0f;
        K = 0;
        activeVoices = 0;
        sustain = 0;
        noise = 22222;
    }

    void ClearVoice(JX10Voice& v) {
        v.envl = 0.0f; v.envd = rel;
        v.fenvl = 0.0f; v.fenvd = frel;
        v.note = 0; v.noteId = -1; v.sustained = false;
    }

    void Recalculate() {
        double ifs = 1.0 / (sampleRate > 1000.0 ? sampleRate : 48000.0);
        mode = std::min<int32_t>(5, static_cast<int32_t>(params[3] * 6.0f));
        noisemix = params[21] * params[21];
        voltrim = (3.2f - params[0] - 1.5f * noisemix) * (1.5f - 0.5f * params[7]);
        noisemix *= 0.06f;
        oscmix = params[0];
        semi = std::floor(48.0f * params[1]) - 24.0f;
        cent = 15.876f * params[2] - 7.938f;
        cent = 0.1f * std::floor(cent * cent * cent);
        detune = std::pow(1.059463094359f, -semi - 0.01f * cent);
        float t = -23.376f - 2.0f * params[23] - 12.0f * std::floor(params[22] * 4.9f);
        tune = static_cast<float>(sampleRate) * std::pow(1.059463094359f, t);

        vibrato = pwmdep = 0.2f * (params[20] - 0.5f) * (params[20] - 0.5f);
        if (params[20] < 0.5f) vibrato = 0.0f;
        lfoHz = std::exp(7.0f * params[19] - 4.0f);
        dlfo = lfoHz * static_cast<float>(ifs * kTwoPi * kMaxK);

        filtf = 8.0f * params[6] - 1.5f;
        filtq = (1.0f - params[7]) * (1.0f - params[7]);
        filtlfo = 2.5f * params[9] * params[9];
        filtenv = 12.0f * params[8] - 6.0f;
        filtvel = 0.1f * params[10] - 0.05f;
        if (params[10] < 0.05f) { veloff = 1; filtvel = 0.0f; } else veloff = 0;

        att = 1.0f - static_cast<float>(std::exp(-ifs * std::exp(5.5 - 7.5 * params[15])));
        dec = 1.0f - static_cast<float>(std::exp(-ifs * std::exp(5.5 - 7.5 * params[16])));
        sus = params[17];
        rel = 1.0f - static_cast<float>(std::exp(-ifs * std::exp(5.5 - 7.5 * params[18])));
        if (params[18] < 0.01f) rel = 0.1f;

        double ifsK = ifs * kMaxK;
        fatt = 1.0f - static_cast<float>(std::exp(-ifsK * std::exp(5.5 - 7.5 * params[11])));
        fdec = 1.0f - static_cast<float>(std::exp(-ifsK * std::exp(5.5 - 7.5 * params[12])));
        fsus = params[13] * params[13];
        frel = 1.0f - static_cast<float>(std::exp(-ifsK * std::exp(5.5 - 7.5 * params[14])));

        if (params[4] < 0.02f) glide = 1.0f;
        else glide = 1.0f - static_cast<float>(std::exp(-ifsK * std::exp(6.0 - 7.0 * params[4])));
        glidedisp = 6.604f * params[5] - 3.302f;
        glidedisp *= glidedisp * glidedisp;
    }

    void SetParameter(uint32_t id, double val) {
        val = std::clamp(val, 0.0, 1.0);
        if (id < kNumParams) {
            params[id] = static_cast<float>(val);
            Recalculate();
        } else if (id == kPresetParam) {
            int idx = std::clamp(static_cast<int>(std::round(val * (kNumPrograms - 1))), 0, kNumPrograms - 1);
            currentProgram = idx;
            std::memcpy(params, kPrograms[idx], sizeof(params));
            Recalculate();
        } else if (id == kModWheelParam) {
            double v127 = val * 127.0;
            modwhl = static_cast<float>(0.000005 * v127 * v127);
        } else if (id == kPitchBendParam) {
            double b = (val - 0.5) * 8192.0;
            ipbend = static_cast<float>(std::exp(0.000014102 * b));
            pbend = 1.0f / ipbend;
        } else if (id == kExpressionParam) {
            double v127 = val * 127.0;
            rezwhl = static_cast<float>(0.0065 * (154.0 - v127));
        } else if (id == kAftertouchParam) {
            double v127 = val * 127.0;
            press = static_cast<float>(0.00001 * v127 * v127);
        } else if (id == kSustainParam) {
            int newSus = val >= 0.5 ? 1 : 0;
            if (sustain == 1 && newSus == 0) {
                for (int i = 0; i < kNumVoices; ++i) {
                    if (voices[i].sustained) ClearVoice(voices[i]);
                }
            }
            sustain = newSus;
        }
    }

    void HandleNoteEvent(const Steinberg_Vst_Event& ev) {
        if (ev.type == Steinberg_Vst_Event_EventTypes_kNoteOnEvent && ev.Steinberg_Vst_Event_noteOn.velocity > 0.0f) {
            int16_t pitch = ev.Steinberg_Vst_Event_noteOn.pitch;
            float velocity = ev.Steinberg_Vst_Event_noteOn.velocity * 127.0f;
            if (veloff) velocity = 80.0f;
            int v = 0;
            float lowest = 100.0f;
            for (int t = 0; t < kNumVoices; ++t) {
                if (voices[t].env < lowest && voices[t].envl < 2.0f) { lowest = voices[t].env; v = t; }
            }
            float p = tune * static_cast<float>(std::exp(-0.05776226505 * (static_cast<double>(pitch) + kAnalog * v)));
            while (p < 3.0f || (p * detune) < 3.0f) p += p;
            voices[v].target = p;
            voices[v].detune = detune;
            voices[v].period = p;
            voices[v].note = lastNote = pitch;
            voices[v].noteId = ev.Steinberg_Vst_Event_noteOn.noteId;
            voices[v].sustained = false;
            voices[v].fc = static_cast<float>(std::exp(filtvel * (velocity - 64.0f))) / p;
            voices[v].lev = voltrim * volume * (0.004f * ((velocity + 64.0f) * (velocity + 64.0f)) - 8.0f);
            voices[v].lev2 = voices[v].lev * oscmix;
            voices[v].env += kSilence * 2.0f;
            voices[v].envl = 2.0f; voices[v].envd = att;
            voices[v].fenvl = 2.0f; voices[v].fenvd = fatt;
            activeVoices = kNumVoices;
        } else if (ev.type == Steinberg_Vst_Event_EventTypes_kNoteOffEvent ||
                  (ev.type == Steinberg_Vst_Event_EventTypes_kNoteOnEvent && ev.Steinberg_Vst_Event_noteOn.velocity <= 0.0f)) {
            int16_t pitch = ev.type == Steinberg_Vst_Event_EventTypes_kNoteOffEvent
                ? ev.Steinberg_Vst_Event_noteOff.pitch : ev.Steinberg_Vst_Event_noteOn.pitch;
            int32_t nid = ev.type == Steinberg_Vst_Event_EventTypes_kNoteOffEvent
                ? ev.Steinberg_Vst_Event_noteOff.noteId : ev.Steinberg_Vst_Event_noteOn.noteId;
            for (int v = 0; v < kNumVoices; ++v) {
                bool match = (nid >= 0 && voices[v].noteId == nid) || (voices[v].note == pitch && voices[v].note > 0);
                if (match) {
                    if (sustain == 0) ClearVoice(voices[v]);
                    else voices[v].sustained = true;
                }
            }
        }
    }

    Steinberg_tresult QueryCommon(const Steinberg_TUID iid, void** obj) {
        if (!obj) return Steinberg_kInvalidArgument;
        if (UidEq(iid, 0x00000000, 0x00000000, 0xC0000000, 0x00000046) ||
            UidEq(iid, 0x22888DDB, 0x156E45AE, 0x8358B348, 0x08190625) ||
            UidEq(iid, 0xE831FF31, 0xF2D54301, 0x928EBBEE, 0x25697802)) {
            refCount.fetch_add(1); *obj = &lpVtblComp; return Steinberg_kResultOk;
        }
        if (UidEq(iid, 0x42043F99, 0xB7DA453C, 0xA569E79D, 0x9AAEC33D)) {
            refCount.fetch_add(1); *obj = &lpVtblProc; return Steinberg_kResultOk;
        }
        if (UidEq(iid, 0x70A4156F, 0x6E6E4026, 0x989148BF, 0xAA60D8D1)) {
            refCount.fetch_add(1); *obj = &lpVtblConn; return Steinberg_kResultOk;
        }
        *obj = nullptr;
        return Steinberg_kNoInterface;
    }
    uint32_t AddRefCommon() { return refCount.fetch_add(1) + 1; }
    uint32_t ReleaseCommon() { uint32_t r = refCount.fetch_sub(1) - 1; if (r == 0) delete this; return r; }
};

// ===================== SEPARATE CONTROLLER =====================
struct JX10ControllerObj {
    const Steinberg_Vst_IEditControllerVtbl* lpVtblCtrl;
    const Steinberg_Vst_IMidiMappingVtbl* lpVtblMidi;
    const Steinberg_Vst_IUnitInfoVtbl* lpVtblUnit;
    const Steinberg_Vst_IConnectionPointVtbl* lpVtblConn;

    std::atomic<uint32_t> refCount{1};
    Steinberg_Vst_IConnectionPoint* peerConn = nullptr;
    int32_t currentProgram = 0;
    double params[kNumParams]{};
    double modWheel = 0.0, expr = 1.0, sus = 0.0, at = 0.0, pb = 0.5;

    JX10ControllerObj() {
        for (int i = 0; i < kNumParams; ++i) params[i] = kPrograms[0][i];
    }

    static JX10ControllerObj* FromCtrl(void* p) { return reinterpret_cast<JX10ControllerObj*>(p); }
    static JX10ControllerObj* FromMidi(void* p) { return reinterpret_cast<JX10ControllerObj*>(reinterpret_cast<char*>(p) - offsetof(JX10ControllerObj, lpVtblMidi)); }
    static JX10ControllerObj* FromUnit(void* p) { return reinterpret_cast<JX10ControllerObj*>(reinterpret_cast<char*>(p) - offsetof(JX10ControllerObj, lpVtblUnit)); }
    static JX10ControllerObj* FromConn(void* p) { return reinterpret_cast<JX10ControllerObj*>(reinterpret_cast<char*>(p) - offsetof(JX10ControllerObj, lpVtblConn)); }

    Steinberg_tresult QueryCommon(const Steinberg_TUID iid, void** obj) {
        if (!obj) return Steinberg_kInvalidArgument;
        if (UidEq(iid, 0x00000000, 0x00000000, 0xC0000000, 0x00000046) ||
            UidEq(iid, 0x22888DDB, 0x156E45AE, 0x8358B348, 0x08190625) ||
            UidEq(iid, 0xDCD7BBE3, 0x7742448D, 0xA874AACC, 0x979C759E)) {
            refCount.fetch_add(1); *obj = &lpVtblCtrl; return Steinberg_kResultOk;
        }
        if (UidEq(iid, 0xDF0FF9F7, 0x49B74669, 0xB63AB732, 0x7ADBF5E5)) {
            refCount.fetch_add(1); *obj = &lpVtblMidi; return Steinberg_kResultOk;
        }
        if (UidEq(iid, 0x3D4BD6B5, 0x913A4FD2, 0xA886E768, 0xA5EB92C1)) {
            refCount.fetch_add(1); *obj = &lpVtblUnit; return Steinberg_kResultOk;
        }
        if (UidEq(iid, 0x70A4156F, 0x6E6E4026, 0x989148BF, 0xAA60D8D1)) {
            refCount.fetch_add(1); *obj = &lpVtblConn; return Steinberg_kResultOk;
        }
        *obj = nullptr;
        return Steinberg_kNoInterface;
    }
    uint32_t AddRefCommon() { return refCount.fetch_add(1) + 1; }
    uint32_t ReleaseCommon() { uint32_t r = refCount.fetch_sub(1) - 1; if (r == 0) delete this; return r; }
};

// Processor Vtables
Steinberg_tresult SMTG_STDMETHODCALLTYPE PComp_QI(void* s, const Steinberg_TUID i, void** o) { return JX10ProcessorObj::FromComp(s)->QueryCommon(i, o); }
Steinberg_uint32 SMTG_STDMETHODCALLTYPE PComp_Add(void* s) { return JX10ProcessorObj::FromComp(s)->AddRefCommon(); }
Steinberg_uint32 SMTG_STDMETHODCALLTYPE PComp_Rel(void* s) { return JX10ProcessorObj::FromComp(s)->ReleaseCommon(); }
Steinberg_tresult SMTG_STDMETHODCALLTYPE PComp_Init(void*, Steinberg_FUnknown*) { return Steinberg_kResultOk; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE PComp_Term(void*) { return Steinberg_kResultOk; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE PComp_CtrlId(void*, Steinberg_TUID cid) { MakeComUid(kCtrl1, kCtrl2, kCtrl3, kCtrl4, cid); return Steinberg_kResultOk; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE PComp_IoMode(void*, Steinberg_Vst_IoMode) { return Steinberg_kResultOk; }
Steinberg_int32 SMTG_STDMETHODCALLTYPE PComp_BusCnt(void*, Steinberg_Vst_MediaType t, Steinberg_Vst_BusDirection d) {
    if (t == Steinberg_Vst_MediaTypes_kAudio && d == Steinberg_Vst_BusDirections_kOutput) return 1;
    if (t == Steinberg_Vst_MediaTypes_kEvent && d == Steinberg_Vst_BusDirections_kInput) return 1;
    return 0;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE PComp_BusInfo(void*, Steinberg_Vst_MediaType t, Steinberg_Vst_BusDirection d, Steinberg_int32 idx, Steinberg_Vst_BusInfo* b) {
    if (!b || idx != 0) return Steinberg_kInvalidArgument;
    std::memset(b, 0, sizeof(*b));
    b->mediaType = t; b->direction = d;
    if (t == Steinberg_Vst_MediaTypes_kAudio && d == Steinberg_Vst_BusDirections_kOutput) {
        b->channelCount = 2; WriteU16(b->name, 128, "Stereo Out");
        b->busType = Steinberg_Vst_BusTypes_kMain; b->flags = Steinberg_Vst_BusInfo_BusFlags_kDefaultActive;
        return Steinberg_kResultOk;
    }
    if (t == Steinberg_Vst_MediaTypes_kEvent && d == Steinberg_Vst_BusDirections_kInput) {
        b->channelCount = 16; WriteU16(b->name, 128, "MIDI In");
        b->busType = Steinberg_Vst_BusTypes_kMain; b->flags = Steinberg_Vst_BusInfo_BusFlags_kDefaultActive;
        return Steinberg_kResultOk;
    }
    return Steinberg_kInvalidArgument;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE PComp_Route(void*, Steinberg_Vst_RoutingInfo*, Steinberg_Vst_RoutingInfo*) { return Steinberg_kNotImplemented; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE PComp_ActBus(void*, Steinberg_Vst_MediaType, Steinberg_Vst_BusDirection, Steinberg_int32, Steinberg_TBool) { return Steinberg_kResultOk; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE PComp_SetAct(void* s, Steinberg_TBool st) {
    auto* p = JX10ProcessorObj::FromComp(s);
    if (st) { p->InitVoices(); p->Recalculate(); }
    return Steinberg_kResultOk;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE PComp_SetState(void* s, Steinberg_IBStream* st) {
    if (!st) return Steinberg_kInvalidArgument;
    JX10StateBlob b{}; Steinberg_int32 nr = 0;
    st->lpVtbl->read(st, &b, sizeof(b), &nr);
    if (nr == sizeof(b) && b.magic == 0x4A583130) {
        auto* p = JX10ProcessorObj::FromComp(s);
        p->currentProgram = std::clamp(b.currentProgram, 0, kNumPrograms - 1);
        for (int i = 0; i < kNumParams; ++i) p->params[i] = std::clamp(b.params[i], 0.0f, 1.0f);
        p->Recalculate();
        return Steinberg_kResultOk;
    }
    return Steinberg_kResultFalse;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE PComp_GetState(void* s, Steinberg_IBStream* st) {
    if (!st) return Steinberg_kInvalidArgument;
    auto* p = JX10ProcessorObj::FromComp(s);
    JX10StateBlob b{}; b.currentProgram = p->currentProgram;
    std::memcpy(b.params, p->params, sizeof(b.params));
    Steinberg_int32 nw = 0;
    return st->lpVtbl->write(st, &b, sizeof(b), &nw);
}

Steinberg_tresult SMTG_STDMETHODCALLTYPE PProc_QI(void* s, const Steinberg_TUID i, void** o) { return JX10ProcessorObj::FromProc(s)->QueryCommon(i, o); }
Steinberg_uint32 SMTG_STDMETHODCALLTYPE PProc_Add(void* s) { return JX10ProcessorObj::FromProc(s)->AddRefCommon(); }
Steinberg_uint32 SMTG_STDMETHODCALLTYPE PProc_Rel(void* s) { return JX10ProcessorObj::FromProc(s)->ReleaseCommon(); }
Steinberg_tresult SMTG_STDMETHODCALLTYPE PProc_SetArr(void*, Steinberg_Vst_SpeakerArrangement*, Steinberg_int32, Steinberg_Vst_SpeakerArrangement*, Steinberg_int32) { return Steinberg_kResultOk; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE PProc_GetArr(void*, Steinberg_Vst_BusDirection, Steinberg_int32, Steinberg_Vst_SpeakerArrangement* a) { if (!a) return Steinberg_kInvalidArgument; *a = 3; return Steinberg_kResultOk; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE PProc_CanSz(void*, Steinberg_int32 sz) { return sz == Steinberg_Vst_SymbolicSampleSizes_kSample32 ? Steinberg_kResultOk : Steinberg_kResultFalse; }
Steinberg_uint32 SMTG_STDMETHODCALLTYPE PProc_Lat(void*) { return 0; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE PProc_Setup(void* s, Steinberg_Vst_ProcessSetup* ps) {
    if (!ps || ps->symbolicSampleSize != Steinberg_Vst_SymbolicSampleSizes_kSample32) return Steinberg_kInvalidArgument;
    auto* p = JX10ProcessorObj::FromProc(s);
    p->sampleRate = ps->sampleRate > 1000.0 ? ps->sampleRate : 48000.0;
    p->Recalculate();
    return Steinberg_kResultOk;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE PProc_SetProc(void* s, Steinberg_TBool st) {
    if (st) JX10ProcessorObj::FromProc(s)->InitVoices();
    return Steinberg_kResultOk;
}
Steinberg_uint32 SMTG_STDMETHODCALLTYPE PProc_Tail(void* s) { return static_cast<Steinberg_uint32>(JX10ProcessorObj::FromProc(s)->sampleRate * 0.4); }

Steinberg_tresult SMTG_STDMETHODCALLTYPE PProc_Process(void* self, Steinberg_Vst_ProcessData* data) {
    if (!data) return Steinberg_kInvalidArgument;
    auto* s = JX10ProcessorObj::FromProc(self);
    int32_t nFrames = data->numSamples;
    if (nFrames <= 0 || data->numOutputs < 1) return Steinberg_kResultOk;
    float* outL = data->outputs[0].Steinberg_Vst_AudioBusBuffers_channelBuffers32[0];
    float* outR = data->outputs[0].numChannels >= 2 ? data->outputs[0].Steinberg_Vst_AudioBusBuffers_channelBuffers32[1] : outL;

    if (data->inputParameterChanges) {
        int32_t pCnt = data->inputParameterChanges->lpVtbl->getParameterCount(data->inputParameterChanges);
        for (int32_t i = 0; i < pCnt; ++i) {
            auto* q = data->inputParameterChanges->lpVtbl->getParameterData(data->inputParameterChanges, i);
            if (!q) continue;
            int32_t ptCnt = q->lpVtbl->getPointCount(q);
            if (ptCnt > 0) {
                int32_t off = 0; double val = 0.0;
                q->lpVtbl->getPoint(q, ptCnt - 1, &off, &val);
                s->SetParameter(q->lpVtbl->getParameterId(q), val);
            }
        }
    }

    int32_t evCnt = data->inputEvents ? data->inputEvents->lpVtbl->getEventCount(data->inputEvents) : 0;
    int32_t evIdx = 0;
    Steinberg_Vst_Event curEv{};
    bool hasEv = (evCnt > 0 && data->inputEvents->lpVtbl->getEvent(data->inputEvents, 0, &curEv) == Steinberg_kResultOk);

    float pb = s->pbend, ipb = s->ipbend, gl = s->glide;
    float hpf = 0.997f, minP = 1.0f, ww = s->noisemix;
    float fe = s->filtenv, fq = s->filtq * s->rezwhl, fx = 1.97f - 0.85f * fq, fz = s->fzip;
    int32_t k = s->K;
    float vib = std::sin(s->lfo);
    float ff = s->filtf + s->filtwhl + (s->filtlfo + s->press) * vib;
    float pwm = 1.0f + vib * (s->modwhl + s->pwmdep);
    vib = 1.0f + vib * (s->modwhl + s->vibrato);

    for (int32_t f = 0; f < nFrames; ++f) {
        while (hasEv && curEv.sampleOffset <= f) {
            s->HandleNoteEvent(curEv);
            evIdx++;
            hasEv = (evIdx < evCnt && data->inputEvents->lpVtbl->getEvent(data->inputEvents, evIdx, &curEv) == Steinberg_kResultOk);
        }

        float oL = 0.0f, oR = 0.0f;
        s->noise = (s->noise * 196314165u) + 907633515u;
        uint32_t r = (s->noise & 0x7FFFFFu) + 0x40000000u;
        float w = 0.0f;
        std::memcpy(&w, &r, sizeof(float));
        w = ww * (w - 3.0f);

        if (--k < 0) {
            s->lfo += s->dlfo;
            if (s->lfo > kPi) s->lfo -= kTwoPi;
            vib = std::sin(s->lfo);
            ff = s->filtf + s->filtwhl + (s->filtlfo + s->press) * vib;
            pwm = 1.0f + vib * (s->modwhl + s->pwmdep);
            vib = 1.0f + vib * (s->modwhl + s->vibrato);
            k = kMaxK;
        }

        for (int v = 0; v < kNumVoices; ++v) {
            JX10Voice& V = s->voices[v];
            if (V.env > kSilence) {
                float x = V.p + V.dp;
                if (x > minP) {
                    if (x > V.pmax) { x = V.pmax + V.pmax - x; V.dp = -V.dp; }
                    V.p = x;
                    x = V.sin0 * V.sinx - V.sin1; V.sin1 = V.sin0; V.sin0 = x;
                    x = x / V.p;
                } else {
                    V.p = x = -x;
                    V.dp = V.period * vib * pb;
                    V.pmax = std::floor(0.5f + V.dp) - 0.5f;
                    if (V.pmax < 0.5f) V.pmax = 0.5f;
                    V.dc = -0.5f * V.lev / V.pmax;
                    V.pmax *= kPi;
                    V.dp = V.pmax / V.dp;
                    V.sin0 = V.lev * std::sin(x);
                    V.sin1 = V.lev * std::sin(x - V.dp);
                    V.sinx = 2.0f * std::cos(V.dp);
                    x = (x * x > 0.1f) ? (V.sin0 / x) : V.lev;
                }

                float y = V.p2 + V.dp2;
                if (y > minP) {
                    if (y > V.pmax2) { y = V.pmax2 + V.pmax2 - y; V.dp2 = -V.dp2; }
                    V.p2 = y;
                    y = V.sin02 * V.sinx2 - V.sin12; V.sin12 = V.sin02; V.sin02 = y;
                    y = y / V.p2;
                } else {
                    V.p2 = y = -y;
                    V.dp2 = V.period * V.detune * pwm * pb;
                    V.pmax2 = std::floor(0.5f + V.dp2) - 0.5f;
                    if (V.pmax2 < 0.5f) V.pmax2 = 0.5f;
                    V.dc2 = -0.5f * V.lev2 / V.pmax2;
                    V.pmax2 *= kPi;
                    V.dp2 = V.pmax2 / V.dp2;
                    V.sin02 = V.lev2 * std::sin(y);
                    V.sin12 = V.lev2 * std::sin(y - V.dp2);
                    V.sinx2 = 2.0f * std::cos(V.dp2);
                    y = (y * y > 0.1f) ? (V.sin02 / y) : V.lev2;
                }

                V.saw = V.saw * hpf + V.dc + x - V.dc2 - y;
                x = V.saw + w;
                V.env += V.envd * (V.envl - V.env);
                if ((V.env + V.envl) > 3.0f) { V.envd = s->dec; V.envl = s->sus; }
                V.fenv += V.fenvd * (V.fenvl - V.fenv);
                if ((V.fenv + V.fenvl) > 3.0f) { V.fenvd = s->fdec; V.fenvl = s->fsus; }

                fz += 0.005f * (ff - fz);
                y = V.fc * std::exp(fz + fe * V.fenv) * ipb;
                if (y < 0.005f) y = 0.005f;
                if (y > fx) y = fx;
                V.ff = y;

                V.period += gl * (V.target - V.period);
                V.f0 += V.ff * V.f1;
                V.f1 -= V.ff * (V.f0 + fq * V.f1 - x - V.f2);
                V.f1 -= 0.2f * V.f1 * V.f1 * V.f1;
                V.f2 = x;

                float sig = V.env * V.f0;
                // subtle stereo voice spread
                float panL = (v & 1) ? 0.92f : 1.08f;
                float panR = (v & 1) ? 1.08f : 0.92f;
                oL += sig * panL;
                oR += sig * panR;
            } else if (V.envl == 0.0f) {
                V.env = 0.0f; V.f0 = V.f1 = V.f2 = 0.0f;
            }
        }
        if (outL) outL[f] = std::clamp(oL, -0.98f, 0.98f);
        if (outR && outR != outL) outR[f] = std::clamp(oR, -0.98f, 0.98f);
    }
    s->fzip = fz;
    s->K = k;
    return Steinberg_kResultOk;
}

Steinberg_tresult SMTG_STDMETHODCALLTYPE PConn_QI(void* s, const Steinberg_TUID i, void** o) { return JX10ProcessorObj::FromConn(s)->QueryCommon(i, o); }
Steinberg_uint32 SMTG_STDMETHODCALLTYPE PConn_Add(void* s) { return JX10ProcessorObj::FromConn(s)->AddRefCommon(); }
Steinberg_uint32 SMTG_STDMETHODCALLTYPE PConn_Rel(void* s) { return JX10ProcessorObj::FromConn(s)->ReleaseCommon(); }
Steinberg_tresult SMTG_STDMETHODCALLTYPE PConn_Conn(void* s, Steinberg_Vst_IConnectionPoint* o) {
    if (!o) return Steinberg_kInvalidArgument;
    JX10ProcessorObj::FromConn(s)->peerConn = o;
    return Steinberg_kResultOk;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE PConn_Disc(void* s, Steinberg_Vst_IConnectionPoint*) {
    JX10ProcessorObj::FromConn(s)->peerConn = nullptr;
    return Steinberg_kResultOk;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE PConn_Notif(void*, Steinberg_Vst_IMessage*) { return Steinberg_kResultOk; }

// Controller Vtables
Steinberg_tresult SMTG_STDMETHODCALLTYPE CCtrl_QI(void* s, const Steinberg_TUID i, void** o) { return JX10ControllerObj::FromCtrl(s)->QueryCommon(i, o); }
Steinberg_uint32 SMTG_STDMETHODCALLTYPE CCtrl_Add(void* s) { return JX10ControllerObj::FromCtrl(s)->AddRefCommon(); }
Steinberg_uint32 SMTG_STDMETHODCALLTYPE CCtrl_Rel(void* s) { return JX10ControllerObj::FromCtrl(s)->ReleaseCommon(); }
Steinberg_tresult SMTG_STDMETHODCALLTYPE CCtrl_Init(void*, Steinberg_FUnknown*) { return Steinberg_kResultOk; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE CCtrl_Term(void*) { return Steinberg_kResultOk; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE CCtrl_SetCompSt(void* s, Steinberg_IBStream* st) {
    if (!st) return Steinberg_kInvalidArgument;
    JX10StateBlob b{}; Steinberg_int32 nr = 0;
    st->lpVtbl->read(st, &b, sizeof(b), &nr);
    if (nr == sizeof(b) && b.magic == 0x4A583130) {
        auto* c = JX10ControllerObj::FromCtrl(s);
        c->currentProgram = std::clamp(b.currentProgram, 0, kNumPrograms - 1);
        for (int i = 0; i < kNumParams; ++i) c->params[i] = std::clamp(b.params[i], 0.0f, 1.0f);
        return Steinberg_kResultOk;
    }
    return Steinberg_kResultFalse;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE CCtrl_SetSt(void*, Steinberg_IBStream*) { return Steinberg_kResultOk; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE CCtrl_GetSt(void*, Steinberg_IBStream*) { return Steinberg_kResultOk; }
Steinberg_int32 SMTG_STDMETHODCALLTYPE CCtrl_ParamCnt(void*) { return kNumParams + 6; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE CCtrl_ParamInfo(void*, Steinberg_int32 idx, Steinberg_Vst_ParameterInfo* info) {
    if (!info || idx < 0 || idx >= kNumParams + 6) return Steinberg_kInvalidArgument;
    std::memset(info, 0, sizeof(*info));
    if (idx < kNumParams) {
        info->id = static_cast<uint32_t>(idx);
        WriteU16(info->title, 128, kParamTitles[idx]);
        WriteU16(info->shortTitle, 128, kParamTitles[idx]);
        info->defaultNormalizedValue = kPrograms[0][idx];
        info->flags = Steinberg_Vst_ParameterInfo_ParameterFlags_kCanAutomate;
        return Steinberg_kResultOk;
    }
    int ext = idx - kNumParams;
    const uint32_t ids[6] = { kPresetParam, kModWheelParam, kExpressionParam, kSustainParam, kAftertouchParam, kPitchBendParam };
    const char* names[6] = { "Preset", "Mod Wheel", "Expression", "Sustain", "Aftertouch", "Pitch Bend" };
    const double defs[6] = { 0.0, 0.0, 1.0, 0.0, 0.0, 0.5 };
    info->id = ids[ext];
    WriteU16(info->title, 128, names[ext]);
    WriteU16(info->shortTitle, 128, names[ext]);
    info->stepCount = (ext == 0) ? (kNumPrograms - 1) : ((ext == 3) ? 1 : 0);
    info->defaultNormalizedValue = defs[ext];
    info->flags = Steinberg_Vst_ParameterInfo_ParameterFlags_kCanAutomate |
                  (ext == 0 ? (Steinberg_Vst_ParameterInfo_ParameterFlags_kIsProgramChange | Steinberg_Vst_ParameterInfo_ParameterFlags_kIsList) : 0);
    return Steinberg_kResultOk;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE CCtrl_StrByVal(void*, Steinberg_Vst_ParamID, Steinberg_Vst_ParamValue, Steinberg_Vst_String128 str) { if (str) str[0] = 0; return Steinberg_kResultOk; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE CCtrl_ValByStr(void*, Steinberg_Vst_ParamID, Steinberg_Vst_TChar*, Steinberg_Vst_ParamValue*) { return Steinberg_kNotImplemented; }
Steinberg_Vst_ParamValue SMTG_STDMETHODCALLTYPE CCtrl_N2P(void*, Steinberg_Vst_ParamID, Steinberg_Vst_ParamValue v) { return v; }
Steinberg_Vst_ParamValue SMTG_STDMETHODCALLTYPE CCtrl_P2N(void*, Steinberg_Vst_ParamID, Steinberg_Vst_ParamValue v) { return v; }
Steinberg_Vst_ParamValue SMTG_STDMETHODCALLTYPE CCtrl_GetNorm(void* s, Steinberg_Vst_ParamID id) {
    auto* c = JX10ControllerObj::FromCtrl(s);
    if (id < kNumParams) return c->params[id];
    if (id == kPresetParam) return c->currentProgram / static_cast<double>(kNumPrograms - 1);
    if (id == kModWheelParam) return c->modWheel;
    if (id == kExpressionParam) return c->expr;
    if (id == kSustainParam) return c->sus;
    if (id == kAftertouchParam) return c->at;
    if (id == kPitchBendParam) return c->pb;
    return 0.0;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE CCtrl_SetNorm(void* s, Steinberg_Vst_ParamID id, Steinberg_Vst_ParamValue v) {
    auto* c = JX10ControllerObj::FromCtrl(s);
    v = std::clamp(v, 0.0, 1.0);
    if (id < kNumParams) c->params[id] = v;
    else if (id == kPresetParam) {
        c->currentProgram = std::clamp(static_cast<int>(std::round(v * (kNumPrograms - 1))), 0, kNumPrograms - 1);
        for (int i = 0; i < kNumParams; ++i) c->params[i] = kPrograms[c->currentProgram][i];
    }
    else if (id == kModWheelParam) c->modWheel = v;
    else if (id == kExpressionParam) c->expr = v;
    else if (id == kSustainParam) c->sus = v;
    else if (id == kAftertouchParam) c->at = v;
    else if (id == kPitchBendParam) c->pb = v;
    return Steinberg_kResultOk;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE CCtrl_SetHdl(void*, Steinberg_Vst_IComponentHandler*) { return Steinberg_kResultOk; }
Steinberg_IPlugView* SMTG_STDMETHODCALLTYPE CCtrl_View(void*, Steinberg_FIDString) { return nullptr; }

Steinberg_tresult SMTG_STDMETHODCALLTYPE CMidi_QI(void* s, const Steinberg_TUID i, void** o) { return JX10ControllerObj::FromMidi(s)->QueryCommon(i, o); }
Steinberg_uint32 SMTG_STDMETHODCALLTYPE CMidi_Add(void* s) { return JX10ControllerObj::FromMidi(s)->AddRefCommon(); }
Steinberg_uint32 SMTG_STDMETHODCALLTYPE CMidi_Rel(void* s) { return JX10ControllerObj::FromMidi(s)->ReleaseCommon(); }
Steinberg_tresult SMTG_STDMETHODCALLTYPE CMidi_Map(void*, Steinberg_int32, Steinberg_int16, Steinberg_Vst_CtrlNumber cc, Steinberg_Vst_ParamID* id) {
    if (!id) return Steinberg_kInvalidArgument;
    // Notice: deliberately does NOT map CC7/CC10 so host's unsupported-control detector can also be verified!
    switch (cc) {
        case 1:   *id = kModWheelParam;   return Steinberg_kResultOk;
        case 11:  *id = kExpressionParam; return Steinberg_kResultOk;
        case 64:  *id = kSustainParam;    return Steinberg_kResultOk;
        case 128: *id = kAftertouchParam; return Steinberg_kResultOk;
        case 129: *id = kPitchBendParam;  return Steinberg_kResultOk;
        case 130: *id = kPresetParam;     return Steinberg_kResultOk;
        default: return Steinberg_kResultFalse;
    }
}

Steinberg_tresult SMTG_STDMETHODCALLTYPE CUnit_QI(void* s, const Steinberg_TUID i, void** o) { return JX10ControllerObj::FromUnit(s)->QueryCommon(i, o); }
Steinberg_uint32 SMTG_STDMETHODCALLTYPE CUnit_Add(void* s) { return JX10ControllerObj::FromUnit(s)->AddRefCommon(); }
Steinberg_uint32 SMTG_STDMETHODCALLTYPE CUnit_Rel(void* s) { return JX10ControllerObj::FromUnit(s)->ReleaseCommon(); }
Steinberg_int32 SMTG_STDMETHODCALLTYPE CUnit_UCnt(void*) { return 1; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE CUnit_UInfo(void*, Steinberg_int32 idx, Steinberg_Vst_UnitInfo* u) {
    if (!u || idx != 0) return Steinberg_kInvalidArgument;
    std::memset(u, 0, sizeof(*u)); u->id = 0; u->parentUnitId = -1; u->programListId = 1; WriteU16(u->name, 128, "Root");
    return Steinberg_kResultOk;
}
Steinberg_int32 SMTG_STDMETHODCALLTYPE CUnit_PLCnt(void*) { return 1; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE CUnit_PLInfo(void*, Steinberg_int32 idx, Steinberg_Vst_ProgramListInfo* pl) {
    if (!pl || idx != 0) return Steinberg_kInvalidArgument;
    std::memset(pl, 0, sizeof(*pl)); pl->id = 1; pl->programCount = kNumPrograms; WriteU16(pl->name, 128, "JX10 Factory Bank");
    return Steinberg_kResultOk;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE CUnit_PName(void*, Steinberg_Vst_ProgramListID lid, Steinberg_int32 idx, Steinberg_Vst_String128 n) {
    if (!n || lid != 1 || idx < 0 || idx >= kNumPrograms) return Steinberg_kInvalidArgument;
    WriteU16(n, 128, kPresetNames[idx]);
    return Steinberg_kResultOk;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE CUnit_PInfo(void*, Steinberg_Vst_ProgramListID, Steinberg_int32, Steinberg_Vst_CString, Steinberg_Vst_String128) { return Steinberg_kNotImplemented; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE CUnit_HasPN(void*, Steinberg_Vst_ProgramListID, Steinberg_int32) { return Steinberg_kResultFalse; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE CUnit_GetPN(void*, Steinberg_Vst_ProgramListID, Steinberg_int32, Steinberg_int16, Steinberg_Vst_String128) { return Steinberg_kNotImplemented; }
Steinberg_Vst_UnitID SMTG_STDMETHODCALLTYPE CUnit_GetSel(void*) { return 0; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE CUnit_Sel(void*, Steinberg_Vst_UnitID) { return Steinberg_kResultOk; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE CUnit_ByBus(void*, Steinberg_Vst_MediaType, Steinberg_Vst_BusDirection, Steinberg_int32, Steinberg_int32, Steinberg_Vst_UnitID* u) { if (!u) return Steinberg_kInvalidArgument; *u = 0; return Steinberg_kResultOk; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE CUnit_SetPD(void*, Steinberg_int32, Steinberg_int32, Steinberg_IBStream*) { return Steinberg_kNotImplemented; }

Steinberg_tresult SMTG_STDMETHODCALLTYPE CConn_QI(void* s, const Steinberg_TUID i, void** o) { return JX10ControllerObj::FromConn(s)->QueryCommon(i, o); }
Steinberg_uint32 SMTG_STDMETHODCALLTYPE CConn_Add(void* s) { return JX10ControllerObj::FromConn(s)->AddRefCommon(); }
Steinberg_uint32 SMTG_STDMETHODCALLTYPE CConn_Rel(void* s) { return JX10ControllerObj::FromConn(s)->ReleaseCommon(); }
Steinberg_tresult SMTG_STDMETHODCALLTYPE CConn_Conn(void* s, Steinberg_Vst_IConnectionPoint* o) { if (!o) return Steinberg_kInvalidArgument; JX10ControllerObj::FromConn(s)->peerConn = o; return Steinberg_kResultOk; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE CConn_Disc(void* s, Steinberg_Vst_IConnectionPoint*) { JX10ControllerObj::FromConn(s)->peerConn = nullptr; return Steinberg_kResultOk; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE CConn_Notif(void*, Steinberg_Vst_IMessage*) { return Steinberg_kResultOk; }

const Steinberg_Vst_IComponentVtbl kPCompVtbl = { PComp_QI, PComp_Add, PComp_Rel, PComp_Init, PComp_Term, PComp_CtrlId, PComp_IoMode, PComp_BusCnt, PComp_BusInfo, PComp_Route, PComp_ActBus, PComp_SetAct, PComp_SetState, PComp_GetState };
const Steinberg_Vst_IAudioProcessorVtbl kPProcVtbl = { PProc_QI, PProc_Add, PProc_Rel, PProc_SetArr, PProc_GetArr, PProc_CanSz, PProc_Lat, PProc_Setup, PProc_SetProc, PProc_Process, PProc_Tail };
const Steinberg_Vst_IConnectionPointVtbl kPConnVtbl = { PConn_QI, PConn_Add, PConn_Rel, PConn_Conn, PConn_Disc, PConn_Notif };

const Steinberg_Vst_IEditControllerVtbl kCCtrlVtbl = { CCtrl_QI, CCtrl_Add, CCtrl_Rel, CCtrl_Init, CCtrl_Term, CCtrl_SetCompSt, CCtrl_SetSt, CCtrl_GetSt, CCtrl_ParamCnt, CCtrl_ParamInfo, CCtrl_StrByVal, CCtrl_ValByStr, CCtrl_N2P, CCtrl_P2N, CCtrl_GetNorm, CCtrl_SetNorm, CCtrl_SetHdl, CCtrl_View };
const Steinberg_Vst_IMidiMappingVtbl kCMidiVtbl = { CMidi_QI, CMidi_Add, CMidi_Rel, CMidi_Map };
const Steinberg_Vst_IUnitInfoVtbl kCUnitVtbl = { CUnit_QI, CUnit_Add, CUnit_Rel, CUnit_UCnt, CUnit_UInfo, CUnit_PLCnt, CUnit_PLInfo, CUnit_PName, CUnit_PInfo, CUnit_HasPN, CUnit_GetPN, CUnit_GetSel, CUnit_Sel, CUnit_ByBus, CUnit_SetPD };
const Steinberg_Vst_IConnectionPointVtbl kCConnVtbl = { CConn_QI, CConn_Add, CConn_Rel, CConn_Conn, CConn_Disc, CConn_Notif };

// Factory with 2 classes (Processor + Separate Controller)
struct JX10Factory { const Steinberg_IPluginFactory2Vtbl* lpVtbl; };
Steinberg_tresult SMTG_STDMETHODCALLTYPE JF_QI(void* s, const Steinberg_TUID i, void** o) {
    if (!o) return Steinberg_kInvalidArgument;
    if (UidEq(i, 0x00000000, 0x00000000, 0xC0000000, 0x00000046) ||
        UidEq(i, 0x7A4D811C, 0x52114A1F, 0xAED9D2EE, 0x0B43BF9F) ||
        UidEq(i, 0x0007B650, 0xF24B4C0B, 0xA464EDB9, 0xF00B2ABB)) { *o = s; return Steinberg_kResultOk; }
    *o = nullptr; return Steinberg_kNoInterface;
}
Steinberg_uint32 SMTG_STDMETHODCALLTYPE JF_Add(void*) { return 1; }
Steinberg_uint32 SMTG_STDMETHODCALLTYPE JF_Rel(void*) { return 1; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE JF_Info(void*, Steinberg_PFactoryInfo* f) {
    if (!f) return Steinberg_kInvalidArgument;
    std::memset(f, 0, sizeof(*f));
    std::strncpy(f->vendor, "Steinberg / Paul Kellett (mda-vst3 MIT)", 63);
    std::strncpy(f->url, "https://github.com/steinbergmedia/vst3_public_sdk", 255);
    f->flags = 0x10;
    return Steinberg_kResultOk;
}
Steinberg_int32 SMTG_STDMETHODCALLTYPE JF_Cnt(void*) { return 2; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE JF_CInfo(void*, Steinberg_int32 idx, Steinberg_PClassInfo* ci) {
    if (!ci || (idx != 0 && idx != 1)) return Steinberg_kInvalidArgument;
    std::memset(ci, 0, sizeof(*ci));
    if (idx == 0) {
        MakeComUid(kProc1, kProc2, kProc3, kProc4, ci->cid);
        std::strncpy(ci->category, "Audio Module Class", 31);
        std::strncpy(ci->name, "MDA JX10 PolySynth (SDK Sample)", 63);
    } else {
        MakeComUid(kCtrl1, kCtrl2, kCtrl3, kCtrl4, ci->cid);
        std::strncpy(ci->category, "Component Controller Class", 31);
        std::strncpy(ci->name, "MDA JX10 Controller", 63);
    }
    ci->cardinality = 0x7FFFFFFF;
    return Steinberg_kResultOk;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE JF_CInfo2(void*, Steinberg_int32 idx, Steinberg_PClassInfo2* ci) {
    if (!ci || (idx != 0 && idx != 1)) return Steinberg_kInvalidArgument;
    std::memset(ci, 0, sizeof(*ci));
    if (idx == 0) {
        MakeComUid(kProc1, kProc2, kProc3, kProc4, ci->cid);
        std::strncpy(ci->category, "Audio Module Class", 31);
        std::strncpy(ci->name, "MDA JX10 PolySynth (SDK Sample)", 63);
        ci->classFlags = 1; // kDistributable
    } else {
        MakeComUid(kCtrl1, kCtrl2, kCtrl3, kCtrl4, ci->cid);
        std::strncpy(ci->category, "Component Controller Class", 31);
        std::strncpy(ci->name, "MDA JX10 Controller", 63);
    }
    ci->cardinality = 0x7FFFFFFF;
    std::strncpy(ci->subCategories, "Instrument|Synth", 127);
    std::strncpy(ci->vendor, "Steinberg / Paul Kellett (MIT)", 63);
    std::strncpy(ci->version, "1.0.2", 63);
    std::strncpy(ci->sdkVersion, "VST 3.8.1", 63);
    return Steinberg_kResultOk;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE JF_Create(void*, Steinberg_FIDString cid, Steinberg_FIDString iid, void** obj) {
    if (!cid || !iid || !obj) return Steinberg_kInvalidArgument;
    if (UidEq(cid, kProc1, kProc2, kProc3, kProc4)) {
        auto* p = new JX10ProcessorObj();
        p->lpVtblComp = &kPCompVtbl; p->lpVtblProc = &kPProcVtbl; p->lpVtblConn = &kPConnVtbl;
        Steinberg_tresult hr = p->QueryCommon(iid, obj); p->ReleaseCommon(); return hr;
    }
    if (UidEq(cid, kCtrl1, kCtrl2, kCtrl3, kCtrl4)) {
        auto* c = new JX10ControllerObj();
        c->lpVtblCtrl = &kCCtrlVtbl; c->lpVtblMidi = &kCMidiVtbl; c->lpVtblUnit = &kCUnitVtbl; c->lpVtblConn = &kCConnVtbl;
        Steinberg_tresult hr = c->QueryCommon(iid, obj); c->ReleaseCommon(); return hr;
    }
    return Steinberg_kNoInterface;
}

const Steinberg_IPluginFactory2Vtbl kJFactVtbl = { JF_QI, JF_Add, JF_Rel, JF_Info, JF_Cnt, JF_CInfo, JF_Create, JF_CInfo2 };
JX10Factory g_jfactory = { &kJFactVtbl };

} // namespace

extern "C" {
__declspec(dllexport) bool SMTG_STDMETHODCALLTYPE InitDll() { return true; }
__declspec(dllexport) bool SMTG_STDMETHODCALLTYPE ExitDll() { return true; }
__declspec(dllexport) Steinberg_IPluginFactory* SMTG_STDMETHODCALLTYPE GetPluginFactory() {
    return reinterpret_cast<Steinberg_IPluginFactory*>(&g_jfactory);
}
}
