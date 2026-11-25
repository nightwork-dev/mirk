import type { AsyncLogStore } from "../log/types.js";
import type { JsonValue } from "../atomic.js";
import type { AsyncStoreTransactions } from "../transaction-types.js";

const LOG_METHODS = ["append", "get", "list", "lastSequence", "lastCursor", "deleteStream"] as const;

/** The log target for an async adapter: the port's methods, plus
 *  `appendRolledBack` and `deleteRolledBack`, which change a stream inside the
 *  adapter's own transaction, roll that transaction back, and return what the
 *  call returned. The sync backends build the same ops over their own
 *  transaction in `backends.ts`. */
export function asyncLogApi(
  log: AsyncLogStore,
  transactions: AsyncStoreTransactions,
): Record<string, unknown> {
  const rolledBack = async <T>(work: () => Promise<T>): Promise<T | undefined> => {
    const rollback = new Error("roll back");
    let result: T | undefined;
    try {
      await transactions.transaction(async () => {
        result = await work();
        throw rollback;
      });
    } catch (error) {
      if (error !== rollback) throw error;
    }
    return result;
  };
  const api: Record<string, unknown> = {};
  for (const name of LOG_METHODS) {
    api[name] = (...args: unknown[]) => (log[name] as (...a: unknown[]) => unknown).apply(log, args);
  }
  api.appendRolledBack = (stream: string, record: JsonValue) =>
    rolledBack(() => log.append(stream, record));
  api.deleteRolledBack = (stream: string, record?: JsonValue) =>
    rolledBack(async () => {
      const removed = await log.deleteStream(stream);
      if (record !== undefined) await log.append(stream, record);
      return removed;
    });
  return api;
}
