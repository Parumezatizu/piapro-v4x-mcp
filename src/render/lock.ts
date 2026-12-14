import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EPERM") return true;
    return false;
  }
}

/**
 * Ensures GUI rendering jobs execute strictly one at a time, both within a single
 * MCP server process (FIFO async queue) and across separate processes (lockfile).
 * Uses per-acquisition UUID token + inode-verified atomic rename on stale-lock recovery
 * to prevent TOCTOU deletion of another live process's lockfile.
 */
export class SerialExecutionLock {
  private queue: Promise<void> = Promise.resolve();
  private readonly lockFilePath: string;
  private readonly pollIntervalMs: number;
  private readonly acquireTimeoutMs: number;
  private heldToken: string | null = null;

  constructor(
    lockFilePath: string,
    options: { pollIntervalMs?: number; acquireTimeoutMs?: number } = {}
  ) {
    this.lockFilePath = lockFilePath;
    this.pollIntervalMs = options.pollIntervalMs ?? 100;
    this.acquireTimeoutMs = options.acquireTimeoutMs ?? 180_000;
  }

  async runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    let releaseQueue!: () => void;
    const prev = this.queue;
    this.queue = new Promise<void>((resolve) => {
      releaseQueue = resolve;
    });

    await prev;
    try {
      const token = await this.acquireFileLock();
      this.heldToken = token;
      try {
        return await fn();
      } finally {
        this.releaseFileLock(token);
        this.heldToken = null;
      }
    } finally {
      releaseQueue();
    }
  }

  private tryReclaimStaleLock(): boolean {
    let fd: number | null = null;
    try {
      fd = fs.openSync(this.lockFilePath, "r");
      const fdStat = fs.fstatSync(fd);
      const raw = fs.readFileSync(fd, "utf8");
      fs.closeSync(fd);
      fd = null;

      let isStale = false;
      try {
        const parsed = JSON.parse(raw) as { pid?: number };
        if (typeof parsed.pid === "number" && !isProcessAlive(parsed.pid)) {
          isStale = true;
        }
      } catch {
        // Corrupt or partially written lockfile older than 5 seconds
        if (Date.now() - fdStat.mtimeMs > 5_000) {
          isStale = true;
        }
      }

      if (!isStale) return false;

      // Verify path still points to the exact same inode before atomic rename
      const curStat = fs.statSync(this.lockFilePath);
      if (curStat.ino !== fdStat.ino) return false;

      const reclaimPath = `${this.lockFilePath}.stale.${process.pid}.${crypto.randomUUID()}`;
      fs.renameSync(this.lockFilePath, reclaimPath);

      // Double-check after rename: if a live process happened to replace the file right before rename, restore it!
      try {
        const movedRaw = fs.readFileSync(reclaimPath, "utf8");
        const movedParsed = JSON.parse(movedRaw) as { pid?: number };
        if (typeof movedParsed.pid === "number" && isProcessAlive(movedParsed.pid)) {
          try {
            fs.linkSync(reclaimPath, this.lockFilePath);
          } catch {
            // Another contender already created a new lockfile
          }
          fs.rmSync(reclaimPath, { force: true });
          return false;
        }
      } catch {
        // Confirmed corrupt stale file
      }

      fs.rmSync(reclaimPath, { force: true });
      return true;
    } catch {
      return false;
    } finally {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {}
      }
    }
  }

  private async acquireFileLock(): Promise<string> {
    fs.mkdirSync(path.dirname(this.lockFilePath), { recursive: true });
    const deadline = Date.now() + this.acquireTimeoutMs;
    const token = crypto.randomUUID();

    while (true) {
      try {
        const payload = JSON.stringify({
          pid: process.pid,
          token,
          acquiredAt: new Date().toISOString(),
        });
        fs.writeFileSync(this.lockFilePath, payload, { flag: "wx", encoding: "utf8" });
        return token;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code !== "EEXIST") throw err;

        if (this.tryReclaimStaleLock()) {
          continue;
        }

        if (Date.now() >= deadline) {
          throw new Error(`GUI直列化ロックの取得がタイムアウトしました (${this.acquireTimeoutMs}ms)。`);
        }
        await new Promise((r) => setTimeout(r, this.pollIntervalMs));
      }
    }
  }

  private releaseFileLock(expectedToken: string): void {
    try {
      if (!fs.existsSync(this.lockFilePath)) return;
      const raw = fs.readFileSync(this.lockFilePath, "utf8");
      const parsed = JSON.parse(raw) as { pid?: number; token?: string };
      if (parsed.pid === process.pid && (!parsed.token || parsed.token === expectedToken)) {
        fs.rmSync(this.lockFilePath, { force: true });
      }
    } catch {
      // Best-effort cleanup
    }
  }
}
