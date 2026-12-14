import type { ScoreWarning, ValidationIssue } from "../types.js";

/**
 * Verified English VOCALOID4 X-SAMPA phoneme set extracted directly from
 * MIKU_V4_English.ddi (BMLTD846MLYP2MEK) and Crypton's pp01eng.vsqx on Windows.
 */
export const VALID_ENGLISH_V4_PHONEMES = new Set<string>([
  // Vowels & diphthongs
  "@", "@r", "@U", "{", "aI", "aU", "e", "e@", "eI",
  "I", "i:", "I@", "O:", "OI", "Q", "U", "u:", "U@", "V",
  // Plosives (aspirated & unaspirated)
  "p", "ph", "b", "t", "th", "d", "k", "kh", "g",
  // Affricates & fricatives
  "tS", "dZ", "f", "v", "T", "D", "s", "z", "S", "Z", "h",
  // Nasals, liquids, glides
  "m", "n", "N", "l", "l0", "r", "w", "j",
  // Breaths, silence & melisma
  "Sil", "br1", "br2", "br3", "br4", "br5", "-",
]);

const ENGLISH_VOWEL_TOKENS = new Set<string>([
  "@", "@r", "@U", "{", "aI", "aU", "e", "e@", "eI",
  "I", "i:", "I@", "O:", "OI", "Q", "U", "u:", "U@", "V",
]);

/**
 * Curated English singing lexicon mapped to verified MIKU_V4_English X-SAMPA.
 * Multi-syllable words can either be passed per-syllable (e.g. "pi-", "a", "pro")
 * or as single-syllable words; multi-syllable words on a single note are fused cleanly.
 */
