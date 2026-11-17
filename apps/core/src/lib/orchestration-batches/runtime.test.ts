import { expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { repositoryVerificationScripts, repositoryPackageResolver, validatePackageManager, verificationScriptGraph } from "./runtime";
import { nativeVerificationRequired } from "./native-work";

it("blocks unsupported managers, substitutions and mismatched declared versions before running checks", () => {
  for (const declared of ["pnpm@11", "pnpm@latest", "yarn@4.0.0", "npm@latest"]) expect(() => validatePackageManager(declared, "10.9.8")).toThrow("Unsupported repository package manager");
  expect(() => validatePackageManager("npm@10.9.9", "10.9.8")).toThrow("does not match");
  expect(() => validatePackageManager("npm@10.9.8", "10.9.8")).not.toThrow();
  expect(() => validatePackageManager("pnpm@11.21.0", "11.21.0", "pnpm")).not.toThrow();
  expect(() => validatePackageManager("pnpm@11.21.0+sha512.abcd", "11.21.0", "pnpm")).not.toThrow();
  for (const actual of ["11.21.1", "11.21.0.1"]) expect(() => validatePackageManager("pnpm@11.21.0", actual, "pnpm")).toThrow("does not match");
  expect(() => validatePackageManager("pnpm@11.21.0", "11.21.0", "npm")).toThrow("does not match");
  expect(() => validatePackageManager("npm@11.21.0", "11.21.0", "pnpm")).toThrow("does not match");
});

it("resolves pnpm directory targets while retaining manager, build and native boundaries", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-pnpm-policy-"));
  try {
    fs.mkdirSync(path.join(root, "apps/native"), { recursive: true });
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ packageManager: "pnpm@11.21.0" }));
    const file = path.join(root, "apps/native/package.json");
    const write = (packageManager: string) => fs.writeFileSync(file, JSON.stringify({ packageManager, scripts: { test: "vitest", pretest: "expo run:ios" } }));
    const resolve = repositoryPackageResolver(root, "11.21.0", "pnpm");
    write("pnpm@11.21.0");
    for (const ci of ["pnpm -C apps/native run test", "pnpm --dir=apps/native test"]) {
      const scripts = { ci };
      expect(() => repositoryVerificationScripts(scripts, false, "", resolve, "pnpm")).toThrow("local builds are disabled");
      const commands = repositoryVerificationScripts(scripts, true, "", resolve, "pnpm");
      expect(nativeVerificationRequired(verificationScriptGraph(scripts, commands, resolve, "pnpm"))).toBe(true);
    }
    for (const declared of ["pnpm@11.21.1", "npm@11.21.0"]) {
      write(declared);
      expect(() => repositoryVerificationScripts({ ci: "pnpm -C apps/native test" }, true, "", resolve, "pnpm")).toThrow("does not match");
    }
    expect(() => resolve("../outside", ".")).toThrow();
    for (const ci of ["pnpm -r test", "pnpm --filter '*' test", "pnpm install", "npm test", "yarn test"]) expect(() => repositoryVerificationScripts({ ci, test: "vitest" }, true, "", resolve, "pnpm")).toThrow();
    expect(repositoryVerificationScripts({ ci: "node ci.mjs", verify: "node verify.mjs" }, true, "Required: pnpm run verify", resolve, "pnpm")).toEqual(["verify"]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
it("refuses unproved shell directories in both build policy and native lease detection", () => {
  const resolve = () => ({ id: "packages/native", scripts: { test: "vitest", pretest: "xcodebuild" } });
  for (const ci of [
    "cd packages/native && npm test", "cd -- packages/native; npm test", "(cd packages/native && npm test)",
    "pushd packages/native && npm test; popd", "chdir packages/native && npm test", "command cd packages/native && npm test",
    "c''d packages/native && npm test", "\\cd packages/native && npm test", '"cd" packages/native && npm test',
    "env --chdir=packages/native npm test", "env -C packages/native npm test", "env -Cpackages/native npm test",
    "sh -c 'cd packages/native && npm test'", "bash -lc 'npm test'", "env -S 'npm test'", "$SHELL -c 'npm test'", "${SHELL:-sh} -c 'npm test'",
  ]) {
    const scripts = { ci, test: "vitest" };
    for (const builds of [false, true]) expect(() => repositoryVerificationScripts(scripts, builds, "", resolve), ci).toThrow("unproved shell");
    expect(() => verificationScriptGraph(scripts, ["ci"], resolve), ci).toThrow("unproved shell");
  }
  const scripts = { ci: "npm --prefix packages/native test" };
  expect(() => repositoryVerificationScripts(scripts, false, "", resolve)).toThrow("local builds are disabled");
  expect(nativeVerificationRequired(verificationScriptGraph(scripts, repositoryVerificationScripts(scripts, true, "", resolve), resolve))).toBe(true);
});
it("checks a selected workspace's declared package manager against the actual runtime", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-workspace-policy-"));
  try {
    fs.mkdirSync(path.join(root, "apps/ui"), { recursive: true });
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ workspaces: ["apps/ui"] }));
    const write = (packageManager: string) => fs.writeFileSync(path.join(root, "apps/ui/package.json"), JSON.stringify({ name: "fixture-ui", packageManager, scripts: { test: "vitest" } }));
    const resolve = repositoryPackageResolver(root, "10.9.8");
    for (const policy of ["pnpm@9.0.0", "npm@10.9.9"]) { write(policy); expect(() => repositoryVerificationScripts({ ci: "npm test -w apps/ui" }, false, "", resolve)).toThrow(); }
    write("npm@10.9.8"); expect(repositoryVerificationScripts({ ci: "npm test -w apps/ui" }, false, "", resolve)).toEqual(["ci"]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

it("honours a repository ci gate without substituting test or repeating its covered commands", () => {
  const scripts = { ci: "npm run lint && npm run typecheck && npm test", test: "vitest run", lint: "eslint", typecheck: "tsc --noEmit", build: "vite build", "docs:links": "node docs-links.mjs" };
  expect(repositoryVerificationScripts(scripts, true, "Required checks: npm run ci")).toEqual(["ci", "build", "docs:links"]);
  expect(repositoryVerificationScripts({ ci: "node checks.mjs" }, true)).toEqual(["ci"]);
  expect(repositoryVerificationScripts({ verify: "npm test", test: "vitest", lint: "eslint" }, false)).toEqual(["verify", "lint"]);
});
it("cannot hide builds or native work behind npm options, lifecycle hooks or package contexts", () => {
  for (const ci of ["npm run compile", "npm --silent run compile", "npm -s run compile", "npm run --silent compile"]) expect(() => repositoryVerificationScripts({ ci, compile: "vite build" }, false)).toThrow("local builds are disabled");
  expect(() => repositoryVerificationScripts({ ci: "npm -s run native-check", "native-check": "expo run:ios" }, false)).toThrow("local builds are disabled");
  expect(() => repositoryVerificationScripts({ ci: "node checks.mjs", preci: "vite build" }, false)).toThrow("local builds are disabled");
  expect(() => repositoryVerificationScripts({ ci: "tsc --noEmit false" }, false)).toThrow("local builds are disabled");
  for (const ci of ['${NPM:-npm} run compile', 'node "$npm_execpath" run compile', '$(which npm) run compile']) expect(() => repositoryVerificationScripts({ ci, compile: "vite build" }, false)).toThrow("dynamic executable");
  expect(() => repositoryVerificationScripts({ ci: "npm run check --prefix packages/native", check: "vitest" }, false)).toThrow("package context");
  const resolve = (id: string) => ({ id, scripts: { test: "vitest", pretest: "expo run:ios" } });
  for (const ci of ["npm run test -w apps/ui", "npm --workspace=apps/ui test", "npm run test --prefix packages/native"]) expect(() => repositoryVerificationScripts({ ci, test: "vitest" }, false, "", resolve)).toThrow("local builds are disabled");
  expect(repositoryVerificationScripts({ ci: "npm run test -w apps/ui", test: "vite build" }, false, "", (id) => ({ id, scripts: { test: "vitest" } }))).toEqual(["ci"]);
  expect(() => repositoryVerificationScripts({ build: "eas build --platform ios" }, true)).toThrow("outside the local");
});
