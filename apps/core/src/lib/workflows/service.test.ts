import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { actOnWorkflow, refreshWorkflowEvidence } from "./service";
import { updateWorkflow } from "./store";

let notes: string;
beforeEach(() => {
  notes = fs.mkdtempSync(path.join(os.tmpdir(), "devhub-terminal-workflow-"));
  vi.stubEnv("NOTES_DIR", notes);
  vi.stubEnv("TASKS_DIR", path.join(notes, "tasks"));
  vi.stubEnv("DEVHUB_CONFIG_DIR", path.join(notes, "config"));
});
afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(notes, { recursive: true, force: true }); });

it.each(["complete", "abandoned"] as const)("preserves %s historical evidence until the workflow is explicitly resumed", async (status) => {
  const historical = await updateWorkflow("task", undefined, (workflow) => {
    workflow.stage = "draft-pr"; workflow.status = status;
    workflow.checks.push({ id: "check", runId: "implementation", fingerprint: "released-checkout", command: "npm test", startedAt: new Date().toISOString(), exitCode: 0, outcome: "passed" });
    workflow.reviews.push({ runId: "review", fingerprint: "released-checkout", verdict: "pass", findings: "", recordedAt: new Date().toISOString() });
    return "Finished work";
  });
  expect(await refreshWorkflowEvidence("task")).toEqual(historical);
  await actOnWorkflow({ taskId: "task", action: "status", status: "active", revision: historical.revision });
  const resumed = await refreshWorkflowEvidence("task");
  expect(resumed.checks[0].stale).toBe(true);
  expect(resumed.reviews[0].stale).toBe(true);
  expect(resumed.status).toBe("blocked");
});
