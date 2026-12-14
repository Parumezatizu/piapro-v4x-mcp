#!/usr/bin/env node
import path from "node:path";
import { fileURLToPath } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadDotEnvIfPresent } from "./env.js";
import { WindowsSshInstrumentBackend } from "./instrument/windows-inst-backend.js";
import { createPiaproMcpServer } from "./mcp/server.js";
import { VocalMcpService } from "./mcp/service.js";
import { WindowsSshRenderBackend } from "./render/windows-backend.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// dist/src/index.js -> project root is ../..
const PROJECT_ROOT = path.resolve(__dirname, "..", "..");

async function main(): Promise<void> {
  loadDotEnvIfPresent(PROJECT_ROOT);

  const dataDir = process.env.PIAPRO_MCP_DATA_DIR
    ? path.resolve(process.env.PIAPRO_MCP_DATA_DIR)
    : path.join(PROJECT_ROOT, "data");

  const baselineVsqxPath = process.env.PIAPRO_BASELINE_VSQX
    ? path.resolve(process.env.PIAPRO_BASELINE_VSQX)
    : path.join(dataDir, "baseline", "baseline.vsqx");

  const sshHost = process.env.PIAPRO_WINDOWS_SSH_HOST?.trim();
  const windowsUser = process.env.PIAPRO_WINDOWS_USER?.trim();
  if (!sshHost || !windowsUser) {
    throw new Error(
      "PIAPRO_WINDOWS_SSH_HOST および PIAPRO_WINDOWS_USER が未設定です。.env.example を参考に .env または環境変数を設定してください。"
    );
  }

  const remoteWorkspaceRoot =
    process.env.PIAPRO_WINDOWS_WORKSPACE?.trim() || `C:\\Users\\${windowsUser}\\piapro-mcp-workspace`;
  const verifyProjectPrefix = process.env.PIAPRO_VERIFY_PROJECT_PREFIX?.trim() || "piapro-verify";
  const localWorkerScriptPath = path.join(PROJECT_ROOT, "windows", "ui-render-worker.ps1");

  const backend = new WindowsSshRenderBackend({
    sshHost,
    windowsUser,
    remoteWorkspaceRoot,
    verifyProjectPrefix,
    localWorkerScriptPath,
  });

  const extraSearchDirs = (process.env.PIAPRO_VST3_EXTRA_DIRS ?? "")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);

  const instrumentBackend = new WindowsSshInstrumentBackend({
    sshHost,
    windowsUser,
    remoteWorkspaceRoot,
    projectRoot: PROJECT_ROOT,
    extraSearchDirs,
  });

  const service = new VocalMcpService({
    dataDir,
    baselineVsqxPath,
    backend,
    instrumentBackend,
  });

  const server = createPiaproMcpServer(service);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("[piapro-v4x-mcp] Fatal startup error:", err);
  process.exit(1);
});
