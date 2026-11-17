import { radarReleaseView } from "../../../../../../../packages/shared/actions/workspace";
import { withErrorHandler } from "../../../../lib/api-utils";
import { presentReleaseRadar } from "../../../../lib/release-radar/present";
import { runReleaseRadar } from "../../../../lib/release-radar/scan";
import { resolveOwnedRepos } from "../../../../lib/ownership/owned-repos";
import path from "node:path";


/**
 * GET /api/radar/releases?prodOnly=1
 *
 * Where the estate disagrees with itself about a dependency's major version.
 *
 * Acknowledgements use `behindRepos.length` as the watermark, so acknowledging
 * a split across three laggards stays quiet at three and re-surfaces when a
 * fourth repo falls behind. Same store and same semantics as capability drift —
 * two radar surfaces behaving differently is how the first one became
 * unreadable.
 *
 * `prodOnly` filters the view, not the prune set: a hidden dev-only ack must
 * still be there when you turn the filter off.
 */
export const GET = withErrorHandler(async (req: Request) => {
  const params = new URL(req.url).searchParams;
  const prodOnly = params.get("prodOnly") === "1";
  const ownedOnly = params.get("scope") === "owned";

  return await radarReleaseView.handler({ prodOnly }, { execute: async () => {
    const repoPaths = ownedOnly
      ? new Set((await resolveOwnedRepos()).flatMap((repo) => repo.localPath ? [path.resolve(repo.localPath)] : []))
      : undefined;
    return Response.json(presentReleaseRadar(runReleaseRadar({}, repoPaths), prodOnly, { prune: !ownedOnly }));
  } }) as Response;
}, "release radar");
