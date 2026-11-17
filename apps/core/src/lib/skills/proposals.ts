import { skillsProposeUpdateBodyInput } from "../../../../../packages/shared/actions/workspace";
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { getResourceRoot } from "../desktop/runtime-paths";
import { profileStateDir } from "../../../../../packages/shared/storage/profile-state";
import { resolveSkillForRead } from "./catalog";
import { devhubSharedSkillsDir, READ_ONLY_UPSTREAM_SKILL_ERROR } from "./shared";
import { readAgentRun } from "../agent-runs/store";
import { withPluginMutationLock } from "../plugins/lock";
import { writeAtomicNow } from "../atomic-write";
import { isAiToolsSyncEnabled } from "../ai/tools-skills";
import { syncSkills } from "../sync/skills";

export const proposalInput = skillsProposeUpdateBodyInput;
const proposalSchema = proposalInput.omit({ content: true, runId: true }).extend({
  id: z.string().uuid(), createdAt: z.string(), before: z.string(), after: z.string(),
  file: z.string(), status: z.enum(["pending", "accepted", "rejected"]), decidedAt: z.string().optional(),
  appliedBy: z.enum(["auto", "review"]).optional(),
  rejectionReason: z.string().optional(),
  revertedAt: z.string().optional(),
  run: z.object({ id: z.string(), title: z.string(), finishedAt: z.number().optional() }),
});
export type SkillProposal = z.infer<typeof proposalSchema>;
export class SkillProposalError extends Error {
  constructor(message: string, public status = 409) { super(message); }
}
export const skillRevision = (content: string) => createHash("sha256").update(content).digest("hex");
const store = () => path.join(profileStateDir(), "skill-proposals");
const auditFile = () => path.join(profileStateDir(), "skill-proposal-audit", "audit.jsonl");

const SECRET_PATTERNS: RegExp[] = [
  /-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/,
  /hooks\.slack\.com\/services\/[A-Z0-9]+\/[A-Z0-9]+\/[A-Za-z0-9]+/,
  /ghp_[A-Za-z0-9]{20,}/,
  /github_pat_[A-Za-z0-9_]{20,}/,
  /xox[baprs]-[A-Za-z0-9-]{10,}/,
  /sk_live_[0-9a-zA-Z]{16,}/,
  /AKIA[0-9A-Z]{16}/,
  /(?:api[_-]?key|secret|token|password|credential)\s*[:=]\s*['"][^'"]{12,}['"]/i,
];

const auditSchema = z.object({
  id: z.string().uuid(),
  at: z.string(),
  action: z.enum(["applied", "rejected", "reverted"]),
  proposalId: z.string().uuid(),
  skill: z.string(),
  skillPath: z.string(),
  runId: z.string(),
  runTitle: z.string(),
  taskOrPr: z.string().optional(),
  reason: z.string(),
  evidence: z.string(),
  before: z.string(),
  after: z.string(),
  appliedBy: z.enum(["auto", "review"]).optional(),
  rejectionReason: z.string().optional(),
  reverts: z.string().uuid().optional(),
});
export type SkillProposalAuditEntry = z.infer<typeof auditSchema>;

export function runSucceededForSkillProposal(run: { status: { state: string; finishedAt?: number } } | null | undefined): boolean {
  const state = run?.status.state;
  return Boolean(run?.status.finishedAt && (state === "succeeded" || state === "completed"));
}

export function addedSkillLines(before: string, after: string): string[] {
  const prior = new Set(before.split(/\r?\n/).map(line => line.trim()).filter(Boolean));
  const seen = new Set<string>();
  const added: string[] = [];
  for (const line of after.split(/\r?\n/).map(line => line.trim()).filter(Boolean)) {
    if (prior.has(line) || seen.has(line)) continue;
    seen.add(line);
    added.push(line);
  }
  return added;
}

export function proposalAddsSecrets(before: string, after: string): boolean {
  return SECRET_PATTERNS.some(pattern => pattern.test(after) && !pattern.test(before));
}

export function proposalIsDuplicateOf(current: string, before: string, after: string): boolean {
  if (current.trim() === after.trim()) return true;
  const added = addedSkillLines(before, after);
  const removed = addedSkillLines(after, before);
  if (added.length === 0 && removed.length === 0) return true;
  return added.every(line => current.includes(line)) && removed.every(line => !current.includes(line));
}

