import type { NoteEvecInput, ScoreWarning, ValidationIssue } from "../types.js";

/**
 * Official Yamaha VOCALOID3 / VOCALOID4 Japanese Kana -> X-SAMPA Phoneme Map.
 * Every phoneme combination is restricted to valid Japanese V4X voicebank entries
 * verified against MIKU_V4X_Original_EVEC.ddi.
 */
export const JAPANESE_KANA_TO_XSAMPA: Readonly<Record<string, string>> = {
  // Vowels (あ行)
  "あ": "a",
  "い": "i",
  "う": "M",
  "え": "e",
  "お": "o",

  // か行 + きゃ行 + くぁ行
  "か": "k a",
  "き": "k' i",
  "く": "k M",
  "け": "k e",
  "こ": "k o",
  "きゃ": "k' a",
  "きぃ": "k' i",
  "きゅ": "k' M",
  "きぇ": "k' e",
  "きょ": "k' o",
  "くぁ": "k w a",
  "くぃ": "k' w i",
  "くぅ": "k M",
  "くぇ": "k w e",
  "くぉ": "k w o",

  // さ行 + しゃ行
  "さ": "s a",
  "すぃ": "s i",
  "す": "s M",
  "せ": "s e",
  "そ": "s o",
  "しゃ": "S a",
  "し": "S i",
  "しぃ": "S i",
  "しゅ": "S M",
  "しぇ": "S e",
  "しょ": "S o",

  // た行 + ちゃ行 + つぁ行
  "た": "t a",
  "てぃ": "t' i",
  "とぅ": "t M",
  "て": "t e",
  "と": "t o",
  "てゃ": "t' a",
  "てゅ": "t' M",
  "てょ": "t' o",
  "とぉ": "t o",
  "ちゃ": "tS a",
  "ち": "tS i",
  "ちぃ": "tS i",
  "ちゅ": "tS M",
  "ちぇ": "tS e",
  "ちょ": "tS o",
  "つぁ": "ts a",
  "つぃ": "ts i",
  "つ": "ts M",
  "つぇ": "ts e",
  "つぉ": "ts o",

  // な行 + にゃ行
  "な": "n a",
  "に": "J i",
  "ぬ": "n M",
  "ね": "n e",
  "の": "n o",
  "にゃ": "J a",
  "にぃ": "J i",
  "にゅ": "J M",
  "にぇ": "J e",
  "にょ": "J o",

  // は行 + ひゃ行 + ふぁ行
  "は": "h a",
  "ひ": "C i",
  "ふ": "p\\ M",
  "へ": "h e",
  "ほ": "h o",
  "ひゃ": "C a",
  "ひぃ": "C i",
  "ひゅ": "C M",
  "ひぇ": "C e",
  "ひょ": "C o",
  "ふぁ": "p\\ a",
  "ふぃ": "p\\' i",
  "ふぅ": "p\\ M",
  "ふぇ": "p\\ e",
  "ふぉ": "p\\ o",
  "ふゃ": "p\\' a",
  "ふゅ": "p\\' M",
  "ふょ": "p\\' o",

  // ま行 + みゃ行
  "ま": "m a",
  "み": "m' i",
  "む": "m M",
  "め": "m e",
  "も": "m o",
  "みゃ": "m' a",
  "みぃ": "m' i",
  "みゅ": "m' M",
  "みぇ": "m' e",
  "みょ": "m' o",

  // や行
  "や": "j a",
  "ゆ": "j M",
  "いぇ": "j e",
  "よ": "j o",

  // ら行 + りゃ行
  "ら": "4 a",
  "り": "4' i",
  "る": "4 M",
  "れ": "4 e",
  "ろ": "4 o",
  "りゃ": "4' a",
  "りぃ": "4' i",
  "りゅ": "4' M",
  "りぇ": "4' e",
  "りょ": "4' o",

  // わ行
  "わ": "w a",
  "うぃ": "w i",
  "うぇ": "w e",
  "うぉ": "w o",
  "ゐ": "i",
  "ゑ": "e",
  "を": "o",

  // 撥音 (default standalone uvular nasal; assimilated contextually by assimilateHatsuonPhoneme)
  "ん": "N\\",

  // が行 + ぎゃ行 + ぐぁ行
  "が": "g a",
  "ぎ": "g' i",
  "ぐ": "g M",
  "げ": "g e",
  "ご": "g o",
  "ぎゃ": "g' a",
  "ぎぃ": "g' i",
  "ぎゅ": "g' M",
  "ぎぇ": "g' e",
  "ぎょ": "g' o",
  "ぐぁ": "g w a",
  "ぐぃ": "g' w i",
  "ぐぇ": "g w e",
  "ぐぉ": "g w o",

  // ざ行 + じゃ行
  "ざ": "dz a",
  "ずぃ": "dz i",
  "ず": "dz M",
  "ぜ": "dz e",
  "ぞ": "dz o",
  "じゃ": "dZ a",
  "じ": "dZ i",
  "じぃ": "dZ i",
  "じゅ": "dZ M",
  "じぇ": "dZ e",
  "じょ": "dZ o",

  // だ行 + でぃ/どぅ
  "だ": "d a",
  "ぢ": "dZ i",
  "づ": "dz M",
  "で": "d e",
  "ど": "d o",
  "でぃ": "d' i",
  "でゃ": "d' a",
  "でゅ": "d' M",
  "でょ": "d' o",
  "どぅ": "d M",
  "どぉ": "d o",

  // ば行 + びゃ行 + ゔ行
  "ば": "b a",
  "び": "b' i",
  "ぶ": "b M",
  "べ": "b e",
  "ぼ": "b o",
  "びゃ": "b' a",
  "びぃ": "b' i",
  "びゅ": "b' M",
  "びぇ": "b' e",
  "びょ": "b' o",
  "ゔぁ": "b a",
  "ゔぃ": "b' i",
  "ゔ": "b M",
  "ゔぇ": "b e",
  "ゔぉ": "b o",
  "ゔゅ": "b' M",

  // ぱ行 + ぴゃ行
  "ぱ": "p a",
  "ぴ": "p' i",
  "ぷ": "p M",
  "ぺ": "p e",
  "ぽ": "p o",
  "ぴゃ": "p' a",
  "ぴぃ": "p' i",
  "ぴゅ": "p' M",
  "ぴぇ": "p' e",
  "ぴょ": "p' o",
};

