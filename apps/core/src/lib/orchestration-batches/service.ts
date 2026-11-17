import { randomUUID } from "node:crypto";
import { batchPrepareInput, batchStartInput, batchReadInput, batchControlInput, type BatchPrepareInput, type BatchStartInput, type BatchControlInput } from "../../../../../packages/shared/actions/orchestration-batches";
import { batchConcurrency, defaultBatchJiraTransition, type BatchMember, type BatchView, type OrchestrationBatch } from "../../../../../packages/shared/ui-lib/storyboard/batches";
import { activeTaskProfile } from "../../domains/tasks/profile-request";
import { currentTaskNode, loadTaskIndex } from "../../domains/tasks/task-index";
import { captureJiraTask, jiraLinkedTasks } from "../../domains/tasks/jira-intake";
import { readSourceContext, refreshSourceContext, acknowledgeSourceContext, taskBriefIdentity } from "../../domains/tasks/source-context";
import { resolveTaskNotePath } from "../../domains/tasks/task-notes";
import { collectOpenPrerequisiteBlockers, readTaskImplementReady } from "../../domains/tasks/implement-ready-gather";
import { isTaskOpen, isTaskOwnershipBlocked } from "../../../../../packages/shared/tasks/types";
import { getTicket, getTransitions } from "../jira/client";
import { getResolvedJiraEnv } from "../jira/env";
import { resolveLocalGithubRepos } from "../repos/resolution";
import { runGitRepoAsync, readOriginRemoteUrl } from "../git/repo-local";
import { fetchTaskBase } from "../agent-runs/git";
import { listTaskAgentRuns } from "../../domains/tasks/task-agent-runs";
import { listCapacityRuns, readAgentRun, listAgentRuns } from "../agent-runs/store";
import { withAgentAdmission } from "../agent-runs/claims";
import { cancelManagedRun } from "../paseo/lifecycle";
import { listPaseoProviders } from "../paseo/providers";
import { effortOptionsForModel } from "../../../../../packages/shared/ui-lib/ai/effort";
import { contentHash, readWorkflow } from "../workflows/store";
import { getStorage } from "../storage-server";
import { blocksToText } from "../../../../../packages/shared/markdown-convert";
import { noteHasPlanOrAcceptanceSection } from "../../domains/tasks/implement-ready";
import { mutateOrchestration, newOrchestration, readOrchestration, withOrchestrationMutationLock, withOrchestrationWorkLock } from "../storyboard/orchestration-store";
import { isCapacityMessage, isCapacityWait, newAutoState } from "../storyboard/auto-mode";
import { orchestrationSummary, reconcileOrchestration } from "../storyboard/orchestrator";
import { readCommitChecks } from "../github/commit-ci";
import { getNotesDir } from "../notes/dir";
import { withPluginMutationLock } from "../plugins/lock";
import path from "node:path";
import { claimKey, mutateBatchLedger, mutateBatch, readBatch, readBatchLedger } from "./store";
import { batchDispatchOrder, batchMemberChecksRunning, batchMemberQaRunning, batchMemberQaRuns } from "./capacity";
import { cancelBatchChecks, recoverBatchChecks, VERIFICATION_BLOCKER } from "./evidence";
import { stopPreview } from "../storyboard/preview";
import { listSkillProposals } from "../skills/proposals";
import { readBatchPr, batchJiraTransitionAllowed, assertBatchGrant } from "./publication";
import { isGithubWait, githubWaitPending } from "./github-wait";
import { adoptTransientGithubWaits } from "./github-wait-resume";
import { cancelQaRun, qaRunsWithRecovery } from "../qa/service";
import { recoverBatchCloseout } from "./closeout";
import { nativePolicySchema, NATIVE_POLICY_FILE, recoverNativeBuildLease } from "./native-work";
import { batchActivity } from "./activity";
import { batchBriefDrift, BRIEF_DRIFT_BLOCKER, type BatchBriefDrift } from "./brief-drift";
import type { OrchestrationRecord } from "../../../../../packages/shared/ui-lib/storyboard/types";
import { worktreeFingerprint } from "../workflows/fingerprint";
import { findOverlapGaps } from "./overlap";
import { expectedRoleRuntime } from "./review-scope";

export interface BatchRecoveryView extends BatchView {
  briefDrift: Record<string, BatchBriefDrift>;
  skillFollowups: Array<NonNullable<BatchView["skillFollowups"]>[number] & { runId: string }>;
}

