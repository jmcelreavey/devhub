import { expect, it } from "vitest";
import {
  creationIssueTypeRequiresSubtask,
  inferIssueTypeFromText,
  issueTypeForParent,
  normalizeRequestedIssueType,
  resolveCreationIssueType,
} from "./issue-type";

it("keeps Tasks under an Epic and Sub-tasks under any other parent", () => {
  expect(issueTypeForParent("Epic")).toBe("Task");
  expect(issueTypeForParent("Task")).toBe("Sub-task");
  expect(issueTypeForParent("Bug")).toBe("Sub-task");
  expect(issueTypeForParent(undefined)).toBe("Sub-task");
});

it("only requires a Sub-task when a non-Epic parent is present", () => {
  expect(creationIssueTypeRequiresSubtask(undefined, false)).toBe(false);
  expect(creationIssueTypeRequiresSubtask("Epic", true)).toBe(false);
  expect(creationIssueTypeRequiresSubtask("Task", true)).toBe(true);
  expect(creationIssueTypeRequiresSubtask(undefined, true)).toBe(true);
});

it("normalises a requested Task or Bug and ignores other types", () => {
  expect(normalizeRequestedIssueType("bug")).toBe("Bug");
  expect(normalizeRequestedIssueType(" Task ")).toBe("Task");
  expect(normalizeRequestedIssueType("Sub-task")).toBe(null);
  expect(normalizeRequestedIssueType("Story")).toBe(null);
});

it("infers Bug from a bug report and Task otherwise", () => {
  expect(inferIssueTypeFromText("Paywall sorts monthly first", "Steps to reproduce:\n1. Open the paywall.")).toBe("Bug");
  expect(inferIssueTypeFromText("TypeError: crypto.randomUUID is not a function")).toBe("Bug");
  expect(inferIssueTypeFromText("Document the app release process")).toBe("Task");
});

it("keeps a requested Bug under an Epic or with no parent, and stays a Sub-task otherwise", () => {
  expect(resolveCreationIssueType({ requested: "Bug" })).toBe("Bug");
  expect(resolveCreationIssueType({ parentIssueType: "Epic", hasParent: true, requested: "Bug" })).toBe("Bug");
  expect(resolveCreationIssueType({ parentIssueType: "Epic", hasParent: true, text: "Fix the crash on launch" })).toBe("Bug");
  expect(resolveCreationIssueType({ parentIssueType: "Task", hasParent: true, requested: "Bug" })).toBe("Sub-task");
  expect(resolveCreationIssueType({ text: "Write the release docs" })).toBe("Task");
});
