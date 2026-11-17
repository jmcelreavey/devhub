import { formatAgentActivityTrailForResume } from "../../../../../packages/shared/ui-lib/tasks/task-agent-resume";
import { readRunEvents } from "./run-files";
import type { AgentRun } from "./store";

const ORIGINAL_ASK_MAX = 4_000;
const RESULT_MAX = 4_000;

function clip(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max)}\n…(truncated)` : trimmed;
}

/**
 * The prompt for a new session that picks up where an earlier run left off.
 *
 * Agent sessions live with the agent runtime on one machine. Continue from
 * another machine, after Paseo was reset, or after the chat was deleted, and
 * the session is simply not there. That is normal, not an error: start a new
 * session and hand it what DevHub saved about the earlier run (what was asked,
 * how it ended, and its activity notes), then the new request.
 */
export function freshContinuationPrompt(parent: AgentRun | null, prompt: string): string {
  if (!parent) return prompt;
  let trail = "";
  try {
    trail = formatAgentActivityTrailForResume(readRunEvents(parent.dir, 0, 500).events);
  } catch {
    // Events are a nice-to-have; the original ask and result still carry the thread.
  }
  const sections = [
    `You are continuing earlier work in a new session: the previous session ("${parent.spec.title}") is not available here, so nothing from it is in your context. Pick it up from the notes below and the current state of ${parent.spec.cwd}.`,
    `## What was asked before\n${clip(parent.spec.prompt, ORIGINAL_ASK_MAX)}`,
    parent.status.resultText?.trim() ? `## How it ended\n${clip(parent.status.resultText, RESULT_MAX)}` : "",
    parent.status.error?.trim() ? `## Last error\n${clip(parent.status.error, 1_000)}` : "",
    trail ? `## Activity notes\n${trail}` : "",
    `## Now\n${prompt}`,
  ];
  return sections.filter(Boolean).join("\n\n");
}
