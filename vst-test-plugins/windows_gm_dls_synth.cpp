/*
 *  windows_gm_dls_synth.cpp — Windows Pre-Installed GM/GS Soundbank (gm.dls) VST3 Instrument
 *  Built against Steinberg official vst3_c_api.h (3-Clause BSD).
 *
 *  Directly parses and renders the pre-installed Windows DLS Level 1 soundbank
 *  (C:\Windows\System32\drivers\gm.dls: 128 GM instruments + 9 Drum Kits, 495 PCM waves)
 *  with DLS art1 timecent ADSHR envelopes, wsmp loop/attenuation/tuning, usKeyGroup exclusive
 *  hi-hat choking, 4-point Hermite cubic resampling, velocity-sensitive SVF lowpass filtering,
 *  stereo spread & chorus, full MIDI CC (1/7/10/11/64), Pitch Bend, Program Change, and .vstpreset state.
 */

#include "vst3_c_api.h"
#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <string>
#include <vector>

namespace {

constexpr double kPi = 3.14159265358979323846;
constexpr double kTwoPi = 6.28318530717958647692;

// Single-component Processor+Controller CID: C301D402E503F604A705B806293A4B5C
constexpr uint32_t kCid1 = 0xC301D402, kCid2 = 0xE503F604, kCid3 = 0xA705B806, kCid4 = 0x293A4B5C;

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
    for (; ascii[i] != 0 && i < maxChars - 1; ++i) {
        dst[i] = static_cast<Steinberg_char16>(static_cast<unsigned char>(ascii[i]));
    }
    dst[i] = 0;
}

inline uint16_t RdU16(const uint8_t* p) {
    return static_cast<uint16_t>(p[0] | (static_cast<uint16_t>(p[1]) << 8));
}
inline int16_t RdI16(const uint8_t* p) {
    return static_cast<int16_t>(RdU16(p));
}
inline uint32_t RdU32(const uint8_t* p) {
    return static_cast<uint32_t>(p[0]) |
           (static_cast<uint32_t>(p[1]) << 8) |
           (static_cast<uint32_t>(p[2]) << 16) |
           (static_cast<uint32_t>(p[3]) << 24);
}
inline int32_t RdI32(const uint8_t* p) {
    return static_cast<int32_t>(RdU32(p));
}

struct DlsWave {
    uint32_t sampleRate = 22050;
    uint16_t unityNote = 60;
    int16_t fineTuneCents = 0;
    double gainLinear = 1.0;
    bool hasLoop = false;
    uint32_t loopStart = 0;
    uint32_t loopLen = 0;
    std::vector<float> samples;
};

struct DlsArticulation {
    double attackSec = 0.002;
    double holdSec = 0.0;
    double decaySec = 1.2;
    double sustainLevel = 1.0;
    double releaseSec = 0.10;
    double pan = 0.0; // -0.5 .. +0.5
};

struct DlsRegion {
    uint16_t keyLow = 0;
    uint16_t keyHigh = 127;
    uint16_t velLow = 0;
    uint16_t velHigh = 127;
    uint16_t keyGroup = 0;
    uint32_t waveIndex = 0;
    bool hasWsmp = false;
    uint16_t unityNote = 60;
    int16_t fineTuneCents = 0;
    double gainLinear = 1.0;
    bool hasLoop = false;
    uint32_t loopStart = 0;
    uint32_t loopLen = 0;
    DlsArticulation art;
};

struct DlsInstrument {
    uint32_t bank = 0;
    uint32_t program = 0;
    bool isDrum = false;
    std::string name;
    std::vector<DlsRegion> regions;
};

class GmDlsSoundbank {
public:
    bool loaded = false;
    std::vector<DlsWave> waves;
    std::vector<DlsInstrument> melodicByProg[128];
    std::vector<DlsInstrument> drumKits;

    static const GmDlsSoundbank& Instance() {
        static GmDlsSoundbank s_bank;
        static std::once_flag s_once;
        std::call_once(s_once, []() { s_bank.Load(); });
        return s_bank;
    }

    const DlsInstrument* FindMelodic(int program) const {
        int p = std::clamp(program, 0, 127);
        if (!melodicByProg[p].empty()) {
            for (const auto& ins : melodicByProg[p]) {
                if (ins.bank == 0) return &ins;
            }
            return &melodicByProg[p][0];
        }
        for (int i = 0; i < 128; ++i) {
            if (!melodicByProg[i].empty()) return &melodicByProg[i][0];
        }
        return nullptr;
    }

    const DlsInstrument* FindDrumKit(int kitIdx) const {
        if (drumKits.empty()) return nullptr;
        static constexpr uint32_t kKitProgs[9] = { 0, 8, 16, 24, 25, 32, 40, 48, 56 };
        int k = std::clamp(kitIdx, 0, 8);
        uint32_t targetProg = kKitProgs[k];
        for (const auto& dk : drumKits) {
            if (dk.program == targetProg) return &dk;
        }
        return &drumKits[0];
    }

private:
    static double TimecentsToSec(int32_t lScale, double minS, double maxS) {
        if (lScale == static_cast<int32_t>(0x80000000u)) return 0.0;
        double tc = static_cast<double>(lScale) / 65536.0;
        double sec = std::pow(2.0, tc / 1200.0);
        return std::clamp(sec, minS, maxS);
    }

    static void ParseArt1(const uint8_t* data, uint32_t sz, DlsArticulation& art) {
        if (sz < 8) return;
        uint32_t cConn = RdU32(data + 4);
        uint32_t off = 8;
        for (uint32_t i = 0; i < cConn && off + 12 <= sz; ++i, off += 12) {
            uint16_t src = RdU16(data + off);
            uint16_t ctl = RdU16(data + off + 2);
            uint16_t dst = RdU16(data + off + 4);
            int32_t scale = RdI32(data + off + 8);
            if (src != 0 || ctl != 0) continue; // static default connections
            switch (dst) {
                case 0x0004: // CONN_DST_PAN (-500..+500 tenths of percent * 65536)
                    art.pan = std::clamp(static_cast<double>(scale) / (65536.0 * 1000.0), -0.5, 0.5);
                    break;
                case 0x0206: // EG1_ATTACKTIME
                    art.attackSec = TimecentsToSec(scale, 0.0, 8.0);
                    break;
                case 0x020C: // EG1_HOLDTIME
                    art.holdSec = TimecentsToSec(scale, 0.0, 8.0);
                    break;
                case 0x0207: // EG1_DECAYTIME
                    art.decaySec = TimecentsToSec(scale, 0.004, 45.0);
                    break;
                case 0x020A: // EG1_SUSTAINLEVEL (0..1000 * 65536)
                    art.sustainLevel = std::clamp(static_cast<double>(scale) / (65536.0 * 1000.0), 0.0, 1.0);
                    break;
                case 0x0209: // EG1_RELEASETIME
                    art.releaseSec = TimecentsToSec(scale, 0.008, 12.0);
                    break;
                default:
                    break;
            }
        }
    }

    static void ParseWsmp(const uint8_t* data, uint32_t sz, uint16_t& unity, int16_t& fine, double& gain, bool& hasLoop, uint32_t& loopStart, uint32_t& loopLen) {
        if (sz < 20) return;
        unity = RdU16(data + 4);
        fine = RdI16(data + 6);
        int32_t att = RdI32(data + 8);
        double db = static_cast<double>(att) / (65536.0 * 10.0);
        gain = (att == static_cast<int32_t>(0x80000000u)) ? 0.0 : std::pow(10.0, std::clamp(db, -96.0, 24.0) / 20.0);
        uint32_t loops = RdU32(data + 16);
        if (loops > 0 && sz >= 36) {
            hasLoop = true;
            loopStart = RdU32(data + 28);
            loopLen = RdU32(data + 32);
        } else {
            hasLoop = false;
            loopStart = 0;
            loopLen = 0;
        }
    }

