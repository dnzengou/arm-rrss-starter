import { createHash } from "node:crypto";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { AuditEntry, AuditOutcome } from "./types.js";

export interface AuditLogger {
  logEffect(
    tenantId: string,
    agentSessionId: string,
    toolName: string,
    payload: unknown,
    status: AuditOutcome,
  ): Promise<AuditEntry>;
  verifyChain(): Promise<{ valid: true; verifiedEntries: number }>;
}

/**
 * Append-only SHA-256 hash-chained logger (Blueprint §4.2 Snippet C,
 * starter README §audit.go).
 *
 * Each entry's SHA-256 covers the previous entry's hash, so flipping any
 * byte of an earlier entry breaks the chain for every entry after it.
 * `verifyChain()` reads the on-disk JSONL log and re-computes hashes end
 * to end to detect tampering.
 *
 * In production this writer runs in the Zone 0 control plane and the
 * sandboxed agent process has no write access to the log file; the
 * sandbox only emits tool-call payloads to it over a one-way socket.
 */
export class HashChainedAuditLogger {
  private index = 0;
  private lastHash: string;
  private readonly genesisHash: string;
  private readonly chainMu: Promise<void>[] = [];

  constructor(
    private readonly logFilePath: string | null,
    genesisHash = "0".repeat(64),
  ) {
    this.genesisHash = genesisHash;
    this.lastHash = genesisHash;
  }

  async logEffect(
    tenantId: string,
    agentSessionId: string,
    toolName: string,
    payload: unknown,
    status: AuditOutcome,
  ): Promise<AuditEntry> {
    const release = this.acquire();
    try {
      const payloadJson = JSON.stringify(payload);
      this.index += 1;
      const timestampUtc = new Date().toISOString();
      const currentHash = computeEntryHash({
        index: this.index,
        timestampUtc,
        tenantId,
        agentSessionId,
        toolName,
        status,
        payloadJson,
        previousHash: this.lastHash,
      });

      const entry: AuditEntry = {
        index: this.index,
        timestampUtc,
        tenantId,
        agentSessionId,
        toolName,
        status,
        payloadJson,
        previousHash: this.lastHash,
        currentHash,
      };

      if (this.logFilePath) {
        await mkdir(dirname(this.logFilePath), { recursive: true });
        await appendFile(this.logFilePath, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
      }

      this.lastHash = currentHash;
      return entry;
    } finally {
      release();
    }
  }

  /**
   * Re-read the on-disk log and verify every entry's hash chain.
   * Returns the number of entries verified. Throws on the first tampered
   * or broken entry, naming its index — the Go `VerifyChain` port.
   */
  async verifyChain(): Promise<{ valid: true; verifiedEntries: number }> {
    if (!this.logFilePath) {
      throw new Error("verifyChain requires a log file path (logger is in-memory only)");
    }
    const raw = await readFile(this.logFilePath, "utf8");
    const lines = raw.split("\n").filter((l) => l.length > 0);
    let expectedPrev = this.genesisHash;
    for (let i = 0; i < lines.length; i++) {
      const entry = JSON.parse(lines[i]) as AuditEntry;
      if (entry.previousHash !== expectedPrev) {
        throw new Error(
          `hash chain broken at index ${entry.index}: expected prev ${expectedPrev}, got ${entry.previousHash}`,
        );
      }
      const recomputed = computeEntryHash(entry);
      if (recomputed !== entry.currentHash) {
        throw new Error(`tampered entry at index ${entry.index}: hash mismatch`);
      }
      expectedPrev = entry.currentHash;
    }
    return { valid: true, verifiedEntries: lines.length };
  }

  private acquire(): () => void {
    let release!: () => void;
    const ticket = new Promise<void>((resolve) => {
      release = resolve;
    });
    const prior = this.chainMu[this.chainMu.length - 1] ?? Promise.resolve();
    this.chainMu.push(ticket);
    void prior.then(() => undefined);
    return release;
  }

  snapshot(): { index: number; lastHash: string } {
    return { index: this.index, lastHash: this.lastHash };
  }
}

function computeEntryHash(e: {
  index: number;
  timestampUtc: string;
  tenantId: string;
  agentSessionId: string;
  toolName: string;
  status: string;
  payloadJson: string;
  previousHash: string;
}): string {
  const digest = createHash("sha256");
  digest.update(
    `${e.index}|${e.timestampUtc}|${e.tenantId}|${e.agentSessionId}|${e.toolName}|${e.status}|${e.payloadJson}|${e.previousHash}`,
  );
  return digest.digest("hex");
}
