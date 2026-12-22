import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { createSqliteCoordinator } from "@mirk/store/coordination/sqlite";
import { describe, expect, it, afterEach } from "vitest";

import {
  createSqliteStatementStore,
  compareLegacySurface,
  type StatementAdmissionAuthority,
  type StatementAdmissionDecision,
  type StatementAdmissionEnvelope,
  type StatementAdmissionRequest,
  type StatementProvenance,
  type StatementRecord,
} from "../src/index.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length)
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

class AllowAuthority implements StatementAdmissionAuthority {
  readonly authorityId = "test-authority";
  readonly authorityRevision = "rev-1";

  constructor(private readonly status: "accepted" | "proposed" = "accepted") {}

  decide(
    _auth: StatementAdmissionEnvelope["auth"],
    _request: StatementAdmissionRequest
  ): StatementAdmissionDecision {
    return {
      outcome: { kind: "admit", status: this.status, reason: "test" },
      decidedAt: 1,
    };
  }
}

class RefuseAuthority implements StatementAdmissionAuthority {
  readonly authorityId = "refuse-authority";
  readonly authorityRevision = "rev-1";

  decide(): StatementAdmissionDecision {
    return {
      outcome: { kind: "refuse", code: "nope" },
      decidedAt: 1,
    };
  }
}

