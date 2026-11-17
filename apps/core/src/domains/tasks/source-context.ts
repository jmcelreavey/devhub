import type { SourceContextSnapshot, SourceContextView } from "../../../../../packages/shared/tasks/source-context";
export type { SourceContextView } from "../../../../../packages/shared/tasks/source-context";
import fs from "node:fs";
import { existingNoteFilePath, parseNoteFile } from "../../../../../packages/shared/vault/note-codec";
import { splitTaskNote, blockPlainText } from "../../../../../packages/shared/task-note/sections.ts";
import path from "node:path";
import { createHash } from "node:crypto";
import { getActiveTasksDir, getNotesDir } from "../../lib/notes/dir";
import { getJiraSourceContext } from "../../lib/jira/client";
import { writeAtomicNow } from "../../lib/atomic-write";
import { withPluginMutationLock } from "../../lib/plugins/lock";
import { currentTaskNode, loadTaskIndex } from "./task-index";
import { resolveTaskNotePath } from "./task-notes";
import { activeTaskProfile } from "./profile-request";

export class SourceContextConflict extends Error {}
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

function contextFile(taskId: string): string {
  if (!/^[\w-]{1,200}$/.test(taskId)) throw new Error("Invalid task ID.");
  return path.join(getActiveTasksDir(), ".source-context", taskId + ".json");
}
export function taskBriefIdentity(taskId: string, approvedRepoIds: readonly string[] = [], ownedOutput?: { kind: string; id: string; href?: string; label: string }): { revision: string; outsidePlan: string; outsidePlanBeforeRepoLink: string[]; beforeOwnedOutputLink: string[]; outsidePlanBeforeOwnedOutputLink: string[]; plan: string } {
  const node = currentTaskNode(loadTaskIndex(), taskId);
  if (!node) throw new Error("Task not found.");
  const notePath = resolveTaskNotePath(node.task, node.date);
  if (notePath.includes("..") || path.isAbsolute(notePath)) throw new Error("Invalid task note path.");
  let body = "";
  const filename = existingNoteFilePath(getNotesDir(), notePath);
  try { body = fs.readFileSync(path.join(getNotesDir(), filename), "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  const blocks: unknown = body ? parseNoteFile(body, filename) : [];
  if (!Array.isArray(blocks)) throw new Error("Couldn’t read the task brief.");
  const split = splitTaskNote(blocks);
  let inPlan = false;
  const plan = split.freeform.filter((block) => {
    if (block.type === "heading" && Number(block.props?.level) === 2) inPlan = /^(?:Plan|Acceptance(?: criteria)?|Verification)$/i.test(blockPlainText(block).trim());
    return inPlan;
  });
  const identity = (brief: typeof split.freeform, links: typeof node.task.links) => hash(JSON.stringify({ text: node.task.text, links, jiraKey: node.task.jiraKey,
    brief: [...brief, ...(split.sections.userNotes ?? [])].filter((block) => block.type !== "paragraph" || blockPlainText(block).trim() || block.children?.length).map(({ type, content, props, children }) => ({ type, content, props, children })) }));
  const outsidePlan = split.freeform.filter((block) => !plan.includes(block));
  const approvedRepos = new Set(approvedRepoIds.map((id) => id.toLowerCase()));
  // Recording the repository already approved by the host does not broaden a planner's scope.
  const withoutApprovedRepo = node.task.links?.filter((link) => link.kind !== "repo" || !approvedRepos.has(link.id.toLowerCase()));
  const outsidePlanBeforeRepoLink = withoutApprovedRepo && withoutApprovedRepo.length !== node.task.links?.length
    ? [identity(outsidePlan, withoutApprovedRepo), ...(!withoutApprovedRepo.length ? [identity(outsidePlan, undefined)] : [])] : [];
  const withoutOwnedOutput = ownedOutput && node.task.links?.filter((link) => !(link.kind === ownedOutput.kind && link.id === ownedOutput.id && link.href === ownedOutput.href && link.label === ownedOutput.label));
  const beforeOutputLink = (brief: typeof split.freeform) => withoutOwnedOutput && withoutOwnedOutput.length !== node.task.links?.length
    ? [identity(brief, withoutOwnedOutput), ...(!withoutOwnedOutput.length ? [identity(brief, undefined)] : [])] : [];
  return { revision: identity(split.freeform, node.task.links), outsidePlan: identity(outsidePlan, node.task.links), outsidePlanBeforeRepoLink, beforeOwnedOutputLink: beforeOutputLink(split.freeform), outsidePlanBeforeOwnedOutputLink: beforeOutputLink(outsidePlan), plan: hash(JSON.stringify(plan)) };
}

export function readSourceContext(taskId: string): SourceContextView {
  let snapshot: SourceContextSnapshot | null = null;
  try { snapshot = JSON.parse(fs.readFileSync(contextFile(taskId), "utf8")) as SourceContextSnapshot; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  const revision = taskBriefIdentity(taskId).revision;
  return { snapshot, briefRevision: revision, stale: !!snapshot &&
    (snapshot.reviewed?.sourceRevision !== snapshot.revision || snapshot.reviewed?.briefRevision !== revision) };
}

export function readSourceContextIfPresent(taskId: string): SourceContextView | null {
  return fs.existsSync(contextFile(taskId)) ? readSourceContext(taskId) : null;
}

export async function refreshSourceContext(taskId: string, expectedRevision: string | null): Promise<SourceContextView> {
  const node = currentTaskNode(loadTaskIndex(), taskId);
  if (!node) throw new Error("Task not found.");
  const key = node.task.jiraKey ?? node.task.links?.find((link) => link.kind === "jira")?.id;
  if (!key) throw new Error("Link a Jira ticket to refresh source context.");
  const profile = activeTaskProfile();
  const source = await getJiraSourceContext(key);
  const file = contextFile(taskId);
  return withPluginMutationLock(path.dirname(file), async () => {
    const current = readSourceContext(taskId);
    if ((current.snapshot?.revision ?? null) !== expectedRevision) throw new SourceContextConflict("Context changed while Jira was loading. Refresh and review the newer version.");
    if (activeTaskProfile() !== profile) throw new SourceContextConflict("The active task profile changed. Refresh before continuing.");
    const latest = currentTaskNode(loadTaskIndex(), taskId);
    const latestKey = latest?.task.jiraKey ?? latest?.task.links?.find((link) => link.kind === "jira")?.id;
    if (latestKey !== key) throw new SourceContextConflict("The linked Jira ticket changed. Refresh before continuing.");
    const snapshot: SourceContextSnapshot = {
      version: 1, revision: hash(JSON.stringify(source)), refreshedAt: new Date().toISOString(), source,
      ...(current.snapshot?.reviewed ? { reviewed: current.snapshot.reviewed } : {}),
    };
    writeAtomicNow(file, JSON.stringify(snapshot));
    return readSourceContext(taskId);
  });
}

export async function acknowledgeSourceContext(taskId: string, expectedRevision: string, expectedBriefRevision: string): Promise<SourceContextView> {
  const file = contextFile(taskId);
  const profile = activeTaskProfile();
  return withPluginMutationLock(path.dirname(file), async () => {
    if (activeTaskProfile() !== profile) throw new SourceContextConflict("The active task profile changed. Refresh before continuing.");
    const current = readSourceContext(taskId);
    if (!current.snapshot || current.snapshot.revision !== expectedRevision || current.briefRevision !== expectedBriefRevision) {
      throw new SourceContextConflict("The source or brief changed. Read the latest context before using it.");
    }
    if (current.snapshot.source.truncated || current.snapshot.source.comments.length !== current.snapshot.source.commentTotal) throw new SourceContextConflict("Full required Jira context is missing. Refresh it before acknowledgement.");
    writeAtomicNow(file, JSON.stringify({
      ...current.snapshot, reviewed: { sourceRevision: expectedRevision, briefRevision: expectedBriefRevision, at: new Date().toISOString() },
    }));
    return readSourceContext(taskId);
  });
}
