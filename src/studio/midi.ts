import fs from "node:fs";
import path from "node:path";
import type { SongManifest } from "./song-manifest.js";

function encodeVarLen(value: number): number[] {
  let v = Math.max(0, Math.floor(value));
  const bytes = [v & 0x7f];
  while ((v >>= 7) > 0) {
    bytes.unshift((v & 0x7f) | 0x80);
  }
  return bytes;
}

interface RawMidiEvent {
  tick: number;
  priority: number; // NoteOff(10) before Meta/Program(20) before NoteOn(30) at identical tick
  bytes: number[];
}

function buildMidiTrackChunk(events: RawMidiEvent[]): Buffer {
  const sorted = [...events].sort((a, b) => a.tick - b.tick || a.priority - b.priority);
  const body: number[] = [];
  let lastTick = 0;
  for (const ev of sorted) {
    const delta = Math.max(0, ev.tick - lastTick);
    body.push(...encodeVarLen(delta), ...ev.bytes);
    lastTick = Math.max(lastTick, ev.tick);
  }
  // End of Track meta event (FF 2F 00)
  body.push(0x00, 0xff, 0x2f, 0x00);

  const header = Buffer.alloc(8);
  header.write("MTrk", 0, "ascii");
  header.writeUInt32BE(body.length, 4);
  return Buffer.concat([header, Buffer.from(body)]);
}

function textMetaEvent(metaType: number, text: string): number[] {
  const buf = Buffer.from(text, "utf8");
  return [0xff, metaType, ...encodeVarLen(buf.length), ...buf];
}

/**
 * Generates a Standard MIDI File (SMF Format 1, PPQ=480) directly compatible with
 * Steinberg Cubase Artist 15, HALion Sonic, and Groove Agent SE.
 */
export function buildSongMidiBuffer(manifest: SongManifest): Buffer {
  const tracks: Buffer[] = [];

  // Track 0: Conductor Track (Title, Time Signature, Tempo Map, Section Markers)
  const conductorEvents: RawMidiEvent[] = [
    { tick: 0, priority: 0, bytes: textMetaEvent(0x03, manifest.title) },
  ];

  const denomPow = Math.max(1, Math.round(Math.log2(manifest.time_signature.denominator)));
  conductorEvents.push({
    tick: 0,
    priority: 1,
    bytes: [0xff, 0x58, 0x04, manifest.time_signature.numerator & 0xff, denomPow & 0xff, 24, 8],
  });

  const tempos =
    manifest.tempo_map && manifest.tempo_map.length > 0
      ? [...manifest.tempo_map].sort((a, b) => a.tick - b.tick)
      : [{ tick: 0, bpm: manifest.bpm }];

  for (const te of tempos) {
    const mpqn = Math.max(1, Math.round(60_000_000 / te.bpm));
    conductorEvents.push({
      tick: te.tick,
      priority: 2,
      bytes: [0xff, 0x51, 0x03, (mpqn >> 16) & 0xff, (mpqn >> 8) & 0xff, mpqn & 0xff],
    });
  }

  for (const sec of manifest.sections) {
    conductorEvents.push({
      tick: sec.start_tick,
      priority: 3,
      bytes: textMetaEvent(0x06, `${sec.name} (${sec.id})`),
    });
  }
  tracks.push(buildMidiTrackChunk(conductorEvents));

  // Vocal Guide Tracks: allocate unused non-drum MIDI channels (preferring 15, 14, 13...) so guides never collide with instrument_tracks
  const usedInstChannels = new Set<number>(manifest.instrument_tracks.map((it) => it.midi_channel & 0x0f));
  usedInstChannels.add(9); // reserve Channel 10 (0-based 9) for GM Drums
  const freeGuideChannels: number[] = [];
  for (let c = 15; c >= 0; c--) {
    if (!usedInstChannels.has(c)) freeGuideChannels.push(c);
  }
  const fallbackGuideChannels = [15, 14, 13, 12, 11, 10, 8, 7];

  manifest.vocal_tracks.forEach((vt, idx) => {
    const ch = freeGuideChannels[idx] ?? fallbackGuideChannels[idx % fallbackGuideChannels.length]!;
    const evs: RawMidiEvent[] = [
      { tick: 0, priority: 0, bytes: textMetaEvent(0x03, `Vocal_${vt.name}_${vt.singer}`) },
      { tick: 0, priority: 5, bytes: [0xc0 | ch, 52] }, // Choir Aahs guide patch
      { tick: 0, priority: 6, bytes: [0xb0 | ch, 7, 104] },
      { tick: 0, priority: 7, bytes: [0xb0 | ch, 10, 64] },
    ];
    for (const n of vt.notes) {
      evs.push({ tick: n.start, priority: 20, bytes: textMetaEvent(0x05, n.lyric) });
      evs.push({
        tick: n.start,
        priority: 30,
        bytes: [0x90 | ch, n.pitch & 0x7f, (n.velocity ?? 80) & 0x7f],
      });
      evs.push({
        tick: n.start + n.duration,
        priority: 10,
        bytes: [0x80 | ch, n.pitch & 0x7f, 0],
      });
    }
    tracks.push(buildMidiTrackChunk(evs));
  });

  // Instrument Accompaniment Tracks (HALion Sonic / Groove Agent SE ready)
  for (const it of manifest.instrument_tracks) {
    const ch = it.midi_channel & 0x0f;
    const mixCfg = manifest.mix_settings.tracks[it.id];
    const midiPan = Math.max(0, Math.min(127, Math.round(((mixCfg?.pan ?? 0) + 1) * 63.5)));
    const evs: RawMidiEvent[] = [
      { tick: 0, priority: 0, bytes: textMetaEvent(0x03, it.name) },
      { tick: 0, priority: 6, bytes: [0xb0 | ch, 7, 100] },
      { tick: 0, priority: 7, bytes: [0xb0 | ch, 10, midiPan] },
    ];
    if (ch !== 9) {
      evs.push({ tick: 0, priority: 5, bytes: [0xc0 | ch, it.gm_program & 0x7f] });
    }
    if (it.keyswitches) {
      for (const ks of it.keyswitches) {
        const dur = Math.max(10, Math.round(ks.duration ?? 30));
        const vel = Math.max(1, Math.min(127, Math.round(ks.velocity ?? 100)));
        evs.push({ tick: Math.max(0, Math.round(ks.tick)), priority: 25, bytes: [0x90 | ch, ks.pitch & 0x7f, vel] });
        evs.push({ tick: Math.max(0, Math.round(ks.tick)) + dur, priority: 9, bytes: [0x80 | ch, ks.pitch & 0x7f, 0] });
      }
    }
    if (it.midi_cc) {
      for (const cc of it.midi_cc) {
        evs.push({
          tick: Math.max(0, Math.round(cc.tick)),
          priority: 15,
          bytes: [0xb0 | ch, cc.cc & 0x7f, Math.max(0, Math.min(127, Math.round(cc.value)))],
        });
      }
    }
    if (it.pitch_bends) {
      for (const pb of it.pitch_bends) {
        const u14 = Math.max(0, Math.min(16383, Math.round(pb.value + 8192)));
        evs.push({
          tick: Math.max(0, Math.round(pb.tick)),
          priority: 16,
          bytes: [0xe0 | ch, u14 & 0x7f, (u14 >> 7) & 0x7f],
        });
      }
    }
    for (const n of it.notes) {
      const vel = Math.max(1, Math.min(127, Math.round(n.velocity)));
      evs.push({ tick: n.start, priority: 30, bytes: [0x90 | ch, n.pitch & 0x7f, vel] });
      evs.push({ tick: n.start + n.duration, priority: 10, bytes: [0x80 | ch, n.pitch & 0x7f, 0] });
    }
    tracks.push(buildMidiTrackChunk(evs));
  }

  const mthd = Buffer.alloc(14);
  mthd.write("MThd", 0, "ascii");
  mthd.writeUInt32BE(6, 4);
  mthd.writeUInt16BE(1, 8); // SMF Format 1
  mthd.writeUInt16BE(tracks.length, 10);
  mthd.writeUInt16BE(manifest.ppq, 12);

  return Buffer.concat([mthd, ...tracks]);
}

