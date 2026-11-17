import { jiraAssigneesSearch, type WorkWriteResponse } from "../../../../../../../../../packages/shared/actions/work";
import { httpAction } from "../../../../../../lib/actions/http";
import { requireDashboardAuth, notConfigured } from "../../../../../../lib/api-utils";
import { searchAssignableUsers } from "../../../../../../lib/jira/assignable";
import { getResolvedJiraEnv } from "../../../../../../lib/jira/env";

/** People who can be assigned this ticket, for the reviewer picker shown after a move to review. */
export async function GET(req: Request, { params }: { params: Promise<{ key: string }> }) {
  const auth = requireDashboardAuth(req); if (!auth.ok) return auth.response;
  if (!getResolvedJiraEnv()) return notConfigured("Jira");
  const { key } = await params;
  const input = jiraAssigneesSearch.input.safeParse({ key, query: new URL(req.url).searchParams.get("query") ?? "" });
  if (!input.success) return Response.json({ error: "Use a Jira ticket key and a search of up to 100 characters." }, { status: 400 });
  return httpAction(jiraAssigneesSearch, {
    input: () => input.data,
    context: () => ({ search: async (ticketKey: string, query: string): Promise<WorkWriteResponse> => {
      try {
        return { status: 200, body: { users: await searchAssignableUsers(ticketKey, query, req.signal) }, headers: { "Cache-Control": "no-store" } };
      } catch (error) {
        console.warn(`[jira] could not search assignees for ${ticketKey}`, error);
        return { status: 502, body: { error: "Couldn't search Jira users. Check the connection and retry." }, headers: {} };
      }
    } }),
    response: ({ status, body, headers }: WorkWriteResponse) => Response.json(body, { status, headers }),
  })(req);
}
