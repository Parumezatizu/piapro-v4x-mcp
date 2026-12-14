import fs from "node:fs";
import path from "node:path";

export function loadWindowsEnv(projectRoot) {
  const envPath = path.join(projectRoot, ".env");
  if (fs.existsSync(envPath)) {
    for (const rawLine of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq <= 0) continue;
      const k = trimmed.slice(0, eq).trim();
      let v = trimmed.slice(eq + 1).trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }
      if (k && process.env[k] === undefined) process.env[k] = v;
    }
  }
  const sshHost = process.env.PIAPRO_WINDOWS_SSH_HOST?.trim();
  const windowsUser = process.env.PIAPRO_WINDOWS_USER?.trim();
  if (!sshHost || !windowsUser) {
    throw new Error("Missing PIAPRO_WINDOWS_SSH_HOST or PIAPRO_WINDOWS_USER. Configure .env (see .env.example).");
  }
  const remoteWorkspaceRoot =
    process.env.PIAPRO_WINDOWS_WORKSPACE?.trim() || `C:\\Users\\${windowsUser}\\piapro-mcp-workspace`;
  const verifyProjectPrefix = process.env.PIAPRO_VERIFY_PROJECT_PREFIX?.trim() || "piapro-verify";
  return { sshHost, windowsUser, remoteWorkspaceRoot, verifyProjectPrefix };
}
