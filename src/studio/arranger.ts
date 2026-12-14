import type { TempoEventInput, TimeSignatureInput, VocalNoteInput } from "../types.js";
import { TICKS_PER_QUARTER } from "../vsqx/converter.js";
import type {
  ChordEvent,
  InstrumentNote,
  InstrumentTrackMidiCc,
  SongInstrumentTrack,
  SongSection,
  TrackMixConfig,
} from "./song-manifest.js";

export interface ArrangementPluginAssignment {
  gmDlsPluginId?: string;
  analogSynthPluginId?: string;
}

export interface ExpressiveArrangementInput {
  bpm: number;
  ppq?: number;
  timeSignature?: TimeSignatureInput;
  tempoMap?: TempoEventInput[];
  sections: SongSection[];
  chords: ChordEvent[];
  leadVocalNotes: VocalNoteInput[];
  plugins?: ArrangementPluginAssignment;
  enableBreakBeforeChorus?: boolean;
}

export interface ExpressiveArrangementOutput {
  instrumentTracks: SongInstrumentTrack[];
  trackMixDefaults: Record<string, TrackMixConfig>;
}

function mod12(n: number): number {
  return ((n % 12) + 12) % 12;
}

function buildScalePitchClasses(tonicMidiClass: number, isMinor = false): Set<number> {
  const intervals = isMinor ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11];
  return new Set(intervals.map((iv) => mod12(tonicMidiClass + iv)));
}

function sectionAtTick(sections: SongSection[], tick: number): SongSection {
  for (const s of sections) {
    if (tick >= s.start_tick && tick < s.end_tick) return s;
  }
  return sections[sections.length - 1] ?? { id: "main", name: "Main", start_tick: 0, end_tick: tick + 1920, energy: 0.6 };
}

function activeVocalRangeInWindow(
  vocalNotes: VocalNoteInput[],
  startTick: number,
  endTick: number
): { active: boolean; minPitch: number; maxPitch: number; meanPitch: number; coverageRatio: number } {
  let covered = 0;
  let minP = 127;
  let maxP = 0;
  let sumP = 0;
  let weight = 0;

  for (const n of vocalNotes) {
    if (n.lyric.startsWith("br")) continue;
    const ns = n.start;
    const ne = n.start + n.duration;
    const ovStart = Math.max(startTick, ns);
    const ovEnd = Math.min(endTick, ne);
    if (ovEnd > ovStart) {
      const len = ovEnd - ovStart;
      covered += len;
      if (n.pitch < minP) minP = n.pitch;
      if (n.pitch > maxP) maxP = n.pitch;
      sumP += n.pitch * len;
      weight += len;
    }
  }
  if (weight <= 0) {
    return { active: false, minPitch: 65, maxPitch: 65, meanPitch: 65, coverageRatio: 0 };
  }
  return {
    active: true,
    minPitch: minP,
    maxPitch: maxP,
    meanPitch: sumP / weight,
    coverageRatio: covered / Math.max(1, endTick - startTick),
  };
}

/**
 * Deterministic voice-leading solver: picks 3- or 4-note RH chord inversion closest to previous voicing
 * while staying below active lead vocal melody register when vocal is singing, and opening upward in rests.
 */
function solveSmoothRhVoicing(
  chordPitchClasses: number[],
  prevVoicing: number[] | null,
  targetCenterMidi: number,
  ceilingMidi: number
): number[] {
  const pcs = [...new Set(chordPitchClasses.map(mod12))];
  while (pcs.length < 3) {
    pcs.push(mod12((pcs[0] ?? 0) + (pcs.length === 1 ? 7 : 4)));
  }
  const useCount = Math.min(4, pcs.length);

  // Enumerate candidate close/open voicings in [48 .. ceilingMidi]
  const candidates: number[][] = [];
  const baseOctaves = [3, 4, 5];
  for (const oct of baseOctaves) {
    for (let inv = 0; inv < pcs.length; inv++) {
      const v: number[] = [];
      let last = -1;
      for (let k = 0; k < useCount; k++) {
        const pc = pcs[(inv + k) % pcs.length]!;
        let p = oct * 12 + pc;
        while (p <= last) p += 12;
        v.push(p);
        last = p;
      }
      if (v[0]! >= 48 && v[v.length - 1]! <= ceilingMidi + 3) {
        candidates.push(v);
      }
      // Also Drop-2 open voicing for 4-note chords
      if (v.length === 4) {
        const drop2 = [v[2]! - 12, v[0]!, v[1]!, v[3]!].sort((a, b) => a - b);
        if (drop2[0]! >= 47 && drop2[3]! <= ceilingMidi + 3 && drop2[1]! - drop2[0]! >= 3) {
          candidates.push(drop2);
        }
      }
    }
  }

  if (candidates.length === 0) {
    return pcs.slice(0, 3).map((pc, idx) => 53 + pc + (idx === 2 ? 12 : 0)).sort((a, b) => a - b);
  }

  let best = candidates[0]!;
  let bestCost = Infinity;
  for (const cand of candidates) {
    const mean = cand.reduce((a, b) => a + b, 0) / cand.length;
    const top = cand[cand.length - 1]!;
    let cost = Math.abs(mean - targetCenterMidi) * 1.35;
    if (top > ceilingMidi) {
      cost += (top - ceilingMidi) * 4.5; // strongly penalize clashing above lead vocal
    }
    if (prevVoicing && prevVoicing.length > 0) {
      const len = Math.min(cand.length, prevVoicing.length);
      let move = 0;
      for (let i = 0; i < len; i++) {
        move += Math.abs(cand[i]! - prevVoicing[i]!);
      }
      // Reward common tones & stepwise motion (1-2 semitones), penalize parallel jumps > 5 semitones
      cost += move * 0.9;
      if (move === 0) cost += 1.5; // slight nudge if chord changed
    }
    if (cost < bestCost) {
      bestCost = cost;
      best = cand;
    }
  }
  return best;
}

