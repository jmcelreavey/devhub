import { describe, expect, it } from "vitest";
import { collapseTaskRowStage, isImplementJiraStatus, isReviewJiraStatus } from "./row-stage.ts";

describe("jira status synonyms", () => {
  it("treats Code Review as a review stage and Implement as in-progress", () => {
    expect(isReviewJiraStatus("Code Review")).toBe(true);
    expect(isReviewJiraStatus("In Review")).toBe(true);
    expect(isImplementJiraStatus("Implement")).toBe(true);
    expect(isImplementJiraStatus("Code Review")).toBe(false);
  });
});

describe("collapseTaskRowStage", () => {
  it("folds Implement + Auto + Running into one Running · auto pill", () => {
    const stage = collapseTaskRowStage({
      jiraStatus: "Implement",
      autoLabel: "Implement",
      autoKind: "running",
      agentKind: "running",
      agentLabel: "Running",
      isAuto: true,
      workActionKind: "progress",
      workActionLabel: "View progress",
    });
    expect(stage.stageLabel).toBe("Running · auto");
    expect(stage.hideJiraStatus).toBe(true);
    expect(stage.hideAutoSwitch).toBe(true);
    expect(stage.hideAgentChip).toBe(true);
    expect(stage.hideWorkAction).toBe(true);
  });

  it("folds Ready for review + Continue + Code Review into one stage pill", () => {
    const stage = collapseTaskRowStage({
      jiraStatus: "Code Review",
      autoLabel: "Ready for review",
      autoKind: "ready",
      agentKind: "ready",
      agentLabel: "Continue",
      isAuto: true,
      workActionKind: "review",
      workActionLabel: "Review",
    });
    expect(stage.stageLabel).toBe("Ready for review");
    expect(stage.hideJiraStatus).toBe(true);
    expect(stage.hideAgentChip).toBe(true);
    expect(stage.hideWorkAction).toBe(true);
    expect(stage.hideAutoSwitch).toBe(true);
    expect(stage.keepAttentionChip).toBe(false);
  });

  it("keeps a CI failing attention pill beside a collapsed review stage", () => {
    const stage = collapseTaskRowStage({
      jiraStatus: "Code Review",
      autoLabel: "Ready for review",
      autoKind: "ready",
      agentKind: "attention",
      agentLabel: "CI failing",
      isAuto: true,
    });
    expect(stage.keepAttentionChip).toBe(true);
    expect(stage.hideJiraStatus).toBe(true);
    expect(stage.stageLabel).toBe("Ready for review");
  });

  it("hides PR merged/closed agent chips when a linked PR pill already shows that state", () => {
    const stage = collapseTaskRowStage({
      agentKind: "merged",
      agentLabel: "PR merged",
      hasLinkedPr: true,
    });
    expect(stage.hideAgentChip).toBe(true);
    expect(stage.stageLabel).toBeNull();
  });
});