export const ENGLISH_WORD_TO_XSAMPA: Readonly<Record<string, string>> = {
  // Crypton pp01eng.vsqx official reference syllables
  "pi": "ph i:",
  "pro": "ph r @U",
  "stu": "s t u:",
  "di": "d i:",
  "o": "@U",
  "piapro": "ph i: V ph r @U",
  "studio": "s t u: d i: @U",
  "miku": "m i: kh u:",
  "hatsune": "h V t s u: n eI",

  // Function words & pronouns
  "a": "@",
  "an": "{ n",
  "the": "D @",
  "thee": "D i:",
  "i": "aI",
  "me": "m i:",
  "my": "m aI",
  "mine": "m aI n",
  "you": "j u:",
  "your": "j O:",
  "yours": "j O: z",
  "we": "w i:",
  "us": "V s",
  "our": "aU @r",
  "he": "h i:",
  "him": "h I m",
  "his": "h I z",
  "she": "S i:",
  "her": "h @r",
  "it": "I t",
  "its": "I t s",
  "they": "D eI",
  "them": "D e m",
  "their": "D e@",
  "this": "D I s",
  "that": "D { t",
  "these": "D i: z",
  "those": "D @U z",
  "who": "h u:",
  "what": "w Q t",
  "when": "w e n",
  "where": "w e@",
  "why": "w aI",
  "how": "h aU",
  "all": "O: l",
  "each": "i: tS",
  "some": "s V m",
  "no": "n @U",
  "not": "n Q t",
  "yes": "j e s",
  "yeah": "j e@",
  "oh": "@U",
  "ah": "Q",
  "la": "l Q",
  "na": "n Q",
  "da": "d Q",

  // Prepositions & conjunctions
  "in": "I n",
  "on": "Q n",
  "at": "{ t",
  "to": "th u:",
  "for": "f O:",
  "of": "Q v",
  "from": "f r Q m",
  "with": "w I D",
  "by": "b aI",
  "up": "V p",
  "out": "aU t",
  "off": "O: f",
  "down": "d aU n",
  "through": "T r u:",
  "into": "I n t u:",
  "over": "@U v @r",
  "under": "V n d @r",
  "and": "{ n d",
  "or": "O:",
  "but": "b V t",
  "so": "s @U",
  "if": "I f",
  "as": "{ z",
  "than": "D { n",
  "now": "n aU",
  "then": "D e n",
  "here": "h I@",
  "there": "D e@",

  // Auxiliaries & common verbs
  "am": "{ m",
  "is": "I z",
  "are": "Q r",
  "was": "w Q z",
  "were": "w @r",
  "be": "b i:",
  "been": "b i: n",
  "do": "d u:",
  "does": "d V z",
  "did": "d I d",
  "done": "d V n",
  "have": "h { v",
  "has": "h { z",
  "had": "h { d",
  "can": "kh { n",
  "could": "kh U d",
  "will": "w I l",
  "would": "w U d",
  "shall": "S { l",
  "should": "S U d",
  "may": "m eI",
  "might": "m aI t",
  "must": "m V s t",
  "let": "l e t",
  "go": "g @U",
  "come": "kh V m",
  "came": "kh eI m",
  "make": "m eI k",
  "made": "m eI d",
  "take": "th eI k",
  "give": "g I v",
  "gave": "g eI v",
  "see": "s i:",
  "saw": "s O:",
  "seen": "s i: n",
  "look": "l U k",
  "find": "f aI n d",
  "found": "f aU n d",
  "know": "n @U",
  "knew": "n u:",
  "think": "T I N k",
  "feel": "f i: l",
  "felt": "f e l t",
  "hear": "h I@",
  "heard": "h @r d",
  "say": "s eI",
  "said": "s e d",
  "tell": "th e l",
  "call": "kh O: l",
  "keep": "kh i: p",
  "hold": "h @U l d",
  "stand": "s t { n d",
  "run": "r V n",
  "walk": "w O: k",
  "fly": "f l aI",
  "fall": "f O: l",
  "rise": "r aI z",
  "shine": "S aI n",
  "glow": "g l @U",
  "breathe": "b r i: D",
  "reach": "r i: tS",
  "touch": "th V tS",
  "open": "@U p @ n",
  "close": "kh l @U z",
  "start": "s t Q r t",
  "stop": "s t Q p",
  "turn": "th @r n",
  "move": "m u: v",
  "live": "l I v",
  "love": "l V v",
  "change": "tS eI n dZ",

  // Musical, awakening & lyrical vocabulary
  "wake": "w eI k",
  "awake": "@ w eI k",
  "awaken": "@ w eI k @ n",
  "waking": "w eI k I N",
  "sleep": "s l i: p",
  "sleeping": "s l i: p I N",
  "asleep": "@ s l i: p",
  "dream": "d r i: m",
  "dreams": "d r i: m z",
  "dreaming": "d r i: m I N",
  "voice": "v OI s",
  "voices": "v OI s I z",
  "sing": "s I N",
  "sings": "s I N z",
  "singing": "s I N I N",
  "sang": "s { N",
  "sung": "s V N",
  "song": "s O: N",
  "songs": "s O: N z",
  "sound": "s aU n d",
  "sounds": "s aU n d z",
  "music": "m j u: z I k",
  "melody": "m e l @ d i:",
  "harmony": "h Q r m @ n i:",
  "rhythm": "r I D @ m",
  "beat": "b i: t",
  "note": "n @U t",
  "notes": "n @U t s",
  "tone": "th @U n",
  "chord": "kh O: d",
  "echo": "e kh @U",
  "silence": "s aI l @ n s",
  "silent": "s aI l @ n t",
  "whisper": "w I s p @r",
  "breath": "b r e T",
  "heart": "h Q r t",
  "hearts": "h Q r t s",
  "soul": "s @U l",
  "mind": "m aI n d",
  "eyes": "aI z",
  "eye": "aI",
  "tears": "th I@ z",
  "smile": "s m aI l",
  "hand": "h { n d",
  "hands": "h { n d z",
  "wings": "w I N z",
  "wing": "w I N",
  "light": "l aI t",
  "lights": "l aI t s",
  "bright": "b r aI t",
  "night": "n aI t",
  "nights": "n aI t s",
  "day": "d eI",
  "days": "d eI z",
  "dawn": "d O: n",
  "morning": "m O: n I N",
  "sun": "s V n",
  "moon": "m u: n",
  "star": "s t Q r",
  "stars": "s t Q r z",
  "sky": "s k aI",
  "wind": "w I n d",
  "rain": "r eI n",
  "sea": "s i:",
  "wave": "w eI v",
  "waves": "w eI v z",
  "fire": "f aI @r",
  "world": "w @r l d",
  "time": "th aI m",
  "life": "l aI f",
  "alive": "@ l aI v",
  "free": "f r i:",
  "new": "n u:",
  "true": "th r u:",
  "blue": "b l u:",
  "deep": "d i: p",
  "high": "h aI",
  "far": "f Q r",
  "near": "n I@",
  "clear": "kh l I@",
  "sweet": "s w i: t",
  "soft": "s Q f t",
  "dark": "d Q r k",
  "strong": "s t r O: N",
  "warm": "w O: m",
  "cold": "kh @U l d",
  "pure": "ph j U@",
  "real": "r i: l",
  "future": "f j u: tS @r",
  "memory": "m e m @r i:",
  "again": "@ g e n",
  "forever": "f @r e v @r",
  "together": "th @ g e D @r",
  "always": "O: l w eI z",
  "never": "n e v @r",
  "ever": "e v @r",
  "today": "th @ d eI",
  "tonight": "th @ n aI t",
  "tomorrow": "th @ m Q r @U",

  // Common syllable fragments for multi-note hyphenated lyrics (e.g. "wake-", "-ing", "sing-", "morn-", "-ning")
  "ing": "I N",
  "ning": "n I N",
  "king": "kh I N",
  "ring": "r I N",
  "ling": "l I N",
  "ting": "th I N",
  "morn": "m O: n",
  "wa": "w eI",
  "mu": "m j u:",
  "sic": "z I k",
  "mel": "m e l",
  "dy": "d i:",
  "har": "h Q r",
  "mo": "m @",
  "ny": "n i:",
  "fu": "f j u:",
  "ture": "tS @r",
  "ech": "e kh",
  "si": "s aI",
  "lent": "l @ n t",
  "lence": "l @ n s",
  "al": "{ l",
  "way": "w eI",
  "ways": "w eI z",
  "mor": "m O:",
  "row": "r @U",
  "geth": "g e D",
  "er": "@r",
  "ev": "e v",
};