export function assertBatchProfile(profile: string) {
  if (activeTaskProfile() !== profile) throw new Error("The task profile changed. Switch back to this batch's profile before continuing.");
}
export async function validateBatchRoles(settings: OrchestrationBatch["settings"]) {
  const providers = await listPaseoProviders();
  for (const [role, choice] of Object.entries(settings.roles)) {
    const provider = providers.find((row) => row.id === choice.provider && row.ready);
    if (!provider?.models.includes(choice.model)) throw new Error(`${role}: ${choice.provider}/${choice.model} is not available. Choose a live model.`);
    const options = effortOptionsForModel({ provider: choice.provider, model: choice.model, thinkingOptions: provider.thinking?.[choice.model], availableModels: provider.models });
    if (options ? !options.some((option) => option.id === choice.effort) : choice.effort !== "none") throw new Error(`${role}: effort ${choice.effort} is unavailable for ${choice.model}. Choose a concrete live effort.`);
  }
}
export async function prepareMemberRepo(name: string): Promise<NonNullable<BatchMember["repo"]>> {
  const trimmed = name.trim();
  const all = await resolveLocalGithubRepos();
  const exact = all.filter((item) => item.repo.name === trimmed || item.fullName === trimmed || item.repo.path === trimmed);
  const lower = trimmed.toLowerCase();
  const resolved = exact.length ? exact : all.filter((item) => item.repo.name.toLowerCase() === lower || item.fullName.toLowerCase() === lower || item.repo.path.toLowerCase() === lower);
  if (resolved.length !== 1) throw new Error("Choose one configured local repository.");
  const { repo, fullName } = resolved[0];
  return refreshMemberRepo({ name: repo.name, cwd: repo.path, destination: fullName });
}
async function refreshMemberRepo(repo: Pick<NonNullable<BatchMember["repo"]>, "name" | "cwd" | "destination">): Promise<NonNullable<BatchMember["repo"]>> {
  const { branch, sha } = await fetchTaskBase(repo.cwd);
  const remote = readOriginRemoteUrl(repo.cwd);
  if (!remote) throw new Error("The publication remote is missing.");
  const native = await runGitRepoAsync(repo.cwd, ["show", `${sha}:${NATIVE_POLICY_FILE}`]);
  return { name: repo.name, cwd: repo.cwd, destination: repo.destination, remote, branch, sha, fetchedAt: new Date().toISOString(), ...(native.status === 0 ? { native: nativePolicySchema.parse(JSON.parse(native.stdout)) } : {}) };
}
export async function prepareBatch(raw: BatchPrepareInput, origin: string): Promise<BatchView> {
  const input = batchPrepareInput.parse(raw);
  if (input.depth) throw new Error("Nested batch mutation refused. The host owns scheduling and grants.");
  assertBatchProfile(input.profile);
  const existing = readBatchLedger().batches.find((batch) => batch.requestId === input.requestId && batch.profile === input.profile);
  if (existing) return batchView(existing);
  await validateBatchRoles(input.settings);
  const duplicates: string[] = [];
  const members = new Map<string, BatchMember>();
  const linked = jiraLinkedTasks();
  const repoCache = new Map<string, Promise<NonNullable<BatchMember["repo"]>>>();
  for (const selection of input.selections) {
    assertBatchProfile(input.profile);
    let id = selection.id;
    if (selection.kind === "jira") {
      id = linked[selection.id]?.taskId ?? "";
      if (!id) {
        const ticket = await getTicket(selection.id);
        if (!ticket) throw new Error(`${selection.id} is unavailable.`);
        const jira = getResolvedJiraEnv();
        if (!jira) throw new Error("Jira is not configured.");
        const captured = await captureJiraTask({ key: selection.id, summary: ticket.summary, url: `https://${jira.domain}/browse/${selection.id}`, profile: input.profile });
        if ("profileChanged" in captured) throw new Error("The task profile changed during Jira intake.");
        id = captured.task.id;
      }
    }
    const node = currentTaskNode(loadTaskIndex(), id);
    if (!node) throw new Error(`Task ${id} could not be found in this profile.`);
    if (members.has(node.task.id)) { duplicates.push(selection.id); continue; }
    const notePath = resolveTaskNotePath(node.task, node.date);
    const note = getStorage().read(notePath);
    const noteBody = note && Array.isArray(note.content) ? blocksToText(note.content) : null;
    const member: BatchMember = { taskId: node.task.id, date: node.date, title: node.task.text, mode: "implement", notePath, hasPlan: noteHasPlanOrAcceptanceSection(noteBody), operations: [], dependencies: collectOpenPrerequisiteBlockers(node.task.id, node.task.links).map((item) => item.id), gaps: [] };
    if (!isTaskOpen(node.task) || isTaskOwnershipBlocked(node.task)) member.blocker = "This task is closed or owned by a handoff.";
    if (listTaskAgentRuns(node.task.id).some((run) => ["queued", "running"].includes(run.status))) member.blocker = "An existing task run is active. This batch cannot take it over.";
    const repoLinks = node.task.links?.filter((link) => link.kind === "repo") ?? [];
    const targetRepoId = repoLinks.length === 1 ? repoLinks[0].id : repoLinks.length === 0 ? input.settings.defaultRepo?.trim() : undefined;
    if (targetRepoId) {
      try {
        repoCache.set(targetRepoId, repoCache.get(targetRepoId) ?? prepareMemberRepo(targetRepoId));
        member.repo = await repoCache.get(targetRepoId)!;
      } catch (error) { member.blocker = String(error instanceof Error ? error.message : error); }
    } else member.blocker = "Choose a repository before this item can start.";
    const jiraKey = node.task.jiraKey ?? node.task.links?.find((link) => link.kind === "jira")?.id;
    if (jiraKey) {
      member.jira = { key: jiraKey, status: "Unknown — refresh Jira" };
      try {
        const source = await refreshSourceContext(member.taskId, readSourceContext(member.taskId).snapshot?.revision ?? null);
        member.sourceRevision = source.snapshot!.revision;
        member.briefRevision = source.briefRevision;
        const [ticket, transitions] = await Promise.all([getTicket(jiraKey), getTransitions(jiraKey)]);
        if (!ticket) throw new Error("Jira ticket is unavailable.");
        const kickoff = defaultBatchJiraTransition(transitions, "kickoff");
        const publication = defaultBatchJiraTransition(transitions, "publication");
        member.jira = { key: jiraKey, status: ticket.status.name, transitions, ...(kickoff ? { kickoff: { id: kickoff.id, to: kickoff.to } } : {}), ...(publication ? { publication: { id: publication.id, to: publication.to } } : {}) };
        if (source.snapshot?.source.truncated) member.blocker = "Full required Jira context is missing. Refresh and acknowledge source context before retrying.";
      } catch (error) { member.blocker = "Source context needs recovery: " + (error instanceof Error ? error.message : String(error)); }
    }
    for (const gap of await findOverlapGaps(member, [noteBody, readSourceContext(member.taskId).snapshot?.source.description].filter(Boolean).join("\n"))) {
      if (!member.gaps.includes(gap)) member.gaps.push(gap);
    }
    members.set(member.taskId, member);
  }
  assertBatchProfile(input.profile);
  const now = new Date().toISOString();
  const batch: OrchestrationBatch = { version: 1, id: randomUUID(), requestId: input.requestId, profile: input.profile, revision: 0, state: "prepared", createdAt: now, updatedAt: now, origin, settings: input.settings, selections: input.selections, duplicates, members: [...members.values()], events: [{ at: now, text: "Prepared. No agents started; review the launch scope before Start." }] };
  const saved = await mutateBatchLedger((ledger) => {
    const replay = ledger.batches.find((item) => item.profile === input.profile && item.requestId === input.requestId);
    if (replay) return replay;
    ledger.batches.push(batch); return batch;
  });
  return batchView(saved);
}
function memberBriefDrift(batch: OrchestrationBatch, member: BatchMember, source = readSourceContext(member.taskId)): BatchBriefDrift {
  const child = readOrchestration(member.taskId);
  const planner = child?.batchId === batch.id ? child.auto?.runs.filter((run) => run.phase === "plan" || child.launchOptions?.skipPlan && run.phase === "implement").at(-1) : undefined;
  const run = planner && readAgentRun(planner.runId);
  return batchBriefDrift(member, source, taskBriefIdentity(member.taskId, member.repo ? [member.repo.name, member.repo.destination, member.repo.cwd] : []), run?.spec.batchId === batch.id && run.spec.activity?.taskId === member.taskId && run.status.state === "completed");
}
export function batchView(batch: OrchestrationBatch): BatchRecoveryView {
  assertBatchProfile(batch.profile);
  const runs = listAgentRuns(Number.MAX_SAFE_INTEGER).filter((run) => run.spec.batchId === batch.id);
  const runIds = new Set(runs.map((run) => run.spec.id));
  const pending = listSkillProposals().filter((proposal) => proposal.status === "pending" && runIds.has(proposal.run.id));
  const skillFollowups = [...new Map(pending.map((proposal) => [JSON.stringify([proposal.skill, proposal.baseRevision, proposal.reason]), { id: proposal.id, skill: proposal.skill, reason: proposal.reason, runId: proposal.run.id, waiting: !!proposal.waiting, unavailable: proposal.unavailable }])).values()];
  const sourceContexts = Object.fromEntries(batch.members.filter((member) => member.jira || member.sourceRevision).map((member) => [member.taskId, readSourceContext(member.taskId)]));
  const index = loadTaskIndex();
  const readiness = Object.fromEntries(batch.members.flatMap((member) => {
    const node = currentTaskNode(index, member.taskId);
    if (!node) return [];
    const requirePlanSection = member.mode === "plan-only" || !batch.settings.agentJudgement || batch.settings.pauseAfterPlan || member.hasPlan;
    return [[member.taskId, { taskId: member.taskId, date: member.date, ...readTaskImplementReady(node.task, member.date, { selectedRepoId: member.repo?.name, hubRepoId: member.repo?.name, hardBlock: true, requirePlanSection, resolvedPrerequisiteIds: batch.members.filter((candidate) => ["ready-for-pr", "published"].includes(candidate.terminal ?? "")).map((candidate) => candidate.taskId) }, sourceContexts[member.taskId]?.snapshot?.source.description) }]];
  }));
  const view: BatchView = { ...batch, sourceContexts, skillFollowups, workers: runs.map((run) => ({ id: run.spec.id, taskId: run.spec.activity?.taskId, action: run.spec.activity?.action, state: run.status.state, updatedAt: run.status.updatedAt, conversationId: run.status.conversationId, actualRuntime: run.status.actualRuntime, inputTokens: run.status.inputTokens, outputTokens: run.status.outputTokens, costUsd: run.status.costUsd, error: run.status.error })), children: Object.fromEntries(batch.members.flatMap((member) => {
    const child = readOrchestration(member.taskId);
    return child?.batchId === batch.id ? [[member.taskId, orchestrationSummary(child)]] : [];
  })) };
  const briefDrift = Object.fromEntries(batch.members.filter((member) => member.sourceRevision && !member.terminal).map((member) => [member.taskId, memberBriefDrift(batch, member, sourceContexts[member.taskId])]));
  return { ...view, skillFollowups, briefDrift, readiness, activity: batchActivity(view, briefDrift) };
}
const PER_TASK_CONTROL = new Set(["retry", "approve-plan", "approve-publication", "refresh-source", "acknowledge-source", "refresh-jira", "map-jira"]);
function memberRevision(member: BatchMember): number {
  const value = (member as BatchMember & { updatedRevision?: unknown }).updatedRevision;
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}
function touchMember(member: BatchMember, revision: number) {
  (member as BatchMember & { updatedRevision?: number }).updatedRevision = revision;
}
function assertControlRevision(current: OrchestrationBatch, input: BatchControlInput) {
  if (current.profile !== input.profile) throw new Error("This batch belongs to another profile.");
  if (current.revision === input.revision) return;
  const member = input.taskId && PER_TASK_CONTROL.has(input.action) ? current.members.find((item) => item.taskId === input.taskId) : undefined;
  if (member && memberRevision(member) <= input.revision) return;
  throw new Error(member && memberRevision(member) > input.revision ? "This task changed; refresh before trying again." : "Batch changed; refresh before trying again.");
}
/** Control acknowledgements only need the recorded batch; derived workers/readiness are filled in by the next read. */
function batchAck(batch: OrchestrationBatch): BatchRecoveryView {
  return { ...batch, children: {}, briefDrift: {}, skillFollowups: [] };
}
export function batchScopeDigest(batch: OrchestrationBatch) {
  const mapping = (value: { id: string; to: string } | undefined) => value ? { id: value.id, to: value.to } : undefined;
  return contentHash(JSON.stringify({ profile: batch.profile, settings: batch.settings, members: batch.members.map(({ taskId, date, mode, repo, sourceRevision, briefRevision, jira }) => ({ taskId, date, mode, repo, sourceRevision, briefRevision, jira: jira ? { key: jira.key, kickoff: mapping(jira.kickoff), publication: mapping(jira.publication) } : undefined })) }, (_key, value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value));
}
export async function startBatch(raw: BatchStartInput): Promise<BatchView> {
  const input = batchStartInput.parse(raw);
  if (input.depth) throw new Error("Nested batch mutation refused. The host owns scheduling and grants.");
  assertBatchProfile(input.profile);
  const batch = readBatch(input.batchId);
  if (batch.profile !== input.profile) throw new Error("This batch belongs to another profile.");
  if (batch.state !== "prepared") return batchView(batch);
  if (batch.revision !== input.revision) throw new Error("The preparation changed. Review the latest launch scope.");
  await validateBatchRoles(batch.settings);
  let scopeChanged = false;
  if (input.context !== undefined) {
    const nextContext = input.context.trim() || undefined;
    if ((batch.settings.context || undefined) !== nextContext) {
      if (nextContext) batch.settings.context = nextContext;
      else delete batch.settings.context;
      scopeChanged = true;
    }
  }
  const repoCache = new Map<string, Promise<NonNullable<BatchMember["repo"]>>>();
  for (const mode of input.modes) {
    const member = batch.members.find((item) => item.taskId === mode.taskId);
    if (!member) throw new Error("Mode refers to a task outside this batch.");
    if (member.mode !== mode.mode) { member.mode = mode.mode; scopeChanged = true; }
    if (mode.repo && mode.repo.toLowerCase() !== member.repo?.name.toLowerCase() && mode.repo.toLowerCase() !== member.repo?.destination.toLowerCase() && mode.repo !== member.repo?.cwd) {
      const key = mode.repo.toLowerCase();
      repoCache.set(key, repoCache.get(key) ?? prepareMemberRepo(mode.repo));
      member.repo = await repoCache.get(key)!;
      scopeChanged = true;
      if (member.blocker?.startsWith("Choose a repository") || member.blocker === "Choose one configured local repository.") delete member.blocker;
      const note = getStorage().read(member.notePath);
      const brief = [note && Array.isArray(note.content) ? blocksToText(note.content) : null, readSourceContext(member.taskId).snapshot?.source.description].filter(Boolean).join("\n");
      member.gaps = member.gaps.filter((gap) => !gap.startsWith("Possible duplicate work:"));
      for (const gap of await findOverlapGaps(member, brief)) if (!member.gaps.includes(gap)) member.gaps.push(gap);
    }
  }
  for (const member of batch.members) {
    if (!member.jira?.transitions) continue;
    if (!member.jira.kickoff) {
      const kickoff = defaultBatchJiraTransition(member.jira.transitions, "kickoff");
      if (kickoff) member.jira.kickoff = { id: kickoff.id, to: kickoff.to };
    }
    if (!member.jira.publication) {
      const publication = defaultBatchJiraTransition(member.jira.transitions, "publication");
      if (publication) member.jira.publication = { id: publication.id, to: publication.to };
    }
  }
  if (scopeChanged) return batchView(await mutateBatch(batch.id, (current) => {
    if (current.revision !== input.revision || current.state !== "prepared") throw new Error("Scope changed; refresh first.");
    current.settings = batch.settings;
    current.members = batch.members;
    current.events.push({ at: new Date().toISOString(), text: "Launch scope updated. Review the resolved repository/base and modes, then approve Start." });
  }));
  if (batch.members.length > 0 && batch.members.every((member) => Boolean(member.blocker))) {
    const firstBlocker = batch.members.find((member) => member.blocker)?.blocker ?? "Resolve the item blockers before starting.";
    throw new Error(firstBlocker);
  }
  for (const member of batch.members) {
    if (member.blocker) continue;
    if (member.repo) {
      const key = member.repo.cwd;
      repoCache.set(key, repoCache.get(key) ?? refreshMemberRepo(member.repo));
      const refreshed = await repoCache.get(key)!;
      if (refreshed.remote !== member.repo.remote) throw new Error("The repository origin changed. Prepare the batch again before starting.");
      member.repo = refreshed;
    }
    if (member.sourceRevision) await acknowledgeSourceContext(member.taskId, member.sourceRevision, member.briefRevision!);
  }
  assertBatchProfile(input.profile);
  const saved = await withAgentAdmission(() => mutateBatchLedger((ledger) => {
    const current = ledger.batches.find((item) => item.id === batch.id)!;
    if (current.state !== "prepared") return current;
    if (current.revision !== input.revision) throw new Error("Batch changed; refresh before Start.");
    for (const member of batch.members) {
      if (member.blocker) continue;
      const key = claimKey(batch.profile, member.taskId);
      if (ledger.claims[key] && ledger.claims[key] !== batch.id) { member.blocker = "Another batch owns this task."; continue; }
      const child = readOrchestration(member.taskId);
      if (child && child.batchId !== batch.id && !["stopped", "ready-for-review"].includes(child.status) || listTaskAgentRuns(member.taskId).some((run) => ["running", "queued"].includes(run.status))) { member.blocker = "An interactive run or orchestration owns this task."; continue; }
      ledger.claims[key] = batch.id;
    }
    batch.state = "running"; batch.revision++; batch.updatedAt = new Date().toISOString();
    batch.grant = { at: batch.updatedAt, expiresAt: new Date(Date.now() + 24 * 3600_000).toISOString(), digest: batchScopeDigest(batch) };
    ledger.batches[ledger.batches.indexOf(current)] = batch;
    return batch;
  }));
  return batchView(saved);
}
async function completedReviewToReread(batch: OrchestrationBatch, child: OrchestrationRecord, parentBlocker?: string): Promise<string | undefined> {
  const auto = child.auto;
  const failed = auto?.waiting ? auto.waiting.kind === "failure" : !!parentBlocker;
  if (child.batchId !== batch.id || auto?.phase !== "verify" || !failed || auto.verify?.reviewDone) return;
  const step = auto.runs.at(-1), runId = auto.verify?.reviewRunId;
  if (!runId || step?.phase !== "verify" || step.runId !== runId || step.round !== auto.round) return;
  const run = readAgentRun(runId), actual = run?.status.actualRuntime, expected = expectedRoleRuntime(batch.settings.roles.reviewer, "reviewer", run?.spec.reasoningEffort);
  const notePath = `orchestration/${batch.id}/${child.taskId}-review-r${step.round}-a${step.attempt}`;
  if (run?.status.state !== "completed" || !run.status.conversationId || run.spec.batchId !== batch.id || run.spec.activity?.taskId !== child.taskId || run.spec.activity.action !== "review" || run.spec.activity.notePath !== notePath
    || !actual || actual.provider !== expected.provider || actual.model !== expected.model || actual.effort !== expected.effort) return;
  if (auto.runs.some((entry) => entry.phase !== "verify" && readAgentRun(entry.runId)?.status.conversationId === run.status.conversationId)) return;
  if (!child.planOnly) {
    const artifact = batch.members.find((member) => member.taskId === child.taskId)?.artifact;
    const cwd = auto.work?.worktree?.path ?? auto.work?.cwd;
    if (!cwd || artifact?.cwd !== cwd || await worktreeFingerprint(cwd) !== artifact.fingerprint) return;
  }
  // Preserve only the worker reference. Its corrected receipt and current artifact still pass through the full review guard.
  return runId;
}
export async function controlBatch(raw: BatchControlInput): Promise<BatchView> {
  const input = batchControlInput.parse(raw);
  if (input.depth) throw new Error("Nested batch mutation refused. The host owns scheduling and grants.");
  assertBatchProfile(input.profile);
  const jiraAction = input.action === "refresh-jira" || input.action === "map-jira";
  const sourceAction = input.action === "refresh-source" || input.action === "acknowledge-source";
  let source: ReturnType<typeof readSourceContext> | undefined;
  if (sourceAction) {
    const current = readBatch(input.batchId), member = current.members.find((item) => item.taskId === input.taskId);
    if (current.profile !== input.profile || current.revision !== input.revision || !member || member.terminal) throw new Error("Choose the current affected member and refresh before continuing.");
    if (input.action === "refresh-source") source = await refreshSourceContext(member.taskId, input.sourceRevision ?? null);
    else source = await acknowledgeSourceContext(member.taskId, input.sourceRevision ?? "", input.briefRevision ?? "");
  }
  let liveJira: { status: string; transitions: Awaited<ReturnType<typeof getTransitions>> } | undefined;
  if (jiraAction) {
    const batch = readBatch(input.batchId);
    if (batch.profile !== input.profile) throw new Error("This batch belongs to another profile.");
    const member = batch.members.find((item) => item.taskId === input.taskId);
    if (!member?.jira || member.terminal) throw new Error("Choose a current Jira member.");
    const [ticket, transitions] = await Promise.all([getTicket(member.jira.key), getTransitions(member.jira.key)]);
    if (!ticket) throw new Error("Jira status is unavailable.");
    if (input.action === "map-jira" && (!input.jiraStage || !transitions.some((item) => item.id === input.transitionId && batchJiraTransitionAllowed(item)))) throw new Error("Choose a live Jira transition in an active status category for this stage. Done/closed destinations are outside the batch grant.");
    liveJira = { status: ticket.status.name, transitions };
  }
  if (input.action === "retry" && input.taskId) {
    const current = readBatch(input.batchId), member = current.members.find((item) => item.taskId === input.taskId);
    if (current.profile !== input.profile) throw new Error("This batch belongs to another profile.");
    if (member?.verification) await recoverBatchChecks(current.id, member);
    if (member && (batchMemberChecksRunning(member) || batchMemberQaRunning(current.id, member))) throw new Error("An owned check or QA worker is still active. Let it finish or explicitly cancel it first.");
    const child = readOrchestration(input.taskId);
    if (child?.auto?.waiting?.kind === "cap") throw new Error("The review/fix limit is exhausted. Resolve the findings before starting a new cycle.");
    const ownedIds = [...(child?.runIds ?? []), ...(member?.decisions?.map((item) => item.runId) ?? [])];
    if (ownedIds.some((runId) => { const run = readAgentRun(runId); return run?.spec.batchId === input.batchId && ["queued", "starting", "running", "needs-attention"].includes(run.status.state); })) throw new Error("An owned worker is still active. Let it finish or explicitly cancel it first.");
  }
  let retryBlocker: string | undefined;
  const writeLedger = () => mutateBatchLedger((ledger) => {
    const current = ledger.batches.find((item) => item.id === input.batchId);
    if (!current) throw new Error("Batch not found.");
    assertControlRevision(current, input);
    if (["cancelled", "settled"].includes(current.state)) throw new Error("This batch has ended. Prepare a new batch instead of reviving its released claims.");
    if (current.state === "prepared" && !jiraAction && !sourceAction) throw new Error("Approve the prepared launch scope before controlling a run.");
    if (sourceAction) {
      const member = current.members.find((item) => item.taskId === input.taskId)!;
      if (input.action === "acknowledge-source") {
        if (current.grant && Date.parse(current.grant.expiresAt) <= Date.now()) throw new Error("The launch grant expired. Prepare a new scope.");
        member.sourceRevision = source!.snapshot!.revision; member.briefRevision = source!.briefRevision;
        delete member.planInput; delete member.planApprovalRevision; delete member.planApproved;
        if (member.blocker?.includes("context") || member.blocker?.includes("brief") || member.blocker?.includes("source")) delete member.blocker;
        if (current.grant) current.grant.digest = batchScopeDigest(current);
      }
    }
    if (jiraAction) {
      const member = current.members.find((item) => item.taskId === input.taskId)!;
      Object.assign(member.jira!, liveJira);
      if (input.action === "refresh-jira") {
        const kickoff = defaultBatchJiraTransition(liveJira!.transitions, "kickoff");
        const publication = defaultBatchJiraTransition(liveJira!.transitions, "publication");
        if (!member.jira!.kickoff && kickoff) member.jira!.kickoff = { id: kickoff.id, to: kickoff.to };
        if (!member.jira!.publication && publication) member.jira!.publication = { id: publication.id, to: publication.to };
        if (current.grant && Date.parse(current.grant.expiresAt) > Date.now()) current.grant.digest = batchScopeDigest(current);
      }
      if (input.action === "map-jira") {
        const choice = liveJira!.transitions.find((item) => item.id === input.transitionId)!;
        member.jira![input.jiraStage!] = { id: choice.id, to: choice.to };
        if (current.grant) {
          if (Date.parse(current.grant.expiresAt) <= Date.now()) throw new Error("The launch grant expired. Prepare a new scope before approving a mapping.");
          current.grant.digest = batchScopeDigest(current);
        }
      }
    }
    if (input.action === "pause") current.state = "paused";
    if (input.action === "resume") current.state = "running";
    if (input.action === "cancel") current.state = "cancelled";
    if (["approve-plan", "approve-publication", "retry"].includes(input.action)) {
      const member = current.members.find((item) => item.taskId === input.taskId);
      if (!member) throw new Error("Choose the affected item.");
      if (input.action === "approve-plan") {
        const child = readOrchestration(member.taskId);
        if (child?.batchId !== current.id || child.auto?.phase !== "implement" || child.auto.runs.some((run) => run.phase === "implement")) throw new Error("Plan approval is available when this item is waiting to implement.");
        const note = getStorage().read(member.notePath);
        if (!noteHasPlanOrAcceptanceSection(note && Array.isArray(note.content) ? blocksToText(note.content) : null)) throw new Error("Save a real plan before approving implementation.");
        member.planApproved = true;
        member.planApprovalRevision = taskBriefIdentity(member.taskId).revision;
      }
      if (input.action === "approve-publication") {
        if (!member.artifact || member.review?.verdict !== "pass" || member.review.fingerprint !== member.artifact.fingerprint) throw new Error("Publication approval requires the current independently reviewed artifact.");
        member.publicationApproved = member.artifact.content;
      }
      if (input.action === "retry") {
        if (batchMemberChecksRunning(member)) throw new Error("An owned check is still active or unknown. Inspect it before retrying.");
        const key = claimKey(current.profile, member.taskId);
        const owner = ledger.claims[key];
        const child = readOrchestration(member.taskId);
        if (owner && owner !== current.id || child && child.batchId !== current.id && !["stopped", "ready-for-review"].includes(child.status) || listTaskAgentRuns(member.taskId).some((run) => ["running", "queued"].includes(run.status))) {
          member.blocker = "Another batch or interactive run still owns this task. Retry after that owner closes out.";
          current.revision++; current.updatedAt = new Date().toISOString();
          touchMember(member, current.revision);
          return structuredClone(current);
        }
        ledger.claims[key] = current.id;
        retryBlocker = member.blocker;
        if (member.verification && readWorkflow(member.taskId).checks.some((check) => member.verification!.checkIds.includes(check.id) && check.outcome !== "passed")) delete member.verification;
        member.decisionAttempt = (member.decisionAttempt ?? 0) + 1;
        member.decisions = member.decisions?.filter((decision) => decision.verdict === "proceed");
      }
      delete member.blocker;
      current.state = "running";
    }
    current.events.push({ at: new Date().toISOString(), text: `${input.action}${input.taskId ? `: ${input.taskId}` : ""}` });
    current.revision++; current.updatedAt = new Date().toISOString(); current.events = current.events.slice(-100);
    if (input.taskId && PER_TASK_CONTROL.has(input.action)) {
      const member = current.members.find((item) => item.taskId === input.taskId);
      if (member) touchMember(member, current.revision);
    }
    return structuredClone(current);
  });
  const batch = await (input.action === "retry" ? writeLedger() : withAgentAdmission(writeLedger));
  if (input.action === "cancel" && input.interruptOwned) for (const member of batch.members) {
    cancelBatchChecks(batch.id);
    try { await recoverNativeBuildLease(batch.id, member.taskId, true); await recoverBatchChecks(batch.id, member, true); }
    catch (error) { await mutateBatch(batch.id, (current) => { current.members.find((item) => item.taskId === member.taskId)!.blocker = "Command cancellation needs recovery: " + (error instanceof Error ? error.message : String(error)); }); }
    for (const qa of batchMemberQaRuns(batch.id, member)) if (qa.state === "running") cancelQaRun(qa.id);
    const child = readOrchestration(member.taskId);
    if (child?.batchId !== batch.id) continue;
    const ownedIds = [...child.runIds, ...(member.decisions?.map((item) => item.runId) ?? [])];
    for (const runId of ownedIds) { const run = readAgentRun(runId); if (run?.spec.batchId === batch.id && ["running", "starting", "queued", "needs-attention"].includes(run.status.state)) await cancelManagedRun(run); }
  }
  if (input.action === "retry" && input.taskId && !batch.members.find((item) => item.taskId === input.taskId)?.blocker) {
    const taskId = input.taskId;
    await withOrchestrationMutationLock(taskId, getNotesDir(), async () => {
      const record = readOrchestration(taskId);
      if (!record || record.batchId !== batch.id || !record.auto) return;
      const reviewRunId = await completedReviewToReread(batch, record, retryBlocker);
      await mutateOrchestration(taskId, null, (child) => {
        if (!child || child.batchId !== batch.id || !child.auto) return null;
        if (child.auto.waiting?.kind === "cap") throw new Error("The review/fix limit is exhausted. Resolve the findings before starting a new cycle.");
        child.status = "starting"; child.auto.attempt++; delete child.auto.waiting; delete child.lastError;
        if (child.auto.phase === "verify") {
          delete child.auto.verify?.reviewRunId; delete child.auto.verify?.reviewDone;
          if (reviewRunId) child.auto.verify = { ...child.auto.verify, reviewRunId };
        }
        return child;
      });
    });
    return batchAck(readBatch(batch.id));
  }
  return batchView(readBatch(batch.id));
}
async function clearRecoverableBatchBlocker(batchId: string, taskId: string): Promise<boolean> {
  return mutateBatchLedger(async (ledger) => {
    const batch = ledger.batches.find((item) => item.id === batchId);
    const member = batch?.members.find((item) => item.taskId === taskId);
    if (!batch || batch.state !== "running" || batch.profile !== activeTaskProfile() || !member || member.terminal || !member.blocker || ledger.claims[claimKey(batch.profile, taskId)] !== batch.id) return false;
    if (isCapacityMessage(member.blocker)) {
      // Older hosts saved a full pool as a blocker. It only needed a slot; the step retries when one frees.
      delete member.blocker;
      batch.revision++; batch.updatedAt = new Date().toISOString();
      batch.events.push({ at: batch.updatedAt, text: `Resumed ${member.title} automatically; it was only waiting for a free worker slot.` });
      batch.events = batch.events.slice(-100);
      return true;
    }
    const decision = batch.settings.agentJudgement && member.decisions?.findLast((item) => item.key.startsWith("implement:") && item.verdict === "wait" && item.reason === member.blocker);
    const run = decision ? readAgentRun(decision.runId) : null;
    const obsoleteGate = run?.spec.batchId === batch.id && run.spec.activity?.taskId === taskId && run.status.state === "completed";
    const checks = readWorkflow(taskId).checks.filter((check) => member.verification?.checkIds.includes(check.id));
    const stoppedChecks = batch.settings.agentJudgement && member.blocker === VERIFICATION_BLOCKER && !!checks.length && checks.length === member.verification?.checkIds.length && checks.every((check) => check.batchId === batch.id && ["passed", "failed", "interrupted"].includes(check.outcome)) && checks.some((check) => check.outcome !== "passed" || check.stale);
    if (obsoleteGate || stoppedChecks) assertBatchGrant(batch.id);
    else if (member.blocker !== BRIEF_DRIFT_BLOCKER || memberBriefDrift(batch, member) !== "plan-owned") return false;
    let cleared = false;
    await mutateOrchestration(taskId, null, (child) => {
      if (child?.batchId !== batch.id || child.auto?.phase !== (stoppedChecks ? "verify" : "implement") || !["starting", "running", "needs-you"].includes(child.status)) return null;
      if (stoppedChecks && (child.auto.verify?.reviewRunId || batchMemberQaRunning(batch.id, member))) return null;
      if (obsoleteGate && child.auto.runs.some((item) => ["implement", "fix"].includes(item.phase))) return null;
      if (child.auto.waiting && (child.auto.waiting.kind !== "failure" || child.auto.waiting.reason !== member.blocker)) return null;
      if (child.lastError && child.lastError !== member.blocker) return null;
      delete child.auto.waiting; delete child.lastError;
      if (child.status === "needs-you") child.status = "starting";
      cleared = true;
      return child;
    });
    if (!cleared) return false;
    delete member.blocker;
    batch.revision++; batch.updatedAt = new Date().toISOString();
    batch.events.push({ at: batch.updatedAt, text: stoppedChecks ? `Resumed ${member.title} automatically; settled check failures will enter the bounded repair loop. Saved check receipts are retained.` : obsoleteGate ? `Resumed ${member.title} automatically; Auto delegates in-scope implementation decisions to its worker. Readiness will be checked again before dispatch.` : `Resumed ${member.title} automatically; only its own saved plan changed.` });
    batch.events = batch.events.slice(-100);
    return true;
  });
}
export async function reconcileBatches(): Promise<void> {
  const notesDir = getNotesDir();
  await withPluginMutationLock(path.join(notesDir, ".config", "orchestration-batches", "coordinator"), async () => {
    await qaRunsWithRecovery(notesDir);
    await adoptTransientGithubWaits(notesDir);
    // Pause keeps accepted work, but does not remove the bounded decision deadline.
    for (const batch of readBatchLedger().batches.filter((item) => item.profile === activeTaskProfile() && ["running", "paused", "cancelled"].includes(item.state))) for (const member of batch.members) for (const decision of member.decisions ?? []) {
      const run = readAgentRun(decision.runId);
      if (!run || run.spec.batchId !== batch.id || !["queued", "starting", "running", "needs-attention"].includes(run.status.state) || Date.now() - run.spec.createdAt <= 300_000) continue;
      let blocker = "The bounded decision exceeded five minutes. Inspect its Activity, then retry this step.";
      try { await cancelManagedRun(run); } catch (error) { blocker += " Cancellation needs attention: " + (error instanceof Error ? error.message : String(error)); }
      await mutateBatch(batch.id, (current) => { current.members.find((item) => item.taskId === member.taskId)!.blocker = blocker; });
    }
    for (const batch of readBatchLedger().batches.filter((item) => item.profile === activeTaskProfile() && item.state === "running")) {
      for (const member of batchDispatchOrder(batch)) {
        if (!member.repo || githubWaitPending(member) || (member.blocker && member.blocker !== VERIFICATION_BLOCKER && member.blocker !== BRIEF_DRIFT_BLOCKER && !isCapacityMessage(member.blocker) && !member.decisions?.some((item) => item.key.startsWith("implement:") && item.verdict === "wait" && item.reason === member.blocker))) continue;
        const ownActive = listCapacityRuns().filter((run) => batch.members.some((item) => run.spec.activity?.taskId === item.taskId)).length;
        const existing = readOrchestration(member.taskId);
        if (existing?.batchId !== batch.id && ownActive >= batchConcurrency(batch)) continue;
        try {
          await withOrchestrationWorkLock(member.taskId, notesDir, async () => {
            if (member.blocker && !await clearRecoverableBatchBlocker(batch.id, member.taskId)) return;
            if (readOrchestration(member.taskId)?.batchId !== batch.id) {
              await mutateOrchestration(member.taskId, null, (current) => {
                if (current && !["stopped", "ready-for-review"].includes(current.status)) throw new Error("Another orchestration owns this task.");
                const child = newOrchestration({ taskId: member.taskId, taskDate: member.date });
                child.batchId = batch.id; child.planOnly = member.mode === "plan-only";
                child.repo = { name: member.repo!.name, cwd: member.repo!.cwd };
                child.auto = newAutoState(batch.origin, false, false);
                const skipPlan = member.mode === "implement" && !member.hasPlan && batch.settings.agentJudgement && !batch.settings.pauseAfterPlan;
                if (member.mode === "implement" && (member.hasPlan || skipPlan)) { child.auto.phase = "baseline"; child.executionStep = skipPlan ? "implement" : "plan"; }
                child.launchOptions = { ...(skipPlan ? { skipPlan: true } : {}), stepOverrides: { plan: batch.settings.roles.implementer, implement: batch.settings.roles.implementer, review: batch.settings.roles.reviewer } };
                return child;
              });
              await mutateBatch(batch.id, (current) => { const saved = current.members.find((item) => item.taskId === member.taskId)!; saved.childId = member.taskId; saved.workflowId = member.taskId; });
            }
            const result = await reconcileOrchestration(member.taskId);
            if (result.execute) void result.execute().catch((error: unknown) => console.error("[batch] QA failed", error));
          });
        } catch (error) {
          // A full pool is a wait, not a decision for the owner: leave the member for the next tick.
          if (isCapacityWait(error) || isGithubWait(error)) continue;
          await mutateBatch(batch.id, (current) => { current.members.find((item) => item.taskId === member.taskId)!.blocker = error instanceof Error ? error.message : String(error); });
        }
      }
      await settleBatchClaims(batch.id);
    }
    for (const batch of readBatchLedger().batches.filter((item) => item.profile === activeTaskProfile() && ["paused", "cancelled"].includes(item.state))) await settleBatchClaims(batch.id);
    for (const batch of readBatchLedger().batches.filter((item) => item.profile === activeTaskProfile() && item.state !== "prepared")) for (const member of batch.members.filter((item) => item.pr && item.artifact)) {
      if (Date.parse(member.pr!.checkedAt ?? "") > Date.now() - 60_000) continue;
      let state = member.pr!.state, checks = "unavailable", gap: string | undefined;
      try {
        const pr = await readBatchPr(member); state = pr.state;
        if (pr.headRefOid !== member.pr!.head || pr.baseRefName !== member.pr!.base || pr.isDraft && !member.pr!.pipelineFirst) gap = "Published PR head/base or readiness changed; this batch's review no longer proves its current artifact.";
        else { const result = await readCommitChecks(member.artifact!.cwd, member.pr!.head); checks = result.available ? result.state : "unavailable"; }
      } catch { gap = "Published PR state is unavailable; no passing GitHub result has been inferred."; }
      await mutateBatch(batch.id, (current) => { const item = current.members.find((item) => item.taskId === member.taskId)!; item.pr!.state = state; item.pr!.checks = checks; item.pr!.checkedAt = new Date().toISOString(); if (gap && !item.gaps.includes(gap)) item.gaps.push(gap); });
    }
  }, { waitMs: 1000 });
}
async function settleBatchClaims(batchId: string) {
  const current = readBatch(batchId);
  for (const member of current.members) {
    try { await recoverBatchChecks(batchId, member); }
    catch (error) { const blocker = "Command ownership needs recovery: " + (error instanceof Error ? error.message : String(error)); if (member.blocker !== blocker) await mutateBatch(batchId, (batch) => { batch.members.find((item) => item.taskId === member.taskId)!.blocker = blocker; }); }
  }
  for (const member of current.members.filter((item) => item.terminal && !item.closeout?.completedAt)) {
    if (batchMemberChecksRunning(member) || batchMemberQaRunning(batchId, member) || listCapacityRuns().some((run) => run.spec.batchId === batchId && run.spec.activity?.taskId === member.taskId)) continue;
    try { await recoverBatchCloseout(batchId, member.taskId); }
    catch (error) { await mutateBatch(batchId, (batch) => { batch.members.find((item) => item.taskId === member.taskId)!.blocker = `Closeout needs recovery: ${error instanceof Error ? error.message : String(error)}`; }); }
  }
  if (current.state === "cancelled") for (const member of current.members) {
    if (listCapacityRuns().some((run) => run.spec.batchId === batchId && run.spec.activity?.taskId === member.taskId) || batchMemberChecksRunning(member) || batchMemberQaRunning(batchId, member)) continue;
    const child = readOrchestration(member.taskId);
    if (child?.batchId !== batchId || child.status === "stopped") continue;
    stopPreview(member.taskId);
    await mutateOrchestration(member.taskId, null, (saved) => {
      if (!saved || saved.batchId !== batchId) return null;
      saved.status = "stopped"; saved.lastError = "Batch cancelled. Kept the owned worktree, branch and evidence."; return saved;
    });
  }
  await mutateBatchLedger((ledger) => {
    const batch = ledger.batches.find((item) => item.id === batchId)!;
    for (const member of batch.members) {
      const active = batchMemberChecksRunning(member) || batchMemberQaRunning(batchId, member) || listCapacityRuns().some((run) => run.spec.batchId === batch.id && run.spec.activity?.taskId === member.taskId);
      const child = readOrchestration(member.taskId);
      const cancelledChildSettled = batch.state === "cancelled" && (!child || child.batchId === batch.id && child.status === "stopped");
      if (!active && (member.terminal && member.closeout?.completedAt || cancelledChildSettled)) {
        const key = claimKey(batch.profile, member.taskId);
        if (ledger.claims[key] === batch.id) delete ledger.claims[key];
        member.cleanup ??= "Kept owned branch and worktree for review; no shared resources removed.";
      }
    }
    if (batch.state === "running" && batch.members.every((member) => member.terminal && member.closeout?.completedAt)) batch.state = "settled";
  });
}
export async function executeBatchAction(operation: "prepare" | "start" | "read" | "control", raw: unknown, origin: string) {
  if (operation === "prepare") return { status: 200, body: await prepareBatch(batchPrepareInput.parse(raw), origin) };
  if (operation === "start") return { status: 200, body: await startBatch(batchStartInput.parse(raw)) };
  if (operation === "control") return { status: 200, body: await controlBatch(batchControlInput.parse(raw)) };
  const input = batchReadInput.parse(raw); assertBatchProfile(input.profile);
  return { status: 200, body: input.batchId ? batchView(readBatch(input.batchId)) : { batches: readBatchLedger().batches.filter((item) => item.profile === input.profile).map(batchView) } };
}
