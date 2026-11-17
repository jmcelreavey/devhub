import { buildPrMergeConflictPrompt } from "../../../../../packages/shared/ui-lib/github/merge-conflict-prompt";
import { selectTaskImplementationRepo } from "../../../../../packages/shared/ui-lib/tasks/implement-repo";
import { resumeTaskAgent } from "../../domains/tasks/resume-task-agent";
import { dispatchAgentRun } from "../agent-runs/dispatch";
import { toAgentRunSummary } from "../agent-runs/store";
import { prepareGithubWrite } from "../integrations/github-write";
import { IntegrationError } from "../integrations/types";
import { defaultPaseoProvider, listPaseoProviders } from "../paseo/providers";
import { resolveLocalGithubRepos } from "../repos/resolution";

export interface ResolveMergeConflictsInput {
  repo: string;
  number: number;
  expectedHeadSha: string;
  taskId?: string;
  date?: string;
}

export async function resolvePrMergeConflicts(input: ResolveMergeConflictsInput, origin: string, signal: AbortSignal) {
  // Reuse merge preparation so stale HEADs, lost approval and other failures cannot start a writer.
  try {
    await prepareGithubWrite({
      action: "pr.merge", provider: "github", account: "default",
      ref: { provider: "github", account: "default", kind: "pr", id: `${input.repo}/${input.number}` },
      expectedHeadSha: input.expectedHeadSha,
    }, { signal });
    throw new IntegrationError("conflict", "This PR no longer has merge conflicts. Refresh before merging.");
  } catch (error) {
    if (!(error instanceof IntegrationError) || error.code !== "merge-conflicts") throw error;
  }
  signal.throwIfAborted();
  const prUrl = `https://github.com/${input.repo}/pull/${input.number}`;
  if (input.taskId && input.date) {
    return resumeTaskAgent({ taskId: input.taskId, date: input.date, origin, resolvePrUrl: prUrl, resolveMergeConflicts: true });
  }

  const localRepo = selectTaskImplementationRepo(input.repo, await resolveLocalGithubRepos());
  if (!localRepo) throw new IntegrationError("not-found", "Add a local checkout of this repository before resolving its merge conflicts.");
  const provider = defaultPaseoProvider(await listPaseoProviders());
  if (!provider) throw new IntegrationError("unavailable", "No agent is ready in Paseo. Check Agents → Connection.");
  const run = await dispatchAgentRun({
    provider, prompt: buildPrMergeConflictPrompt(prUrl), cwd: localRepo.repo.path,
    title: `Resolve conflicts · ${input.repo}#${input.number}`, depth: 0, worktree: true,
    activity: { source: "interactive", action: "resolve-pr-conflicts" },
  }, { canStart: () => !signal.aborted });
  return { run: toAgentRunSummary(run) };
}
