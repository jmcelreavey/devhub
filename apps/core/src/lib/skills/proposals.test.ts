import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createAgentRun, newAgentRunId, updateAgentRunStatus, type AgentRun } from "../agent-runs/store";
import {
  autoApplyProposalsForRun,
  createSkillProposal,
  decideSkillProposal,
  listSkillProposalAudit,
  listSkillProposals,
  proposalAddsSecrets,
  proposalIsDuplicateOf,
  readSkillProposal,
  skillProposalAuditPath,
  skillRevision,
} from "./proposals";

let root: string, file: string, run: AgentRun;
const original = "# Useful skill\n\nFollow the existing repository conventions.\n";
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-skill-proposals-"));
  for (const [key, value] of Object.entries({ HOME: root, REPO_ROOT: root, DEVHUB_RESOURCE_ROOT: root, DEVHUB_APP_DATA: root, DEVHUB_AGENT_RUNS_DIR: path.join(root, "runs"), DEVHUB_STORAGE_SQLITE: "0", DEVHUB_DESKTOP: "0", AI_TOOLS_SYNC: "0" })) vi.stubEnv(key, value);
  file = path.join(root, "skills/shared/example/SKILL.md");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, original);
  run = createAgentRun({ id: newAgentRunId(), runtime: "generation", provider: "api", providerLabel: "API", bin: "generation", args: [], format: "text", cwd: root, title: "Fix a shipped regression PTF-5510", prompt: "Fix the parser", depth: 0, createdAt: Date.now() });
  run = updateAgentRunStatus(run, { state: "running", ownerPid: process.pid });
});
afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });
async function appliedAfterSuccess(id: string, state: "succeeded" | "completed" = "succeeded") {
  updateAgentRunStatus(run, { state, finishedAt: Date.now() });
  await autoApplyProposalsForRun(run.spec.id);
  return readSkillProposal(id);
}
const input = () => ({ skill: "example", baseRevision: skillRevision(original), runId: run.spec.id, reason: "Document the parser edge case found in this run.", evidence: "The parser failed on an empty trailing record; the regression now passes.", content: `${original}\nCheck empty trailing records before parsing.` });

it("leaves an in-run proposal pending until the run succeeds, then auto-applies it", async () => {
  const proposal = await createSkillProposal(input());
  expect(listSkillProposals()[0]).toMatchObject({ waiting: true, stale: false, status: "pending" });
  await expect(decideSkillProposal(proposal.id, "accept", proposal.baseRevision)).rejects.toThrow("finish successfully");
  expect(fs.readFileSync(file, "utf8")).toBe(original);
  const applied = await appliedAfterSuccess(proposal.id);
  expect(applied).toMatchObject({ id: proposal.id, status: "accepted", appliedBy: "auto" });
  expect(fs.readFileSync(file, "utf8")).toBe(proposal.after);
  expect(await decideSkillProposal(proposal.id, "accept", proposal.baseRevision)).toEqual(applied);
  expect(listSkillProposalAudit().some(entry => entry.proposalId === proposal.id && entry.action === "applied" && entry.taskOrPr === "PTF-5510")).toBe(true);
});

it("auto-applies a proposal when the source run finishes successfully, including Paseo completed", async () => {
  const proposal = await createSkillProposal(input());
  expect(fs.readFileSync(file, "utf8")).toBe(original);
  const applied = await appliedAfterSuccess(proposal.id, "completed");
  expect(applied).toMatchObject({ id: proposal.id, status: "accepted", appliedBy: "auto" });
  expect(fs.readFileSync(file, "utf8")).toBe(proposal.after);
  expect(listSkillProposals()[0]).toMatchObject({ status: "accepted", appliedBy: "auto" });
  expect(await autoApplyProposalsForRun(run.spec.id)).toEqual([]);
  const audit = listSkillProposalAudit();
  expect(audit).toHaveLength(1);
  expect(audit[0]).toMatchObject({ action: "applied", proposalId: proposal.id, skill: "example", runId: run.spec.id, appliedBy: "auto" });
  expect(audit[0].before).toBe(original);
  expect(audit[0].after).toBe(proposal.after);
  expect(fs.existsSync(skillProposalAuditPath())).toBe(true);
});

