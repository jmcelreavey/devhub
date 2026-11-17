import { createHash } from "node:crypto";
import { z } from "zod";
import type { GithubMergePreview } from "../../../../../packages/shared/github/merge-types";
import { githubRequest } from "./github-transport";
import { IntegrationError, type IntegrationContext } from "./types";

const Thread = z.object({
  id: z.string(), isResolved: z.boolean(), viewerCanResolve: z.boolean(), path: z.string(), line: z.number().nullable(),
  comments: z.object({ totalCount: z.number(), nodes: z.array(z.object({ body: z.string(), url: z.string(), author: z.object({ login: z.string() }).nullable() })) }),
  latestComment: z.object({ nodes: z.array(z.object({ id: z.string(), updatedAt: z.string() })) }),
});
const Page = z.object({
  errors: z.array(z.unknown()).optional(),
  data: z.object({ repository: z.object({ pullRequest: z.object({
    headRefOid: z.string(), reviewThreads: z.object({ nodes: z.array(Thread), pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }) }),
  }).nullable() }).nullable() }).nullable().optional(),
});

/** Read every page so confirmation cannot silently omit an unresolved conversation. */
export async function previewGithubMerge(account: string, repo: string, number: number, context: IntegrationContext): Promise<GithubMergePreview> {
  const [owner, name] = repo.split("/");
  const preview: GithubMergePreview = { headSha: "", threads: [] };
  let after: string | null = null;
  for (let page = 0; page < 20; page++) {
    const raw = await githubRequest(account, "graphql", context, "POST", {
      query: `query($owner:String!,$name:String!,$number:Int!,$after:String){repository(owner:$owner,name:$name){pullRequest(number:$number){
        headRefOid reviewThreads(first:100,after:$after){pageInfo{hasNextPage endCursor} nodes{
          id isResolved viewerCanResolve path line
          comments(first:1){totalCount nodes{body url author{login}}}
          latestComment:comments(last:1){nodes{id updatedAt}}
        }}
      }}}`, variables: { owner, name, number, after },
    });
    const result = Page.parse(raw);
    const pr = result.data?.repository?.pullRequest;
    if (result.errors?.length || !pr) throw new IntegrationError("unavailable", "Couldn't load the PR's review threads. Check it on GitHub before merging.");
    if (preview.headSha && preview.headSha !== pr.headRefOid) throw new IntegrationError("conflict", "The PR changed while loading its review threads. Refresh before merging.");
    preview.headSha = pr.headRefOid;
    for (const thread of pr.reviewThreads.nodes) {
      if (thread.isResolved) continue;
      const comment = thread.comments.nodes[0];
      // Bind consent to the displayed conversation, including replies added after the dialog opened.
      const revision = createHash("sha256").update(JSON.stringify(thread)).digest("hex");
      preview.threads.push({ id: thread.id, revision, path: thread.path, line: thread.line, viewerCanResolve: thread.viewerCanResolve,
        body: (comment?.body ?? "Review thread").slice(0, 2000), author: comment?.author?.login ?? "Deleted user", url: comment?.url ?? `https://github.com/${repo}/pull/${number}` });
    }
    const info = pr.reviewThreads.pageInfo;
    if (!info.hasNextPage) return preview;
    if (!info.endCursor || info.endCursor === after) break;
    after = info.endCursor;
  }
  throw new IntegrationError("unavailable", "Couldn't load every review thread. Open the PR on GitHub to continue.");
}