    void Load() {
        std::vector<std::string> candidates;
        if (const char* envP = std::getenv("PIAPRO_GM_DLS_PATH")) {
            if (envP[0] != '\0') candidates.emplace_back(envP);
        }
        candidates.emplace_back("C:\\Windows\\System32\\drivers\\gm.dls");
        candidates.emplace_back("C:\\Windows\\Sysnative\\drivers\\gm.dls");
        candidates.emplace_back("/mnt/c/Windows/System32/drivers/gm.dls");

        std::FILE* fp = nullptr;
        for (const auto& p : candidates) {
            fp = std::fopen(p.c_str(), "rb");
            if (fp) break;
        }
        if (!fp) return;

        std::fseek(fp, 0, SEEK_END);
        long fsize = std::ftell(fp);
        std::fseek(fp, 0, SEEK_SET);
        if (fsize < 64 || fsize > 64 * 1024 * 1024) {
            std::fclose(fp);
            return;
        }

        std::vector<uint8_t> buf(static_cast<size_t>(fsize));
        if (std::fread(buf.data(), 1, buf.size(), fp) != buf.size()) {
            std::fclose(fp);
            return;
        }
        std::fclose(fp);

        if (std::memcmp(buf.data(), "RIFF", 4) != 0 || std::memcmp(buf.data() + 8, "DLS ", 4) != 0) {
            return;
        }

        uint32_t linsOff = 0, linsEnd = 0;
        uint32_t wvplDataOff = 0, wvplEnd = 0;
        std::vector<uint32_t> cueOffsets;

        size_t pos = 12;
        while (pos + 8 <= buf.size()) {
            const uint8_t* ch = buf.data() + pos;
            uint32_t sz = RdU32(ch + 4);
            size_t next = pos + 8 + sz + (sz & 1u);
            if (next > buf.size()) break;

            if (std::memcmp(ch, "LIST", 4) == 0 && sz >= 4) {
                if (std::memcmp(ch + 8, "lins", 4) == 0) {
                    linsOff = static_cast<uint32_t>(pos + 12);
                    linsEnd = static_cast<uint32_t>(pos + 8 + sz);
                } else if (std::memcmp(ch + 8, "wvpl", 4) == 0) {
                    wvplDataOff = static_cast<uint32_t>(pos + 12);
                    wvplEnd = static_cast<uint32_t>(pos + 8 + sz);
                }
            } else if (std::memcmp(ch, "ptbl", 4) == 0 && sz >= 8) {
                uint32_t cCues = RdU32(ch + 12);
                cueOffsets.reserve(cCues);
                for (uint32_t i = 0; i < cCues && 16 + i * 4 <= sz + 8; ++i) {
                    cueOffsets.push_back(RdU32(ch + 16 + i * 4));
                }
            }
            pos = next;
        }

        if (wvplDataOff == 0 || cueOffsets.empty() || linsOff == 0) return;

        // Parse waves
        waves.resize(cueOffsets.size());
        for (size_t i = 0; i < cueOffsets.size(); ++i) {
            size_t wOff = static_cast<size_t>(wvplDataOff) + cueOffsets[i];
            if (wOff + 12 > wvplEnd) continue;
            const uint8_t* wch = buf.data() + wOff;
            if (std::memcmp(wch, "LIST", 4) != 0 || std::memcmp(wch + 8, "wave", 4) != 0) continue;
            uint32_t wsz = RdU32(wch + 4);
            size_t wp = wOff + 12;
            size_t wEnd = std::min<size_t>(wOff + 8 + wsz, wvplEnd);
            DlsWave& dst = waves[i];
            uint16_t bitsPerSample = 16;
            uint16_t channels = 1;
            const uint8_t* pcmPtr = nullptr;
            uint32_t pcmBytes = 0;

            while (wp + 8 <= wEnd) {
                const uint8_t* sub = buf.data() + wp;
                uint32_t ssz = RdU32(sub + 4);
                size_t sNext = wp + 8 + ssz + (ssz & 1u);
                if (sNext > wEnd) break;
                if (std::memcmp(sub, "fmt ", 4) == 0 && ssz >= 16) {
                    channels = RdU16(sub + 10);
                    dst.sampleRate = RdU32(sub + 12);
                    bitsPerSample = RdU16(sub + 22);
                } else if (std::memcmp(sub, "wsmp", 4) == 0) {
                    ParseWsmp(sub + 8, ssz, dst.unityNote, dst.fineTuneCents, dst.gainLinear, dst.hasLoop, dst.loopStart, dst.loopLen);
                } else if (std::memcmp(sub, "data", 4) == 0) {
                    pcmPtr = sub + 8;
                    pcmBytes = ssz;
                }
                wp = sNext;
            }

            if (pcmPtr && pcmBytes > 0 && channels >= 1) {
                if (bitsPerSample == 16) {
                    size_t frames = pcmBytes / (2 * channels);
                    dst.samples.resize(frames);
                    for (size_t f = 0; f < frames; ++f) {
                        int16_t s = RdI16(pcmPtr + f * 2 * channels);
                        dst.samples[f] = static_cast<float>(s) / 32768.0f;
                    }
                } else if (bitsPerSample == 8) {
                    size_t frames = pcmBytes / channels;
                    dst.samples.resize(frames);
                    for (size_t f = 0; f < frames; ++f) {
                        dst.samples[f] = (static_cast<int>(pcmPtr[f * channels]) - 128) / 128.0f;
                    }
                }
            }
        }

        // Parse instruments
        size_t ip = linsOff;
        while (ip + 12 <= linsEnd) {
            const uint8_t* ich = buf.data() + ip;
            uint32_t isz = RdU32(ich + 4);
            size_t iNext = ip + 8 + isz + (isz & 1u);
            if (iNext > linsEnd) break;
            if (std::memcmp(ich, "LIST", 4) == 0 && std::memcmp(ich + 8, "ins ", 4) == 0) {
                DlsInstrument ins{};
                DlsArticulation defaultArt{};
                size_t cp = ip + 12;
                size_t cEnd = ip + 8 + isz;

                // Pass 1: find insh, INFO, and instrument-level lart first
                while (cp + 8 <= cEnd) {
                    const uint8_t* sub = buf.data() + cp;
                    uint32_t csz = RdU32(sub + 4);
                    size_t cNext = cp + 8 + csz + (csz & 1u);
                    if (cNext > cEnd) break;
                    if (std::memcmp(sub, "insh", 4) == 0 && csz >= 12) {
                        ins.bank = RdU32(sub + 12);
                        ins.program = RdU32(sub + 16) & 0x7Fu;
                        ins.isDrum = (ins.bank & 0x80000000u) != 0;
                    } else if (std::memcmp(sub, "LIST", 4) == 0 && csz >= 4) {
                        if (std::memcmp(sub + 8, "INFO", 4) == 0) {
                            size_t infp = cp + 12, infEnd = cp + 8 + csz;
                            while (infp + 8 <= infEnd) {
                                const uint8_t* inCh = buf.data() + infp;
                                uint32_t inSz = RdU32(inCh + 4);
                                if (std::memcmp(inCh, "INAM", 4) == 0 && inSz > 0) {
                                    size_t len = 0;
                                    while (len < inSz && inCh[8 + len] != 0) ++len;
                                    ins.name.assign(reinterpret_cast<const char*>(inCh + 8), len);
                                    while (!ins.name.empty() && ins.name.back() == ' ') ins.name.pop_back();
                                }
                                infp += 8 + inSz + (inSz & 1u);
                            }
                        } else if (std::memcmp(sub + 8, "lart", 4) == 0 || std::memcmp(sub + 8, "lar2", 4) == 0) {
                            size_t ap = cp + 12, aEnd = cp + 8 + csz;
                            while (ap + 8 <= aEnd) {
                                const uint8_t* ach = buf.data() + ap;
                                uint32_t asz = RdU32(ach + 4);
                                if (std::memcmp(ach, "art1", 4) == 0 || std::memcmp(ach, "art2", 4) == 0) {
                                    ParseArt1(ach + 8, asz, defaultArt);
                                }
                                ap += 8 + asz + (asz & 1u);
                            }
                        }
                    }
                    cp = cNext;
                }

                // Pass 2: parse lrgn
                cp = ip + 12;
                while (cp + 8 <= cEnd) {
                    const uint8_t* sub = buf.data() + cp;
                    uint32_t csz = RdU32(sub + 4);
                    size_t cNext = cp + 8 + csz + (csz & 1u);
                    if (cNext > cEnd) break;
                    if (std::memcmp(sub, "LIST", 4) == 0 && csz >= 4 && std::memcmp(sub + 8, "lrgn", 4) == 0) {
                        size_t rp = cp + 12, rAllEnd = cp + 8 + csz;
                        while (rp + 8 <= rAllEnd) {
                            const uint8_t* rch = buf.data() + rp;
                            uint32_t rsz = RdU32(rch + 4);
                            size_t rNext = rp + 8 + rsz + (rsz & 1u);
                            if (rNext > rAllEnd) break;
                            if (std::memcmp(rch, "LIST", 4) == 0 && rsz >= 4 && std::memcmp(rch + 8, "rgn ", 4) == 0) {
                                DlsRegion reg{};
                                reg.art = defaultArt;
                                size_t rcp = rp + 12, rEnd = rp + 8 + rsz;
                                while (rcp + 8 <= rEnd) {
                                    const uint8_t* rsub = buf.data() + rcp;
                                    uint32_t rcsz = RdU32(rsub + 4);
                                    size_t rcNext = rcp + 8 + rcsz + (rcsz & 1u);
                                    if (rcNext > rEnd) break;
                                    if (std::memcmp(rsub, "rgnh", 4) == 0 && rcsz >= 12) {
                                        reg.keyLow = RdU16(rsub + 8);
                                        reg.keyHigh = RdU16(rsub + 10);
                                        reg.velLow = RdU16(rsub + 12);
                                        reg.velHigh = RdU16(rsub + 14);
                                        reg.keyGroup = RdU16(rsub + 18);
                                    } else if (std::memcmp(rsub, "wsmp", 4) == 0) {
                                        reg.hasWsmp = true;
                                        ParseWsmp(rsub + 8, rcsz, reg.unityNote, reg.fineTuneCents, reg.gainLinear, reg.hasLoop, reg.loopStart, reg.loopLen);
                                    } else if (std::memcmp(rsub, "wlnk", 4) == 0 && rcsz >= 12) {
                                        reg.waveIndex = RdU32(rsub + 16);
                                    } else if (std::memcmp(rsub, "LIST", 4) == 0 && rcsz >= 4 &&
                                               (std::memcmp(rsub + 8, "lart", 4) == 0 || std::memcmp(rsub + 8, "lar2", 4) == 0)) {
                                        size_t ap = rcp + 12, aEnd = rcp + 8 + rcsz;
                                        while (ap + 8 <= aEnd) {
                                            const uint8_t* ach = buf.data() + ap;
                                            uint32_t asz = RdU32(ach + 4);
                                            if (std::memcmp(ach, "art1", 4) == 0 || std::memcmp(ach, "art2", 4) == 0) {
                                                ParseArt1(ach + 8, asz, reg.art);
                                            }
                                            ap += 8 + asz + (asz & 1u);
                                        }
                                    }
                                    rcp = rcNext;
                                }
                                if (reg.waveIndex < waves.size() && !waves[reg.waveIndex].samples.empty()) {
                                    ins.regions.push_back(reg);
                                }
                            }
                            rp = rNext;
                        }
                    }
                    cp = cNext;
                }

                if (!ins.regions.empty()) {
                    if (ins.isDrum) {
                        drumKits.push_back(std::move(ins));
                    } else if (ins.program < 128) {
                        melodicByProg[ins.program].push_back(std::move(ins));
                    }
                }
            }
            ip = iNext;
        }

        loaded = !waves.empty();
    }
};