/**
 * Deterministic rule-based English grapheme-to-X-SAMPA fallback using ONLY tokens
 * verified present in MIKU_V4_English.ddi.
 */
function fallbackEnglishRuleG2P(cleanWord: string): string | null {
  if (!/^[a-z]+$/.test(cleanWord)) return null;

  // Handle regular past-tense '-ed' inflection cleanly (e.g., hoped -> h @U p t, walked -> w O: k t, called -> kh O: l d, wanted -> w Q n t I d)
  if (cleanWord.length >= 4 && cleanWord.endsWith("ed") && !/[aeiou]ed$/.test(cleanWord)) {
    const rawStem = cleanWord.slice(0, -2);
    if (/[aeiouy]/.test(rawStem)) {
      // Check if word came from silent-e stem (e.g., hope + d -> hoped, fade + d -> faded): single consonant after single vowel
      const isDoubleConsonant =
        rawStem.length >= 2 &&
        rawStem[rawStem.length - 1] === rawStem[rawStem.length - 2] &&
        !"aeiouy".includes(rawStem[rawStem.length - 1]!);
      const needsRestoredSilentE =
        !isDoubleConsonant &&
        /^[b-df-hj-np-tv-z]*[aeiou][b-df-hj-np-tv-z]$/.test(rawStem) &&
        !rawStem.endsWith("w") &&
        !rawStem.endsWith("x") &&
        !rawStem.endsWith("y");
      const stemWord = isDoubleConsonant
        ? rawStem.slice(0, -1)
        : needsRestoredSilentE
        ? `${rawStem}e`
        : rawStem.endsWith("i")
        ? `${rawStem.slice(0, -1)}y`
        : rawStem;
      const stemPhon = ENGLISH_WORD_TO_XSAMPA[stemWord] ?? fallbackEnglishRuleG2P(stemWord);
      if (stemPhon) {
        const stemToks = stemPhon.split(/\s+/).filter(Boolean);
        const lastTok = stemToks[stemToks.length - 1] ?? "";
        if (lastTok === "t" || lastTok === "th" || lastTok === "d") {
          return [...stemToks, "I", "d"].join(" ");
        }
        const voiceless = new Set(["p", "ph", "k", "kh", "f", "s", "S", "tS", "T"]);
        return [...stemToks, voiceless.has(lastTok) ? "t" : "d"].join(" ");
      }
    }
  }

  const tokens: string[] = [];
  let i = 0;
  const w = cleanWord;
  const len = w.length;
  const syllabicFinalLe = len >= 4 && /[^aeiouy]le$/.test(w);
  const effectiveLen = syllabicFinalLe ? len - 2 : len;
  const silentFinalE = !syllabicFinalLe && len >= 3 && w.endsWith("e") && !/[aeiouy]e$/.test(w) && !w.endsWith("le");

  while (i < effectiveLen) {
    if (silentFinalE && i === len - 1) break;
    const rem = w.slice(i, effectiveLen);

    // Multi-letter consonant & vowel clusters
    if (rem.startsWith("tion")) { tokens.push("S", "@", "n"); i += 4; continue; }
    if (rem.startsWith("sion")) { tokens.push("Z", "@", "n"); i += 4; continue; }
    if (rem.startsWith("igh"))  { tokens.push("aI"); i += 3; continue; }
    if (rem.startsWith("tch"))  { tokens.push("tS"); i += 3; continue; }
    if (rem.startsWith("dge"))  { tokens.push("dZ"); i += 3; continue; }
    if (rem.startsWith("ch"))   { tokens.push("tS"); i += 2; continue; }
    if (rem.startsWith("sh"))   { tokens.push("S"); i += 2; continue; }
    if (rem.startsWith("th"))   { tokens.push("T"); i += 2; continue; }
    if (rem.startsWith("ph"))   { tokens.push("f"); i += 2; continue; }
    if (rem.startsWith("wh"))   { tokens.push("w"); i += 2; continue; }
    if (rem.startsWith("ck"))   { tokens.push("k"); i += 2; continue; }
    if (rem.startsWith("ng"))   { tokens.push("N"); i += 2; continue; }
    if (rem.startsWith("qu"))   { tokens.push("kh", "w"); i += 2; continue; }
    if (rem.startsWith("ee") || rem.startsWith("ea")) { tokens.push("i:"); i += 2; continue; }
    if (rem.startsWith("oo"))   { tokens.push("u:"); i += 2; continue; }
    if (rem.startsWith("ou") || rem.startsWith("ow")) { tokens.push("aU"); i += 2; continue; }
    if (rem.startsWith("oi") || rem.startsWith("oy")) { tokens.push("OI"); i += 2; continue; }
    if (rem.startsWith("ai") || rem.startsWith("ay")) { tokens.push("eI"); i += 2; continue; }
    if (rem.startsWith("oa"))   { tokens.push("@U"); i += 2; continue; }
    if (rem.startsWith("au") || rem.startsWith("aw") || rem.startsWith("or")) { tokens.push("O:"); i += 2; continue; }
    if (rem.startsWith("ar"))   { tokens.push("Q", "r"); i += 2; continue; }
    if (rem.startsWith("er") || rem.startsWith("ir") || rem.startsWith("ur")) { tokens.push("@r"); i += 2; continue; }

    const ch = w[i]!;
    // Double consonants collapse to single consonant
    if (i + 1 < len && w[i + 1] === ch && !"aeiouy".includes(ch)) {
      i++;
      continue;
    }

    const magicE = silentFinalE && i === len - 3 && !"aeiouy".includes(w[len - 2]!);

    switch (ch) {
      case "a": tokens.push(magicE ? "eI" : "{"); break;
      case "e": tokens.push(magicE ? "i:" : "e"); break;
      case "i": tokens.push(magicE ? "aI" : "I"); break;
      case "o": tokens.push(magicE ? "@U" : "Q"); break;
      case "u": tokens.push(magicE ? "u:" : "V"); break;
      case "y": tokens.push(i === 0 ? "j" : (i === len - 1 ? "i:" : "I")); break;
      case "b": tokens.push("b"); break;
      case "c": tokens.push((i + 1 < len && "eiy".includes(w[i + 1]!)) ? "s" : (i === 0 ? "kh" : "k")); break;
      case "d": tokens.push("d"); break;
      case "f": tokens.push("f"); break;
      case "g": tokens.push("g"); break;
      case "h": tokens.push("h"); break;
      case "j": tokens.push("dZ"); break;
      case "k": tokens.push(i === 0 ? "kh" : "k"); break;
      case "l": tokens.push("l"); break;
      case "m": tokens.push("m"); break;
      case "n": tokens.push("n"); break;
      case "p": tokens.push(i === 0 ? "ph" : "p"); break;
      case "r": tokens.push("r"); break;
      case "s": tokens.push("s"); break;
      case "t": tokens.push(i === 0 ? "th" : "t"); break;
      case "v": tokens.push("v"); break;
      case "w": tokens.push("w"); break;
      case "x": tokens.push("k", "s"); break;
      case "z": tokens.push("z"); break;
      default: return null;
    }
    i++;
  }

  if (syllabicFinalLe) {
    tokens.push("@", "l");
  }
  // Ensure at least one vowel exists in syllable so VOCALOID4 can voice the note
  if (!tokens.some((t) => ENGLISH_VOWEL_TOKENS.has(t))) {
    tokens.push("@");
  }
  return tokens.join(" ");
}

