import fs from "node:fs";
import path from "node:path";

const MARKER = "# Managed by DevHub: Paseo plugin CLI launcher.";
const quote = value => `'${String(value).replaceAll("'", "'\\''")}'`;

/** Plugins locate their installed files by calling Paseo on the daemon's PATH. */
export function installPaseoPluginCli({ root, home, node, toolsBin }) {
  const file = path.join(toolsBin, "paseo");
  const current = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
  if (current !== null && !current.startsWith(`#!/bin/sh\n${MARKER}\n`)) throw new Error("DevHub's tools/bin/paseo contains a launcher it doesn't own.");
  const cli = path.join(root, "node_modules", "@getpaseo", "cli", "bin", "paseo");
  const script = `#!/bin/sh\n${MARKER}\nPASEO_HOME=${quote(home)} exec ${quote(node)} ${quote(cli)} "$@"\n`;
  fs.mkdirSync(toolsBin, { recursive: true, mode: 0o700 });
  fs.writeFileSync(`${file}.next`, script, { mode: 0o700 });
  fs.chmodSync(`${file}.next`, 0o700);
  fs.renameSync(`${file}.next`, file);
  return file;
}
