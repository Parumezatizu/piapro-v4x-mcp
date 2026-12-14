export type VoicebankKey = "Original" | "Soft" | "Solid" | "Dark" | "Sweet" | "English";

export interface InstalledMikuVoicebank {
  key: VoicebankKey;
  id: string;
  name: string;
  bs: number; // 0 = Japanese, 1 = English (verified from UserData/_pps.singerlist)
  pc: number;
  language: "ja" | "en";
  supportsEvec: boolean;
  defaultXsyPartner?: VoicebankKey;
  description: string;
}

/**
 * All 6 Hatsune Miku V4X / V4 English voicebanks verified installed & activated (INSTALLED=1)
 * on the Windows 11 host (HKLM:\SOFTWARE\WOW6432Node\VOCALOID4\DATABASE41 & DATABASE).
 */
export const INSTALLED_MIKU_VOICEBANKS: Readonly<Record<VoicebankKey, InstalledMikuVoicebank>> = {
  Original: {
    key: "Original",
    id: "BCNFCY43LB2LZCD4",
    name: "MIKU_V4X_Original_EVEC",
    bs: 0,
    pc: 0,
    language: "ja",
    supportsEvec: true,
    defaultXsyPartner: "Soft",
    description: "初音ミク V4X 標準日本語音源（E.V.E.C. Soft/Power 対応）",
  },
  Soft: {
    key: "Soft",
    id: "BFPL93T7GE3RWFC9",
    name: "MIKU_V4X_Soft_EVEC",
    bs: 0,
    pc: 0,
    language: "ja",
    supportsEvec: true,
    defaultXsyPartner: "Solid",
    description: "優しく息遣いの柔らかい日本語音源（E.V.E.C. 対応）",
  },
  Solid: {
    key: "Solid",
    id: "BKGHF6Y5PHTN4KD6",
    name: "MIKU_V4X_Solid_EVEC",
    bs: 0,
    pc: 0,
    language: "ja",
    supportsEvec: true,
    defaultXsyPartner: "Sweet",
    description: "芯が強く明瞭でバンド/エレクトロポップに映える日本語音源（E.V.E.C. 対応）",
  },
  Dark: {
    key: "Dark",
    id: "BHNME578NG2S3HD8",
    name: "MIKU_V4X_Dark",
    bs: 0,
    pc: 0,
    language: "ja",
    supportsEvec: false,
    defaultXsyPartner: "Solid",
    description: "落ち着きと哀愁のあるウィスパー寄り日本語音源",
  },
  Sweet: {
    key: "Sweet",
    id: "BDGE8ZB2FCTKTDBA",
    name: "MIKU_V4X_Sweet",
    bs: 0,
    pc: 0,
    language: "ja",
    supportsEvec: false,
    defaultXsyPartner: "Solid",
    description: "甘く可愛らしい吐息成分の多い日本語音源",
  },
  English: {
    key: "English",
    id: "BMLTD846MLYP2MEK",
    name: "MIKU_V4_English",
    bs: 1,
    pc: 0,
    language: "en",
    supportsEvec: false,
    description: "初音ミク V4 English 英語専用音源 (bs=1, 英語X-SAMPA対応)",
  },
};

const ALIAS_MAP: Readonly<Record<string, VoicebankKey>> = {
  original: "Original",
  orig: "Original",
  miku_v4x_original: "Original",
  miku_v4x_original_evec: "Original",
  bcnfcy43lb2lzcd4: "Original",

  soft: "Soft",
  miku_v4x_soft: "Soft",
  miku_v4x_soft_evec: "Soft",
  bfpl93t7ge3rwfc9: "Soft",

  solid: "Solid",
  miku_v4x_solid: "Solid",
  miku_v4x_solid_evec: "Solid",
  bkghf6y5phtn4kd6: "Solid",

  dark: "Dark",
  miku_v4x_dark: "Dark",
  bhnme578ng2s3hd8: "Dark",

  sweet: "Sweet",
  miku_v4x_sweet: "Sweet",
  bdge8zb2fctktdba: "Sweet",

  english: "English",
  en: "English",
  eng: "English",
  miku_v4_english: "English",
  miku_v4x_english: "English",
  bmltd846mlyp2mek: "English",
};

export function resolveVoicebank(spec?: string | null): InstalledMikuVoicebank | null {
  if (!spec) {
    return INSTALLED_MIKU_VOICEBANKS.Original;
  }
  const normalized = spec.trim().toLowerCase().replace(/[\s-]+/g, "_");
  const key = ALIAS_MAP[normalized];
  return key ? INSTALLED_MIKU_VOICEBANKS[key] : null;
}

export function listInstalledVoicebanks(): InstalledMikuVoicebank[] {
  return Object.values(INSTALLED_MIKU_VOICEBANKS);
}