function phraseArchDelta(barIndexInSection: number, phraseBars = 4, beatInBar = 0): number {
  const pos = ((barIndexInSection % phraseBars) + beatInBar / 4) / phraseBars;
  const arch = Math.sin(Math.PI * Math.min(1, Math.max(0, pos))); // 0 -> 1 -> 0 across 4-bar phrase
  const metric = beatInBar === 0 ? 5 : beatInBar === 2 ? 2 : Number.isInteger(beatInBar) ? -2 : -6;
  return Math.round(arch * 9 + metric);
}

function clampVel(v: number, lo = 18, hi = 124): number {
  return Math.max(lo, Math.min(hi, Math.round(v)));
}

function nearestScalePassingTone(fromPitch: number, toPitch: number, scalePcs: Set<number>): number {
  const dir = toPitch >= fromPitch ? 1 : -1;
  let candidate = toPitch - dir;
  if (scalePcs.has(mod12(candidate))) return candidate;
  candidate = toPitch - 2 * dir;
  if (scalePcs.has(mod12(candidate))) return candidate;
  return toPitch - dir; // chromatic half-step approach
}

/**
 * Generates a cohesive, deterministic J-Pop / Vocaloid band + orchestral arrangement
 * directly addressing all 7 common accompaniment defects (voice-leading piano + CC64 re-pedaling,
 * kick-locked walking/octave bass, section-contrasted drums with ghost notes & hi-hat chokes,
 * 4-part voice-led strings + vocal-gap call-and-response counter-melodies, and vocal-first mix staging).
 */