describe("@mirk/statements sqlite adapter", () => {
  it("runs migrations and admits a statement with a durable receipt", async () => {
    const store = testStore(new AllowAuthority());
    const result = await store.admit(admission({ idempotencyKey: "first" }));

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected commit");
    expect(result.statement.revision).toBe(1);
    expect(result.statement.status).toBe("accepted");
    expect(result.receipt.code).toBe("committed");
    expect(result.receipt.metadata.schemaVersion).toBe("statements-storage/v1");
    expect(store.getHead(ref("s1"))).toEqual(result.statement);
    store.close();
  });

  it("returns exact idempotent replay and persists idempotency conflicts", async () => {
    const path = testStorePath();
    const store = testStore(new AllowAuthority(), path);
    const first = await store.admit(admission({ idempotencyKey: "same" }));
    const replay = await store.admit(admission({ idempotencyKey: "same" }));
    const conflict = await store.admit(
      admission({ idempotencyKey: "same", statementId: "other" })
    );
    const conflictReplay = await store.admit(
      admission({ idempotencyKey: "same", statementId: "other" })
    );

    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error("expected admission");
    expect(replay.ok).toBe(true);
    expect(replay.replay).toBe(true);
    expect(conflict.ok).toBe(false);
    if (conflict.ok) throw new Error("expected refusal");
    expect(conflict.code).toBe("idempotency-conflict");
    expect(conflictReplay.ok).toBe(false);
    if (conflictReplay.ok) throw new Error("expected replayed refusal");
    expect(conflictReplay.replay).toBe(true);
    expect(conflictReplay.receipt).toEqual(conflict.receipt);
    store.close();

    const reopened = testStore(new AllowAuthority(), path);
    const reopenedConflictReplay = await reopened.admit(
      admission({ idempotencyKey: "same", statementId: "other" })
    );
    expect(reopenedConflictReplay.ok).toBe(false);
    if (reopenedConflictReplay.ok) throw new Error("expected durable refusal");
    expect(reopenedConflictReplay.replay).toBe(true);
    expect(reopenedConflictReplay.receipt).toEqual(conflict.receipt);
    expect(reopened.getHead(ref("s1"))).toEqual(first.statement);
    expect(reopened.getHead(ref("other"))).toBeNull();
    reopened.close();
  });

  it("fingerprints a request identically whatever the runtime's collation", async () => {
    const store = testStore(new AllowAuthority());
    const request = admission({ idempotencyKey: "collation", qualifiers: caseAndAccentKeys });
    const first = await store.admit(request);
    const upperFirst = new Intl.Collator("en", { caseFirst: "upper" });
    const original = String.prototype.localeCompare;
    String.prototype.localeCompare = function (this: string, that: string) {
      return upperFirst.compare(this, that);
    };
    try {
      const replay = await store.admit(request);
      expect(replay.replay).toBe(true);
      expect(replay.ok).toBe(true);
      if (!first.ok || !replay.ok) throw new Error("expected commit");
      expect(replay.receipt.fingerprint).toBe(first.receipt.fingerprint);
    } finally {
      String.prototype.localeCompare = original;
    }
    store.close();
  });

  it("replays receipts and conflicts stored with the pre-code-point fingerprint", async () => {
    const path = testStorePath();
    const request = admission({ idempotencyKey: "legacy", qualifiers: caseAndAccentKeys });
    const conflicting = admission({
      idempotencyKey: "legacy",
      statementId: "other",
      qualifiers: caseAndAccentKeys,
    });
    const store = testStore(new AllowAuthority(), path);
    const first = await store.admit(request);
    const conflict = await store.admit(conflicting);
    store.close();
    if (!first.ok || conflict.ok) throw new Error("expected commit then conflict");

    const legacy = legacyFingerprint({ operationKind: "admit", envelope: request });
    const legacyConflict = legacyFingerprint({ operationKind: "admit", envelope: conflicting });
    expect(legacy).not.toBe(first.receipt.fingerprint);
    expect(legacyConflict).not.toBe(conflict.receipt.fingerprint);
    const db = new Database(path);
    db.prepare(
      "UPDATE mirk_statement_receipts SET fingerprint = ? WHERE idempotency_key = ?"
    ).run(legacy, "legacy");
    db.prepare(
      "UPDATE mirk_statement_idempotency_conflicts SET fingerprint = ? WHERE idempotency_key = ?"
    ).run(legacyConflict, "legacy");
    db.close();

    const reopened = testStore(new AllowAuthority(), path);
    const replay = await reopened.admit(request);
    expect(replay.ok).toBe(true);
    expect(replay.replay).toBe(true);
    if (!replay.ok) throw new Error("expected replayed commit");
    expect(replay.receipt).toEqual(first.receipt);
    const conflictReplay = await reopened.admit(conflicting);
    expect(conflictReplay.ok).toBe(false);
    expect(conflictReplay.replay).toBe(true);
    if (conflictReplay.ok) throw new Error("expected replayed refusal");
    expect(conflictReplay.receipt).toEqual(conflict.receipt);
    reopened.close();
  });

  it("serializes revision admission and records conflicts", async () => {
    const store = testStore(new AllowAuthority());
    await store.admit(admission({ idempotencyKey: "base" }));
    const first = await store.revise({
      ...baseEnvelope("revise-ok", "s1"),
      expectedRevision: 1,
      patch: { status: "accepted", qualifiers: { note: "updated" } },
    });
    const stale = await store.revise({
      ...baseEnvelope("revise-stale", "s1"),
      expectedRevision: 1,
      patch: { status: "accepted", qualifiers: { note: "stale" } },
    });

    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error("expected revision");
    expect(first.statement.revision).toBe(2);
    expect(store.getHead(ref("s1"))?.qualifiers).toEqual({ note: "updated" });
    expect(stale.ok).toBe(false);
    if (stale.ok) throw new Error("expected conflict");
    expect(stale.code).toBe("revision-conflict");
    store.close();
  });

  it("forces model-shaped and inferred material to proposed", async () => {
    const store = testStore(new AllowAuthority("accepted"));
    const result = await store.admit(
      admission({
        idempotencyKey: "model",
        provenance: provenance({ source: "inferred", modelInvolved: true }),
      })
    );

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected commit");
    expect(result.statement.status).toBe("proposed");
    store.close();
  });

  it("keeps refusals durable for replay", async () => {
    const store = testStore(new RefuseAuthority());
    const first = await store.admit(admission({ idempotencyKey: "refused" }));
    const replay = await store.admit(admission({ idempotencyKey: "refused" }));

    expect(first.ok).toBe(false);
    expect(replay.ok).toBe(false);
    expect(replay.replay).toBe(true);
    if (replay.ok) throw new Error("expected refusal");
    expect(replay.code).toBe("authority-refused");
    store.close();
  });

  it("answers bitemporal branch and actor lens queries from heads", async () => {
    const store = testStore(new AllowAuthority());
    await store.admit(
      admission({ idempotencyKey: "world", statementId: "world-fact" })
    );
    await store.admit(
      admission({
        idempotencyKey: "actor",
        statementId: "actor-belief",
        contextKind: "actor-epistemic",
        actorInstanceId: "actor-1@branch-a",
        modality: "belief",
      })
    );

    const truth = store.query({
      worldId: "example-world",
      branchId: "main",
      contextKind: "world-version",
      statuses: ["accepted"],
      validAt: "1910-01-01T00:00:00.000Z",
    });
    const actor = store.query({
      worldId: "example-world",
      branchId: "main",
      actorInstanceId: "actor-1@branch-a",
      modalities: ["belief"],
    });

    expect(truth.map((item) => item.statementId)).toEqual(["world-fact"]);
    expect(actor.map((item) => item.statementId)).toEqual(["actor-belief"]);
    store.close();
  });

  it("persists resumable backfill cursors", () => {
    const store = testStore(new AllowAuthority());
    store.beginBackfill("example-backfill", "legacy-statements-v1", {
      offset: 10,
    });
    const updated = store.updateBackfill(
      "example-backfill",
      "legacy-statements-v1",
      "running",
      { offset: 20 }
    );

    expect(updated.cursor).toEqual({ offset: 20 });
    expect(store.getBackfill("example-backfill")).toEqual(updated);
    store.close();
  });

  it("rejects envelope/context branch drift before mutating", async () => {
    const store = testStore(new AllowAuthority());
    await expect(
      store.admit({
        ...admission({ idempotencyKey: "drift" }),
        context: {
          kind: "world-version",
          worldId: "example-world",
          branchId: "other",
        },
      })
    ).rejects.toThrow(
      expect.objectContaining({ name: "StatementStoreError", code: "branch-mismatch" })
    );
    expect(store.query({ worldId: "example-world", branchId: "main" })).toEqual(
      []
    );
    expect(
      store.query({ worldId: "example-world", branchId: "other" })
    ).toEqual([]);
    store.close();
  });

  it("runs a named dual-read parity harness against a legacy statement surface", async () => {
    const store = testStore(new AllowAuthority());
    const admitted = await store.admit(
      admission({ idempotencyKey: "claim", statementId: "claim-1" })
    );
    if (!admitted.ok) throw new Error("expected commit");

    const report = compareLegacySurface(store, {
      name: "legacy-statements-v1",
      read: () => [admitted.statement],
      toStatement: (record: StatementRecord) => record,
    });

    expect(report.legacySurfaceName).toBe("legacy-statements-v1");
    expect(report.checked).toBe(1);
    expect(report.missingCanonical).toEqual([]);
    expect(report.issues).toEqual([]);
    store.close();
  });

  it("keeps indexed lens queries within the Stage 0 baseline budget", async () => {
    const store = testStore(new AllowAuthority());
    const records: StatementRecord[] = [];
    for (let i = 0; i < 750; i += 1) {
      const result = await store.admit(
        admission({
          idempotencyKey: `bench-${i}`,
          statementId: `bench-${i}`,
          branchId: i % 2 === 0 ? "main" : "fork",
          contextKind: i % 3 === 0 ? "actor-epistemic" : "world-version",
          actorInstanceId: i % 3 === 0 ? "actor-1" : undefined,
          recordedAt: `2026-08-01T00:${String(i % 60).padStart(
            2,
            "0"
          )}:00.000Z`,
        })
      );
      if (result.ok) records.push(result.statement);
    }

    const query = {
      worldId: "example-world",
      branchId: "main",
      statuses: ["accepted" as const],
      validAt: "1910-01-01T00:00:00.000Z",
      limit: 50,
    };
    const baselineStart = performance.now();
    for (let i = 0; i < 200; i += 1) {
      records
        .map((record) => JSON.parse(JSON.stringify(record)) as StatementRecord)
        .filter((record) => record.context.worldId === query.worldId)
        .filter((record) => record.context.branchId === query.branchId)
        .filter((record) => record.status === "accepted")
        .slice(0, query.limit);
    }
    const baselineMs = performance.now() - baselineStart;

    const indexedStart = performance.now();
    for (let i = 0; i < 200; i += 1) store.query(query);
    const indexedMs = performance.now() - indexedStart;

    expect(indexedMs).toBeLessThan(Math.max(25, baselineMs * 1.2));
    store.close();
  }, 30_000);
});

