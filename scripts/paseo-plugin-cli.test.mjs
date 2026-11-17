import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { installPaseoPluginCli } from "./paseo-plugin-cli.mjs";

test("plugin CLI uses the managed home and preserves arguments through shell metacharacters", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "paseo ' $() "));
  try {
    const cli = path.join(root, "node_modules", "@getpaseo", "cli", "bin", "paseo");
    fs.mkdirSync(path.dirname(cli), { recursive: true });
    fs.writeFileSync(cli, "console.log(JSON.stringify({home:process.env.PASEO_HOME,args:process.argv.slice(2)}))");
    const home = path.join(root, "home ' $HOME");
    const file = installPaseoPluginCli({ root, home, node: process.execPath, toolsBin: path.join(root, "bin") });
    const result = spawnSync(file, ["plugin", "ls", "a ' $HOME"], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { home, args: ["plugin", "ls", "a ' $HOME"] });
    fs.writeFileSync(file, "foreign launcher");
    assert.throws(() => installPaseoPluginCli({ root, home, node: process.execPath, toolsBin: path.dirname(file) }), /doesn't own/);
    assert.equal(fs.readFileSync(file, "utf8"), "foreign launcher");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