it("auto-applies immediately when a successful run files a proposal", async () => {
  updateAgentRunStatus(run, { state: "succeeded", finishedAt: Date.now() });
  const proposal = await createSkillProposal(input());
  expect(proposal).toMatchObject({ status: "accepted", appliedBy: "auto" });
  expect(fs.readFileSync(file, "utf8")).toBe(proposal.after);
});

it("never applies proposals from failed or cancelled runs", async () => {
  const proposal = await createSkillProposal(input());
  updateAgentRunStatus(run, { state: "failed", finishedAt: Date.now() });
  expect(listSkillProposals()[0].unavailable).toMatch(/finish successfully/);
  await expect(decideSkillProposal(proposal.id, "accept", proposal.baseRevision)).rejects.toThrow("finish successfully");
  expect(fs.readFileSync(file, "utf8")).toBe(original);
  expect(await autoApplyProposalsForRun(run.spec.id)).toEqual([]);
  expect((await decideSkillProposal(proposal.id, "reject", proposal.baseRevision)).status).toBe("rejected");
});

it("records a rejected auto-apply when the skill changed, and does not overwrite it", async () => {
  const proposal = await createSkillProposal(input());
  fs.writeFileSync(file, "A newer human edit.\n");
  const result = await appliedAfterSuccess(proposal.id);
  expect(result).toMatchObject({ status: "rejected", appliedBy: "auto" });
  expect(result.rejectionReason).toMatch(/Nothing was overwritten/);
  expect(fs.readFileSync(file, "utf8")).toBe("A newer human edit.\n");
  expect(listSkillProposalAudit()[0]).toMatchObject({ action: "rejected", proposalId: proposal.id, rejectionReason: result.rejectionReason });
});

it("rejects a proposal that only repeats guidance already in the skill", async () => {
  const content = `${original}\nCheck empty trailing records before parsing.\n`;
  fs.writeFileSync(file, content);
  updateAgentRunStatus(run, { state: "succeeded", finishedAt: Date.now() });
  await expect(createSkillProposal({ ...input(), baseRevision: skillRevision(content), content: `${content}\nCheck empty trailing records before parsing.\n` })).rejects.toThrow(/already contains|does not change/);
  expect(proposalIsDuplicateOf(content, original, `${original}\nCheck empty trailing records before parsing.\n`)).toBe(true);
});

it("refuses a proposal that adds secrets or credentials", async () => {
  const webhook = `https://hooks.slack.com/services/${"T".repeat(9)}/${"B".repeat(9)}/${"x".repeat(24)}`;
  const secret = `${original}\nSet SLACK_WEBHOOK_URL="${webhook}".\n`;
  expect(proposalAddsSecrets(original, secret)).toBe(true);
  updateAgentRunStatus(run, { state: "succeeded", finishedAt: Date.now() });
  await expect(createSkillProposal({ ...input(), content: secret })).rejects.toThrow(/secret or credential/);
  expect(fs.readFileSync(file, "utf8")).toBe(original);
  expect(listSkillProposalAudit()).toEqual([]);
});

it("reverts an auto-applied proposal from the audit log and refuses a second revert after a later edit", async () => {
  updateAgentRunStatus(run, { state: "succeeded", finishedAt: Date.now() });
  const proposal = await createSkillProposal(input());
  const reverted = await decideSkillProposal(proposal.id, "revert");
  expect(reverted.revertedAt).toBeTruthy();
  expect(fs.readFileSync(file, "utf8")).toBe(original);
  expect(listSkillProposalAudit().map(entry => entry.action)).toEqual(["applied", "reverted"]);
  await expect(decideSkillProposal(proposal.id, "revert")).rejects.toThrow(/already been reverted/);
  const again = await createSkillProposal({ ...input(), baseRevision: skillRevision(original) });
  expect(again.status).toBe("accepted");
  fs.writeFileSync(file, "A later human edit.\n");
  await expect(decideSkillProposal(again.id, "revert")).rejects.toThrow(/changed after this application/);
  expect(fs.readFileSync(file, "utf8")).toBe("A later human edit.\n");
});

it("refuses a source symlink outside shared skills", async () => {
  const outside = path.join(root, "private.md");
  fs.writeFileSync(outside, original);
  fs.unlinkSync(file); fs.symlinkSync(outside, file);
  await expect(createSkillProposal(input())).rejects.toThrow("inside skills/shared");
  expect(fs.readFileSync(outside, "utf8")).toBe(original);
});