export function writeSongMidiFile(manifest: SongManifest, outputPath: string): { path: string; bytes: number; trackCount: number } {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const buf = buildSongMidiBuffer(manifest);
  fs.writeFileSync(outputPath, buf);
  return {
    path: outputPath,
    bytes: buf.length,
    trackCount: buf.readUInt16BE(10),
  };
}

export interface SmfInspection {
  format: number;
  trackCount: number;
  ppq: number;
  noteOnCount: number;
}

export function inspectSmfBuffer(buf: Buffer): SmfInspection {
  if (buf.length < 14 || buf.toString("ascii", 0, 4) !== "MThd") {
    throw new Error("Invalid SMF header: missing MThd");
  }
  const format = buf.readUInt16BE(8);
  const trackCount = buf.readUInt16BE(10);
  const ppq = buf.readUInt16BE(12);
  let pos = 14;
  let noteOnCount = 0;

  for (let t = 0; t < trackCount; t++) {
    if (pos + 8 > buf.length || buf.toString("ascii", pos, pos + 4) !== "MTrk") {
      throw new Error(`Invalid MTrk header at track ${t}`);
    }
    const len = buf.readUInt32BE(pos + 4);
    const end = pos + 8 + len;
    let p = pos + 8;
    let runningStatus = 0;
    while (p < end) {
      // Skip delta VLQ
      while (p < end && (buf[p]! & 0x80) !== 0) p++;
      p++;
      if (p >= end) break;
      const firstByte = buf[p]!;
      let status = firstByte;
      let dataOffset = p + 1;
      if ((firstByte & 0x80) === 0) {
        // Running status: reuse previous channel status byte; firstByte is data1
        if (runningStatus === 0) break;
        status = runningStatus;
        dataOffset = p;
      } else if (firstByte < 0xf0) {
        runningStatus = firstByte;
      } else if (firstByte < 0xf8) {
        runningStatus = 0;
      }

      if (status === 0xff) {
        p += 2; // 0xFF + meta type
        let mlen = 0;
        while (p < end) {
          const b = buf[p++]!;
          mlen = (mlen << 7) | (b & 0x7f);
          if ((b & 0x80) === 0) break;
        }
        p += mlen;
      } else if (status === 0xf0 || status === 0xf7) {
        p++; // SysEx status
        let slen = 0;
        while (p < end) {
          const b = buf[p++]!;
          slen = (slen << 7) | (b & 0x7f);
          if ((b & 0x80) === 0) break;
        }
        p += slen;
      } else if ((status & 0xf0) === 0x90) {
        const vel = buf[dataOffset + 1] ?? 0;
        if (vel > 0) noteOnCount++;
        p = dataOffset + 2;
      } else if ((status & 0xf0) === 0x80 || (status & 0xf0) === 0xa0 || (status & 0xf0) === 0xb0 || (status & 0xf0) === 0xe0) {
        p = dataOffset + 2;
      } else if ((status & 0xf0) === 0xc0 || (status & 0xf0) === 0xd0) {
        p = dataOffset + 1;
      } else {
        break;
      }
    }
    pos = end;
  }

  return { format, trackCount, ppq, noteOnCount };
}
