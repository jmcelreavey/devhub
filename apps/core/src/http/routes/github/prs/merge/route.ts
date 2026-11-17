import { prMergePreview, prMergePreviewInput, prResolveMergeConflicts } from "../../../../../../../../packages/shared/actions/integrations";
import { httpAction } from "../../../../../lib/actions/http";
import { isSameOriginStrict, parseBody, requireDashboardAuth, withErrorHandler } from "../../../../../lib/api-utils";
import { previewGithubMerge } from "../../../../../lib/integrations/github-review-threads";
import { integrationFailure } from "../../../../../lib/integrations/write-api";
import { AgentDispatchError } from "../../../../../lib/agent-runs/dispatch";
import { TaskAgentResumeError } from "../../../../../domains/tasks/resume-task-agent";
import { resolvePrMergeConflicts } from "../../../../../lib/github/resolve-merge-conflicts";
import { isValidTaskAgentTaskId } from "../../../../../domains/tasks/task-agent-runs";

export async function GET(request: Request) {
  const auth = requireDashboardAuth(request); if (!auth.ok) return auth.response;
  const params = new URL(request.url).searchParams;
  const parsed = prMergePreviewInput.safeParse({ repo: params.get("repo"), number: Number(params.get("number")) });
  if (!parsed.success) return Response.json({ error: "Choose a valid GitHub PR." }, { status: 400 });
  try {
    return await httpAction(prMergePreview, {
      input: () => parsed.data,
      context: () => ({ read: (repo, number) => previewGithubMerge("default", repo, number, { signal: request.signal }) }),
      response: (result) => Response.json(result, { headers: { "Cache-Control": "no-store" } }),
    })(request);
  } catch (error) { return integrationFailure(error); }
}

const ResolveConflictsInput = prResolveMergeConflicts.input.refine((input) => !input.taskId || isValidTaskAgentTaskId(input.taskId), "Invalid taskId");

export const POST = withErrorHandler(async (request: Request) => {
  const auth = requireDashboardAuth(request); if (!auth.ok) return auth.response;
  if (!isSameOriginStrict(request)) return Response.json({ error: "Use a same-origin request." }, { status: 403 });
  const parsed = await parseBody(request, ResolveConflictsInput); if (!parsed.ok) return parsed.response;
  try {
    const result = await prResolveMergeConflicts.handler(parsed.data, {
      resolve: (input) => resolvePrMergeConflicts(input, new URL(request.url).origin, request.signal),
    });
    return Response.json(result, { status: 201 });
  } catch (error) {
    if (error instanceof TaskAgentResumeError || error instanceof AgentDispatchError) return Response.json({ error: error.message }, { status: error.status });
    return integrationFailure(error);
  }
}, "github.prs.resolveMergeConflicts");