enum ParamIds : uint32_t {
    kParamProgram      = 100,
    kParamDrumMode     = 101,
    kParamDrumKit      = 102,
    kParamBrightness   = 103,
    kParamStereoSpread = 104,
    kParamChorusMix    = 105,
    kParamReleaseScale = 106,
    kParamMasterGain   = 107,
    kParamModWheel     = 1001,
    kParamVolume       = 1007,
    kParamPan          = 1010,
    kParamExpression   = 1011,
    kParamSustain      = 1064,
    kParamAftertouch   = 1128,
    kParamPitchBend    = 1129,
};

enum EnvStage : uint8_t {
    kEnvAttack = 0,
    kEnvHold = 1,
    kEnvDecay = 2,
    kEnvSustain = 3,
    kEnvRelease = 4,
    kEnvFastChoke = 5
};

struct GmVoice {
    bool active = false;
    bool isDrum = false;
    bool keyHeld = false;
    bool sustained = false;
    int16_t channel = 0;
    int16_t pitch = 60;
    int32_t noteId = -1;
    uint16_t keyGroup = 0;
    float velocity = 0.8f;
    float tuningCents = 0.0f;
    const DlsWave* wave = nullptr;
    double unityPitch = 60.0;
    double regionGain = 1.0;
    bool hasLoop = false;
    uint32_t loopStart = 0;
    uint32_t loopEnd = 0;
    double samplePos = 0.0;
    double regionPan = 0.0; // -0.5 .. +0.5

    EnvStage stage = kEnvAttack;
    double env = 0.0;
    double attackStep = 0.01;
    uint32_t holdRemaining = 0;
    double decayMul = 0.9999;
    double sustainLevel = 1.0;
    double releaseMul = 0.999;
    double chokeStep = 0.005;

    // 2-pole State Variable Filter (Chamberlin/Cytomic lowpass)
    float svfIc1L = 0.0f;
    float svfIc2L = 0.0f;
    float gCoeff = 0.5f;
    float kCoeff = 1.4f;
};

struct GmDlsInstance {
    const Steinberg_Vst_IComponentVtbl* lpVtblComp;
    const Steinberg_Vst_IAudioProcessorVtbl* lpVtblProc;
    const Steinberg_Vst_IEditControllerVtbl* lpVtblCtrl;
    const Steinberg_Vst_IMidiMappingVtbl* lpVtblMidi;
    const Steinberg_Vst_IUnitInfoVtbl* lpVtblUnit;

    std::atomic<uint32_t> refCount{1};
    double sampleRate = 48000.0;
    bool busActive = true;
    uint64_t ageCounter = 0;

    // Parameters (normalized 0..1)
    double pProgram = 0.0;        // 0..127
    double pDrumMode = 0.0;       // 0 or 1
    double pDrumKit = 0.0;        // 0..8
    double pBrightness = 0.65;
    double pStereoSpread = 0.45;
    double pChorusMix = 0.15;
    double pReleaseScale = 0.50;  // maps to 0.35x .. 2.0x
    double pMasterGain = 0.80;

    double pModWheel = 0.0;
    double pVolume = 1.0;
    double pPan = 0.5;
    double pExpression = 1.0;
    double pSustain = 0.0;
    double pAftertouch = 0.0;
    double pPitchBend = 0.5;

    static constexpr int kMaxVoices = 64;
    GmVoice voices[kMaxVoices];
    uint64_t voiceBirth[kMaxVoices]{};

    // Stereo chorus delay line (4096 frames)
    float chorusBufL[4096]{};
    float chorusBufR[4096]{};
    int chorusWriteIdx = 0;
    double chorusLfoPhase = 0.0;
    double vibLfoPhase = 0.0;

    static GmDlsInstance* FromComp(void* self) { return reinterpret_cast<GmDlsInstance*>(self); }
    static GmDlsInstance* FromProc(void* self) {
        return reinterpret_cast<GmDlsInstance*>(reinterpret_cast<char*>(self) - offsetof(GmDlsInstance, lpVtblProc));
    }
    static GmDlsInstance* FromCtrl(void* self) {
        return reinterpret_cast<GmDlsInstance*>(reinterpret_cast<char*>(self) - offsetof(GmDlsInstance, lpVtblCtrl));
    }
    static GmDlsInstance* FromMidi(void* self) {
        return reinterpret_cast<GmDlsInstance*>(reinterpret_cast<char*>(self) - offsetof(GmDlsInstance, lpVtblMidi));
    }
    static GmDlsInstance* FromUnit(void* self) {
        return reinterpret_cast<GmDlsInstance*>(reinterpret_cast<char*>(self) - offsetof(GmDlsInstance, lpVtblUnit));
    }

    Steinberg_tresult QueryCommon(const Steinberg_TUID iid, void** obj) {
        if (!obj) return Steinberg_kInvalidArgument;
        if (UidEq(iid, 0x00000000, 0x00000000, 0xC0000000, 0x00000046) ||
            UidEq(iid, 0x6E81F9BE, 0xA8144943, 0xA568F5FE, 0xEB6052EE) ||
            UidEq(iid, 0xE831FF31, 0xF2D54301, 0x928EBBEE, 0x25697802)) {
            ++refCount; *obj = &lpVtblComp; return Steinberg_kResultOk;
        }
        if (UidEq(iid, 0x42043F99, 0xB7DA453C, 0xA569E79D, 0x9AAEC33D)) {
            ++refCount; *obj = &lpVtblProc; return Steinberg_kResultOk;
        }
        if (UidEq(iid, 0xDCD7BBE3, 0x7742448D, 0xA874AACC, 0x979C759E) ||
            UidEq(iid, 0x7F4EFE59, 0xF3204967, 0xAC27A3AE, 0xAFB63038)) {
            ++refCount; *obj = &lpVtblCtrl; return Steinberg_kResultOk;
        }
        if (UidEq(iid, 0xDF0FF9F7, 0x49B74669, 0xB63AB732, 0x7ADBF5E5)) {
            ++refCount; *obj = &lpVtblMidi; return Steinberg_kResultOk;
        }
        if (UidEq(iid, 0x3D4BD6B5, 0x913A4FD2, 0xA886E768, 0xA5EB92C1)) {
            ++refCount; *obj = &lpVtblUnit; return Steinberg_kResultOk;
        }
        *obj = nullptr;
        return Steinberg_kNoInterface;
    }

    uint32_t AddRefCommon() { return ++refCount; }
    uint32_t ReleaseCommon() {
        uint32_t r = --refCount;
        if (r == 0) delete this;
        return r;
    }

    void ResetDsp() {
        for (int i = 0; i < kMaxVoices; ++i) {
            voices[i] = GmVoice{};
            voiceBirth[i] = 0;
        }
        std::memset(chorusBufL, 0, sizeof(chorusBufL));
        std::memset(chorusBufR, 0, sizeof(chorusBufR));
        chorusWriteIdx = 0;
        chorusLfoPhase = 0.0;
        vibLfoPhase = 0.0;
    }

    void SetParam(Steinberg_Vst_ParamID id, double v) {
        v = std::clamp(v, 0.0, 1.0);
        switch (id) {
            case kParamProgram:      pProgram = v; break;
            case kParamDrumMode:     pDrumMode = v; break;
            case kParamDrumKit:      pDrumKit = v; break;
            case kParamBrightness:   pBrightness = v; break;
            case kParamStereoSpread: pStereoSpread = v; break;
            case kParamChorusMix:    pChorusMix = v; break;
            case kParamReleaseScale: pReleaseScale = v; break;
            case kParamMasterGain:   pMasterGain = v; break;
            case kParamModWheel:     pModWheel = v; break;
            case kParamVolume:       pVolume = v; break;
            case kParamPan:          pPan = v; break;
            case kParamExpression:   pExpression = v; break;
            case kParamSustain: {
                bool wasDown = pSustain >= 0.5;
                pSustain = v;
                bool nowDown = pSustain >= 0.5;
                if (wasDown && !nowDown) {
                    for (auto& vc : voices) {
                        if (vc.active && vc.sustained && !vc.keyHeld && !vc.isDrum) {
                            vc.sustained = false;
                            if (vc.stage < kEnvRelease) vc.stage = kEnvRelease;
                        }
                    }
                }
                break;
            }
            case kParamAftertouch:   pAftertouch = v; break;
            case kParamPitchBend:    pPitchBend = v; break;
            default: break;
        }
    }

