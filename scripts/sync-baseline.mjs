import { loadWindowsEnv } from "./load-env.mjs";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { analyzeTerminalPitchFile, inspectWavFile } from "../dist/src/audio/wav.js";
import { generateVsqxFromResolved, parseVsqx, validateAndResolveScore } from "../dist/src/vsqx/converter.js";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const { sshHost, windowsUser: winUser } = loadWindowsEnv(ROOT_DIR);
const remoteWorkspace = `C:/Users/${winUser}/piapro-mcp-workspace`;
const remoteVsqxPath =
  process.env.PIAPRO_REMOTE_BASELINE_VSQX ?? `${remoteWorkspace}/baseline/baseline-A.vsqx`;
const remoteWavPath =
  process.env.PIAPRO_REMOTE_BASELINE_WAV ?? `${remoteWorkspace}/baseline/baseline-A.wav`;

const localTarget = path.join(ROOT, "data", "baseline", "baseline.vsqx");
const localWavTarget = path.join(ROOT, "data", "baseline", "baseline-A.wav");
const outAPath = path.join(ROOT, "examples", "output-a.vsqx");
const outBPath = path.join(ROOT, "examples", "output-b.vsqx");

const tmpTarget = `${localTarget}.tmp`;
const tmpWavTarget = `${localWavTarget}.tmp`;

function copyFilePreservingTimes(src, dst) {
  const st = fs.statSync(src);
  fs.copyFileSync(src, dst);
  fs.utimesSync(dst, st.atime, st.mtime);
}

fs.mkdirSync(path.dirname(localTarget), { recursive: true });

// 1. Fetch remote baseline VSQX to temporary path first so failed SCP never clobbers existing files
try {
  await execFileAsync("scp", ["-p", "-B", "-o", "ConnectTimeout=10", `${sshHost}:${remoteVsqxPath}`, tmpTarget], {
    timeout: 30_000,
  });
} catch (err) {
  fs.rmSync(tmpTarget, { force: true });
  console.error(`[sync-baseline] Windows (${sshHost}:${remoteVsqxPath}) から基準VSQXを取得できませんでした。`);
  console.error("先にPiapro Studio通常版から基準VSQXを上記パスへ書き出してください。");
  console.error(String(err));
  process.exit(1);
}

const baselineXml = fs.readFileSync(tmpTarget, "utf8");
const summary = parseVsqx(baselineXml);

// 2. Automatically back up any existing local baseline/example artifacts before overwriting
const isoStamp = new Date().toISOString().replace(/[:.]/g, "-");
const backupDir = path.join(ROOT, "data", "backups", `sync-${isoStamp}`);
const candidatesToBackup = [localTarget, localWavTarget, outAPath, outBPath].filter((p) => fs.existsSync(p));
if (candidatesToBackup.length > 0) {
  fs.mkdirSync(backupDir, { recursive: true });
  for (const srcPath of candidatesToBackup) {
    copyFilePreservingTimes(srcPath, path.join(backupDir, path.basename(srcPath)));
  }
  console.log(`[sync-baseline] 既存ファイルを退避しました (${candidatesToBackup.length}件): ${backupDir}`);
}

fs.renameSync(tmpTarget, localTarget);

// 3. Regenerate Case A and Case B VSQX files from real baseline VSQX copy
const caseA = JSON.parse(fs.readFileSync(path.join(ROOT, "examples", "case-a.json"), "utf8"));
const caseB = JSON.parse(fs.readFileSync(path.join(ROOT, "examples", "case-b.json"), "utf8"));
const valA = validateAndResolveScore(caseA);
const valB = validateAndResolveScore(caseB);

const genA = generateVsqxFromResolved(valA.bpm, valA.notes, { templateXml: baselineXml });
const genB = generateVsqxFromResolved(valB.bpm, valB.notes, { templateXml: baselineXml });

fs.writeFileSync(outAPath, genA.xml, "utf8");
fs.writeFileSync(outBPath, genB.xml, "utf8");