function editableSkill(name: string) {
  const skill = resolveSkillForRead(getResourceRoot(), name);
  if (!skill) throw new SkillProposalError("Skill no longer exists.", 404);
  if (skill.readOnly || skill.source !== "devhub") throw new SkillProposalError(READ_ONLY_UPSTREAM_SKILL_ERROR, 403);
  const file = fs.realpathSync(skill.file), shared = fs.realpathSync(devhubSharedSkillsDir(getResourceRoot()));
  if (path.relative(shared, file).startsWith("..") || path.isAbsolute(path.relative(shared, file)) || fs.lstatSync(skill.file).isSymbolicLink()) throw new SkillProposalError("Skill source must be inside skills/shared.", 403);
  const relative = path.relative(getResourceRoot(), file).split(path.sep).join("/");
  if (relative.startsWith("skills/vendor/")) throw new SkillProposalError("Vendored skills cannot be updated from a proposal.", 403);
  if (fs.statSync(file).size > 100_000) throw new SkillProposalError("This skill is too large for a proposal.", 400);
  return { file, content: fs.readFileSync(file, "utf8") };
}
function proposalFile(id: string) {
  if (!z.string().uuid().safeParse(id).success) throw new SkillProposalError("Invalid proposal.", 400);
  return path.join(store(), id + ".json");
}
export function readSkillProposal(id: string): SkillProposal {
  try { return proposalSchema.parse(JSON.parse(fs.readFileSync(proposalFile(id), "utf8"))); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new SkillProposalError("Proposal no longer exists.", 404);
    throw error;
  }
}
export interface SkillProposalSummary extends Omit<SkillProposal, "before" | "after" | "file" | "evidence"> { stale: boolean; waiting?: boolean; unavailable?: string }
export function listSkillProposals(): SkillProposalSummary[] {
  if (!fs.existsSync(store())) return [];
  return fs.readdirSync(store()).filter(name => /^[a-f0-9-]{36}\.json$/.test(name)).sort().map(name => {
    const saved = readSkillProposal(name.slice(0, -5));
    const { file } = saved;
    const proposal = { id: saved.id, skill: saved.skill, baseRevision: saved.baseRevision,
      reason: saved.reason, createdAt: saved.createdAt, status: saved.status,
      decidedAt: saved.decidedAt, appliedBy: saved.appliedBy, rejectionReason: saved.rejectionReason,
      revertedAt: saved.revertedAt, run: saved.run };
    try {
      const current = editableSkill(proposal.skill);
      const stale = current.file !== file || skillRevision(current.content) !== proposal.baseRevision;
      if (proposal.status !== "pending") return { ...proposal, stale };
      const run = readAgentRun(proposal.run.id);
      const waiting = run?.status.state === "running";
      const successful = runSucceededForSkillProposal(run);
      return { ...proposal, stale, waiting, ...(!waiting && !successful ? { unavailable: "The source run must finish successfully before this proposal can be accepted." } : {}) };
    } catch (error) { return { ...proposal, stale: true, unavailable: error instanceof Error ? error.message : "Skill unavailable." }; }
  }).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 100);
}

function taskOrPrForRun(runId: string, title: string): string | undefined {
  const run = readAgentRun(runId);
  const taskId = run?.spec.activity?.taskId?.trim();
  if (taskId) return taskId;
  const match = title.match(/\b(?:PTF|PR)[- ]?\d+\b/i) ?? title.match(/\b#\d+\b/);
  return match?.[0];
}

function appendAudit(entry: SkillProposalAuditEntry) {
  const file = auditFile();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.appendFileSync(file, JSON.stringify(auditSchema.parse(entry)) + "\n", { mode: 0o600 });
}

export function skillProposalAuditPath(): string {
  return auditFile();
}

export function listSkillProposalAudit(): SkillProposalAuditEntry[] {
  const file = auditFile();
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8").split(/\r?\n/).flatMap((line, index) => {
    if (!line.trim()) return [];
    const parsed = auditSchema.safeParse(JSON.parse(line));
    if (!parsed.success) throw new SkillProposalError(`Invalid audit log entry at line ${index + 1}.`, 500);
    return [parsed.data];
  });
}

