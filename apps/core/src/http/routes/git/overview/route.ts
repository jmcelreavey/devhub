import { withErrorHandler } from "../../../../lib/api-utils";
import { httpAction } from "../../../../lib/actions/http";
import { coreGitOverview, coreGitSync } from "../../../../../../../packages/shared/actions/repos";
import { readGitOverview, startBackgroundFetchAll, syncAllRepos } from "../../../../lib/repos/git-overview";

/**
 * Cross-repo git snapshot for the Git hub rail. Cached for 60s server-side;
 * `?refresh=1` bypasses the cache (the UI's explicit refresh action).
 */
export const GET = withErrorHandler(async (req: Request) => httpAction(coreGitOverview, {
  input: () => ({ refresh: new URL(req.url).searchParams.get("refresh") === "1" }),
  context: () => ({ read: readTarget }),
  response: (result) => Response.json(result.body, { status: result.status }),
})(req), "git overview");

async function readTarget(input: { refresh?: boolean }) {
  return { status: 200, body: await readGitOverview({ refresh: input.refresh === true }) };
}

/** Fetch every clone, or fast-forward the ones that can take it. Returns the rescanned overview. */
export const POST = withErrorHandler(async (req: Request) => {
  const body = (await req.clone().json().catch(() => ({}))) as { action?: unknown; names?: unknown; background?: unknown; force?: unknown };
  return httpAction(coreGitSync, {
    input: () => ({
      action: body.action,
      background: body.background === true ? true : undefined,
      force: body.force === true ? true : undefined,
      names: Array.isArray(body.names) ? body.names.filter((name): name is string => typeof name === "string") : undefined,
    }),
    context: () => ({ sync: async (input) => {
      if (input.action === "fetch-all" && input.background) {
        // Nothing is awaited: the caller re-reads the overview for progress.
        return { status: 202, body: startBackgroundFetchAll({ force: input.force === true }) };
      }
      return { status: 200, body: await syncAllRepos(input.action, input.names) };
    } }),
    response: (result) => Response.json(result.body, { status: result.status }),
  })(req);
}, "git sync");