// 4. Ensure remote manual-import directory exists on Windows via ssh -T -n before SCP
const remoteManualImportWin = `${remoteWorkspace}/manual-import`.replace(/\//g, "\\").replace(/'/g, "''");
await execFileAsync(
  "ssh",
  [
    "-T",
    "-n",
    "-o",
    "BatchMode=yes",
    "-o",
    "ConnectTimeout=10",
    sshHost,
    `powershell.exe -NoProfile -NonInteractive -Command "New-Item -ItemType Directory -Force -Path '${remoteManualImportWin}' | Out-Null"`,
  ],
  { timeout: 20_000 }
);

await execFileAsync(
  "scp",
  ["-B", "-o", "ConnectTimeout=10", outAPath, `${sshHost}:${remoteWorkspace}/manual-import/case-a-miku-ga-utau-yo.vsqx`],
  { timeout: 30_000 }
);
await execFileAsync(
  "scp",
  ["-B", "-o", "ConnectTimeout=10", outBPath, `${sshHost}:${remoteWorkspace}/manual-import/case-b-miku-to-odorou.vsqx`],
  { timeout: 30_000 }
);

console.log("[sync-baseline] 基準VSQXの取り込みおよびA/B生成物(Windows manual-import含む)の再生成が完了しました:", localTarget);
console.log(JSON.stringify(summary, null, 2));

// 5. Optionally fetch and inspect baseline/baseline-A.wav if present on Windows
let baselineWavCopied = false;
try {
  await execFileAsync("scp", ["-p", "-B", "-o", "ConnectTimeout=10", `${sshHost}:${remoteWavPath}`, tmpWavTarget], {
    timeout: 60_000,
  });
  fs.renameSync(tmpWavTarget, localWavTarget);
  baselineWavCopied = true;
} catch {
  fs.rmSync(tmpWavTarget, { force: true });
  console.warn(
    `[sync-baseline] WARN: Windows側に基準WAV (${sshHost}:${remoteWavPath}) がまだ存在しないため、基準WAV検証はスキップしました（VSQX同期は完了）。`
  );
}

if (baselineWavCopied) {
  try {
    const wavInfo = inspectWavFile(localWavTarget, { minDurationSec: 3.6 });
    const pitchInfo = analyzeTerminalPitchFile(localWavTarget);
    const pitchNearC4 = Math.abs(pitchInfo.midiNote - 60) <= 1.5;

    console.log("[sync-baseline] 基準WAV (baseline-A.wav) 取得・音声検査結果:");
    console.log(
      JSON.stringify(
        {
          wavPath: localWavTarget,
          durationSec: wavInfo.durationSec,
          sampleRate: wavInfo.sampleRate,
          channels: wavInfo.channels,
          bitsPerSample: wavInfo.bitsPerSample,
          peak: wavInfo.peak,
          peakDbfs: wavInfo.peakDbfs,
          rmsDbfs: wavInfo.rmsDbfs,
          voicedStartSec: pitchInfo.voicedStartSec,
          voicedEndSec: pitchInfo.voicedEndSec,
          terminalStartSec: pitchInfo.terminalStartSec,
          terminalEndSec: pitchInfo.terminalEndSec,
          medianF0Hz: pitchInfo.medianF0Hz,
          midiNote: pitchInfo.midiNote,
          nearestMidiNote: pitchInfo.nearestMidiNote,
          centsOffset: pitchInfo.centsOffset,
          voicedFrameRatio: pitchInfo.voicedFrameRatio,
          meanCmndMin: pitchInfo.meanCmndMin,
          confidence: pitchInfo.confidence,
          matchesExpectedCaseAC4: pitchNearC4,
        },
        null,
        2
      )
    );
    if (!pitchNearC4) {
      console.warn(
        `[sync-baseline] WARN: 基準WAV終音ピッチ (MIDI ${pitchInfo.midiNote}) が Case A 期待値 (MIDI 60 ± 1.5 / C4) から外れています。`
      );
    }
  } catch (wavErr) {
    console.warn(`[sync-baseline] WARN: 基準WAV (${localWavTarget}) の検査中に警告が発生しました: ${String(wavErr)}`);
  }
}