// Keys that differ only by case or accent: every collation orders them
// differently from code point order, and collations disagree with each other.
const caseAndAccentKeys = { b: 1, B: 2, e: 3, "é": 4, E: 5 };

// The fingerprint as 0.2.0 computed it, object keys ordered by localeCompare.
function legacyFingerprint(request: StatementAdmissionRequest): string {
  const stringify = (value: unknown): string => {
    if (Array.isArray(value)) return `[${value.map(stringify).join(",")}]`;
    if (value && typeof value === "object")
      return `{${Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, val]) => `${JSON.stringify(key)}:${stringify(val)}`)
        .join(",")}}`;
    return JSON.stringify(value);
  };
  return createHash("sha256").update(stringify(request)).digest("hex");
}

function testStorePath() {
  const dir = mkdtempSync(join(tmpdir(), "mirk-statements-"));
  tempDirs.push(dir);
  return join(dir, "statements.sqlite");
}

function testStore(
  authority: StatementAdmissionAuthority,
  path = testStorePath()
) {
  return createSqliteStatementStore({
    path,
    authority,
    now: () => new Date("2026-08-01T00:00:00.000Z"),
    receiptIdFactory: () => `receipt-${Math.random().toString(36).slice(2)}`,
  });
}

function baseEnvelope(idempotencyKey: string, statementId = "s1") {
  return {
    auth: {
      principalId: "principal:test-user",
      authorityScope: "world:example-world",
      callerPolicy: "test-policy",
    },
    idempotencyKey,
    worldId: "example-world",
    branchId: "main",
    statementId,
    recordedAt: "2026-08-01T00:00:00.000Z",
    receiptMetadata: {
      stage: "ST.2",
      owner: "Mirk",
    },
  };
}

