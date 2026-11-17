import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { listGithubRepos } from "./index";

const fixtures: string[] = [];

afterEach(() => {
  vi.unstubAllEnvs();
  for (const fixture of fixtures.splice(0)) fs.rmSync(fixture, { recursive: true, force: true });
});

it("searches only accessible repos, shares the listing and refreshes local matches", async () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-github-search-"));
  fixtures.push(fixture);
  const bin = path.join(fixture, "bin");
  const scanDir = path.join(fixture, "repos");
  const localRepo = path.join(scanDir, "local-spriteforge");
  const calls = path.join(fixture, "calls");
  const accessibleRepos = [
    { fullName: "fixture/spriteforge", description: null, isPrivate: true },
    { fullName: "shared/spriteforge-web", description: null, isPrivate: false },
    { fullName: "organisation/ui-kit", description: "SpriteForge components", isPrivate: true },
    { fullName: "fixture/unrelated", description: null, isPrivate: false },
    ...Array.from({ length: 96 }, (_, index) => ({
      fullName: `fixture/other-${index}`,
      description: null,
      isPrivate: false,
    })),
    { fullName: "organisation/spriteforge-addon", description: null, isPrivate: true },
  ].map((repo) => ({
    ...repo,
    name: repo.fullName.split("/")[1],
    owner: repo.fullName.split("/")[0],
    url: `https://github.com/${repo.fullName}`,
    defaultBranch: "main",
  }));
  const publicRepo = {
    ...accessibleRepos[0],
    fullName: "stranger/spriteforge",
    owner: "stranger",
    url: "https://github.com/stranger/spriteforge",
    isPrivate: false,
  };
  fs.mkdirSync(bin);
  fs.mkdirSync(path.join(localRepo, ".git"), { recursive: true });
  fs.writeFileSync(path.join(localRepo, ".git", "config"), "[remote \"origin\"]\n  url = https://github.com/fixture/spriteforge.git\n");
  fs.writeFileSync(path.join(bin, "gh"), `#!/usr/bin/env node
const fs = require("node:fs");
fs.appendFileSync(process.env.GH_FIXTURE_CALLS, process.argv.slice(2).join(" ") + "\\n");
const endpoint = process.argv.find((arg) => arg.startsWith("/user/repos?"));
const page = endpoint ? Number(new URL(endpoint, "https://api.github.com").searchParams.get("page") || "1") : 1;
const accessible = ${JSON.stringify(accessibleRepos)};
const repos = endpoint
  ? (process.argv.includes("--paginate") ? accessible : accessible.slice((page - 1) * 100, page * 100))
  : [${JSON.stringify(publicRepo)}];
for (const repo of repos) console.log(JSON.stringify(repo));
`, { mode: 0o755 });
  vi.stubEnv("PATH", `${bin}${path.delimiter}${process.env.PATH ?? ""}`);
  vi.stubEnv("DEVHUB_REPOS_DIR", scanDir);
  vi.stubEnv("GH_FIXTURE_CALLS", calls);

  expect(await listGithubRepos(" ")).toEqual([]);
  expect(fs.existsSync(calls)).toBe(false);
  const [first, concurrent] = await Promise.all([
    listGithubRepos("  SpRiTeFoRgE  "),
    listGithubRepos("SHARED/"),
  ]);
  expect(first).toEqual([
    expect.objectContaining({ fullName: "fixture/spriteforge", localRepoName: "local-spriteforge" }),
    expect.objectContaining({ fullName: "organisation/ui-kit", localRepoName: null }),
    expect.objectContaining({ fullName: "organisation/spriteforge-addon", localRepoName: null }),
    expect.objectContaining({ fullName: "shared/spriteforge-web", localRepoName: null }),
  ]);
  expect(concurrent).toEqual([expect.objectContaining({ fullName: "shared/spriteforge-web" })]);
  expect(await listGithubRepos("no-match")).toEqual([]);
  const commands = fs.readFileSync(calls, "utf8").trim().split("\n");
  expect(commands.length).toBeGreaterThan(0);
  expect(new Set(commands).size).toBe(commands.length);
  for (const command of commands) {
    expect(command).toContain("/user/repos?per_page=100&affiliation=owner,collaborator,organization_member");
  }

  fs.rmSync(localRepo, { recursive: true });
  expect((await listGithubRepos("fixture/spriteforge"))[0].localRepoName).toBeNull();
  expect(fs.readFileSync(calls, "utf8").trim().split("\n")).toHaveLength(commands.length);
});
