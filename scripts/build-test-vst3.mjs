import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const srcDir = path.join(repoRoot, "vst-test-plugins");
const incDir = path.join(srcDir, "third_party", "vst3_c_api");
const outDir = path.join(repoRoot, "data", "vst3-plugins");

fs.mkdirSync(outDir, { recursive: true });

const zigBin = process.env.ZIG_BIN || path.join(process.env.HOME || "", ".local", "bin", "zig");

const targets = [
  { src: "piapro_test_synth.cpp", out: "PiaproTestSynth.vst3" },
  { src: "mda_jx10_vst3.cpp", out: "MdaJX10.vst3" },
  { src: "windows_gm_dls_synth.cpp", out: "WindowsGmDls.vst3" }
];

for (const t of targets) {
  const srcPath = path.join(srcDir, t.src);
  const outPath = path.join(outDir, t.out);
  execFileSync(
    zigBin,
    [
      "c++",
      "-target",
      "x86_64-windows-gnu",
      "-std=c++20",
      "-O2",
      "-shared",
      `-I${incDir}`,
      srcPath,
      "-o",
      outPath
    ],
    { stdio: "inherit" }
  );
  // Remove .lib / .pdb sidecars emitted by mingw linker if any
  for (const ext of [".lib", ".pdb"]) {
    const sidecar = outPath.replace(/\.vst3$/i, ext);
    if (fs.existsSync(sidecar)) fs.unlinkSync(sidecar);
  }
  const stat = fs.statSync(outPath);
  console.log(`[OK] Built ${t.out} (${stat.size} bytes)`);
}
