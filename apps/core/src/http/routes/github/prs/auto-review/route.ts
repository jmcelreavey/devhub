/**
 * POST /api/github/prs/auto-review — start agent reviews for review-requested PRs.
 *
 * Same prompt + note path as the UI "Review with agent" action. Never posts
 * GitHub review comments. Auth: requireDashboardAuth (same-origin / secret).
 *
 * Body: `{ dryRun?: boolean, limit?: number, url?: string }` — `url` limits the
 * pass to that PR (the UI confirms a specific PR, then starts exactly it).
 * Returns: `{ dryRun, started, skipped, errors, candidates? }`
 */
import { z } from "zod";
import { prAutoReview, prAutoReviewRead, prAutoReviewTarget, prAutoReviewTargetInput } from "../../../../../../../../packages/shared/actions/work";
import { httpAction } from "../../../../../lib/actions/http";
import { parseBody, requireDashboardAuth, withErrorHandler } from "../../../../../lib/api-utils";
import { isGithubCliAuthenticated, mapGithubCliError } from "../../../../../lib/gh-exec";
import { reviewNoteActivityByPath } from "../../../../../lib/notes/review-index-server";
import { autoReviewConcurrency, hasSavedAutoReview, loadAutoReviewQueue, runAutoPrReview } from "../../../../../lib/github/auto-pr-review";

import { listAutoPrReviewRecords } from "../../../../../lib/github/auto-pr-review-state";
import { readAgentRun } from "../../../../../lib/agent-runs/store";
import { fetchPrState } from "../../../../../lib/github/pr-state";
import { parseGithubPrUrl } from "../../../../../../../../packages/shared/ui-lib/entity-links/parse-pr";
import { getTaskProfileOverview } from "../../../../../domains/tasks/profiles";
import type { PrReviewQueueEntry } from "../../../../../../../../packages/shared/github/pr-types";


const BodySchema = prAutoReviewTargetInput;

function localReviews() {
  const profile = getTaskProfileOverview().active ?? "default";
  const records = listAutoPrReviewRecords().filter(record => (record.workProfile ?? "default") === profile);
  const reviews: PrReviewQueueEntry[] = records.map(record => {
    const state = record.runId ? readAgentRun(record.runId)?.status.state : undefined;
    return {
      url: record.url, repo: record.repo, number: record.number, runId: record.runId, notePath: record.notePath,
      state: hasSavedAutoReview(record) ? "ready" : state === "queued" || state === "starting" ? "queued"
        : state && !["completed", "succeeded", "failed", "cancelled"].includes(state) ? "running" : "failed",
    };
  });
  const incomplete = records.filter(record => reviews.some(review => review.url === record.url && review.state === "failed"))
    .map(record => ({ repo: record.repo, number: record.number, runId: record.runId, attempts: record.attempts ?? 1 }));
  return { reviews, incomplete };
}

export const POST = withErrorHandler(async (req: Request) => {
  const auth = requireDashboardAuth(req);
  if (!auth.ok) return auth.response;

  const parsed = await parseBody(req, BodySchema);
  if (!parsed.ok) return parsed.response;

  const review = async () => {
    const response = await runReview(parsed.data);
    return { status: response.status, body: await response.json() };
  };
  if (parsed.data.url !== undefined) {
    return httpAction(prAutoReviewTarget, {
      input: () => parsed.data,
      context: () => ({ review }),
      response: (response) => Response.json(response.body, { status: response.status }),
    })(req);
  }
  return httpAction(prAutoReview, {
    input: () => ({ confirm: parsed.data.dryRun !== true, limit: parsed.data.limit }),
    context: () => ({ review }),
    response: ({ response }) => Response.json(response.body, { status: response.status }),
  })(req);
}, "github.prs.auto-review");

async function runReview(input: z.output<typeof BodySchema>) {
  const configured = await isGithubCliAuthenticated();
  if (!configured) {
    return Response.json(
      {
        dryRun: input.dryRun === true,
        started: [],
        skipped: [],
        errors: [{ repo: "", number: 0, url: "", error: "GitHub CLI not authenticated — run `gh auth login`." }],
        configured: false,
      },
      { status: 503 },
    );
  }

  try {
    const target = input.url ? parseGithubPrUrl(input.url) : null;
    const targetState = target ? await fetchPrState(target.repo, target.number) : null;
    if (targetState && targetState.state !== "OPEN") {
      return Response.json({ error: "Only open pull requests can be reviewed." }, { status: 409 });
    }
    const canonicalTarget = targetState ? parseGithubPrUrl(targetState.url) : null;
    if (targetState && !canonicalTarget) {
      return Response.json({ error: "GitHub returned an invalid pull request URL." }, { status: 502 });
    }
    const queue = targetState && canonicalTarget
      ? { reviews: [{ repo: canonicalTarget.repo, number: canonicalTarget.number, url: targetState.url, title: targetState.title, draft: targetState.isDraft, updatedAt: targetState.updatedAt, headSha: targetState.headSha }] }
      : await loadAutoReviewQueue();
    const result = await runAutoPrReview({
      ...queue,
      ...(targetState ? { targetUrl: targetState.url } : {}),
      noteActivityByPath: reviewNoteActivityByPath(),
      dryRun: input.dryRun === true,
      concurrency: input.limit ?? autoReviewConcurrency(),
    });
    return Response.json({ ...result, configured: true });
  } catch (error) {
    console.error("[api:github:prs:auto-review]", error);
    const mapped = mapGithubCliError(error);
    return Response.json({ error: mapped.error }, { status: mapped.status });
  }
}

/** GET — dry-run candidate listing (same selection, no starts). */
export const GET = withErrorHandler(async (req: Request) => {
  const auth = requireDashboardAuth(req);
  if (!auth.ok) return auth.response;
  const scope = new URL(req.url).searchParams.get("scope");
  return httpAction(prAutoReviewRead, {
    input: () => ({ scope: scope === "local" ? "local" as const : "candidates" as const }),
    context: () => ({ read: async (value) => {
      const response = await readAutoReview(value);
      return { status: response.status, body: await response.json() };
    } }),
    response: response => Response.json(response.body, { status: response.status }),
  })(req);
}, "github.prs.auto-review.get");

async function readAutoReview(scope: string | null) {
  if (scope === "local") {
    return Response.json(localReviews());
  }

  const configured = await isGithubCliAuthenticated();
  if (!configured) {
    return Response.json({ configured: false, dryRun: true, started: [], skipped: [], errors: [], candidates: [] });
  }

  try {
    const result = await runAutoPrReview({
      ...(await loadAutoReviewQueue()),
      noteActivityByPath: reviewNoteActivityByPath(),
      dryRun: true,
      concurrency: autoReviewConcurrency(),
    });
    return Response.json({ ...result, ...localReviews(), configured: true });
  } catch (error) {
    console.error("[api:github:prs:auto-review:get]", error);
    const mapped = mapGithubCliError(error);
    return Response.json({ error: mapped.error }, { status: mapped.status });
  }
}
