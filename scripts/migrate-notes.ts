import path from "node:path";
import { migrateNotes } from "../packages/shared/vault/migrate-notes.ts";

const args = process.argv.slice(2);
const root = args.find((arg) => !arg.startsWith("--"));
if (!root || args.some((arg) => arg.startsWith("--") && arg !== "--apply")) {
  throw new Error("Usage: tsx scripts/migrate-notes.ts <notes-directory> [--apply]");
}
void migrateNotes(path.resolve(root), args.includes("--apply")).then((report) => {
  console.log(JSON.stringify(report, null, 2));
}).catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
