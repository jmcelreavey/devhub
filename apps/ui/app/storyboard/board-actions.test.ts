import { afterEach, expect, it, vi } from "vitest";
import type { BoardCard } from "../../../../packages/shared/ui-lib/storyboard/notes-board-shared";
import { AGENT_CONVERSATION_EVENT } from "@/lib/agent-handoff";
import { resolvePrFeedback } from "./board-actions";

afterEach(() => vi.unstubAllGlobals());

it("opens the run in chat when PR feedback resolution fails during startup", async () => {
  const window = new EventTarget();
  const opened: unknown[] = [];
  window.addEventListener(AGENT_CONVERSATION_EVENT, (event) => opened.push((event as CustomEvent).detail));
  vi.stubGlobal("window", window);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ run: { id: "failed-run", state: "failed", error: "The previous chat was busy." } }, { status: 201 })));

  const card = { taskId: "task", date: "2026-11-13" } as BoardCard;
  const result = await resolvePrFeedback(card, "https://github.com/acme/app/pull/42");

  expect(result).toMatchObject({ ok: false, runId: "failed-run" });
  expect(opened).toEqual([{ runId: "failed-run" }]);
});