    double GetParam(Steinberg_Vst_ParamID id) const {
        switch (id) {
            case kParamProgram:      return pProgram;
            case kParamDrumMode:     return pDrumMode;
            case kParamDrumKit:      return pDrumKit;
            case kParamBrightness:   return pBrightness;
            case kParamStereoSpread: return pStereoSpread;
            case kParamChorusMix:    return pChorusMix;
            case kParamReleaseScale: return pReleaseScale;
            case kParamMasterGain:   return pMasterGain;
            case kParamModWheel:     return pModWheel;
            case kParamVolume:       return pVolume;
            case kParamPan:          return pPan;
            case kParamExpression:   return pExpression;
            case kParamSustain:      return pSustain;
            case kParamAftertouch:   return pAftertouch;
            case kParamPitchBend:    return pPitchBend;
            default: return 0.0;
        }
    }

    void NoteOff(int16_t ch, int16_t pitch, int32_t noteId) {
        bool sus = pSustain >= 0.5;
        for (auto& v : voices) {
            if (!v.active || v.stage >= kEnvRelease) continue;
            bool match = (noteId >= 0 && v.noteId >= 0)
                ? (v.noteId == noteId)
                : (v.pitch == pitch && v.channel == ch);
            if (match && v.keyHeld) {
                v.keyHeld = false;
                if (v.isDrum) {
                    // Percussion decays naturally unless choked by keyGroup
                    continue;
                }
                if (sus) {
                    v.sustained = true;
                } else {
                    v.stage = kEnvRelease;
                }
            }
        }
    }

    void HandleEvent(const Steinberg_Vst_Event& e) {
        const auto& bank = GmDlsSoundbank::Instance();
        if (!bank.loaded) return;

        if (e.type == Steinberg_Vst_Event_EventTypes_kNoteOnEvent) {
            int16_t ch = e.Steinberg_Vst_Event_noteOn.channel;
            int16_t pitch = e.Steinberg_Vst_Event_noteOn.pitch;
            float vel = e.Steinberg_Vst_Event_noteOn.velocity;
            int32_t noteId = e.Steinberg_Vst_Event_noteOn.noteId;
            if (vel <= 0.0001f) {
                NoteOff(ch, pitch, noteId);
                return;
            }

            bool drumTrack = (ch == 9) || (pDrumMode >= 0.5);
            int progIdx = static_cast<int>(std::round(pProgram * 127.0));
            int kitIdx = static_cast<int>(std::round(pDrumKit * 8.0));
            const DlsInstrument* ins = drumTrack ? bank.FindDrumKit(kitIdx) : bank.FindMelodic(progIdx);
            if (!ins) return;

            int midiVel = std::clamp(static_cast<int>(std::round(vel * 127.0f)), 1, 127);
            const DlsRegion* matched = nullptr;
            for (const auto& r : ins->regions) {
                if (pitch >= r.keyLow && pitch <= r.keyHigh && midiVel >= r.velLow && midiVel <= r.velHigh) {
                    matched = &r;
                    break;
                }
            }
            if (!matched) {
                for (const auto& r : ins->regions) {
                    if (pitch >= r.keyLow && pitch <= r.keyHigh) { matched = &r; break; }
                }
            }
            if (!matched || matched->waveIndex >= bank.waves.size()) return;

            // Exclusive keyGroup choke (e.g., Closed Hi-Hat choking Open Hi-Hat)
            if (matched->keyGroup > 0) {
                for (auto& ov : voices) {
                    if (ov.active && ov.isDrum && ov.keyGroup == matched->keyGroup) {
                        ov.stage = kEnvFastChoke;
                        ov.chokeStep = std::max(0.0005, ov.env / std::max(16.0, sampleRate * 0.006));
                    }
                }
            }

            // Find voice slot (free -> releasing -> oldest)
            int slot = -1;
            for (int i = 0; i < kMaxVoices; ++i) {
                if (!voices[i].active) { slot = i; break; }
            }
            if (slot < 0) {
                uint64_t oldestAge = UINT64_MAX;
                for (int i = 0; i < kMaxVoices; ++i) {
                    if (voices[i].stage >= kEnvRelease && voiceBirth[i] < oldestAge) {
                        oldestAge = voiceBirth[i];
                        slot = i;
                    }
                }
            }
            if (slot < 0) {
                uint64_t oldestAge = UINT64_MAX;
                for (int i = 0; i < kMaxVoices; ++i) {
                    if (voiceBirth[i] < oldestAge) {
                        oldestAge = voiceBirth[i];
                        slot = i;
                    }
                }
            }

            const DlsWave& wv = bank.waves[matched->waveIndex];
            if (wv.samples.empty()) return;

            GmVoice& vc = voices[slot];
            vc = GmVoice{};
            voiceBirth[slot] = ++ageCounter;
            vc.active = true;
            vc.isDrum = drumTrack;
            vc.keyHeld = true;
            vc.sustained = false;
            vc.channel = ch;
            vc.pitch = pitch;
            vc.noteId = noteId;
            vc.keyGroup = matched->keyGroup;
            vc.velocity = std::clamp(vel, 0.01f, 1.0f);
            vc.tuningCents = e.Steinberg_Vst_Event_noteOn.tuning;
            vc.wave = &wv;

            uint16_t uNote = matched->hasWsmp ? matched->unityNote : wv.unityNote;
            int16_t fTune = matched->hasWsmp ? matched->fineTuneCents : wv.fineTuneCents;
            vc.unityPitch = static_cast<double>(uNote) - (static_cast<double>(fTune) / 100.0);
            vc.regionGain = matched->hasWsmp ? matched->gainLinear : wv.gainLinear;
            vc.hasLoop = matched->hasWsmp ? matched->hasLoop : wv.hasLoop;
            uint32_t lStart = matched->hasWsmp ? matched->loopStart : wv.loopStart;
            uint32_t lLen = matched->hasWsmp ? matched->loopLen : wv.loopLen;
            if (vc.hasLoop && lLen > 2 && lStart + lLen <= wv.samples.size()) {
                vc.loopStart = lStart;
                vc.loopEnd = lStart + lLen;
            } else {
                vc.hasLoop = false;
            }

            double keyPan = 0.0;
            if (!drumTrack && progIdx <= 7) {
                // Natural concert-grand stereo spread across keyboard
                keyPan = std::clamp((pitch - 60.0) / 72.0, -0.45, 0.45) * pStereoSpread;
            } else if (!drumTrack) {
                keyPan = (((pitch * 37) % 19) - 9) / 36.0 * (pStereoSpread * 0.55);
            }
            vc.regionPan = std::clamp(matched->art.pan + keyPan, -0.48, 0.48);

            double sr = std::max(8000.0, sampleRate);
            double attSec = matched->art.attackSec;
            if (attSec <= 0.001) {
                vc.env = 1.0;
                vc.stage = matched->art.holdSec > 0.0005 ? kEnvHold : kEnvDecay;
            } else {
                vc.env = 0.0;
                vc.stage = kEnvAttack;
                vc.attackStep = 1.0 / std::max(1.0, attSec * sr);
            }
            vc.holdRemaining = static_cast<uint32_t>(std::round(matched->art.holdSec * sr));
            vc.sustainLevel = matched->art.sustainLevel;
            // Exponential decay toward sustainLevel (-60 dB in decaySec)
            double decFrames = std::max(32.0, matched->art.decaySec * sr);
            vc.decayMul = std::pow(0.001, 1.0 / decFrames);

            double relMult = 0.35 + pReleaseScale * 1.65;
            double relFrames = std::max(48.0, matched->art.releaseSec * relMult * sr);
            vc.releaseMul = std::pow(0.0005, 1.0 / relFrames);

            // Velocity-sensitive SVF lowpass cutoff
            double baseCut = drumTrack
                ? (4200.0 + 14500.0 * std::pow(vc.velocity, 0.7) * (0.45 + 0.85 * pBrightness))
                : (1100.0 + 15500.0 * std::pow(vc.velocity, 0.82) * (0.35 + 0.95 * pBrightness));
            double cutoffHz = std::clamp(baseCut, 350.0, sr * 0.44);
            vc.gCoeff = static_cast<float>(std::tan(kPi * cutoffHz / sr));
            vc.kCoeff = drumTrack ? 1.55f : 1.35f; // gentle musical damping (zero harsh resonance)
        } else if (e.type == Steinberg_Vst_Event_EventTypes_kNoteOffEvent) {
            NoteOff(e.Steinberg_Vst_Event_noteOff.channel, e.Steinberg_Vst_Event_noteOff.pitch, e.Steinberg_Vst_Event_noteOff.noteId);
        }
    }

    static inline float ReadHermiteSample(const DlsWave& w, int idx, bool loop, int lStart, int lEnd) {
        int n = static_cast<int>(w.samples.size());
        if (idx < 0) return w.samples[0];
        if (loop && idx >= lEnd) {
            int span = lEnd - lStart;
            idx = lStart + ((idx - lStart) % span);
        } else if (idx >= n) {
            return 0.0f;
        }
        return w.samples[idx];
    }
};

