import { repoGitCi, repoGitCiDashboard, repoGitCiInput } from "../../../../../../../../../packages/shared/actions/repos";
import { httpAction } from "../../../../../../lib/actions/http";
import { readCommitChecks } from "../../../../../../lib/github/commit-ci";
import { repoDashboardQueryHttp, withScannedRepo, type RepoParams } from "../_shared";

/**
 * Rolled-up CI state for one commit, via `gh` (which expands the
 * `{owner}/{repo}` placeholders against the repo's own remote).
 *
 * Scoped to a single sha — the commit detail pane asks for exactly one — so
 * paging through history never spams the GitHub API. Any gh failure degrades
 * to `state: "none"`; the chip simply doesn't render.
 */
export async function GET(req: Request, routeParams: RepoParams) {
  const { name } = await routeParams.params;
  const commit = (new URL(req.url).searchParams.get("commit") ?? "").trim();
  const input = { name, commit };
  if (!repoGitCiInput.safeParse(input).success) return repoDashboardQueryHttp(repoGitCiDashboard, req, routeParams, readCommitCi);
  return httpAction(repoGitCi, {
    input: () => input,
    context: () => ({ ci: async () => {
      const response = await readCommitCi(req, routeParams);
      return { status: response.status, body: await response.json() };
    } }),
    response: (result) => Response.json(result.response.body, { status: result.response.status }),
  })(req);
}

async function readCommitCi(req: Request, { params }: RepoParams) {
  const { name } = await params;
  const resolved = withScannedRepo(name);
  if (!resolved.ok) return resolved.response;

  const commit = (new URL(req.url).searchParams.get("commit") ?? "").trim();
  if (!/^[0-9a-f]{7,40}$/.test(commit)) {
    return Response.json({ error: "Invalid commit" }, { status: 400 });
  }

  return Response.json(await readCommitChecks(resolved.repoRoot, commit));
}