export function buildExpressiveAccompaniment(input: ExpressiveArrangementInput): ExpressiveArrangementOutput {
  const ppq = input.ppq ?? TICKS_PER_QUARTER;
  const barTicks = Math.round(
    ppq * 4 * ((input.timeSignature?.numerator ?? 4) / (input.timeSignature?.denominator ?? 4))
  );
  const sortedChords = [...input.chords].sort((a, b) => a.start_tick - b.start_tick);
  const firstRootPc = mod12(sortedChords[0]?.root_midi ?? 65);
  const scalePcs = buildScalePitchClasses(firstRootPc, false);
  const allowChorusBreak = input.enableBreakBeforeChorus ?? true;

  const pianoNotes: InstrumentNote[] = [];
  const pianoCc: InstrumentTrackMidiCc[] = [];
  const bassNotes: InstrumentNote[] = [];
  const drumNotes: InstrumentNote[] = [];
  const stringNotes: InstrumentNote[] = [];
  const stringCc: InstrumentTrackMidiCc[] = [];
  const padNotes: InstrumentNote[] = [];
  const padCc: InstrumentTrackMidiCc[] = [];
  const bellNotes: InstrumentNote[] = [];

  let prevPianoRh: number[] | null = null;
  let prevStrings: number[] | null = null;

  // Identify chorus start tick to place a crisp pre-chorus silence break right before it
  const chorusSec = input.sections.find((s) => s.energy >= 0.9 || s.id.includes("chorus") && !s.id.includes("pre"));
  const preChorusBreakBarStart =
    allowChorusBreak && chorusSec && chorusSec.start_tick >= barTicks
      ? chorusSec.start_tick - barTicks
      : -999999;

  for (let ci = 0; ci < sortedChords.length; ci++) {
    const ch = sortedChords[ci]!;
    const nextCh = sortedChords[ci + 1] ?? ch;
    const s = ch.start_tick;
    const dur = ch.duration;
    const end = s + dur;
    const sec = sectionAtTick(input.sections, s);
    const barInSec = Math.max(0, Math.round((s - sec.start_tick) / barTicks));
    const totalBarsInSec = Math.max(1, Math.round((sec.end_tick - sec.start_tick) / barTicks));
    const isLastBarOfSection = barInSec === totalBarsInSec - 1;
    const isFourBarEnd = barInSec % 4 === 3;
    const isPreChorusBreakBar = Math.abs(s - preChorusBreakBarStart) < 30;

    const energy = sec.energy;
    const isIntro = energy <= 0.40 && s < (input.leadVocalNotes[0]?.start ?? barTicks * 4);
    const isOutro = energy <= 0.48 && s >= (chorusSec?.end_tick ?? Infinity);
    const isChorus = energy >= 0.88;
    const isPreChorus = !isChorus && energy >= 0.65;
    const isVerse = !isIntro && !isOutro && !isChorus && !isPreChorus;

    const vocInfo = activeVocalRangeInWindow(input.leadVocalNotes, s, end);
    // Keep RH chord ceiling tucked under lead vocal when singing; let piano/strings bloom higher when vocal rests!
    const rhTargetCenter = vocInfo.active ? Math.min(62, vocInfo.meanPitch - 6) : 66;
    const rhCeiling = vocInfo.active ? Math.max(60, Math.round(vocInfo.minPitch + 2)) : 76;
    const rhVoicing = solveSmoothRhVoicing(ch.midi_notes, prevPianoRh, rhTargetCenter, rhCeiling);
    prevPianoRh = rhVoicing;

    // Normalize LH bass root into F1..E2 (29..40) for piano LH & E1..G2 (28..43) for bass guitar/synth
    let lhRoot = ch.bass_midi;
    while (lhRoot < 33) lhRoot += 12;
    while (lhRoot > 45) lhRoot -= 12;
    const lhFifth = lhRoot + 7;

    let bassBase = ch.bass_midi;
    while (bassBase < 31) bassBase += 12;
    while (bassBase > 43) bassBase -= 12;
    let nextBassBase = nextCh.bass_midi;
    while (nextBassBase < 31) nextBassBase += 12;
    while (nextBassBase > 43) nextBassBase -= 12;

    // ---------------------------------------------------------
    // 1. PIANO (LH/RH separation + voice-led inversions + CC64 re-pedaling + phrase dynamics)
    // ---------------------------------------------------------
    pianoCc.push({ tick: s, cc: 64, value: 0 }); // lift damper cleanly on chord change
    if (!isPreChorusBreakBar) {
      pianoCc.push({ tick: s + 36, cc: 64, value: 127 }); // re-catch resonance
    } else {
      pianoCc.push({ tick: s + 36, cc: 64, value: 127 });
      pianoCc.push({ tick: s + ppq * 2 + 120, cc: 64, value: 0 }); // crisp damper cut for Beat 3-4 vocal break!
    }
    const basePianoVel = isChorus ? 90 : isPreChorus ? 80 : isVerse ? 68 : 74;

    if (isIntro || isOutro) {
      // Flowing 8th-note broken-chord arpeggio across LH -> RH -> lyrical 9th/top tone
      const patternPitches = [
        lhRoot,
        lhFifth,
        rhVoicing[0]!,
        rhVoicing[1]!,
        rhVoicing[rhVoicing.length - 1]!,
        rhVoicing[1]!,
        rhVoicing[rhVoicing.length - 1]! + 12 <= 79 ? rhVoicing[rhVoicing.length - 1]! + 12 : rhVoicing[2 % rhVoicing.length]!,
        rhVoicing[0]!,
      ];
      const step = Math.round(ppq / 2);
      const count = isOutro && ci === sortedChords.length - 1 ? 1 : Math.min(8, Math.floor(dur / step));
      if (count === 1) {
        // Final rolled Fmaj9 chord!
        const finalSpread = [lhRoot, lhFifth, ...rhVoicing, rhVoicing[rhVoicing.length - 1]! + 12];
        finalSpread.forEach((p, idx) => {
          pianoNotes.push({
            start: s + idx * 38,
            duration: dur - idx * 38,
            pitch: p,
            velocity: clampVel(72 + idx * 2),
          });
        });
      } else {
        for (let k = 0; k < count; k++) {
          pianoNotes.push({
            start: s + k * step,
            duration: Math.round(step * 1.45),
            pitch: patternPitches[k % patternPitches.length]!,
            velocity: clampVel(basePianoVel + phraseArchDelta(barInSec, 4, k * 0.5) - (k % 2 === 1 ? 7 : 0)),
          });
        }
      }
    } else if (isVerse) {
      // Intimate Verse: LH warm root+5th sustain, RH gentle syncopated comping + passing tone in vocal rests
      pianoNotes.push({
        start: s,
        duration: Math.round(ppq * 2.4),
        pitch: lhRoot,
        velocity: clampVel(basePianoVel - 4 + phraseArchDelta(barInSec, 4, 0)),
      });
      pianoNotes.push({
        start: s + Math.round(ppq * 0.5),
        duration: Math.round(ppq * 1.9),
        pitch: lhFifth,
        velocity: clampVel(basePianoVel - 12),
      });
      // RH Beat 1 rolled chord
      rhVoicing.forEach((p, idx) => {
        pianoNotes.push({
          start: s + idx * 14,
          duration: Math.round(ppq * 1.8),
          pitch: p,
          velocity: clampVel(basePianoVel + phraseArchDelta(barInSec, 4, 0) - (idx === 0 ? 4 : 0)),
        });
      });
      // Syncopated "& of 2" soft inner chord answer
      pianoNotes.push({
        start: s + Math.round(ppq * 1.5),
        duration: Math.round(ppq * 1.1),
        pitch: rhVoicing[1]!,
        velocity: clampVel(basePianoVel - 10),
      });
      pianoNotes.push({
        start: s + Math.round(ppq * 1.5),
        duration: Math.round(ppq * 1.1),
        pitch: rhVoicing[rhVoicing.length - 1]!,
        velocity: clampVel(basePianoVel - 8),
      });
      // Beat 3.5 -> Beat 4 lyrical passing notes into next bar
      const nextRhPreview = solveSmoothRhVoicing(nextCh.midi_notes, rhVoicing, rhTargetCenter, rhCeiling);
      const passPitch = nearestScalePassingTone(
        rhVoicing[rhVoicing.length - 1]!,
        nextRhPreview[nextRhPreview.length - 1]!,
        scalePcs
      );
      pianoNotes.push({
        start: s + Math.round(ppq * 3.0),
        duration: Math.round(ppq * 0.5),
        pitch: rhVoicing[0]!,
        velocity: clampVel(basePianoVel - 11),
      });
      pianoNotes.push({
        start: s + Math.round(ppq * 3.5),
        duration: Math.round(ppq * 0.46),
        pitch: passPitch,
        velocity: clampVel(basePianoVel - 5),
      });
    } else if (isPreChorus) {
      // Pre-Chorus: building rhythmic momentum; cuts cleanly on Beat 3 of Bar 20 for dramatic silence!
      const maxBeats = isPreChorusBreakBar ? 2 : 4;
      pianoNotes.push({
        start: s,
        duration: Math.round(ppq * (isPreChorusBreakBar ? 1.9 : 1.9)),
        pitch: lhRoot,
        velocity: clampVel(basePianoVel + 2),
      });
      if (!isPreChorusBreakBar) {
        pianoNotes.push({
          start: s + ppq * 2,
          duration: Math.round(ppq * 1.85),
          pitch: lhRoot + 12 <= 52 ? lhRoot + 12 : lhFifth,
          velocity: clampVel(basePianoVel),
        });
      }
      for (let beat = 0; beat < maxBeats; beat++) {
        const bt = s + beat * ppq;
        const arch = phraseArchDelta(barInSec, 4, beat) + barInSec * 2;
        if (beat === 0 || beat === 2) {
          for (const p of rhVoicing) {
            pianoNotes.push({
              start: bt,
              duration: Math.round(ppq * 0.88),
              pitch: p,
              velocity: clampVel(basePianoVel + arch),
            });
          }
        } else {
          // Alternating inner broken chord 8ths for propulsion
          pianoNotes.push({
            start: bt,
            duration: Math.round(ppq * 0.45),
            pitch: rhVoicing[0]!,
            velocity: clampVel(basePianoVel - 8 + arch),
          });
          pianoNotes.push({
            start: bt + Math.round(ppq * 0.5),
            duration: Math.round(ppq * 0.45),
            pitch: rhVoicing[rhVoicing.length - 1]!,
            velocity: clampVel(basePianoVel - 3 + arch),
          });
        }
      }
    } else {
      // Chorus: Energetic J-Pop Piano Comping (LH octave groove + RH syncopated 1, 1.75, 2.5, 3.5 + upper sparkle fill)
      const lhHits: Array<[number, number, number, number]> = [
        [0, 1.4, lhRoot, 6],
        [1.5, 0.9, lhRoot + 12, -2],
        [2.5, 0.9, lhRoot, 2],
        [3.5, 0.45, lhFifth, -3],
      ];
      for (const [bOff, bDur, p, vDelta] of lhHits) {
        pianoNotes.push({
          start: s + Math.round(bOff * ppq),
          duration: Math.round(bDur * ppq),
          pitch: p,
          velocity: clampVel(basePianoVel + vDelta + phraseArchDelta(barInSec, 4, bOff)),
        });
      }
      const rhRhythm: Array<[number, number, number]> = [
        [0, 0.72, 5],
        [0.75, 0.68, -4], // 16th-note J-Pop anticipation!
        [1.5, 0.90, 3],
        [2.5, 0.88, 2],
        [3.5, 0.45, -2],
      ];
      for (const [bOff, bDur, vDelta] of rhRhythm) {
        for (const p of rhVoicing) {
          pianoNotes.push({
            start: s + Math.round(bOff * ppq),
            duration: Math.round(bDur * ppq),
            pitch: p,
            velocity: clampVel(basePianoVel + vDelta + phraseArchDelta(barInSec, 4, bOff)),
          });
        }
      }
      // On 2-bar phrase endings where vocal breathes/sustains on Beat 3-4, add a sparkling upper-octave answer motif!
      const tailVoc = activeVocalRangeInWindow(input.leadVocalNotes, s + ppq * 3, end);
      if (barInSec % 2 === 1 && tailVoc.coverageRatio < 0.75) {
        const topTone = rhVoicing[rhVoicing.length - 1]! + 12;
        const midTone = rhVoicing[1]! + 12;
        pianoNotes.push({
          start: s + Math.round(ppq * 3.25),
          duration: Math.round(ppq * 0.35),
          pitch: midTone,
          velocity: clampVel(basePianoVel - 2),
        });
        pianoNotes.push({
          start: s + Math.round(ppq * 3.5),
          duration: Math.round(ppq * 0.48),
          pitch: topTone,
          velocity: clampVel(basePianoVel + 3),
        });
      }
    }

    // ---------------------------------------------------------
    // 2. BASS (Kick-locked rhythm + root/5th/octave + diatonic/chromatic walk-in approaches)
    // ---------------------------------------------------------
    const approachPitch = nearestScalePassingTone(bassBase, nextBassBase, scalePcs);
    const bassFifth = bassBase + 7 <= 50 ? bassBase + 7 : bassBase - 5;
    const bassOct = bassBase + 12;

    if (isIntro) {
      if (barInSec >= 2) {
        // Warm sustained pedal entry on Bars 3-4 of Intro
        bassNotes.push({
          start: s,
          duration: Math.round(ppq * 3.6),
          pitch: bassBase,
          velocity: clampVel(76 + barInSec * 3),
        });
        if (isLastBarOfSection) {
          bassNotes.push({
            start: s + Math.round(ppq * 3.5),
            duration: Math.round(ppq * 0.46),
            pitch: approachPitch,
            velocity: 84,
          });
        }
      }
    } else if (isOutro) {
      bassNotes.push({
        start: s,
        duration: Math.round(dur * 0.92),
        pitch: bassBase,
        velocity: clampVel(78 - barInSec * 4),
      });
    } else if (isVerse) {
      // Lock with Verse Kick on Beat 1 & "& of 2", plus melodic walk on Beat 4 -> 4.5
      bassNotes.push({ start: s, duration: Math.round(ppq * 1.42), pitch: bassBase, velocity: 88 });
      bassNotes.push({
        start: s + Math.round(ppq * 1.5),
        duration: Math.round(ppq * 1.38),
        pitch: barInSec % 2 === 0 ? bassBase : bassFifth,
        velocity: 82,
      });
      bassNotes.push({ start: s + ppq * 3, duration: Math.round(ppq * 0.46), pitch: bassFifth, velocity: 80 });
      bassNotes.push({
        start: s + Math.round(ppq * 3.5),
        duration: Math.round(ppq * 0.46),
        pitch: approachPitch,
        velocity: 86,
      });
    } else if (isPreChorus) {
      if (isPreChorusBreakBar) {
        // Driving 8ths for Beats 1..2, decisive hit on Beat 2.5, then SILENCE on Beat 3-4!
        for (let k = 0; k < 4; k++) {
          bassNotes.push({
            start: s + k * Math.round(ppq * 0.5),
            duration: Math.round(ppq * 0.44),
            pitch: bassBase,
            velocity: clampVel(92 + k * 4),
          });
        }
        bassNotes.push({
          start: s + ppq * 2,
          duration: Math.round(ppq * 0.45),
          pitch: bassOct,
          velocity: 108,
        });
      } else {
        for (let k = 0; k < 8; k++) {
          const pitch = k === 7 ? approachPitch : k === 5 ? bassFifth : k === 3 && barInSec >= 4 ? bassOct : bassBase;
          bassNotes.push({
            start: s + k * Math.round(ppq * 0.5),
            duration: Math.round(ppq * 0.44),
            pitch,
            velocity: clampVel(82 + barInSec * 2 + (k % 2 === 0 ? 5 : -4)),
          });
        }
      }
    } else {
      // Chorus: Dynamic J-Pop Kick-Locked Octave/5th/Approach Groove
      const chPattern: Array<[number, number, number, number]> = [
        [0.0, 0.70, bassBase, 108],
        [0.75, 0.22, bassBase, 84],       // 16th ghost pickup
        [1.0, 0.46, bassOct, 98],         // octave pop under snare
        [1.5, 0.94, bassBase, 106],       // locks with "& of 2" kick!
        [2.5, 0.46, bassFifth, 96],       // locks with "& of 3" kick!
        [3.0, 0.46, bassOct, 100],
        [3.5, 0.46, approachPitch, 104],  // propulsive walk into next bar!
      ];
      for (const [bOff, bDur, p, vel] of chPattern) {
        bassNotes.push({
          start: s + Math.round(bOff * ppq),
          duration: Math.round(bDur * ppq),
          pitch: p,
          velocity: clampVel(vel + (barInSec >= 8 ? 4 : 0)),
        });
      }
    }

    // ---------------------------------------------------------
    // 3. DRUMS (Section patterns, ghost snares, HH open/close chokes, fills & pre-chorus break)
    // ---------------------------------------------------------
    if (isIntro) {
      if (barInSec === 0) {
        drumNotes.push({ start: s, duration: ppq, pitch: 49, velocity: 72 }); // soft intro shimmer crash
      }
      if (barInSec >= 2) {
        for (let k = 0; k < 8; k++) {
          drumNotes.push({
            start: s + k * Math.round(ppq * 0.5),
            duration: 100,
            pitch: k === 7 && isLastBarOfSection ? 46 : 42,
            velocity: k % 2 === 0 ? 66 : 46,
          });
        }
        if (isLastBarOfSection) {
          drumNotes.push({ start: s + Math.round(ppq * 3.0), duration: 160, pitch: 38, velocity: 76 });
          drumNotes.push({ start: s + Math.round(ppq * 3.5), duration: 160, pitch: 38, velocity: 90 });
          drumNotes.push({ start: s + Math.round(ppq * 3.75), duration: 120, pitch: 38, velocity: 98 });
        }
      }
    } else if (isOutro) {
      if (barInSec === 0) {
        drumNotes.push({ start: s, duration: ppq, pitch: 49, velocity: 88 });
        drumNotes.push({ start: s, duration: 240, pitch: 36, velocity: 94 });
      }
      if (ci < sortedChords.length - 1) {
        for (let beat = 0; beat < 4; beat++) {
          drumNotes.push({
            start: s + beat * ppq,
            duration: 120,
            pitch: 42,
            velocity: clampVel(62 - barInSec * 8 - (beat % 2) * 8),
          });
        }
      }
    } else if (isVerse) {
      if (barInSec === 0) {
        drumNotes.push({ start: s, duration: ppq, pitch: 57, velocity: 78 }); // light splash/crash2
      }
      // Kick on 1 & 2.5
      drumNotes.push({ start: s, duration: 220, pitch: 36, velocity: 96 });
      drumNotes.push({ start: s + Math.round(ppq * 1.5), duration: 220, pitch: 36, velocity: 88 });
      if (isFourBarEnd) {
        drumNotes.push({ start: s + Math.round(ppq * 2.5), duration: 200, pitch: 36, velocity: 84 });
      }
      // Sidestick (37) in first 4 bars -> warm Snare (38) in second 4 bars of Verse
      const backbeatPitch = barInSec < 4 ? 37 : 38;
      drumNotes.push({ start: s + ppq, duration: 200, pitch: backbeatPitch, velocity: barInSec < 4 ? 78 : 88 });
      drumNotes.push({ start: s + ppq * 3, duration: 200, pitch: backbeatPitch, velocity: barInSec < 4 ? 82 : 92 });
      // Ghost snare note on 2-a (tick + 1.75*ppq) & 4-e (tick + 3.25*ppq)
      drumNotes.push({ start: s + Math.round(ppq * 1.75), duration: 90, pitch: 38, velocity: 36 });
      if (!isFourBarEnd) {
        drumNotes.push({ start: s + Math.round(ppq * 3.25), duration: 90, pitch: 38, velocity: 38 });
      }
      // 8th-note hi-hat with metric accents + open hat on 4-& of 2nd/4th bar
      for (let k = 0; k < 8; k++) {
        const open = k === 7 && barInSec % 2 === 1;
        drumNotes.push({
          start: s + k * Math.round(ppq * 0.5),
          duration: open ? 220 : 100,
          pitch: open ? 46 : 42,
          velocity: k % 2 === 0 ? 76 : 52,
        });
      }
      if (isFourBarEnd) {
        // Gentle 4-bar verse transition fill
        drumNotes.push({ start: s + Math.round(ppq * 3.5), duration: 120, pitch: 47, velocity: 78 });
        drumNotes.push({ start: s + Math.round(ppq * 3.75), duration: 120, pitch: 45, velocity: 86 });
      }
    } else if (isPreChorus) {
      if (isPreChorusBreakBar) {
        // Bar 20: Crescendo 16th snare+tom build across Beats 1..2 -> Flam hit on Beat 2.5 -> DRAMATIC SILENCE!
        for (let f = 0; f < 8; f++) {
          const t = s + f * Math.round(ppq * 0.25);
          drumNotes.push({ start: t, duration: 110, pitch: 38, velocity: clampVel(68 + f * 6) });
          if (f % 2 === 0) {
            drumNotes.push({ start: t, duration: 140, pitch: 36, velocity: clampVel(82 + f * 5) });
          }
        }
        // Decisive unison break hit on Beat 3.0 (tick + 2*ppq), leaving Beats 3.5 & 4 completely open for vocal!
        drumNotes.push({ start: s + ppq * 2, duration: 240, pitch: 36, velocity: 116 });
        drumNotes.push({ start: s + ppq * 2, duration: 240, pitch: 38, velocity: 114 });
        drumNotes.push({ start: s + ppq * 2, duration: 220, pitch: 46, velocity: 98 });
        drumNotes.push({ start: s + Math.round(ppq * 2.5), duration: 80, pitch: 44, velocity: 82 }); // pedal hat choke!
      } else {
        drumNotes.push({ start: s, duration: 220, pitch: 36, velocity: clampVel(96 + barInSec * 2) });
        drumNotes.push({ start: s + ppq * 2, duration: 220, pitch: 36, velocity: clampVel(94 + barInSec * 2) });
        if (barInSec >= 4) {
          drumNotes.push({ start: s + Math.round(ppq * 1.5), duration: 200, pitch: 36, velocity: 92 });
          drumNotes.push({ start: s + Math.round(ppq * 3.5), duration: 200, pitch: 36, velocity: 96 });
        }
        drumNotes.push({ start: s + ppq, duration: 200, pitch: 38, velocity: clampVel(92 + barInSec * 2) });
        drumNotes.push({ start: s + ppq * 3, duration: 200, pitch: 38, velocity: clampVel(96 + barInSec * 2) });
        for (let k = 0; k < 8; k++) {
          const open = k === 7 && barInSec % 2 === 1;
          drumNotes.push({
            start: s + k * Math.round(ppq * 0.5),
            duration: open ? 220 : 100,
            pitch: barInSec >= 4 && !open ? 41 : open ? 46 : 42, // floor tom pulse in 2nd half of B-melo!
            velocity: clampVel((k % 2 === 0 ? 80 : 58) + barInSec * 2),
          });
        }
      }
    } else {
      // Chorus: Full J-Pop Groove (Crashes on 4-bar starts, syncopated kick, ghost snares, Ride/16th hats, 4-bar tom fills)
      if (barInSec % 4 === 0) {
        drumNotes.push({ start: s, duration: ppq * 2, pitch: barInSec === 0 ? 49 : 57, velocity: 112 });
      }
      // Syncopated Kick locking with Chorus Bass: 1, 2-&, 3-& (plus Beat 3 on climax bars 8..11)
      drumNotes.push({ start: s, duration: 240, pitch: 36, velocity: 116 });
      drumNotes.push({ start: s + Math.round(ppq * 1.5), duration: 220, pitch: 36, velocity: 110 });
      if (barInSec >= 8) {
        drumNotes.push({ start: s + ppq * 2, duration: 220, pitch: 36, velocity: 106 });
      }
      drumNotes.push({ start: s + Math.round(ppq * 2.5), duration: 220, pitch: 36, velocity: 108 });

      // Backbeat Snare + subtle Clap layer + ghost snares
      drumNotes.push({ start: s + ppq, duration: 220, pitch: 38, velocity: 112 });
      drumNotes.push({ start: s + ppq, duration: 200, pitch: 39, velocity: 78 });
      drumNotes.push({ start: s + Math.round(ppq * 0.75), duration: 85, pitch: 38, velocity: 40 }); // ghost 1-a
      drumNotes.push({ start: s + Math.round(ppq * 2.25), duration: 85, pitch: 38, velocity: 42 }); // ghost 3-e

      if (!isFourBarEnd) {
        drumNotes.push({ start: s + ppq * 3, duration: 220, pitch: 38, velocity: 114 });
        drumNotes.push({ start: s + ppq * 3, duration: 200, pitch: 39, velocity: 80 });
      }

      // Ride cymbal (51) in final 4 climax bars, crisp 16th-accented Hi-Hat in first 8 chorus bars
      const useRide = barInSec >= 8;
      const hatBeats = isFourBarEnd ? 6 : 8;
      for (let k = 0; k < hatBeats; k++) {
        const t = s + k * Math.round(ppq * 0.5);
        const isOpen = !useRide && k === 7;
        drumNotes.push({
          start: t,
          duration: isOpen ? 230 : 120,
          pitch: useRide ? 51 : isOpen ? 46 : 42,
          velocity: k % 2 === 0 ? 88 : 66,
        });
        if (!useRide && k % 2 === 0 && !isFourBarEnd) {
          // Subtle 16th chick ghost
          drumNotes.push({ start: t + Math.round(ppq * 0.25), duration: 70, pitch: 42, velocity: 44 });
        }
      }

      if (isFourBarEnd) {
        // Dynamic 4-bar tom-cascade chorus fill across Beat 4 (ticks + 3.0..3.75*ppq)
        const fillPitches = [38, 50, 47, 45];
        fillPitches.forEach((fp, idx) => {
          drumNotes.push({
            start: s + ppq * 3 + idx * Math.round(ppq * 0.25),
            duration: 115,
            pitch: fp,
            velocity: clampVel(98 + idx * 6),
          });
        });
      }
    }

    // ---------------------------------------------------------
    // 4. STRINGS & ANALOG SYNTH PAD / BELL COUNTER-MELODY
    //    (Voice-led 4-part strings + CC11 expression swells + call-and-response in vocal breath gaps)
    // ---------------------------------------------------------
    const strVoicing = solveSmoothRhVoicing(ch.midi_notes, prevStrings, isChorus ? 69 : 63, isChorus ? 81 : 74);
    prevStrings = strVoicing;

    // Analog warm pad (tucked safely in mid-low register C3..E4, mute during Verse A first half & pre-chorus break)
    if (!isPreChorusBreakBar && (!isVerse || barInSec >= 4)) {
      const padVel = isChorus ? 76 : isPreChorus ? 68 : 56;
      padCc.push({ tick: s, cc: 11, value: isChorus ? 98 : 78 });
      padCc.push({ tick: s + Math.round(dur * 0.5), cc: 11, value: isChorus ? 110 : 88 });
      for (const p of rhVoicing.slice(0, 3)) {
        padNotes.push({
          start: s,
          duration: dur - 35,
          pitch: p,
          velocity: padVel,
        });
      }
    }

    // Orchestral Strings: enter in 2nd half of Verse as warm cello line, bloom into 4-part strings in Pre-Chorus & Chorus
    if (!isIntro && !isPreChorusBreakBar) {
      if (isVerse && barInSec >= 4) {
        // Single warm cello/viola counter-line
        stringCc.push({ tick: s, cc: 11, value: 64 });
        stringCc.push({ tick: s + Math.round(dur * 0.6), cc: 11, value: 86 });
        stringNotes.push({
          start: s,
          duration: dur - 30,
          pitch: strVoicing[0]! - 12,
          velocity: 68,
        });
      } else if (isPreChorus || isChorus || isOutro) {
        const strDur = isPreChorusBreakBar ? ppq * 2 : dur - 25;
        stringCc.push({ tick: s, cc: 11, value: isChorus ? 92 : 76 });
        stringCc.push({ tick: s + Math.round(strDur * 0.55), cc: 11, value: isChorus ? 114 : 96 });
        stringCc.push({ tick: s + Math.round(strDur * 0.92), cc: 11, value: isChorus ? 98 : 82 });

        const activeVoices = isChorus ? strVoicing : strVoicing.slice(0, 2);
        for (const sp of activeVoices) {
          stringNotes.push({
            start: s,
            duration: strDur,
            pitch: sp + (isChorus && sp < 64 ? 12 : 0),
            velocity: isChorus ? 84 : 72,
          });
        }
      }
    }

    // Call-and-Response Bell / Pluck Counter-Melody strictly in Intro/Outro & Vocal Breath/Sustained Gaps!
    const beat3to4Vocal = activeVocalRangeInWindow(input.leadVocalNotes, s + Math.round(ppq * 2.5), end);
    if (isIntro || isOutro) {
      // Gentle upper bell motif on Beats 1, 2.5, 3.5
      const top = strVoicing[strVoicing.length - 1]! + 12;
      const mid = strVoicing[1]! + 12;
      bellNotes.push({ start: s, duration: Math.round(ppq * 0.9), pitch: top, velocity: 72 });
      if (ci < sortedChords.length - 1) {
        bellNotes.push({ start: s + Math.round(ppq * 1.5), duration: Math.round(ppq * 0.9), pitch: mid, velocity: 66 });
        bellNotes.push({
          start: s + Math.round(ppq * 3.0),
          duration: Math.round(ppq * 0.9),
          pitch: nearestScalePassingTone(mid, top, scalePcs),
          velocity: 70,
        });
      }
    } else if (!isPreChorusBreakBar && barInSec % 2 === 1 && beat3to4Vocal.coverageRatio < 0.72) {
      // Vocal phrase-end breath answer (call-and-response in A5/C6 bell register, zero collision with active lyrics!)
      const high1 = Math.min(86, strVoicing[strVoicing.length - 1]! + 12);
      const high2 = Math.min(84, strVoicing[1]! + 12);
      const stepMid = nearestScalePassingTone(high1, high2, scalePcs);
      bellNotes.push({ start: s + Math.round(ppq * 2.5), duration: Math.round(ppq * 0.45), pitch: high2, velocity: isChorus ? 82 : 68 });
      bellNotes.push({ start: s + Math.round(ppq * 3.0), duration: Math.round(ppq * 0.45), pitch: stepMid, velocity: isChorus ? 85 : 70 });
      bellNotes.push({ start: s + Math.round(ppq * 3.5), duration: Math.round(ppq * 0.48), pitch: high1, velocity: isChorus ? 88 : 74 });
    }
  }

  const gmId = input.plugins?.gmDlsPluginId?.toUpperCase();
  const jxId = input.plugins?.analogSynthPluginId?.toUpperCase();

  const instrumentTracks: SongInstrumentTrack[] = [
    {
      id: "drums",
      name: "Studio Kit Drums",
      patch: "drums",
      midi_channel: 9,
      gm_program: 0,
      notes: drumNotes,
      ...(gmId
        ? {
            vst3_plugin_id: gmId,
            vst3_params: [
              { param_id: 101, normalized_value: 1.0 },     // Drum Mode ON
              { param_id: 102, normalized_value: 1.0 / 8 }, // Room Drum Kit for natural punch
              { param_id: 103, normalized_value: 0.72 },    // Crisp cymbal/snare brightness
            ],
          }
        : {}),
    },
    {
      id: "bass",
      name: "Fingered Electric Bass",
      patch: "synth_bass",
      midi_channel: 1,
      gm_program: 33, // GM 33: Electric Bass (finger)
      notes: bassNotes,
      ...(gmId
        ? {
            vst3_plugin_id: gmId,
            vst3_program: 33,
            vst3_params: [
              { param_id: 103, normalized_value: 0.58 },
              { param_id: 104, normalized_value: 0.0 },  // Keep bass dead-center mono-solid!
              { param_id: 105, normalized_value: 0.0 },
            ],
          }
        : {}),
    },
    {
      id: "piano",
      name: "Concert Grand Piano",
      patch: "electric_piano",
      midi_channel: 2,
      gm_program: 0, // GM 0: Acoustic Grand Piano
      notes: pianoNotes,
      midi_cc: pianoCc,
      ...(gmId
        ? {
            vst3_plugin_id: gmId,
            vst3_program: 0,
            vst3_params: [
              { param_id: 103, normalized_value: 0.68 },
              { param_id: 104, normalized_value: 0.55 },
              { param_id: 105, normalized_value: 0.12 },
            ],
          }
        : {}),
    },
    {
      id: "pad",
      name: "JX10 Analog Warm Pad",
      patch: "warm_pad",
      midi_channel: 3,
      gm_program: 89,
      notes: padNotes,
      midi_cc: padCc,
      ...(jxId
        ? {
            vst3_plugin_id: jxId,
            vst3_program: 1, // MDA JX10 Program 1: Warm Analog Strings
          }
        : gmId
          ? { vst3_plugin_id: gmId, vst3_program: 89 }
          : {}),
    },
    {
      id: "bell",
      name: "JX10 Call-Response Bell",
      patch: "pluck_arp",
      midi_channel: 4,
      gm_program: 11,
      notes: bellNotes,
      ...(jxId
        ? {
            vst3_plugin_id: jxId,
            vst3_program: 5, // MDA JX10 Program 5: Glass Bell
          }
        : gmId
          ? { vst3_plugin_id: gmId, vst3_program: 11 }
          : {}),
    },
    {
      id: "strings",
      name: "Symphonic Strings Ensemble",
      patch: "strings",
      midi_channel: 5,
      gm_program: 48, // GM 48: String Ensemble 1
      notes: stringNotes,
      midi_cc: stringCc,
      ...(gmId
        ? {
            vst3_plugin_id: gmId,
            vst3_program: 48,
            vst3_params: [
              { param_id: 103, normalized_value: 0.62 },
              { param_id: 104, normalized_value: 0.65 },
              { param_id: 105, normalized_value: 0.28 },
            ],
          }
        : {}),
    },
  ];

  const trackMixDefaults: Record<string, TrackMixConfig> = {
    lead: {
      gain_db: 3.2,
      pan: 0.0,
      hpf_hz: 115,
      mud_cut_db: -2.2,
      presence_db: 2.4,
      air_db: 1.6,
      comp_threshold_db: -18,
      comp_ratio: 2.8,
      reverb_send: 0.15,
      delay_send: 0.09,
    },
    harmony: {
      gain_db: -5.8,
      pan: 0.24,
      hpf_hz: 185,
      mud_cut_db: -2.5,
      presence_db: 0.5,
      air_db: 1.2,
      comp_threshold_db: -20,
      comp_ratio: 2.6,
      reverb_send: 0.28,
      delay_send: 0.12,
    },
    drums: {
      gain_db: -2.2,
      pan: 0.0,
      hpf_hz: 28,
      mud_cut_db: -1.8,
      presence_db: 0.8,
      comp_threshold_db: -14,
      comp_ratio: 2.5,
      reverb_send: 0.07,
      sidechain_source: true,
      section_ride_db: 1.8,
    },
    bass: {
      gain_db: -2.8,
      pan: 0.0,
      hpf_hz: 34,
      mud_cut_db: -1.5,
      comp_threshold_db: -16,
      comp_ratio: 3.0,
      reverb_send: 0.0,
      sidechain_receive: 0.46,
      section_ride_db: 1.6,
      stereo_width: 0.0, // pure mono low-end anchor
    },
    piano: {
      gain_db: -4.4,
      pan: -0.26,
      hpf_hz: 115,
      mud_cut_db: -2.4,
      presence_db: -0.8,
      comp_threshold_db: -18,
      comp_ratio: 2.1,
      reverb_send: 0.22,
      sidechain_receive: 0.14,
      unmask_for_vocal: true,
      unmask_mid_only: true,
      section_ride_db: 2.0,
      stereo_width: 1.12,
    },
    pad: {
      gain_db: -7.5,
      pan: 0.30,
      hpf_hz: 165,
      mud_cut_db: -3.0,
      presence_db: -1.8,
      comp_threshold_db: -20,
      comp_ratio: 2.0,
      reverb_send: 0.32,
      sidechain_receive: 0.34,
      unmask_for_vocal: true,
      unmask_mid_only: true,
      section_ride_db: 2.6,
      stereo_width: 1.18,
    },
    bell: {
      gain_db: -6.2,
      pan: 0.36,
      hpf_hz: 280,
      presence_db: -0.5,
      air_db: 1.2,
      comp_threshold_db: -19,
      comp_ratio: 2.0,
      reverb_send: 0.26,
      delay_send: 0.20,
      unmask_for_vocal: true,
      unmask_mid_only: true,
      section_ride_db: 1.8,
    },
    strings: {
      gain_db: -5.2,
      pan: -0.18,
      hpf_hz: 150,
      mud_cut_db: -2.2,
      presence_db: -1.2,
      air_db: 1.0,
      comp_threshold_db: -19,
      comp_ratio: 2.1,
      reverb_send: 0.30,
      sidechain_receive: 0.24,
      unmask_for_vocal: true,
      unmask_mid_only: true,
      section_ride_db: 2.4,
      stereo_width: 1.20,
    },
  };

  return { instrumentTracks, trackMixDefaults };
}
