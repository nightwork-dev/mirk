// ─── Scenarios: append-only log ─────────────────────────────────────────────
// The log port's contract: per-stream sequences that start at 1 and have no
// gaps among committed appends, reads by sequence and after a sequence, JSON
// record fidelity, and the rollback rule. `appendRolledBack(stream, record)`
// is a target op, not a port method: it appends inside the backend's own
// transaction, rolls that transaction back, and returns the sequence the
// append was given.

import { defineScenario } from "../../src/conformance/define.js";

const FIVE = ["a", "b", "c", "d", "e"].map((step) => ({
  op: "append",
  args: ["s", { step }],
}));

export const scenarios = [
  defineScenario({
    id: "log/incarnation-cursors",
    title: "generation cursors refuse deleted, recreated, and different streams",
    ports: ["log"],
    steps: [
      { op: "lastCursor", args: ["s"], expect: { value: true } },
      { op: "append", args: ["s", "one"] },
      { op: "append", args: ["s", "two"] },
      { op: "lastCursor", args: ["s"], expect: { value: true } },
      { op: "list", args: ["s", { after: { generation: 1, sequence: 1 }, limit: 1 }], expect: { value: true } },
      { op: "append", args: ["other", "independent"] },
      { op: "list", args: ["other", { after: { generation: 1, sequence: 0 } }], expect: { throws: true } },
      { op: "deleteRolledBack", args: ["s", "uncommitted replacement"] },
      { op: "lastCursor", args: ["s"], expect: { value: true } },
      { op: "deleteStream", args: ["s"] },
      { op: "list", args: ["s", { after: { generation: 1, sequence: 1 }, limit: 0 }], expect: { throws: true } },
      { op: "append", args: ["s", "replacement"] },
      { op: "lastCursor", args: ["s"], expect: { value: true } },
      { op: "list", args: ["s", { after: { generation: 1, sequence: 1 } }], expect: { throws: true } },
      { op: "list", args: ["s", { after: { generation: 3, sequence: 0 } }], expect: { value: true } },
      { op: "list", args: ["missing", { after: { generation: 1, sequence: 0 } }], expect: { throws: true } },
    ],
  }),
  defineScenario({
    id: "log/record-and-history-transaction",
    title: "application record and explicit history changes commit or roll back together",
    ports: ["kv", "log"],
    steps: [
      { op: "changeRecordHistory", args: ["jobs", "a", "job/a", "queued"], expect: { value: true } },
      { op: "changeRecordHistory", args: ["jobs", "a", "job/a", "record failure", false, 1], expect: { value: true } },
      { op: "changeRecordHistory", args: ["jobs", "a", "job/a", "history failure", false, 2], expect: { value: true } },
      { op: "changeRecordHistory", args: ["jobs", "a", "job/a", null, true, 2], expect: { value: true } },
      { op: "changeRecordHistory", args: ["jobs", "a", "job/a", null, true], expect: { value: true } },
      { op: "changeRecordHistory", args: ["jobs", "a", "job/a", "new incarnation"], expect: { value: true } },
    ],
  }),
  defineScenario({
    id: "log/delete-stream-lifecycle",
    title: "deleting a stream removes its history and recreation begins at one",
    ports: ["log"],
    steps: [
      { op: "deleteStream", args: ["s"], expect: { value: true } },
      ...FIVE,
      { op: "deleteStream", args: ["s"], expect: { value: true } },
      { op: "get", args: ["s", 1], expect: { value: true } },
      { op: "list", args: ["s"], expect: { value: true } },
      { op: "lastSequence", args: ["s"], expect: { value: true } },
      { op: "append", args: ["s", "new incarnation"], expect: { value: true } },
      { op: "deleteStream", args: [""], expect: { throws: true } },
    ],
  }),
  defineScenario({
    id: "log/delete-stream-rollback",
    title: "rollback restores deleted streams even after a replacement append",
    ports: ["log"],
    steps: [
      ...FIVE,
      { op: "deleteRolledBack", args: ["s"], expect: { value: true } },
      { op: "list", args: ["s"], expect: { value: true } },
      { op: "deleteRolledBack", args: ["s", "replacement"], expect: { value: true } },
      { op: "list", args: ["s"], expect: { value: true } },
      { op: "lastSequence", args: ["s"], expect: { value: true } },
      { op: "append", args: ["s", "sixth"], expect: { value: true } },
    ],
  }),
  defineScenario({
    id: "log/sequence-starts-at-one-and-increases",
    title: "the first append to a stream gets 1 and each later append gets the next integer",
    ports: ["log"],
    steps: [
      { op: "lastSequence", args: ["s"], expect: { value: true } },
      { op: "append", args: ["s", "first"], expect: { value: true } },
      { op: "append", args: ["s", "second"], expect: { value: true } },
      { op: "append", args: ["s", "third"], expect: { value: true } },
      { op: "lastSequence", args: ["s"], expect: { value: true } },
      { op: "list", args: ["s"], expect: { value: true } },
    ],
  }),

  defineScenario({
    id: "log/streams-are-independent",
    title: "each stream numbers its own appends, and reads see only their stream",
    ports: ["log"],
    steps: [
      { op: "append", args: ["jobs", { n: 1 }], expect: { value: true } },
      { op: "append", args: ["jobs", { n: 2 }], expect: { value: true } },
      { op: "append", args: ["流 / events", { n: 1 }], expect: { value: true } },
      { op: "append", args: ["jobs", { n: 3 }], expect: { value: true } },
      { op: "append", args: ["Jobs", { n: 1 }], expect: { value: true } },
      { op: "lastSequence", args: ["jobs"], expect: { value: true } },
      { op: "lastSequence", args: ["流 / events"], expect: { value: true } },
      { op: "lastSequence", args: ["Jobs"], expect: { value: true } },
      { op: "list", args: ["jobs"], expect: { value: true } },
      { op: "list", args: ["流 / events"], expect: { value: true } },
      { op: "get", args: ["Jobs", 2], expect: { value: true } },
    ],
  }),

  defineScenario({
    id: "log/get-by-sequence",
    title: "get returns the entry at a sequence, and null past the end or on an empty stream",
    ports: ["log"],
    steps: [
      { op: "get", args: ["s", 1], expect: { value: true } },
      ...FIVE.slice(0, 3),
      { op: "get", args: ["s", 1], expect: { value: true } },
      { op: "get", args: ["s", 3], expect: { value: true } },
      { op: "get", args: ["s", 4], expect: { value: true } },
      { op: "get", args: ["s", 9007199254740991], expect: { value: true } },
      { op: "get", args: ["other", 1], expect: { value: true } },
    ],
  }),

  defineScenario({
    id: "log/list-after-with-limit",
    title: "list returns entries after a sequence, in order, at most limit of them",
    ports: ["log"],
    steps: [
      ...FIVE,
      { op: "list", args: ["s", {}], expect: { value: true } },
      { op: "list", args: ["s", { after: { generation: 1, sequence: 2 } }], expect: { value: true } },
      { op: "list", args: ["s", { after: { generation: 1, sequence: 2 }, limit: 2 }], expect: { value: true } },
      { op: "list", args: ["s", { limit: 1 }], expect: { value: true } },
      { op: "list", args: ["s", { after: { generation: 1, sequence: 3 }, limit: 100 }], expect: { value: true } },
      { op: "list", args: ["s", { limit: 0 }], expect: { value: true } },
      { op: "list", args: ["s", { after: { generation: 1, sequence: 5 } }], expect: { value: true } },
      { op: "list", args: ["s", { after: { generation: 1, sequence: 99 }, limit: 3 }], expect: { value: true } },
    ],
  }),

  defineScenario({
    id: "log/empty-stream",
    title: "a stream nothing was appended to lists nothing and its last sequence is 0",
    ports: ["log"],
    steps: [
      { op: "list", args: ["never"], expect: { value: true } },
      { op: "list", args: ["never", { limit: 10 }], expect: { value: true } },
      { op: "lastSequence", args: ["never"], expect: { value: true } },
      { op: "append", args: ["other", 1] },
      { op: "lastSequence", args: ["never"], expect: { value: true } },
    ],
  }),

  defineScenario({
    id: "log/json-record-fidelity",
    title: "every JSON value comes back as it was appended",
    ports: ["log"],
    steps: [
      { op: "append", args: ["j", null] },
      { op: "append", args: ["j", true] },
      { op: "append", args: ["j", 0] },
      { op: "append", args: ["j", -1.5] },
      { op: "append", args: ["j", 1e300] },
      { op: "append", args: ["j", 9007199254740991] },
      { op: "append", args: ["j", ""] },
      { op: "append", args: ["j", "é 🔥 \u0000 \"quoted\" \\ \n"] },
      { op: "append", args: ["j", []] },
      { op: "append", args: ["j", {}] },
      {
        op: "append",
        args: [
          "j",
          {
            kind: "submitted",
            zeta: [1, "two", null, false, { deep: [[]] }],
            alpha: { "": "empty key", "key with spaces": 0.1 },
            "10": "numeric-looking key",
          },
        ],
      },
      { op: "list", args: ["j"], expect: { value: true } },
      { op: "get", args: ["j", 1], expect: { value: true } },
      { op: "get", args: ["j", 11], expect: { value: true } },
    ],
  }),

  defineScenario({
    id: "log/rolled-back-append-reuses-its-sequence",
    title: "an append whose transaction rolls back leaves no entry, and the next append gets its sequence",
    ports: ["log"],
    steps: [
      { op: "append", args: ["s", "kept"], expect: { value: true } },
      { op: "appendRolledBack", args: ["s", "rolled back"], expect: { value: true } },
      { op: "lastSequence", args: ["s"], expect: { value: true } },
      { op: "get", args: ["s", 2], expect: { value: true } },
      { op: "append", args: ["s", "next"], expect: { value: true } },
      { op: "list", args: ["s"], expect: { value: true } },
    ],
  }),

  defineScenario({
    id: "log/rolled-back-first-append",
    title: "a rolled-back first append leaves the stream empty, and the next append gets 1",
    ports: ["log"],
    steps: [
      { op: "appendRolledBack", args: ["fresh", { n: 1 }], expect: { value: true } },
      { op: "lastSequence", args: ["fresh"], expect: { value: true } },
      { op: "list", args: ["fresh"], expect: { value: true } },
      { op: "append", args: ["fresh", { n: 2 }], expect: { value: true } },
      { op: "get", args: ["fresh", 1], expect: { value: true } },
    ],
  }),

  defineScenario({
    id: "log/invalid-arguments",
    title: "unusable streams, sequences and bounds are refused and consume no sequence",
    ports: ["log"],
    steps: [
      { op: "append", args: ["", 1], expect: { throws: true } },
      { op: "lastSequence", args: [""], expect: { throws: true } },
      { op: "get", args: ["s", 0], expect: { throws: true } },
      { op: "get", args: ["s", -1], expect: { throws: true } },
      { op: "get", args: ["s", 1.5], expect: { throws: true } },
      { op: "get", args: ["s", "1"], expect: { throws: true } },
      { op: "get", args: ["s", 9007199254740992], expect: { throws: true } },
      { op: "list", args: ["s", { after: 0 }], expect: { throws: true } },
      { op: "list", args: ["s", { after: { generation: 0, sequence: 0 } }], expect: { throws: true } },
      { op: "list", args: ["s", { after: { generation: 1, sequence: -1 } }], expect: { throws: true } },
      { op: "list", args: ["s", { after: { generation: 1.5, sequence: 0 } }], expect: { throws: true } },
      { op: "list", args: ["s", { after: { generation: 9007199254740992, sequence: 0 } }], expect: { throws: true } },
      { op: "list", args: ["s", { after: { generation: 1 } }], expect: { throws: true } },
      { op: "list", args: ["s", { after: -1 }], expect: { throws: true } },
      { op: "list", args: ["s", { after: 0.5 }], expect: { throws: true } },
      { op: "list", args: ["s", { after: null }], expect: { throws: true } },
      { op: "list", args: ["s", { limit: -1 }], expect: { throws: true } },
      { op: "list", args: ["s", { limit: 2.5 }], expect: { throws: true } },
      { op: "list", args: ["s", { limit: null }], expect: { throws: true } },
      { op: "append", args: ["s", 1], expect: { value: true } },
    ],
  }),

  defineScenario({
    id: "log/refuses-unstorable-stream-names",
    title: "a stream name with U+0000 or a lone surrogate is refused by every operation, and a valid pair is a name",
    ports: ["log"],
    steps: [
      { op: "append", args: ["a\u0000b", 1], expect: { throws: true } },
      { op: "append", args: ["a\ud800b", 1], expect: { throws: true } },
      { op: "append", args: ["a\udc00", 1], expect: { throws: true } },
      { op: "get", args: ["a\u0000b", 1], expect: { throws: true } },
      { op: "list", args: ["a\ud800b"], expect: { throws: true } },
      { op: "lastSequence", args: ["a\u0000b"], expect: { throws: true } },
      { op: "lastCursor", args: ["a\ud800b"], expect: { throws: true } },
      { op: "deleteStream", args: ["a\u0000b"], expect: { throws: true } },
      { op: "append", args: ["a\ufffdb", "replacement character"], expect: { value: true } },
      { op: "append", args: ["😀", "a surrogate pair"], expect: { value: true } },
      { op: "lastSequence", args: ["a\ufffdb"], expect: { value: true } },
      { op: "lastSequence", args: ["😀"], expect: { value: true } },
      { op: "lastSequence", args: ["a"], expect: { value: true } },
    ],
  }),

  defineScenario({
    id: "log/lone-surrogates-in-records-survive",
    title: "a lone surrogate in a record string or key comes back as it was appended, not as U+FFFD",
    ports: ["log"],
    steps: [
      { op: "append", args: ["s", { v: "\ud800", "\udc00k": ["x\udbffy"] }], expect: { value: true } },
      { op: "get", args: ["s", 1], expect: { value: true } },
      { op: "list", args: ["s"], expect: { value: true } },
    ],
  }),
];