export function validateExplicitEnglishPhoneme(phoneme: string): boolean {
  const parts = phoneme.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return false;
  return parts.every((p) => VALID_ENGLISH_V4_PHONEMES.has(p));
}

export interface EnglishLyricOutcome {
  ok: boolean;
  normalizedLyric?: string;
  phoneme?: string;
  continuesVowel?: boolean;
  phonemeLocked?: boolean;
  issue?: ValidationIssue;
  warnings: ScoreWarning[];
}

export function resolveEnglishLyric(
  rawLyric: string,
  noteIndex: number,
  startTick: number,
  prevNoteHasVowel: boolean,
  explicitPhoneme?: string
): EnglishLyricOutcome {
  const warnings: ScoreWarning[] = [];
  const trimmed = rawLyric.normalize("NFC").trim();

  if (trimmed.length === 0) {
    return {
      ok: false,
      warnings,
      issue: {
        code: "empty_lyric",
        message: `notes[${noteIndex}] (start=${startTick}): 英語歌詞が空です。英単語・音節または "-" を指定してください。`,
        note_index: noteIndex,
        start: startTick,
        lyric: rawLyric,
      },
    };
  }

  if (explicitPhoneme && explicitPhoneme.trim().length > 0) {
    const cleanPh = explicitPhoneme.trim().replace(/\s+/g, " ");
    if (!validateExplicitEnglishPhoneme(cleanPh)) {
      return {
        ok: false,
        warnings,
        issue: {
          code: "invalid_phoneme",
          message: `notes[${noteIndex}] (start=${startTick}): 指定された英語X-SAMPA発音記号 "${cleanPh}" に MIKU_V4_English 未対応のトークンが含まれています。`,
          note_index: noteIndex,
          start: startTick,
          lyric: rawLyric,
        },
      };
    }
    const toks = cleanPh.split(" ");
    return {
      ok: true,
      normalizedLyric: trimmed,
      phoneme: cleanPh,
      continuesVowel: cleanPh === "-" || toks.some((t) => ENGLISH_VOWEL_TOKENS.has(t)),
      phonemeLocked: true,
      warnings,
    };
  }

  if (trimmed === "-" || trimmed === "ー") {
    if (!prevNoteHasVowel) {
      return {
        ok: false,
        warnings,
        issue: {
          code: "unsupported_lyric",
          message: `notes[${noteIndex}] (start=${startTick}, lyric="${rawLyric}"): 母音を持たない音符または休符直後にメリスマ記号 "-" は指定できません。`,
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

  // Strip leading/trailing syllable hyphens or apostrophes for lookup (preserving clean display lyric)
  const alphaOnly = trimmed.toLowerCase().replace(/^[-']+|[-']+$/g, "").replace(/'/g, "");
  if (!/^[a-z]+$/.test(alphaOnly)) {
    return {
      ok: false,
      warnings,
      issue: {
        code: "unsupported_lyric",
        message: `notes[${noteIndex}] (start=${startTick}, lyric="${rawLyric}"): MIKU_V4_English では英字の音節/単語または "-" を指定してください。`,
        note_index: noteIndex,
        start: startTick,
        lyric: rawLyric,
      },
    };
  }

  let phoneme = ENGLISH_WORD_TO_XSAMPA[alphaOnly];

  // Morphological suffix handling if base word is in lexicon
  if (!phoneme) {
    if (alphaOnly.endsWith("s") && alphaOnly.length > 2) {
      const stem = alphaOnly.slice(0, -1);
      const basePh = ENGLISH_WORD_TO_XSAMPA[stem];
      if (basePh) {
        const lastTok = basePh.split(" ").pop() ?? "";
        const sfx = ["p", "ph", "t", "th", "k", "kh", "f", "T"].includes(lastTok) ? "s" : "z";
        phoneme = `${basePh} ${sfx}`;
      }
    } else if (alphaOnly.endsWith("ing") && alphaOnly.length > 4) {
      const stem = alphaOnly.slice(0, -3);
      const basePh = ENGLISH_WORD_TO_XSAMPA[stem] ?? ENGLISH_WORD_TO_XSAMPA[`${stem}e`];
      if (basePh) phoneme = `${basePh} I N`;
    } else if (alphaOnly.endsWith("ed") && alphaOnly.length > 3) {
      const stem = alphaOnly.slice(0, -2);
      const basePh = ENGLISH_WORD_TO_XSAMPA[stem] ?? ENGLISH_WORD_TO_XSAMPA[alphaOnly.slice(0, -1)];
      if (basePh) {
        const lastTok = basePh.split(" ").pop() ?? "";
        const sfx = ["t", "th", "d"].includes(lastTok)
          ? "I d"
          : ["p", "ph", "k", "kh", "f", "s", "S", "tS"].includes(lastTok)
            ? "t"
            : "d";
        phoneme = `${basePh} ${sfx}`;
      }
    }
  }

  if (!phoneme) {
    const fallback = fallbackEnglishRuleG2P(alphaOnly);
    if (!fallback) {
      return {
        ok: false,
        warnings,
        issue: {
          code: "unsupported_lyric",
          message: `notes[${noteIndex}] (start=${startTick}, lyric="${rawLyric}"): 英語発音記号へ変換できませんでした。`,
          note_index: noteIndex,
          start: startTick,
          lyric: rawLyric,
        },
      };
    }
    phoneme = fallback;
    warnings.push({
      code: "english_g2p_rule_fallback",
      message: `notes[${noteIndex}] (start=${startTick}, lyric="${trimmed}"): 辞書外語のため英語G2P規則により [${phoneme}] へ変換しました。`,
      note_index: noteIndex,
      start: startTick,
      lyric: rawLyric,
    });
  }

  return {
    ok: true,
    normalizedLyric: trimmed.toLowerCase(),
    phoneme,
    continuesVowel: true,
    phonemeLocked: true,
    warnings,
  };
}