function admission(
  overrides: Partial<StatementAdmissionEnvelope> & {
    contextKind?: StatementAdmissionEnvelope["context"]["kind"];
    actorInstanceId?: string;
  } = {}
): StatementAdmissionEnvelope {
  const statementId = overrides.statementId ?? "s1";
  const branchId = overrides.branchId ?? "main";
  const contextKind = overrides.contextKind ?? "world-version";
  const actorInstanceId = overrides.actorInstanceId;
  return {
    ...baseEnvelope(overrides.idempotencyKey ?? "default", statementId),
    branchId,
    proposition: {
      subject: { entityId: "entity-1" },
      predicate: { predicateId: "is-in" },
      object: { kind: "string", value: "example-value" },
    },
    context: {
      kind: contextKind,
      worldId: "example-world",
      branchId,
      ...(actorInstanceId ? { actorInstanceId } : {}),
    },
    modality: overrides.modality ?? "fact",
    polarity: "positive",
    status: "accepted",
    validTime: {
      from: { kind: "instant", at: "1900-01-01T00:00:00.000Z" },
      to: { kind: "instant", at: "1920-01-01T00:00:00.000Z" },
    },
    qualifiers: {},
    provenance: overrides.provenance ?? provenance(),
    derivedFrom: [],
    ...overrides,
  };
}