function auditForProposal(proposal: SkillProposal, action: SkillProposalAuditEntry["action"], extras: Partial<SkillProposalAuditEntry> = {}): SkillProposalAuditEntry {
  return auditSchema.parse({
    id: randomUUID(),
    at: new Date().toISOString(),
    action,
    proposalId: proposal.id,
    skill: proposal.skill,
    skillPath: proposal.file,
    runId: proposal.run.id,
    runTitle: proposal.run.title,
    taskOrPr: taskOrPrForRun(proposal.run.id, proposal.run.title),
    reason: proposal.reason,
    evidence: proposal.evidence,
    before: proposal.before,
    after: proposal.after,
    appliedBy: proposal.appliedBy,
    ...extras,
  });
}

async function syncAppliedSkills(): Promise<void> {
  if (!isAiToolsSyncEnabled()) return;
  await syncSkills({ emit: () => undefined, repoRoot: getResourceRoot(), refreshAiTools: false, prune: false });
}

type ApplyAttempt = { ok: true } | { ok: false; reason: string };

async function writeProposalContent(proposal: SkillProposal): Promise<ApplyAttempt> {
  const current = editableSkill(proposal.skill);
  if (current.file !== proposal.file) return { ok: false, reason: "Skill ownership changed. Propose a new update in its source repository." };
  if (proposalAddsSecrets(proposal.before, proposal.after)) return { ok: false, reason: "The proposal adds secret or credential material, so it was not applied." };
  const currentRevision = skillRevision(current.content);
  if (currentRevision === skillRevision(proposal.after)) return { ok: true };
  if (currentRevision !== proposal.baseRevision) return { ok: false, reason: "The skill changed after this proposal. Nothing was overwritten; propose a fresh update." };
  if (proposalIsDuplicateOf(current.content, proposal.before, proposal.after)) return { ok: false, reason: "The skill already contains this guidance." };
  writeAtomicNow(current.file, proposal.after);
  await syncAppliedSkills();
  return { ok: true };
}

function saveProposal(proposal: SkillProposal): SkillProposal {
  writeAtomicNow(proposalFile(proposal.id), JSON.stringify(proposal));
  return proposal;
}

async function finalizeAutoApply(proposal: SkillProposal): Promise<SkillProposal> {
  const attempt = await writeProposalContent(proposal);
  if (attempt.ok) {
    const result: SkillProposal = { ...proposal, status: "accepted", appliedBy: "auto", decidedAt: new Date().toISOString() };
    appendAudit(auditForProposal(result, "applied", { appliedBy: "auto" }));
    return saveProposal(result);
  }
  const result: SkillProposal = { ...proposal, status: "rejected", appliedBy: "auto", decidedAt: new Date().toISOString(), rejectionReason: attempt.reason };
  appendAudit(auditForProposal(result, "rejected", { appliedBy: "auto", rejectionReason: attempt.reason, before: proposal.before, after: proposal.after }));
  return saveProposal(result);
}

export async function createSkillProposal(raw: unknown): Promise<SkillProposal> {
  const input = proposalInput.parse(raw);
  return withPluginMutationLock(store(), async () => {
    const skill = editableSkill(input.skill);
    if (skillRevision(skill.content) !== input.baseRevision) throw new SkillProposalError("The skill changed. Read it again before proposing an update.");
    if (skill.content.trim() === input.content.trim()) throw new SkillProposalError("The proposal does not change the skill.", 400);
    if (proposalAddsSecrets(skill.content, input.content + "\n")) throw new SkillProposalError("The proposal adds secret or credential material, so it was not applied.", 400);
    const run = readAgentRun(input.runId);
    if (!run || (run.status.state !== "running" && !runSucceededForSkillProposal(run))) throw new SkillProposalError("Cite a running or successfully completed DevHub run.", 400);
    const duplicate = listSkillProposals().find(item => (item.status === "pending" || item.status === "accepted") && !item.revertedAt && item.skill === input.skill && item.baseRevision === input.baseRevision && item.run.id === input.runId && readSkillProposal(item.id).after === input.content + "\n");
    if (duplicate) return readSkillProposal(duplicate.id);
    if (proposalIsDuplicateOf(skill.content, skill.content, input.content + "\n")) throw new SkillProposalError("The skill already contains this guidance.", 400);
    const proposal: SkillProposal = {
      id: randomUUID(), skill: input.skill, baseRevision: input.baseRevision, reason: input.reason, evidence: input.evidence,
      createdAt: new Date().toISOString(), before: skill.content, after: input.content + "\n", file: skill.file, status: "pending",
      run: { id: run.spec.id, title: run.spec.title, finishedAt: run.status.finishedAt },
    };
    const latest = readAgentRun(input.runId);
    if (runSucceededForSkillProposal(latest)) return finalizeAutoApply({ ...proposal, run: { ...proposal.run, finishedAt: latest?.status.finishedAt ?? proposal.run.finishedAt } });
    return saveProposal(proposal);
  });
}

