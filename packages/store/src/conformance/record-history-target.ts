import type { AsyncStore, SyncStore } from "../types.js";
import type { JsonValue } from "../atomic.js";
import type { AsyncLogStore, LogStore } from "../log/types.js";
import type { AsyncStoreTransactions } from "../transaction-types.js";

/** The `changeRecordHistory` target op: one application record and its history
 *  stream change inside one transaction, which a failure after either write
 *  rolls back. Sync and async stores share it, so the awaits are harmless on a
 *  sync value. */
export function recordHistoryApi(
  kv: SyncStore | AsyncStore,
  log: LogStore | AsyncLogStore,
  transactions: AsyncStoreTransactions,
) {
  return {
    async changeRecordHistory(
      collection: string,
      id: string,
      stream: string,
      value: JsonValue,
      remove = false,
      failAfter = 0,
    ) {
      const rollback = new Error("rollback record and history");
      try {
        await transactions.transaction(async () => {
          if (remove) await kv.remove(collection, id);
          else await kv.put(collection, { id, value });
          if (failAfter === 1) throw rollback;
          if (remove) await log.deleteStream(stream);
          else await log.append(stream, value);
          if (failAfter === 2) throw rollback;
        });
      } catch (error) {
        if (error !== rollback) throw error;
      }
      return { record: await kv.getById(collection, id), history: await log.list(stream) };
    },
  };
}
