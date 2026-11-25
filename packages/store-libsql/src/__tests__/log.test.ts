import { afterAll, beforeAll, describe } from "vitest";

import { asyncLogContract } from "../../../store/src/conformance/log-contract.js";
import {
  dropTables,
  fileTarget,
  runPrefix,
  sqldBinary,
  sqldTarget,
  startSqld,
  tursoConnection,
  tursoTarget,
  type Sqld,
  type Target,
} from "./targets.js";

function contract(target: Target): void {
  asyncLogContract(`libSQL ${target.name}`, {
    async open(writers) {
      const database = await target.fresh();
      const handles = [];
      for (let writer = 0; writer < writers; writer += 1) handles.push(await database.open());
      return { handles, close: () => database.dispose() };
    },
  });
}

describe("local file", { timeout: 60_000 }, () => contract(fileTarget()));

describe.runIf(sqldBinary)("sqld", { timeout: 120_000 }, () => {
  let server: Sqld;
  beforeAll(async () => {
    server = await startSqld(sqldBinary!);
  });
  afterAll(async () => {
    await server?.stop();
  });
  contract(sqldTarget(() => server));
});

describe.runIf(tursoConnection)("Turso", { timeout: 240_000 }, () => {
  afterAll(async () => {
    await dropTables(tursoConnection!, runPrefix);
  });
  contract(tursoTarget());
});
