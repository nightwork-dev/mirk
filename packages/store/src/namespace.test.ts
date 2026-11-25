import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import { NodeSqliteAdapter } from "./adapters/node-sqlite.js";
import { InMemoryStore } from "./backends/memory.js";
import { namespaceAsyncStore, namespaceStore } from "./namespace.js";
import { toAsync } from "./to-async.js";
import type { AsyncStoreInQuery, AsyncStoreIndexes, SyncStoreInQuery, SyncStoreIndexes } from "./types.js";
import {
  AtomicMutationRejectedError,
  supportsAtomicMutation,
} from "./atomic.js";

describe("namespaceStore", () => {
  it("isolates identical keys and collection ids in one backing store", () => {
    const backing = new InMemoryStore();
    const first = namespaceStore(backing, "first");
    const second = namespaceStore(backing, "second");

    first.set("same", "first-value");
    second.set("same", "second-value");
    first.put("records", { id: "same", value: "first-record" });
    second.put("records", { id: "same", value: "second-record" });

    expect(first.get("same")).toBe("first-value");
    expect(second.get("same")).toBe("second-value");
    expect(first.getById("records", "same")).toEqual({
      id: "same",
      value: "first-record",
    });
    expect(second.getById("records", "same")).toEqual({
      id: "same",
      value: "second-record",
    });
  });

  it("returns namespace-local keys without exposing storage prefixes", () => {
    const backing = new InMemoryStore();
    const first = namespaceStore(backing, "first");
    const second = namespaceStore(backing, "second");

    first.set("item:a", 1);
    first.set("item:b", 2);
    second.set("item:c", 3);

    expect(first.keys()).toEqual(["item:a", "item:b"]);
    expect(first.keys("item:")).toEqual(["item:a", "item:b"]);
  });

  it("rejects namespaces that could collide with the physical encoding", () => {
    const backing = new InMemoryStore();
    expect(() => namespaceStore(backing, "")).toThrow(
      expect.objectContaining({ name: "NamespaceError", code: "invalid-namespace" })
    );
    expect(() => namespaceStore(backing, "bad\u001fnamespace")).toThrow(
      expect.objectContaining({ name: "NamespaceError", code: "invalid-namespace" })
    );
  });

  it("refuses a namespace with U+0000 or a lone surrogate", () => {
    const backing = new InMemoryStore();
    for (const name of ["a\u0000b", "a\ud800b", "\udc00"]) {
      expect(() => namespaceStore(backing, name)).toThrow(
        expect.objectContaining({ name: "NamespaceError", code: "invalid-namespace" })
      );
      expect(() => namespaceAsyncStore(toAsync(backing), name)).toThrow(
        expect.objectContaining({ name: "NamespaceError", code: "invalid-namespace" })
      );
    }
    expect(() => namespaceStore(backing, "a😀b\ufffd")).not.toThrow();
  });

  it("preserves typed validation for malformed atomic requests", () => {
    const backing = new InMemoryStore();
    const namespaced = namespaceStore(backing, "test");
    if (!supportsAtomicMutation(namespaced))
      throw new Error("expected atomic capability");

    const operations = [] as unknown as Array<{
      op: "set";
      key: string;
      value: number;
    }>;
    operations.length = 1;
    expect(() => namespaced.mutateAtomically({ operations })).toThrowError(
      AtomicMutationRejectedError
    );
    expect(() =>
      namespaced.mutateAtomically({
        operations: [{ op: "put", collection: "", item: { id: "x" } }],
      })
    ).toThrowError(AtomicMutationRejectedError);
  });

  describe("optional query capabilities", () => {
    function open() {
      const raw = new DatabaseSync(":memory:");
      const adapter = new NodeSqliteAdapter({ path: ":memory:", db: raw });
      const indexes = () =>
        (raw.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'ix_%'").all() as { name: string }[]).length;
      return { adapter, indexes };
    }

    it("passes ensureIndex through to the namespaced collection's table", () => {
      const { adapter, indexes } = open();
      try {
        const store = namespaceStore(adapter.kv, "app");
        expect(typeof (store as Partial<SyncStoreIndexes>).ensureIndex).toBe("function");
        store.ensureIndex("items", "n");
        store.ensureIndex("items", ["n", "m"]);
        expect(indexes()).toBe(2);
        adapter.kv.ensureIndex("app\u001fitems", "n");
        expect(indexes()).toBe(2);
      } finally {
        adapter.close();
      }
    });

    it("passes listWhereIn through with the namespaced collection", () => {
      const { adapter } = open();
      try {
        const store = namespaceStore(adapter.kv, "app");
        namespaceStore(adapter.kv, "other").put("items", { id: "x", n: 1 });
        store.put("items", { id: "a", n: 1 });
        store.put("items", { id: "b", n: 2 });
        store.put("items", { id: "c", n: 3 });
        expect(typeof (store as Partial<SyncStoreInQuery>).listWhereIn).toBe("function");
        expect(store.listWhereIn<{ id: string }>("items", "n", [1, 3]).map((r) => r.id)).toEqual(["a", "c"]);
      } finally {
        adapter.close();
      }
    });

    it("offers neither capability when the store underneath has neither", () => {
      const store = namespaceStore(
        { meta: { backend: "bare" }, get: () => null, set: () => {}, has: () => false, delete: () => false, keys: () => [], list: () => [], getById: () => null, put: (_c, i) => i, remove: () => false, count: () => 0 },
        "app"
      );
      expect("ensureIndex" in store).toBe(false);
      expect("listWhereIn" in store).toBe(false);
    });

    it("passes both through the async binding", async () => {
      const { adapter, indexes } = open();
      try {
        const store = namespaceAsyncStore(adapter.asyncKv, "app");
        expect(typeof (store as Partial<AsyncStoreIndexes>).ensureIndex).toBe("function");
        await store.ensureIndex("items", "n");
        expect(indexes()).toBe(1);
        await store.put("items", { id: "a", n: 1 });
        await store.put("items", { id: "b", n: 2 });
        expect(typeof (store as Partial<AsyncStoreInQuery>).listWhereIn).toBe("function");
        expect((await store.listWhereIn<{ id: string }>("items", "n", [2])).map((r) => r.id)).toEqual(["b"]);
      } finally {
        adapter.close();
      }
    });

    it("keeps the async twin of a sync store's capabilities", async () => {
      const store = namespaceAsyncStore(toAsync(new InMemoryStore()), "app");
      await expect(store.ensureIndex("items", "n")).resolves.toBeUndefined();
    });
  });
});
