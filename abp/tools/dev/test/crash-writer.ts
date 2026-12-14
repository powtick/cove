// Appends raw records to a database file until it is killed, saying after
// each one that it was stored. Run by sqlite.test.ts, which kills it.
import { Database } from "bun:sqlite";

import { SqliteStore } from "../src/store/index.js";

const store = new SqliteStore(new Database(process.argv[2]!));
for (let seq = 1; ; seq++) {
  await store.appendRaw("s1", { seq, channel: "transcript", data: { text: `line ${seq}` } });
  process.stdout.write(`stored ${seq}\n`);
}