export async function autoApplyProposalsForRun(runId: string): Promise<SkillProposal[]> {
  const run = readAgentRun(runId);
  if (!runSucceededForSkillProposal(run)) return [];
  return withPluginMutationLock(store(), async () => {
    const applied: SkillProposal[] = [];
    for (const item of listSkillProposals().filter(proposal => proposal.status === "pending" && proposal.run.id === runId)) {
      applied.push(await finalizeAutoApply(readSkillProposal(item.id)));
    }
    return applied;
  });
}

const scheduledAutoApply = new Map<string, Promise<SkillProposal[]>>();
export function scheduleAutoApplyForRun(runId: string): Promise<SkillProposal[]> {
  const existing = scheduledAutoApply.get(runId);
  if (existing) return existing;
  const pending = autoApplyProposalsForRun(runId).catch((error: unknown) => {
    console.error("[skills] Could not auto-apply proposals for run", runId, error);
    scheduledAutoApply.delete(runId);
    return [] as SkillProposal[];
  });
  scheduledAutoApply.set(runId, pending);
  return pending;
}

export async function decideSkillProposal(id: string, decision: "accept" | "reject" | "revert", baseRevision?: string) {
  return withPluginMutationLock(store(), async () => {
    if (decision === "revert") return revertSkillProposalLocked(id);
    const proposal = readSkillProposal(id);
    if (!baseRevision || proposal.baseRevision !== baseRevision) throw new SkillProposalError("The reviewed revision does not match this proposal.");
    const targetStatus = decision === "accept" ? "accepted" : "rejected";
    if (proposal.status !== "pending") {
      if (proposal.status === targetStatus && !proposal.revertedAt) return proposal;
      throw new SkillProposalError("This proposal has already been reviewed.");
    }
    if (decision === "accept") {
      const run = readAgentRun(proposal.run.id);
      if (!runSucceededForSkillProposal(run)) throw new SkillProposalError("The source run must finish successfully before accepting its proposal.");
      const attempt = await writeProposalContent(proposal);
      if (!attempt.ok) throw new SkillProposalError(attempt.reason);
      const result: SkillProposal = { ...proposal, status: "accepted", appliedBy: "review", decidedAt: new Date().toISOString() };
      appendAudit(auditForProposal(result, "applied", { appliedBy: "review" }));
      return saveProposal(result);
    }
    const result: SkillProposal = { ...proposal, status: "rejected", appliedBy: "review", decidedAt: new Date().toISOString() };
    appendAudit(auditForProposal(result, "rejected", { appliedBy: "review" }));
    return saveProposal(result);
  });
}

async function revertSkillProposalLocked(id: string): Promise<SkillProposal> {
  const proposal = readSkillProposal(id);
  if (proposal.status !== "accepted" || proposal.revertedAt) throw new SkillProposalError(proposal.revertedAt ? "This proposal has already been reverted." : "Only an applied proposal can be reverted.");
  const applied = listSkillProposalAudit().filter(entry => entry.proposalId === id && entry.action === "applied");
  const entry = applied.at(-1);
  if (!entry) throw new SkillProposalError("No applied audit entry exists for this proposal.", 404);
  if (listSkillProposalAudit().some(item => item.action === "reverted" && item.reverts === entry.id)) throw new SkillProposalError("This proposal has already been reverted.");
  const current = editableSkill(proposal.skill);
  if (current.file !== proposal.file) throw new SkillProposalError("Skill ownership changed. Nothing was overwritten.");
  if (current.content !== entry.after) throw new SkillProposalError("The skill changed after this application. Nothing was overwritten.");
  writeAtomicNow(current.file, entry.before);
  await syncAppliedSkills();
  const decidedAt = new Date().toISOString();
  appendAudit(auditForProposal(proposal, "reverted", { at: decidedAt, reverts: entry.id, before: entry.after, after: entry.before, appliedBy: proposal.appliedBy }));
  return saveProposal({ ...proposal, revertedAt: decidedAt });
}
