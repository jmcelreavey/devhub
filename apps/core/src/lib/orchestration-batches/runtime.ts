import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execExternal } from "../exec-external";

export interface VerificationPackage { id: string; scripts: Record<string, string> }
export interface VerificationScript { name: string; command: string; packageId: string }
export type VerificationPackageResolver = (target: string, from: string) => VerificationPackage;
export type VerificationPackageManager = "npm" | "pnpm";

function declaredPackageManager(declared: string | undefined): VerificationPackageManager {
  if (!declared) return "npm";
  const match = /^(npm@\d+(?:\.\d+){0,2}|pnpm@\d+\.\d+\.\d+)(?:\+sha\d+\.[\da-f]+)?$/.exec(declared);
  if (!match) throw new Error(`Unsupported repository package manager ${declared}. Batch checks support declared npm and pnpm policies only; no alternative manager will be installed or substituted.`);
  return declared.startsWith("pnpm@") ? "pnpm" : "npm";
}

export function validatePackageManager(declared: string | undefined, actual: string, manager: VerificationPackageManager = "npm") {
  if (!declared) return;
  const expectedManager = declaredPackageManager(declared);
  const version = declared.slice(declared.indexOf("@") + 1).split("+")[0];
  if (manager !== expectedManager || (actual !== version && (version.split(".").length === 3 || !actual.startsWith(version + ".")))) throw new Error(`Installed ${manager} ${actual} does not match declared ${declared}.`);
}

export function repositoryVerificationScripts(scripts: Record<string, string>, localBuilds: boolean, instructions = "", resolvePackage?: VerificationPackageResolver, manager: VerificationPackageManager = "npm"): string[] {
  const candidates = ["ci", "verify", "test"].filter((name) => scripts[name]);
  const documented = candidates.filter((name) => new RegExp("\\b" + manager + " (?:run )?" + name + "\\b").test(instructions));
  const primary = (documented.length === 1 ? documented : candidates)[0];
  const commands = primary ? [primary] : [];
  let graph = verificationScriptGraph(scripts, commands, resolvePackage, manager);
  for (const script of ["lint", "typecheck", ...(localBuilds ? ["build"] : []), "docs:links"]) {
    if (scripts[script] && !graph.some((node) => node.packageId === "." && node.name === script)) {
      commands.push(script); graph = verificationScriptGraph(scripts, commands, resolvePackage, manager);
    }
  }
  if (!commands.length) throw new Error("No repository verification scripts found. Record a repository verification policy before continuing.");
  for (const { name, command } of graph) {
    if (/\b(?:npm-run-all|run-[ps])\b/.test(command)) throw new Error("Required script " + name + " has an unresolved executable target.");
    if (!localBuilds && (/(?:^|:)build(?:$|:)/.test(name) || /\b(?:vite|next|expo|eas|electron-builder)\s+(?:export|build|run:)|\b(?:xcodebuild|gradlew?|cmake|make)\b|\btsc\b(?![^;&|]*--noEmit)|\btsc\b[^;&|]*--noEmit(?:=|\s+)false\b/.test(command))) throw new Error("Required script " + name + " performs a local build while local builds are disabled.");
    if (/\beas\s+build\b/.test(command)) throw new Error("Cloud EAS builds are outside the local device/build grant.");
  }
  return commands;
}

