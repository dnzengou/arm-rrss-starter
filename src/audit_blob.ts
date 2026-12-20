import { createHash } from "node:crypto";
import { put, list, get } from "@vercel/blob";
import type { AuditEntry, AuditOutcome } from "./types.js";

/**
 * Hash-chained audit logger backed by Vercel Blob (one blob per entry under
 * `${prefix}/`). Keeps the same chain semantics as HashChainedAuditLogger:
 * SHA-256 of index|ts|tenant|session|tool|status|payload|previousHash, with
 * monotonic in-memory index + lastHash per instance.
 *
 * verifyChain() lists every blob under the prefix, sorts by filename
 * (ISO-8601 timestamp + zero-padded index), and replays the chain end to end.
 *
 * Cross-instance consistency: on cold start the instance's chain head is
 * seeded from the latest blob so sequential writes from any instance extend
 * the same chain. A true cross-instance sequence source (Redis INCR) is the
 * production path when writes can race; see blueprint §Zone 0.
 */
export class BlobAuditLogger {
  private index = 0;
  private lastHash: string;
  private readonly genesisHash: string;
  private readonly chainMu: Promise<void>[] = [];
  private seeded = false;

  constructor(
    private readonly prefix: string,
    private readonly token: string,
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
      await this.seedFromBlobIfNeeded();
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
      const key = `${this.prefix}/${timestampUtc}-${String(this.index).padStart(10, "0")}-${currentHash.slice(0, 12)}.json`;
      await put(key, JSON.stringify(entry), {
        access: "private",
        addRandomSuffix: false,
        contentType: "application/json",
        token: this.token,
        allowOverwrite: false,
      });
      this.lastHash = currentHash;
      return entry;
    } finally {
      release();
    }
  }

  async verifyChain(): Promise<{ valid: true; verifiedEntries: number }> {
    let expectedPrev = this.genesisHash;
    let cursor: string | undefined;
    let count = 0;
    const all: AuditEntry[] = [];
    do {
      const page = await list({ prefix: `${this.prefix}/`, cursor, token: this.token });
      for (const b of page.blobs) {
        const raw = await this.readBlob(b.url);
        all.push(JSON.parse(raw) as AuditEntry);
      }
      cursor = page.cursor;
    } while (cursor);
    all.sort((a, b) => a.index - b.index);
    for (const entry of all) {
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
      count++;
    }
    return { valid: true, verifiedEntries: count };
  }

  private async seedFromBlobIfNeeded(): Promise<void> {
    if (this.seeded) return;
    let latest: AuditEntry | null = null;
    let cursor: string | undefined;
    do {
      const page = await list({ prefix: `${this.prefix}/`, cursor, token: this.token });
      for (const b of page.blobs) {
        const raw = await this.readBlob(b.url);
        const entry = JSON.parse(raw) as AuditEntry;
        if (!latest || entry.index > latest.index) latest = entry;
      }
      cursor = page.cursor;
    } while (cursor);
    if (latest) {
      this.index = latest.index;
      this.lastHash = latest.currentHash;
    }
    this.seeded = true;
  }

  private async readBlob(url: string): Promise<string> {
    const r = await get(url, { access: "private", token: this.token });
    if (!r) throw new Error(`blob not found: ${url}`);
    return await new Response(r.stream).text();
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
  return createHash("sha256")
    .update(
      `${e.index}|${e.timestampUtc}|${e.tenantId}|${e.agentSessionId}|${e.toolName}|${e.status}|${e.payloadJson}|${e.previousHash}`,
    )
    .digest("hex");
}