function provenance(
  origin: StatementProvenance["origin"] = {
    source: "authored",
    modelInvolved: false,
  }
): StatementProvenance {
  return {
    sources: [{ sourceId: "source:example", anchor: "source.md#entry-1" }],
    origin,
  };
}

function ref(statementId: string) {
  return { worldId: "example-world", branchId: "main", statementId };
}

describe("@mirk/statements lens and construction", () => {
  const sourceOf = (sourceId: string): StatementProvenance => ({
    sources: [{ sourceId }],
    origin: { source: "authored", modelInvolved: false },
  });

  it("filters by source before it applies the limit", async () => {
    const store = testStore(new AllowAuthority());
    const recordings: Array<[string, string, string]> = [
      ["old-1", "2026-01-01T00:00:00.000Z", "source:wanted"],
      ["old-2", "2026-01-02T00:00:00.000Z", "source:wanted"],
      ["new-1", "2026-02-01T00:00:00.000Z", "source:other"],
      ["new-2", "2026-02-02T00:00:00.000Z", "source:other"],
      ["new-3", "2026-02-03T00:00:00.000Z", "source:other"],
    ];
    for (const [statementId, recordedAt, sourceId] of recordings) {
      await store.admit(
        admission({ idempotencyKey: statementId, statementId, recordedAt, provenance: sourceOf(sourceId) })
      );
    }
    const found = store.query({
      worldId: "example-world",
      branchId: "main",
      sourceIds: ["source:wanted"],
      limit: 2,
    });
    expect(found.map((item) => item.statementId)).toEqual(["old-2", "old-1"]);
    store.close();
  });

  it("returns only statements with instant bounds for a validAt lens", async () => {
    const store = testStore(new AllowAuthority());
    const anchor = { anchorId: "event-1" };
    await store.admit(admission({ idempotencyKey: "plain", statementId: "plain" }));
    await store.admit(
      admission({
        idempotencyKey: "from-anchor",
        statementId: "from-anchor",
        validTime: { from: { kind: "after", anchor }, to: { kind: "unbounded" } },
      })
    );
    await store.admit(
      admission({
        idempotencyKey: "to-anchor",
        statementId: "to-anchor",
        validTime: { from: { kind: "unbounded" }, to: { kind: "before", anchor } },
      })
    );
    const lens = { worldId: "example-world", branchId: "main" };
    const at = store.query({ ...lens, validAt: "1910-01-01T00:00:00.000Z" });
    expect(at.map((item) => item.statementId)).toEqual(["plain"]);
    const all = store.query(lens);
    expect(all.map((item) => item.statementId).sort()).toEqual(["from-anchor", "plain", "to-anchor"]);
    store.close();
  });

  it("takes an open database with an explicit coordinator and no path", async () => {
    const path = testStorePath();
    const db = new Database(path);
    const coordinator = createSqliteCoordinator({ path, namespace: "mirk-statements" });
    const store = createSqliteStatementStore({ db, coordinator, authority: new AllowAuthority() });
    const result = await store.admit(admission({ idempotencyKey: "db-only" }));
    expect(result.ok).toBe(true);
    store.close();
    db.close();
  });

  it("refuses an open database with neither a path nor a coordinator", () => {
    const db = new Database(testStorePath());
    expect(() => createSqliteStatementStore({ db, authority: new AllowAuthority() })).toThrowError(
      expect.objectContaining({ code: "missing-coordinator" })
    );
    db.close();
  });

  it("still requires a path when no database is given", () => {
    expect(() => createSqliteStatementStore({ authority: new AllowAuthority() })).toThrowError(
      expect.objectContaining({ code: "missing-database-path" })
    );
  });
});