const VOWEL_ENDING_PHONEMES = new Set(["a", "i", "M", "e", "o"]);

const VALID_JAPANESE_BASE_PHONEMES = new Set<string>([
  "a", "i", "M", "e", "o",
  "k", "k'", "g", "g'",
  "s", "S", "z", "Z", "dz", "dZ",
  "t", "t'", "d", "d'", "ts", "tS",
  "n", "J", "N", "N'", "N\\",
  "h", "C", "p\\", "p\\'",
  "m", "m'", "p", "p'", "b", "b'",
  "j", "w", "4", "4'",
  "Sil", "Asp", "br1", "br2", "br3", "br4", "br5", "-",
]);

function containsKatakana(text: string): boolean {
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if ((code >= 0x30a1 && code <= 0x30f6) || code === 0x30f4) {
      return true;
    }
  }
  return false;
}

export function katakanaToHiragana(text: string): string {
  let out = "";
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code === 0x30f4) {
      out += "ゔ";
    } else if (code >= 0x30a1 && code <= 0x30f6) {
      out += String.fromCodePoint(code - 0x60);
    } else {
      out += ch;
    }
  }
  return out;
}

function stripEvecSuffix(tok: string): string {
  return tok.replace(/(?:\*#[12]|#[26])$/, "");
}

function endsWithVowel(phoneme: string): boolean {
  const parts = phoneme.trim().split(/\s+/);
  const last = stripEvecSuffix(parts[parts.length - 1] ?? "");
  return VOWEL_ENDING_PHONEMES.has(last);
}

export function validateExplicitJapanesePhoneme(phoneme: string): boolean {
  const parts = phoneme.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return false;
  // Live hardware verification (job 0fdd7cec) confirmed that Piapro's .ppsf-internal
  // E.V.E.C. suffixes (#2, #6, *#1, *#2) mute notes (peak = 0.000000) when written
  // directly into .vsqx <p lock="1">. Only standard VOCALOID4 X-SAMPA tokens are valid in .vsqx.
  return parts.every((tok) => VALID_JAPANESE_BASE_PHONEMES.has(tok));
}

/**
 * Contextual Japanese Hatsuon ("ん") Phoneme Assimilation (VOCALOID4 Japanese Phonetics):
 * - Before bilabial stops/nasals (p, b, m): "m" (or "m'" before palatalized p', b', m')
 * - Before velar stops (k, g): "N" (or "N'" before palatalized k', g')
 * - Before alveolar/postalveolar stops/affricates/nasals/taps (t, d, ts, dz, n, 4): "n" (or "J" before palatalized t', d', tS, dZ, J, 4')
 * - Before vowels, semivowels, fricatives, rests, or phrase-final: "N\"
 */
export function assimilateHatsuonPhoneme(nextPhoneme: string | null | undefined, isContiguousToNext: boolean): string {
  if (!isContiguousToNext || !nextPhoneme) {
    return "N\\";
  }
  const firstRaw = nextPhoneme.trim().split(/\s+/)[0] ?? "";
  const onset = stripEvecSuffix(firstRaw);

  if (onset === "p'" || onset === "b'" || onset === "m'") return "m'";
  if (onset === "p" || onset === "b" || onset === "m") return "m";

  if (onset === "k'" || onset === "g'") return "N'";
  if (onset === "k" || onset === "g") return "N";

  if (onset === "t'" || onset === "d'" || onset === "tS" || onset === "dZ" || onset === "J" || onset === "4'") return "J";
  if (onset === "t" || onset === "d" || onset === "ts" || onset === "dz" || onset === "n" || onset === "4") return "n";

  return "N\\";
}

export interface Vsq4EvecShaping {
  phoneme: string;
  locked: boolean;
  applied: boolean;
  velocityDefault?: number;
  accentDefault?: number;
  openingDefault?: number;
  decayDefault?: number;
  brightnessHint?: number;
  breathinessHint?: number;
  dynamicsHint?: number;
  summaryLabel?: string;
}

/**
 * Maps Crypton Hatsune Miku V4X E.V.E.C. intent onto safe vsq4-native note & control
 * parameters for .vsqx (0x0160) import.
 *
 * Live hardware verification (job 0fdd7cec) proved that Piapro's .ppsf-internal
 * "#2" / "#6" / "*#1" / "*#2" suffixes mute notes (peak = 0.000000) when written directly
 * into .vsqx <p lock="1">, which is why Piapro Studio itself strips them on .vsqx export.
 * Therefore, <p> always retains standard VOCALOID4 X-SAMPA while color/consonant/release
 * shape VEL, accent, opening, decay, and (when not overridden) BRI/BRE/DYN curves.
 */
export function applyEvecToJapanesePhoneme(
  basePhoneme: string,
  evec: NoteEvecInput | undefined,
  supportsEvec: boolean
): Vsq4EvecShaping {
  const cleanPhoneme = basePhoneme
    .trim()
    .split(/\s+/)
    .map(stripEvecSuffix)
    .join(" ");

  if (!evec || (!evec.color && !evec.consonant && !evec.release)) {
    return { phoneme: cleanPhoneme, locked: false, applied: false };
  }
  if (!supportsEvec || cleanPhoneme === "-" || /^br[1-5]$/.test(cleanPhoneme)) {
    // Allow release/color shaping on vowel extensions "-" while keeping phoneme "-" unlocked
    if (!supportsEvec || /^br[1-5]$/.test(cleanPhoneme)) {
      return { phoneme: cleanPhoneme, locked: false, applied: false };
    }
  }

  let velocityDefault: number | undefined;
  let accentDefault: number | undefined;
  let openingDefault: number | undefined;
  let decayDefault: number | undefined;
  let brightnessHint: number | undefined;
  let breathinessHint: number | undefined;
  let dynamicsHint: number | undefined;
  const labels: string[] = [];

  if (evec.color === "power") {
    openingDefault = 124;
    accentDefault = 75;
    brightnessHint = 98;
    dynamicsHint = 96;
    labels.push("VoiceColor=Power(opening=124,accent=75,BRI/DYN+)");
  } else if (evec.color === "soft") {
    openingDefault = 92;
    accentDefault = 35;
    brightnessHint = 38;
    breathinessHint = 84;
    dynamicsHint = 52;
    labels.push("VoiceColor=Soft(opening=92,accent=35,BRI-,BRE+)");
  }

  if (evec.consonant === "strong") {
    velocityDefault = 94;
    accentDefault = Math.max(accentDefault ?? 50, 80);
    labels.push("Consonant=Strong(VEL=94,accent=80)");
  } else if (evec.consonant === "mild") {
    velocityDefault = 48;
    accentDefault = Math.min(accentDefault ?? 50, 35);
    labels.push("Consonant=Mild(VEL=48,accent=35)");
  }

  if (evec.release === "short") {
    decayDefault = 82;
    labels.push("Release=Short(decay=82)");
  } else if (evec.release === "long") {
    decayDefault = 24;
    breathinessHint = Math.max(breathinessHint ?? 0, 76);
    labels.push("Release=Long(decay=24,BRE+)");
  }

  return {
    phoneme: cleanPhoneme,
    locked: false,
    applied: labels.length > 0,
    velocityDefault,
    accentDefault,
    openingDefault,
    decayDefault,
    brightnessHint,
    breathinessHint,
    dynamicsHint,
    summaryLabel: labels.join(", "),
  };
}

export interface LyricConversionOutcome {
  ok: boolean;
  normalizedLyric?: string;
  phoneme?: string;
  continuesVowel?: boolean;
  phonemeLocked?: boolean;
  hasTrailingSokuon?: boolean;
  issue?: ValidationIssue;
  warnings: ScoreWarning[];
}

export function resolveJapaneseLyric(
  rawLyric: string,
  noteIndex: number,
  startTick: number,
  prevNoteHasVowel: boolean,
  explicitPhoneme?: string
): LyricConversionOutcome {
  const warnings: ScoreWarning[] = [];
  const trimmed = rawLyric.normalize("NFC").trim();

  if (trimmed.length === 0) {
    return {
      ok: false,
      warnings,
      issue: {
        code: "empty_lyric",
        message: `notes[${noteIndex}] (start=${startTick}): 歌詞が空です。1音符につき1モーラのひらがなを指定してください。`,
        note_index: noteIndex,
        start: startTick,
        lyric: rawLyric,
      },
    };
  }

  if (explicitPhoneme && explicitPhoneme.trim().length > 0) {
    const cleanPh = explicitPhoneme.trim().replace(/\s+/g, " ");
    if (!validateExplicitJapanesePhoneme(cleanPh)) {
      return {
        ok: false,
        warnings,
        issue: {
          code: "invalid_phoneme",
          message: `notes[${noteIndex}] (start=${startTick}): 指定された日本語X-SAMPA発音記号 "${cleanPh}" に未対応のトークンが含まれています。`,
          note_index: noteIndex,
          start: startTick,
          lyric: rawLyric,
        },
      };
    }
    return {
      ok: true,
      normalizedLyric: containsKatakana(trimmed) ? katakanaToHiragana(trimmed) : trimmed,
      phoneme: cleanPh,
      continuesVowel: cleanPh === "-" || endsWithVowel(cleanPh),
      phonemeLocked: true,
      warnings,
    };
  }

  // Official VOCALOID4 breath symbols (br1..br5)
  if (/^br[1-5]$/i.test(trimmed)) {
    const br = trimmed.toLowerCase();
    return {
      ok: true,
      normalizedLyric: br,
      phoneme: br,
      continuesVowel: false,
      phonemeLocked: true,
      warnings,
    };
  }

  // Vowel extension ("ー" or "-")
  if (trimmed === "ー" || trimmed === "-") {
    if (!prevNoteHasVowel) {
      return {
        ok: false,
        warnings,
        issue: {
          code: "unsupported_lyric",
          message: `notes[${noteIndex}] (start=${startTick}, lyric="${rawLyric}"): 先頭音符または母音を持たない音符の直後に長音記号「${trimmed}」は指定できません。`,
          note_index: noteIndex,
          start: startTick,
          lyric: rawLyric,
        },
      };
    }
    return {
      ok: true,
      normalizedLyric: "-",
      phoneme: "-",
      continuesVowel: true,
      warnings,
    };
  }

  let normalized = trimmed;
  if (containsKatakana(trimmed)) {
    normalized = katakanaToHiragana(trimmed);
    warnings.push({
      code: "katakana_normalized",
      message: `notes[${noteIndex}] (start=${startTick}): カタカナ「${trimmed}」をひらがな「${normalized}」へ正規化しました。`,
      note_index: noteIndex,
      start: startTick,
      lyric: rawLyric,
    });
  }

  if (normalized === "っ") {
    return {
      ok: false,
      warnings,
      issue: {
        code: "unsupported_lyric",
        message: `notes[${noteIndex}] (start=${startTick}, lyric="${rawLyric}"): 単独音符としての促音「っ」は発音できないため未対応です。前後の音符長（休符）または直前モーラ末尾「みっ」形式で表現してください。`,
        note_index: noteIndex,
        start: startTick,
        lyric: rawLyric,
      },
    };
  }

  // Attached trailing sokuon on a mora (e.g., "みっ", "たっ", "きゃっ") -> staccato decay adjustment
  let hasTrailingSokuon = false;
  if (normalized.length >= 2 && normalized.endsWith("っ")) {
    const baseMora = normalized.slice(0, -1);
    if (JAPANESE_KANA_TO_XSAMPA[baseMora]) {
      normalized = baseMora;
      hasTrailingSokuon = true;
      warnings.push({
        code: "sokuon_applied",
        message: `notes[${noteIndex}] (start=${startTick}, lyric="${rawLyric}"): 促音付きモーラ「${baseMora}っ」として解釈し、語尾減衰(decay)を引き締めました。`,
        note_index: noteIndex,
        start: startTick,
        lyric: rawLyric,
      });
    }
  }

  const phoneme = JAPANESE_KANA_TO_XSAMPA[normalized];
  if (!phoneme) {
    return {
      ok: false,
      warnings,
      issue: {
        code: "unsupported_lyric",
        message: `notes[${noteIndex}] (start=${startTick}, lyric="${rawLyric}"): 未対応の読みです。漢字・複数モーラ・英字は使わず、1音符1モーラの日本語かなで指定してください（英語歌詞の場合は singer="English" を指定してください）。`,
        note_index: noteIndex,
        start: startTick,
        lyric: rawLyric,
      },
    };
  }

  if (normalized === "は" || normalized === "へ") {
    const alt = normalized === "は" ? "わ" : "え";
    warnings.push({
      code: "particle_pronunciation_ambiguous",
      message: `notes[${noteIndex}] (start=${startTick}, lyric="${normalized}"): 文字通り [${phoneme}] として変換しました。助詞の発音を意図する場合は「${alt}」を渡してください。`,
      note_index: noteIndex,
      start: startTick,
      lyric: rawLyric,
    });
  } else if (normalized === "を") {
    warnings.push({
      code: "particle_pronunciation_ambiguous",
      message: `notes[${noteIndex}] (start=${startTick}, lyric="を"): [o] として変換しました。[w o] を意図する場合は「うぉ」を渡してください。`,
      note_index: noteIndex,
      start: startTick,
      lyric: rawLyric,
    });
  }

  return {
    ok: true,
    normalizedLyric: normalized,
    phoneme,
    continuesVowel: !hasTrailingSokuon && endsWithVowel(phoneme),
    hasTrailingSokuon,
    warnings,
  };
}
