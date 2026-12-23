import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  openSync,
  renameSync,
  rmSync,
  unlinkSync,
} from "node:fs";
import { SqliteFormatError } from "../sql.js";
import type { SqliteDb, SqliteStatement } from "./sqlite-driver.js";

export interface BackupReader {
  prepare(sql: string): SqliteStatement;
  close(): void;
}
export function sqliteSnapshot(
  source: SqliteDb,
  destination: string,
  open: (path: string) => BackupReader,
): void {
  const databases = source.prepare("PRAGMA database_list").all() as {
    name: string;
    file: string;
  }[];
  const file = databases.find((db) => db.name === "main")?.file;
  if (!file)
    throw new SqliteFormatError(
      "unsupported-backup",
      "Migration backups require a local file database",
    );
  sqliteFileSnapshot(file, destination, open);
}

export function sqliteFileSnapshot(
  file: string,
  destination: string,
  open: (path: string) => BackupReader,
): void {
  // The copy takes this name until it is complete, so a process killed during the copy leaves
  // nothing at the destination that looks like a backup.
  const partial = `${destination}.${randomUUID()}.partial`;
  let reader: BackupReader | undefined;
  try {
    if (existsSync(destination))
      throw new Error(`file already exists: ${destination}`);
    closeSync(openSync(partial, "wx"));
    reader = open(file);
    reader.prepare("VACUUM main INTO ?").run(partial);
    flush(partial);
    publish(partial, destination);
  } catch (error) {
    throw new SqliteFormatError(
      "backup-failed",
      `Cannot create migration backup: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    reader?.close();
    try {
      rmSync(partial, { force: true });
    } catch {}
  }
}

// SQLite does not sync the output of VACUUM INTO.
function flush(path: string): void {
  const descriptor = openSync(path, "r+");
  try {
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

function publish(partial: string, destination: string): void {
  try {
    linkSync(partial, destination);
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw error;
  }
  // The file system has no hard links. Reserve the name, then replace only that reservation.
  closeSync(openSync(destination, "wx"));
  try {
    renameSync(partial, destination);
  } catch (error) {
    unlinkSync(destination);
    throw error;
  }
}
