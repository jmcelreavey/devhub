import { apiBase, getResolvedJiraEnv, jsonHeaders } from "./env";
import { pickAtlassianAvatarUrl } from "./avatars";

export interface JiraAssignableUser {
  accountId: string;
  displayName: string;
  avatarUrl?: string;
}

interface JiraUserPayload {
  accountId?: string;
  displayName?: string;
  active?: boolean;
  accountType?: string;
  avatarUrls?: Parameters<typeof pickAtlassianAvatarUrl>[0];
}

/** People Jira allows on this ticket, so a pick can't fail on project permissions. */
export async function searchAssignableUsers(key: string, query: string, signal?: AbortSignal): Promise<JiraAssignableUser[]> {
  const j = getResolvedJiraEnv();
  if (!j) throw new Error("Jira is not configured.");
  const params = new URLSearchParams({ issueKey: key, query, maxResults: "8" });
  const res = await fetch(`${apiBase(j)}/user/assignable/search?${params}`, { signal, headers: jsonHeaders(j) });
  if (!res.ok) throw new Error(`Jira API ${res.status} while searching assignees for ${key}`);
  const users = (await res.json()) as JiraUserPayload[];
  return (Array.isArray(users) ? users : []).flatMap((user) => {
    if (!user.accountId || user.active === false || (user.accountType && user.accountType !== "atlassian")) return [];
    const avatarUrl = pickAtlassianAvatarUrl(user.avatarUrls);
    return [{ accountId: user.accountId, displayName: user.displayName ?? "Unnamed user", ...(avatarUrl ? { avatarUrl } : {}) }];
  });
}