// --- IComponent ---
Steinberg_tresult SMTG_STDMETHODCALLTYPE GComp_QI(void* s, const Steinberg_TUID i, void** o) { return GmDlsInstance::FromComp(s)->QueryCommon(i, o); }
Steinberg_uint32 SMTG_STDMETHODCALLTYPE GComp_Add(void* s) { return GmDlsInstance::FromComp(s)->AddRefCommon(); }
Steinberg_uint32 SMTG_STDMETHODCALLTYPE GComp_Rel(void* s) { return GmDlsInstance::FromComp(s)->ReleaseCommon(); }
Steinberg_tresult SMTG_STDMETHODCALLTYPE GComp_Init(void* s, Steinberg_FUnknown*) {
    GmDlsSoundbank::Instance();
    GmDlsInstance::FromComp(s)->ResetDsp();
    return Steinberg_kResultOk;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE GComp_Term(void*) { return Steinberg_kResultOk; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE GComp_CtrlId(void*, Steinberg_TUID id) { MakeComUid(kCid1, kCid2, kCid3, kCid4, id); return Steinberg_kResultOk; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE GComp_IoMode(void*, Steinberg_Vst_IoMode) { return Steinberg_kResultOk; }
Steinberg_int32 SMTG_STDMETHODCALLTYPE GComp_BusCnt(void*, Steinberg_Vst_MediaType t, Steinberg_Vst_BusDirection d) {
    if (t == Steinberg_Vst_MediaTypes_kAudio && d == Steinberg_Vst_BusDirections_kOutput) return 1;
    if (t == Steinberg_Vst_MediaTypes_kEvent && d == Steinberg_Vst_BusDirections_kInput) return 1;
    return 0;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE GComp_BusInfo(void*, Steinberg_Vst_MediaType t, Steinberg_Vst_BusDirection d, Steinberg_int32 idx, Steinberg_Vst_BusInfo* info) {
    if (!info || idx != 0) return Steinberg_kInvalidArgument;
    std::memset(info, 0, sizeof(*info));
    info->mediaType = t;
    info->direction = d;
    if (t == Steinberg_Vst_MediaTypes_kAudio && d == Steinberg_Vst_BusDirections_kOutput) {
        info->channelCount = 2;
        WriteU16(info->name, 128, "Stereo Out");
        info->busType = Steinberg_Vst_BusTypes_kMain;
        info->flags = Steinberg_Vst_BusInfo_BusFlags_kDefaultActive;
        return Steinberg_kResultOk;
    }
    if (t == Steinberg_Vst_MediaTypes_kEvent && d == Steinberg_Vst_BusDirections_kInput) {
        info->channelCount = 16;
        WriteU16(info->name, 128, "MIDI In");
        info->busType = Steinberg_Vst_BusTypes_kMain;
        info->flags = Steinberg_Vst_BusInfo_BusFlags_kDefaultActive;
        return Steinberg_kResultOk;
    }
    return Steinberg_kInvalidArgument;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE GComp_Route(void*, Steinberg_Vst_RoutingInfo*, Steinberg_Vst_RoutingInfo*) { return Steinberg_kNotImplemented; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE GComp_ActBus(void* s, Steinberg_Vst_MediaType t, Steinberg_Vst_BusDirection d, Steinberg_int32 idx, Steinberg_TBool st) {
    if (t == Steinberg_Vst_MediaTypes_kAudio && d == Steinberg_Vst_BusDirections_kOutput && idx == 0) {
        GmDlsInstance::FromComp(s)->busActive = (st != 0);
        return Steinberg_kResultOk;
    }
    if (t == Steinberg_Vst_MediaTypes_kEvent && d == Steinberg_Vst_BusDirections_kInput && idx == 0) return Steinberg_kResultOk;
    return Steinberg_kInvalidArgument;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE GComp_SetAct(void* s, Steinberg_TBool st) { if (st) GmDlsInstance::FromComp(s)->ResetDsp(); return Steinberg_kResultOk; }

struct GmStateBlob {
    uint32_t magic;
    double vals[15];
};
Steinberg_tresult SMTG_STDMETHODCALLTYPE GComp_SetState(void* s, Steinberg_IBStream* st) {
    if (!st) return Steinberg_kInvalidArgument;
    auto* inst = GmDlsInstance::FromComp(s);
    GmStateBlob b{};
    Steinberg_int32 rd = 0;
    if (st->lpVtbl->read(st, &b, sizeof(b), &rd) != Steinberg_kResultOk || rd != sizeof(b) || b.magic != 0x474D444Cu) {
        return Steinberg_kResultFalse;
    }
    inst->pProgram = std::clamp(b.vals[0], 0.0, 1.0);
    inst->pDrumMode = std::clamp(b.vals[1], 0.0, 1.0);
    inst->pDrumKit = std::clamp(b.vals[2], 0.0, 1.0);
    inst->pBrightness = std::clamp(b.vals[3], 0.0, 1.0);
    inst->pStereoSpread = std::clamp(b.vals[4], 0.0, 1.0);
    inst->pChorusMix = std::clamp(b.vals[5], 0.0, 1.0);
    inst->pReleaseScale = std::clamp(b.vals[6], 0.0, 1.0);
    inst->pMasterGain = std::clamp(b.vals[7], 0.0, 1.0);
    inst->pModWheel = std::clamp(b.vals[8], 0.0, 1.0);
    inst->pVolume = std::clamp(b.vals[9], 0.0, 1.0);
    inst->pPan = std::clamp(b.vals[10], 0.0, 1.0);
    inst->pExpression = std::clamp(b.vals[11], 0.0, 1.0);
    inst->SetParam(kParamSustain, b.vals[12]);
    inst->pAftertouch = std::clamp(b.vals[13], 0.0, 1.0);
    inst->pPitchBend = std::clamp(b.vals[14], 0.0, 1.0);
    return Steinberg_kResultOk;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE GComp_GetState(void* s, Steinberg_IBStream* st) {
    if (!st) return Steinberg_kInvalidArgument;
    auto* inst = GmDlsInstance::FromComp(s);
    GmStateBlob b{};
    b.magic = 0x474D444Cu;
    b.vals[0] = inst->pProgram;
    b.vals[1] = inst->pDrumMode;
    b.vals[2] = inst->pDrumKit;
    b.vals[3] = inst->pBrightness;
    b.vals[4] = inst->pStereoSpread;
    b.vals[5] = inst->pChorusMix;
    b.vals[6] = inst->pReleaseScale;
    b.vals[7] = inst->pMasterGain;
    b.vals[8] = inst->pModWheel;
    b.vals[9] = inst->pVolume;
    b.vals[10] = inst->pPan;
    b.vals[11] = inst->pExpression;
    b.vals[12] = inst->pSustain;
    b.vals[13] = inst->pAftertouch;
    b.vals[14] = inst->pPitchBend;
    Steinberg_int32 wr = 0;
    return st->lpVtbl->write(st, &b, sizeof(b), &wr);
}

// --- IAudioProcessor ---
Steinberg_tresult SMTG_STDMETHODCALLTYPE GProc_QI(void* s, const Steinberg_TUID i, void** o) { return GmDlsInstance::FromProc(s)->QueryCommon(i, o); }
Steinberg_uint32 SMTG_STDMETHODCALLTYPE GProc_Add(void* s) { return GmDlsInstance::FromProc(s)->AddRefCommon(); }
Steinberg_uint32 SMTG_STDMETHODCALLTYPE GProc_Rel(void* s) { return GmDlsInstance::FromProc(s)->ReleaseCommon(); }
Steinberg_tresult SMTG_STDMETHODCALLTYPE GProc_SetArr(void*, Steinberg_Vst_SpeakerArrangement*, Steinberg_int32, Steinberg_Vst_SpeakerArrangement* outs, Steinberg_int32 nOut) {
    if (nOut == 1 && outs && outs[0] == 3) return Steinberg_kResultOk;
    return Steinberg_kResultFalse;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE GProc_GetArr(void*, Steinberg_Vst_BusDirection d, Steinberg_int32 i, Steinberg_Vst_SpeakerArrangement* arr) {
    if (!arr || d != Steinberg_Vst_BusDirections_kOutput || i != 0) return Steinberg_kInvalidArgument;
    *arr = 3;
    return Steinberg_kResultOk;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE GProc_CanSz(void*, Steinberg_int32 s) { return s == Steinberg_Vst_SymbolicSampleSizes_kSample32 ? Steinberg_kResultOk : Steinberg_kResultFalse; }
Steinberg_uint32 SMTG_STDMETHODCALLTYPE GProc_Lat(void*) { return 0; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE GProc_Setup(void* s, Steinberg_Vst_ProcessSetup* setup) {
    if (!setup || setup->symbolicSampleSize != Steinberg_Vst_SymbolicSampleSizes_kSample32) return Steinberg_kResultFalse;
    GmDlsInstance::FromProc(s)->sampleRate = setup->sampleRate > 0 ? setup->sampleRate : 48000.0;
    return Steinberg_kResultOk;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE GProc_SetProc(void* s, Steinberg_TBool st) {
    if (!st) GmDlsInstance::FromProc(s)->ResetDsp();
    return Steinberg_kResultOk;
}
Steinberg_uint32 SMTG_STDMETHODCALLTYPE GProc_Tail(void* s) {
    return static_cast<Steinberg_uint32>(GmDlsInstance::FromProc(s)->sampleRate * 0.45);
}

Steinberg_tresult SMTG_STDMETHODCALLTYPE GProc_Process(void* self, Steinberg_Vst_ProcessData* data) {
    if (!data) return Steinberg_kInvalidArgument;
    auto* s = GmDlsInstance::FromProc(self);

    auto applyParamsUpTo = [&](int32_t maxOffset) {
        if (!data->inputParameterChanges) return;
        int32_t pCount = data->inputParameterChanges->lpVtbl->getParameterCount(data->inputParameterChanges);
        for (int32_t i = 0; i < pCount; ++i) {
            auto* q = data->inputParameterChanges->lpVtbl->getParameterData(data->inputParameterChanges, i);
            if (!q) continue;
            auto pid = q->lpVtbl->getParameterId(q);
            int32_t ptCnt = q->lpVtbl->getPointCount(q);
            for (int32_t pt = 0; pt < ptCnt; ++pt) {
                int32_t off = 0;
                double val = 0.0;
                if (q->lpVtbl->getPoint(q, pt, &off, &val) == Steinberg_kResultOk && off <= maxOffset) {
                    s->SetParam(pid, val);
                }
            }
        }
    };

    int32_t numSamples = data->numSamples;
    if (numSamples <= 0 || data->numOutputs < 1 || !data->outputs) {
        applyParamsUpTo(INT32_MAX);
        return Steinberg_kResultOk;
    }

    float* outL = (data->outputs[0].Steinberg_Vst_AudioBusBuffers_channelBuffers32 && data->outputs[0].numChannels >= 1) ? data->outputs[0].Steinberg_Vst_AudioBusBuffers_channelBuffers32[0] : nullptr;
    float* outR = (data->outputs[0].Steinberg_Vst_AudioBusBuffers_channelBuffers32 && data->outputs[0].numChannels >= 2) ? data->outputs[0].Steinberg_Vst_AudioBusBuffers_channelBuffers32[1] : outL;
    data->outputs[0].silenceFlags = 0;

    int32_t evCount = data->inputEvents ? data->inputEvents->lpVtbl->getEventCount(data->inputEvents) : 0;
    int32_t evIdx = 0;

    struct PPoint { int32_t offset; Steinberg_Vst_ParamID id; double val; };
    std::vector<PPoint> paramPoints;
    if (data->inputParameterChanges) {
        int32_t pCount = data->inputParameterChanges->lpVtbl->getParameterCount(data->inputParameterChanges);
        for (int32_t i = 0; i < pCount; ++i) {
            auto* q = data->inputParameterChanges->lpVtbl->getParameterData(data->inputParameterChanges, i);
            if (!q) continue;
            auto pid = q->lpVtbl->getParameterId(q);
            int32_t ptCnt = q->lpVtbl->getPointCount(q);
            for (int32_t pt = 0; pt < ptCnt; ++pt) {
                int32_t off = 0; double val = 0.0;
                if (q->lpVtbl->getPoint(q, pt, &off, &val) == Steinberg_kResultOk) {
                    paramPoints.push_back({ std::clamp(off, 0, numSamples - 1), pid, val });
                }
            }
        }
        std::stable_sort(paramPoints.begin(), paramPoints.end(), [](const PPoint& a, const PPoint& b) { return a.offset < b.offset; });
    }
    size_t ppIdx = 0;

    double sr = std::max(8000.0, s->sampleRate);
    double vibInc = kTwoPi * 5.4 / sr;
    double chorusInc = kTwoPi * 0.65 / sr;

    for (int32_t f = 0; f < numSamples; ++f) {
        while (ppIdx < paramPoints.size() && paramPoints[ppIdx].offset <= f) {
            s->SetParam(paramPoints[ppIdx].id, paramPoints[ppIdx].val);
            ++ppIdx;
        }
        while (evIdx < evCount) {
            Steinberg_Vst_Event ev{};
            if (data->inputEvents->lpVtbl->getEvent(data->inputEvents, evIdx, &ev) != Steinberg_kResultOk) { ++evIdx; continue; }
            if (ev.sampleOffset > f) break;
            s->HandleEvent(ev);
            ++evIdx;
        }

        double bendSemis = (s->pPitchBend - 0.5) * 4.0;
        double vibSemis = std::sin(s->vibLfoPhase) * (s->pModWheel * 0.35);
        s->vibLfoPhase += vibInc;
        if (s->vibLfoPhase >= kTwoPi) s->vibLfoPhase -= kTwoPi;

        double sumL = 0.0;
        double sumR = 0.0;

        for (int vi = 0; vi < GmDlsInstance::kMaxVoices; ++vi) {
            GmVoice& v = s->voices[vi];
            if (!v.active || !v.wave) continue;

            // Advance DLS ADSHR envelope
            switch (v.stage) {
                case kEnvAttack:
                    v.env += v.attackStep;
                    if (v.env >= 1.0) {
                        v.env = 1.0;
                        v.stage = v.holdRemaining > 0 ? kEnvHold : kEnvDecay;
                    }
                    break;
                case kEnvHold:
                    if (v.holdRemaining > 0) --v.holdRemaining;
                    else v.stage = kEnvDecay;
                    break;
                case kEnvDecay:
                    v.env = v.sustainLevel + (v.env - v.sustainLevel) * v.decayMul;
                    if (std::abs(v.env - v.sustainLevel) < 1e-5) {
                        v.env = v.sustainLevel;
                        if (v.sustainLevel <= 1e-5) {
                            v.active = false;
                            continue;
                        }
                        v.stage = kEnvSustain;
                    }
                    break;
                case kEnvSustain:
                    v.env = v.sustainLevel;
                    break;
                case kEnvRelease:
                    v.env *= v.releaseMul;
                    if (v.env < 1.5e-5) {
                        v.env = 0.0;
                        v.active = false;
                        continue;
                    }
                    break;
                case kEnvFastChoke:
                    v.env -= v.chokeStep;
                    if (v.env <= 0.0) {
                        v.env = 0.0;
                        v.active = false;
                        continue;
                    }
                    break;
            }

            const DlsWave& w = *v.wave;
            int wLen = static_cast<int>(w.samples.size());
            int i0 = static_cast<int>(v.samplePos);
            if (!v.hasLoop && i0 >= wLen) {
                v.active = false;
                continue;
            }

            float frac = static_cast<float>(v.samplePos - i0);
            int ls = static_cast<int>(v.loopStart);
            int le = static_cast<int>(v.loopEnd);
            float xm1 = GmDlsInstance::ReadHermiteSample(w, i0 - 1, v.hasLoop, ls, le);
            float x0  = GmDlsInstance::ReadHermiteSample(w, i0,     v.hasLoop, ls, le);
            float x1  = GmDlsInstance::ReadHermiteSample(w, i0 + 1, v.hasLoop, ls, le);
            float x2  = GmDlsInstance::ReadHermiteSample(w, i0 + 2, v.hasLoop, ls, le);

            // 4-point Hermite cubic interpolation
            float c0 = x0;
            float c1 = 0.5f * (x1 - xm1);
            float c2 = xm1 - 2.5f * x0 + 2.0f * x1 - 0.5f * x2;
            float c3 = 0.5f * (x2 - xm1) + 1.5f * (x0 - x1);
            float raw = ((c3 * frac + c2) * frac + c1) * frac + c0;

            // 2-pole Cytomic Trapezoidal SVF Lowpass
            float g = v.gCoeff;
            float k = v.kCoeff;
            float a1 = 1.0f / (1.0f + g * (g + k));
            float a2 = g * a1;
            float a3 = g * a2;
            float v3 = raw - v.svfIc2L;
            float v1 = a1 * v.svfIc1L + a2 * v3;
            float v2 = v.svfIc2L + a2 * v.svfIc1L + a3 * v3;
            v.svfIc1L = 2.0f * v1 - v.svfIc1L;
            v.svfIc2L = 2.0f * v2 - v.svfIc2L;

            // Advance pitch
            double pitchDelta = v.isDrum
                ? ((v.pitch - v.unityPitch) + (v.tuningCents / 100.0))
                : ((v.pitch - v.unityPitch) + (v.tuningCents / 100.0) + bendSemis + vibSemis);
            double rate = (static_cast<double>(w.sampleRate) / sr) * std::pow(2.0, pitchDelta / 12.0);
            v.samplePos += rate;
            if (v.hasLoop && v.samplePos >= v.loopEnd) {
                double span = static_cast<double>(v.loopEnd - v.loopStart);
                v.samplePos = v.loopStart + std::fmod(v.samplePos - v.loopStart, span);
            }

            double velGain = std::pow(static_cast<double>(v.velocity), v.isDrum ? 1.25 : 1.45);
            double amp = velGain * v.env * v.regionGain * (v.isDrum ? 1.05 : 0.85) * (1.0 + 0.18 * s->pAftertouch);
            double pan01 = std::clamp(0.5 + v.regionPan + (s->pPan - 0.5), 0.0, 1.0);
            double panAng = pan01 * (kPi * 0.5);
            double sig = static_cast<double>(v2) * amp;
            sumL += sig * std::cos(panAng);
            sumR += sig * std::sin(panAng);
        }

        // Stereo modulated chorus
        double chMix = (s->pDrumMode >= 0.5) ? 0.0 : (s->pChorusMix * 0.45);
        int wIdx = s->chorusWriteIdx;
        s->chorusBufL[wIdx] = static_cast<float>(sumL);
        s->chorusBufR[wIdx] = static_cast<float>(sumR);
        if (chMix > 1e-4) {
            double baseDelay = sr * 0.014;
            double depth = sr * 0.0028;
            double dL = baseDelay + std::sin(s->chorusLfoPhase) * depth;
            double dR = baseDelay + std::cos(s->chorusLfoPhase) * depth;
            auto readDelay = [&](const float* cb, double delayF) -> double {
                double rp = wIdx - delayF;
                while (rp < 0.0) rp += 4096.0;
                int r0 = static_cast<int>(rp) & 4095;
                int r1 = (r0 + 1) & 4095;
                double fr = rp - std::floor(rp);
                return cb[r0] * (1.0 - fr) + cb[r1] * fr;
            };
            sumL = sumL * (1.0 - 0.35 * chMix) + readDelay(s->chorusBufR, dL) * chMix;
            sumR = sumR * (1.0 - 0.35 * chMix) + readDelay(s->chorusBufL, dR) * chMix;
        }
        s->chorusWriteIdx = (wIdx + 1) & 4095;
        s->chorusLfoPhase += chorusInc;
        if (s->chorusLfoPhase >= kTwoPi) s->chorusLfoPhase -= kTwoPi;

        double master = s->pMasterGain * s->pVolume * s->pExpression;
        if (outL) outL[f] = static_cast<float>(sumL * master);
        if (outR && outR != outL) outR[f] = static_cast<float>(sumR * master);
    }

    while (evIdx < evCount) {
        Steinberg_Vst_Event ev{};
        if (data->inputEvents->lpVtbl->getEvent(data->inputEvents, evIdx, &ev) == Steinberg_kResultOk) s->HandleEvent(ev);
        ++evIdx;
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
    { kParamProgram,      "GM Program",     "Prog",  127, 0.0,  Steinberg_Vst_ParameterInfo_ParameterFlags_kCanAutomate | Steinberg_Vst_ParameterInfo_ParameterFlags_kIsProgramChange | Steinberg_Vst_ParameterInfo_ParameterFlags_kIsList },
    { kParamDrumMode,     "Drum Mode",      "Drum",  1,   0.0,  Steinberg_Vst_ParameterInfo_ParameterFlags_kCanAutomate },
    { kParamDrumKit,      "Drum Kit",       "Kit",   8,   0.0,  Steinberg_Vst_ParameterInfo_ParameterFlags_kCanAutomate | Steinberg_Vst_ParameterInfo_ParameterFlags_kIsList },
    { kParamBrightness,   "Brightness",     "Brt",   0,   0.65, Steinberg_Vst_ParameterInfo_ParameterFlags_kCanAutomate },
    { kParamStereoSpread, "Stereo Spread",  "Sprd",  0,   0.45, Steinberg_Vst_ParameterInfo_ParameterFlags_kCanAutomate },
    { kParamChorusMix,    "Stereo Chorus",  "Chor",  0,   0.15, Steinberg_Vst_ParameterInfo_ParameterFlags_kCanAutomate },
    { kParamReleaseScale, "Release Scale",  "Rel",   0,   0.50, Steinberg_Vst_ParameterInfo_ParameterFlags_kCanAutomate },
    { kParamMasterGain,   "Master Gain",    "Gain",  0,   0.80, Steinberg_Vst_ParameterInfo_ParameterFlags_kCanAutomate },
    { kParamModWheel,     "Mod Wheel",      "Mod",   0,   0.0,  Steinberg_Vst_ParameterInfo_ParameterFlags_kCanAutomate },
    { kParamVolume,       "Channel Vol",    "Vol",   0,   1.0,  Steinberg_Vst_ParameterInfo_ParameterFlags_kCanAutomate },
    { kParamPan,          "Channel Pan",    "Pan",   0,   0.5,  Steinberg_Vst_ParameterInfo_ParameterFlags_kCanAutomate },
    { kParamExpression,   "Expression",     "Expr",  0,   1.0,  Steinberg_Vst_ParameterInfo_ParameterFlags_kCanAutomate },
    { kParamSustain,      "Sustain Pedal",  "Sus",   1,   0.0,  Steinberg_Vst_ParameterInfo_ParameterFlags_kCanAutomate },
    { kParamAftertouch,   "Aftertouch",     "AT",    0,   0.0,  Steinberg_Vst_ParameterInfo_ParameterFlags_kCanAutomate },
    { kParamPitchBend,    "Pitch Bend",     "Bend",  0,   0.5,  Steinberg_Vst_ParameterInfo_ParameterFlags_kCanAutomate },
};
constexpr int32_t kNumParams = static_cast<int32_t>(sizeof(kParams) / sizeof(kParams[0]));

Steinberg_tresult SMTG_STDMETHODCALLTYPE GCtrl_QI(void* s, const Steinberg_TUID i, void** o) { return GmDlsInstance::FromCtrl(s)->QueryCommon(i, o); }
Steinberg_uint32 SMTG_STDMETHODCALLTYPE GCtrl_Add(void* s) { return GmDlsInstance::FromCtrl(s)->AddRefCommon(); }
Steinberg_uint32 SMTG_STDMETHODCALLTYPE GCtrl_Rel(void* s) { return GmDlsInstance::FromCtrl(s)->ReleaseCommon(); }
Steinberg_tresult SMTG_STDMETHODCALLTYPE GCtrl_Init(void*, Steinberg_FUnknown*) { return Steinberg_kResultOk; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE GCtrl_Term(void*) { return Steinberg_kResultOk; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE GCtrl_SetCompSt(void* s, Steinberg_IBStream* st) { return GComp_SetState(&GmDlsInstance::FromCtrl(s)->lpVtblComp, st); }
Steinberg_tresult SMTG_STDMETHODCALLTYPE GCtrl_SetSt(void*, Steinberg_IBStream*) { return Steinberg_kResultOk; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE GCtrl_GetSt(void*, Steinberg_IBStream*) { return Steinberg_kResultOk; }
Steinberg_int32 SMTG_STDMETHODCALLTYPE GCtrl_ParamCnt(void*) { return kNumParams; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE GCtrl_ParamInfo(void*, Steinberg_int32 idx, Steinberg_Vst_ParameterInfo* info) {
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
Steinberg_tresult SMTG_STDMETHODCALLTYPE GCtrl_StrByVal(void*, Steinberg_Vst_ParamID, Steinberg_Vst_ParamValue v, Steinberg_Vst_String128 str) {
    if (!str) return Steinberg_kInvalidArgument;
    char buf[32]; std::snprintf(buf, sizeof(buf), "%.3f", v); WriteU16(str, 128, buf); return Steinberg_kResultOk;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE GCtrl_ValByStr(void*, Steinberg_Vst_ParamID, Steinberg_Vst_TChar*, Steinberg_Vst_ParamValue*) { return Steinberg_kNotImplemented; }
Steinberg_Vst_ParamValue SMTG_STDMETHODCALLTYPE GCtrl_N2P(void*, Steinberg_Vst_ParamID, Steinberg_Vst_ParamValue v) { return v; }
Steinberg_Vst_ParamValue SMTG_STDMETHODCALLTYPE GCtrl_P2N(void*, Steinberg_Vst_ParamID, Steinberg_Vst_ParamValue v) { return v; }
Steinberg_Vst_ParamValue SMTG_STDMETHODCALLTYPE GCtrl_GetNorm(void* s, Steinberg_Vst_ParamID id) { return GmDlsInstance::FromCtrl(s)->GetParam(id); }
Steinberg_tresult SMTG_STDMETHODCALLTYPE GCtrl_SetNorm(void* s, Steinberg_Vst_ParamID id, Steinberg_Vst_ParamValue v) { GmDlsInstance::FromCtrl(s)->SetParam(id, v); return Steinberg_kResultOk; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE GCtrl_SetHdl(void*, Steinberg_Vst_IComponentHandler*) { return Steinberg_kResultOk; }
Steinberg_IPlugView* SMTG_STDMETHODCALLTYPE GCtrl_View(void*, Steinberg_FIDString) { return nullptr; }

// --- IMidiMapping ---
Steinberg_tresult SMTG_STDMETHODCALLTYPE GMidi_QI(void* s, const Steinberg_TUID i, void** o) { return GmDlsInstance::FromMidi(s)->QueryCommon(i, o); }
Steinberg_uint32 SMTG_STDMETHODCALLTYPE GMidi_Add(void* s) { return GmDlsInstance::FromMidi(s)->AddRefCommon(); }
Steinberg_uint32 SMTG_STDMETHODCALLTYPE GMidi_Rel(void* s) { return GmDlsInstance::FromMidi(s)->ReleaseCommon(); }
Steinberg_tresult SMTG_STDMETHODCALLTYPE GMidi_Map(void*, Steinberg_int32 busIdx, Steinberg_int16 ch, Steinberg_Vst_CtrlNumber cc, Steinberg_Vst_ParamID* id) {
    if (!id || busIdx != 0 || ch < 0 || ch >= 16) return Steinberg_kResultFalse;
    switch (cc) {
        case 1:   *id = kParamModWheel;   return Steinberg_kResultOk;
        case 7:   *id = kParamVolume;     return Steinberg_kResultOk;
        case 10:  *id = kParamPan;        return Steinberg_kResultOk;
        case 11:  *id = kParamExpression; return Steinberg_kResultOk;
        case 64:  *id = kParamSustain;    return Steinberg_kResultOk;
        case 128: *id = kParamAftertouch; return Steinberg_kResultOk;
        case 129: *id = kParamPitchBend;  return Steinberg_kResultOk;
        default:  return Steinberg_kResultFalse;
    }
}

// --- IUnitInfo ---
Steinberg_tresult SMTG_STDMETHODCALLTYPE GUnit_QI(void* s, const Steinberg_TUID i, void** o) { return GmDlsInstance::FromUnit(s)->QueryCommon(i, o); }
Steinberg_uint32 SMTG_STDMETHODCALLTYPE GUnit_Add(void* s) { return GmDlsInstance::FromUnit(s)->AddRefCommon(); }
Steinberg_uint32 SMTG_STDMETHODCALLTYPE GUnit_Rel(void* s) { return GmDlsInstance::FromUnit(s)->ReleaseCommon(); }
Steinberg_int32 SMTG_STDMETHODCALLTYPE GUnit_UCnt(void*) { return 1; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE GUnit_UInfo(void*, Steinberg_int32 i, Steinberg_Vst_UnitInfo* u) {
    if (!u || i != 0) return Steinberg_kInvalidArgument;
    std::memset(u, 0, sizeof(*u));
    u->id = 0; u->parentUnitId = -1; u->programListId = 1;
    WriteU16(u->name, 128, "GM DLS Root");
    return Steinberg_kResultOk;
}
Steinberg_int32 SMTG_STDMETHODCALLTYPE GUnit_PLCnt(void*) { return 1; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE GUnit_PLInfo(void*, Steinberg_int32 i, Steinberg_Vst_ProgramListInfo* pl) {
    if (!pl || i != 0) return Steinberg_kInvalidArgument;
    std::memset(pl, 0, sizeof(*pl));
    pl->id = 1; pl->programCount = 128;
    WriteU16(pl->name, 128, "General MIDI 128 Programs");
    return Steinberg_kResultOk;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE GUnit_PName(void*, Steinberg_Vst_ProgramListID lid, Steinberg_int32 idx, Steinberg_Vst_String128 name) {
    if (lid != 1 || idx < 0 || idx >= 128 || !name) return Steinberg_kInvalidArgument;
    const auto& bank = GmDlsSoundbank::Instance();
    const DlsInstrument* ins = bank.FindMelodic(idx);
    char buf[96];
    if (ins && !ins->name.empty()) {
        std::snprintf(buf, sizeof(buf), "%03d %s", idx, ins->name.c_str());
    } else {
        std::snprintf(buf, sizeof(buf), "GM Program %03d", idx);
    }
    WriteU16(name, 128, buf);
    return Steinberg_kResultOk;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE GUnit_PInfo(void*, Steinberg_Vst_ProgramListID, Steinberg_int32, Steinberg_Vst_CString, Steinberg_Vst_String128) { return Steinberg_kNotImplemented; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE GUnit_HasPN(void*, Steinberg_Vst_ProgramListID, Steinberg_int32) { return Steinberg_kResultFalse; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE GUnit_GetPN(void*, Steinberg_Vst_ProgramListID, Steinberg_int32, Steinberg_int16, Steinberg_Vst_String128) { return Steinberg_kNotImplemented; }
Steinberg_Vst_UnitID SMTG_STDMETHODCALLTYPE GUnit_GetSel(void*) { return 0; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE GUnit_Sel(void*, Steinberg_Vst_UnitID) { return Steinberg_kResultOk; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE GUnit_ByBus(void*, Steinberg_Vst_MediaType, Steinberg_Vst_BusDirection, Steinberg_int32, Steinberg_int32, Steinberg_Vst_UnitID* u) { if (!u) return Steinberg_kInvalidArgument; *u = 0; return Steinberg_kResultOk; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE GUnit_SetPD(void*, Steinberg_int32, Steinberg_int32, Steinberg_IBStream*) { return Steinberg_kNotImplemented; }

const Steinberg_Vst_IComponentVtbl kGCompVtbl = { GComp_QI, GComp_Add, GComp_Rel, GComp_Init, GComp_Term, GComp_CtrlId, GComp_IoMode, GComp_BusCnt, GComp_BusInfo, GComp_Route, GComp_ActBus, GComp_SetAct, GComp_SetState, GComp_GetState };
const Steinberg_Vst_IAudioProcessorVtbl kGProcVtbl = { GProc_QI, GProc_Add, GProc_Rel, GProc_SetArr, GProc_GetArr, GProc_CanSz, GProc_Lat, GProc_Setup, GProc_SetProc, GProc_Process, GProc_Tail };
const Steinberg_Vst_IEditControllerVtbl kGCtrlVtbl = { GCtrl_QI, GCtrl_Add, GCtrl_Rel, GCtrl_Init, GCtrl_Term, GCtrl_SetCompSt, GCtrl_SetSt, GCtrl_GetSt, GCtrl_ParamCnt, GCtrl_ParamInfo, GCtrl_StrByVal, GCtrl_ValByStr, GCtrl_N2P, GCtrl_P2N, GCtrl_GetNorm, GCtrl_SetNorm, GCtrl_SetHdl, GCtrl_View };
const Steinberg_Vst_IMidiMappingVtbl kGMidiVtbl = { GMidi_QI, GMidi_Add, GMidi_Rel, GMidi_Map };
const Steinberg_Vst_IUnitInfoVtbl kGUnitVtbl = { GUnit_QI, GUnit_Add, GUnit_Rel, GUnit_UCnt, GUnit_UInfo, GUnit_PLCnt, GUnit_PLInfo, GUnit_PName, GUnit_PInfo, GUnit_HasPN, GUnit_GetPN, GUnit_GetSel, GUnit_Sel, GUnit_ByBus, GUnit_SetPD };

struct GmFactory { const Steinberg_IPluginFactory2Vtbl* lpVtbl; };
Steinberg_tresult SMTG_STDMETHODCALLTYPE GF_QI(void* s, const Steinberg_TUID i, void** o) {
    if (!o) return Steinberg_kInvalidArgument;
    if (UidEq(i, 0x00000000, 0x00000000, 0xC0000000, 0x00000046) ||
        UidEq(i, 0x7A4D811C, 0x52114A1F, 0xAED9D2EE, 0x0B43BF9F) ||
        UidEq(i, 0x0007B650, 0xF24B4C0B, 0xA464EDB9, 0xF00B2ABB)) { *o = s; return Steinberg_kResultOk; }
    *o = nullptr; return Steinberg_kNoInterface;
}
Steinberg_uint32 SMTG_STDMETHODCALLTYPE GF_Add(void*) { return 1; }
Steinberg_uint32 SMTG_STDMETHODCALLTYPE GF_Rel(void*) { return 1; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE GF_Info(void*, Steinberg_PFactoryInfo* f) {
    if (!f) return Steinberg_kInvalidArgument;
    std::memset(f, 0, sizeof(*f));
    std::strncpy(f->vendor, "Piapro MCP / Windows GM DLS Engine", 63);
    std::strncpy(f->url, "https://steinbergmedia.github.io/vst3_dev_portal/", 255);
    f->flags = 0x10;
    return Steinberg_kResultOk;
}
Steinberg_int32 SMTG_STDMETHODCALLTYPE GF_Cnt(void*) { return 1; }
Steinberg_tresult SMTG_STDMETHODCALLTYPE GF_CInfo(void*, Steinberg_int32 idx, Steinberg_PClassInfo* ci) {
    if (!ci || idx != 0) return Steinberg_kInvalidArgument;
    std::memset(ci, 0, sizeof(*ci));
    MakeComUid(kCid1, kCid2, kCid3, kCid4, ci->cid);
    std::strncpy(ci->category, "Audio Module Class", 31);
    std::strncpy(ci->name, "Windows GM DLS Soundbank Synth", 63);
    ci->cardinality = 0x7FFFFFFF;
    return Steinberg_kResultOk;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE GF_CInfo2(void*, Steinberg_int32 idx, Steinberg_PClassInfo2* ci) {
    if (!ci || idx != 0) return Steinberg_kInvalidArgument;
    std::memset(ci, 0, sizeof(*ci));
    MakeComUid(kCid1, kCid2, kCid3, kCid4, ci->cid);
    std::strncpy(ci->category, "Audio Module Class", 31);
    std::strncpy(ci->name, "Windows GM DLS Soundbank Synth", 63);
    ci->cardinality = 0x7FFFFFFF;
    ci->classFlags = 0;
    std::strncpy(ci->subCategories, "Instrument|Sampler|Synth", 127);
    std::strncpy(ci->vendor, "Piapro MCP / Windows GM DLS", 63);
    std::strncpy(ci->version, "1.0.0", 63);
    std::strncpy(ci->sdkVersion, "VST 3.8.1", 63);
    return Steinberg_kResultOk;
}
Steinberg_tresult SMTG_STDMETHODCALLTYPE GF_Create(void*, Steinberg_FIDString cid, Steinberg_FIDString iid, void** obj) {
    if (!cid || !iid || !obj) return Steinberg_kInvalidArgument;
    if (!UidEq(cid, kCid1, kCid2, kCid3, kCid4)) return Steinberg_kNoInterface;
    auto* inst = new GmDlsInstance();
    inst->lpVtblComp = &kGCompVtbl;
    inst->lpVtblProc = &kGProcVtbl;
    inst->lpVtblCtrl = &kGCtrlVtbl;
    inst->lpVtblMidi = &kGMidiVtbl;
    inst->lpVtblUnit = &kGUnitVtbl;
    Steinberg_tresult hr = inst->QueryCommon(iid, obj);
    inst->ReleaseCommon();
    return hr;
}

const Steinberg_IPluginFactory2Vtbl kGFactVtbl = { GF_QI, GF_Add, GF_Rel, GF_Info, GF_Cnt, GF_CInfo, GF_Create, GF_CInfo2 };
GmFactory g_gfactory = { &kGFactVtbl };

} // namespace

extern "C" {
__declspec(dllexport) bool SMTG_STDMETHODCALLTYPE InitDll() { return true; }
__declspec(dllexport) bool SMTG_STDMETHODCALLTYPE ExitDll() { return true; }
__declspec(dllexport) Steinberg_IPluginFactory* SMTG_STDMETHODCALLTYPE GetPluginFactory() {
    return reinterpret_cast<Steinberg_IPluginFactory*>(&g_gfactory);
}
}