/** One graph for grant policy and native leases, including package context and lifecycle hooks. */
export function verificationScriptGraph(scripts: Record<string, string>, roots: string[], resolvePackage?: VerificationPackageResolver, manager: VerificationPackageManager = "npm"): VerificationScript[] {
  const result = new Map<string, VerificationScript>();
  const visit = (pkg: VerificationPackage, name: string, lifecycle = true) => {
    const key = JSON.stringify([pkg.id, name]);
    if (result.has(key)) return;
    if (!pkg.scripts[name]) throw new Error("Required script " + pkg.id + ":" + name + " is missing.");
    const command = pkg.scripts[name];
    if (/[`]|\$\(|\$\{[^}]*npm[^}]*\}|\$(?:npm_execpath|NPM|PNPM|YARN)\b|\beval\s/i.test(command)) throw new Error("Required script " + name + " has a dynamic executable/package-manager target that cannot be assessed before execution.");
    const shellWords = (command.match(/(?:\\.|"[^"]*"|'[^']*'|[^\s"'\\;&|()])+/g) ?? []).map((word) => word.replace(/["']/g, "").replace(/\\(.)/g, "$1"));
    if (shellWords.some((word) => /^(?:cd|chdir|pushd|popd|sh|bash|zsh|dash|ksh)$/.test(path.basename(word)) || /\$(?:SHELL\b|\{SHELL[^}]*\})/.test(word)) || shellWords.some((word, index) => path.basename(word) === "env" && shellWords.slice(index + 1).some((option) => /^(?:--chdir(?:=|$)|-C|--split-string(?:=|$)|-S)/.test(option)))) throw new Error("Required script " + name + " has an unproved shell directory or nested shell context. Use an explicit npm --prefix/--workspace package target instead.");
    result.set(key, { name, command, packageId: pkg.id });
    if (lifecycle) for (const hook of ["pre" + name, "post" + name]) if (pkg.scripts[hook]) visit(pkg, hook, false);
    for (const match of command.matchAll(/\b(npm|pnpm|yarn)\s+([^;&|\n]+)/g)) {
      if (match[1] !== manager) throw new Error("Required script " + name + " invokes unsupported package manager " + match[1] + ".");
      const tokens = match[2].trim().split(/\s+/).map((token) => token.replace(/^["']|["']$/g, ""));
      const contexts: string[] = [];
      const positional: string[] = [];
      let workspaceRoot = false;
      for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i];
        if (token === "--") break;
        if (manager === "pnpm" && ["-w", "--workspace-root"].includes(token)) { workspaceRoot = true; continue; }
        const context = (manager === "npm" ? /^(?:-w|--workspace|--prefix)(?:=(.+))?$/ : /^(?:-C|--dir)(?:=(.+))?$/).exec(token);
        if (context) {
          const target = context[1] ?? tokens[++i];
          if (!target || !/^[\w@./-]+$/.test(target)) throw new Error("Required script " + name + " has an unresolved package context.");
          contexts.push(target); continue;
        }
        if (token.startsWith("-")) {
          if (!["-s", "--silent", "--if-present", "--ignore-scripts", "--no-audit", "--no-fund", "--loglevel=silent"].includes(token)) throw new Error("Required script " + name + " has an unresolved " + manager + " option/target: " + token + ".");
          continue;
        }
        positional.push(token);
      }
      const explicitRun = ["run", "run-script"].includes(positional[0]);
      if (explicitRun) positional.shift();
      const target = positional[0];
      if (!target || !/^[\w:-]+$/.test(target)) throw new Error("Required script " + name + " has a dynamic or unresolved script target.");
      if (!explicitRun && !["test", "start", "stop", "restart"].includes(target)) throw new Error("Required script " + name + " invokes unresolved " + manager + " " + target + ".");
      if (workspaceRoot && contexts.length) throw new Error("Required script " + name + " has an unresolved package context.");
      const packages = contexts.length ? contexts.map((context) => {
        if (!resolvePackage) throw new Error("Required script " + name + " has unresolved package context " + context + ".");
        return resolvePackage(context, pkg.id);
      }) : [workspaceRoot ? { id: ".", scripts } : pkg];
      for (const destination of packages) visit(destination, target);
    }
  };
  roots.forEach((name) => visit({ id: ".", scripts }, name));
  return [...result.values()];
}

export function repositoryPackageResolver(cwd: string, actualVersion?: string, manager: VerificationPackageManager = "npm"): VerificationPackageResolver {
  const root = fs.realpathSync(cwd);
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as { workspaces?: string[] };
  const known = new Map<string, string>();
  for (const relative of pkg.workspaces ?? []) {
    if (!/^[\w./-]+$/.test(relative)) continue;
    const file = path.join(root, relative, "package.json");
    if (!fs.existsSync(file)) continue;
    const item = JSON.parse(fs.readFileSync(file, "utf8")) as { name?: string };
    if (item.name) known.set(item.name, relative);
    known.set(relative, relative);
  }
  return (target, from) => {
    const directory = fs.realpathSync(path.resolve(root, known.get(target) ?? path.join(from, target)));
    if (directory !== root && !directory.startsWith(root + path.sep)) throw new Error("Verification package context escapes the owned checkout.");
    const item = JSON.parse(fs.readFileSync(path.join(directory, "package.json"), "utf8")) as { scripts?: Record<string, string>; packageManager?: string };
    if (item.packageManager) {
      if (!actualVersion) throw new Error("Resolve the installed " + manager + " version before checking package-manager policy in " + target + ".");
      validatePackageManager(item.packageManager, actualVersion, manager);
    }
    return { id: path.relative(root, directory) || ".", scripts: item.scripts ?? {} };
  };
}

/** Use installed Node launchers only; Corepack may use its populated cache, never download a manager. */
function packageManagerLauncher(manager: VerificationPackageManager, bin: string, cwd: string, envPath: string, declared?: string) {
  const root = fs.realpathSync(cwd);
  const find = (name: string) => {
    for (const directory of new Set([bin, ...envPath.split(path.delimiter)])) {
      if (!path.isAbsolute(directory)) continue;
      const file = path.join(directory, name);
      if (!fs.existsSync(file)) continue;
      const resolved = fs.realpathSync(file);
      if (resolved === root || resolved.startsWith(root + path.sep)) continue;
      if (!/\.(?:c?js|mjs)$/.test(resolved)) {
        const descriptor = fs.openSync(resolved, "r");
        const header = Buffer.alloc(200);
        try { fs.readSync(descriptor, header, 0, header.length, 0); }
        finally { fs.closeSync(descriptor); }
        if (!/^#![^\n]*\bnode\b/.test(header.toString("utf8"))) continue;
      }
      return resolved;
    }
  };
  if (manager === "npm") {
    const npm = path.join(bin, "npm");
    if (!fs.existsSync(npm)) throw new Error("The repository runtime has no npm executable.");
    return [fs.realpathSync(npm)];
  }
  const pnpm = find("pnpm");
  if (pnpm) return [pnpm];
  const corepack = find("corepack");
  if (corepack) return [corepack, declared ?? "pnpm"];
  throw new Error("The repository runtime has no installed pnpm Node launcher or Corepack. Install the declared pnpm version before verification.");
}

export async function repositoryRuntime(cwd: string) {
  const pinFile = [".nvmrc", ".node-version"].map((name) => path.join(cwd, name)).find((file) => fs.existsSync(file));
  const pin = pinFile ? fs.readFileSync(pinFile, "utf8").trim().replace(/^v/, "") : null;
  if (pin && !/^\d+(?:\.\d+){0,2}$/.test(pin)) throw new Error("Resolve the repository's concrete Node runtime before verification.");
  let node = process.execPath;
  if (pin && !process.versions.node.startsWith(pin + ".") && process.versions.node !== pin) {
    const versions = path.join(process.env.NVM_DIR ?? path.join(os.homedir(), ".nvm"), "versions", "node");
    const installed = fs.existsSync(versions) ? fs.readdirSync(versions).filter((name) => name.replace(/^v/, "") === pin || name.replace(/^v/, "").startsWith(pin + ".")).sort((a, b) => b.localeCompare(a, undefined, { numeric: true })) : [];
    if (!installed.length) throw new Error(`Install the repository's pinned Node ${pin}; verification cannot use the host runtime.`);
    node = path.join(versions, installed[0], "bin", "node");
  }
  const bin = path.dirname(node);
  const pkg = JSON.parse(fs.readFileSync(path.join(cwd, "package.json"), "utf8")) as { scripts?: Record<string, string>; packageManager?: string; engines?: { npm?: string } };
  const packageManager = declaredPackageManager(pkg.packageManager);
  // The packaged host runs with NODE_ENV=production; inherited, it puts Jest on React's production build and breaks act().
  const { NODE_ENV: _hostNodeEnv, ...hostEnv } = process.env;
  const env: NodeJS.ProcessEnv & { PATH: string } = { ...hostEnv, PATH: bin + path.delimiter + (process.env.PATH ?? "") };
  if (packageManager === "pnpm") Object.assign(env, { COREPACK_ENABLE_NETWORK: "0", COREPACK_ENABLE_AUTO_PIN: "0", COREPACK_DEFAULT_TO_LATEST: "0", COREPACK_ENV_FILE: "0", COREPACK_ENABLE_STRICT: "1", COREPACK_ENABLE_PROJECT_SPEC: "1", npm_config_manage_package_manager_versions: "false", npm_config_package_manager_strict_version: "true" });
  const packageManagerArgs = packageManagerLauncher(packageManager, bin, cwd, env.PATH, pkg.packageManager);
  const [nodeVersion, managerVersion] = await Promise.all([
    execExternal(node, ["--version"], { cwd, env, label: "batch:runtime" }),
    execExternal(node, [...packageManagerArgs, "--version"], { cwd, env, label: "batch:runtime" }),
  ]);
  const packageManagerVersion = managerVersion.stdout.trim();
  validatePackageManager(pkg.packageManager, packageManagerVersion, packageManager);
  const npmPin = pkg.packageManager?.match(/^npm@(\d+)/)?.[1] ?? pkg.engines?.npm?.match(/^(?:\^|~)?(\d+)(?:\.x|\.\d+)*$/)?.[1];
  if (packageManager === "npm" && npmPin && packageManagerVersion.split(".")[0] !== npmPin) throw new Error("The installed npm does not match the repository runtime policy.");
  const instructions = ["AGENTS.md", "CONTRIBUTING.md", "docs/contributing/testing.md"].map((name) => path.join(cwd, name)).filter((file) => fs.existsSync(file)).map((file) => fs.readFileSync(file, "utf8")).join("\n");
  return { node, packageManager, packageManagerArgs, packageManagerVersion, env, label: `Node ${nodeVersion.stdout.trim()} / ${packageManager} ${packageManagerVersion}`, scripts: pkg.scripts ?? {}, instructions };
}
