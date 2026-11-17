import { afterEach, expect, it, vi } from "vitest";
import {
  parsePersistedDockState,
  readAutoRunPref,
  shouldAutoCloseAgentTab,
  shouldExpandOnTerminalOpen,
  shouldInjectProposal,
  terminalOpenPolicy,
} from "./dock-state";

afterEach(() => vi.unstubAllGlobals());

it.each([
  { source: "mcp" },
  { source: "agent-job" },
  { autoRun: true },
  { source: "api", autoRun: true },
  { source: "mcp", initiator: "user" as const },
  { agentRun: true },
  { initiator: "agent" as const },
])("keeps programmatic terminal opens in the background: %j", (initiator) => {
  for (const userCollapsed of [false, true]) {
    for (const alwaysExpand of [false, true]) {
      const options = { ...initiator, userCollapsed, alwaysExpand };
      expect(shouldExpandOnTerminalOpen(options)).toBe(false);
      expect(terminalOpenPolicy(options)).toEqual({ expand: false, activate: false });
    }
  }
});

it("retains user-click expansion preferences and tab selection", () => {
  expect(terminalOpenPolicy({ initiator: "user", userCollapsed: false })).toEqual({ expand: true, activate: true });
  expect(terminalOpenPolicy({ source: "ui", userCollapsed: true })).toEqual({ expand: false, activate: true });
  expect(terminalOpenPolicy({ userCollapsed: true, alwaysExpand: true })).toEqual({ expand: true, activate: true });
});

it("does not select a background-only tab when restoring the dock", () => {
  const state = parsePersistedDockState(JSON.stringify({
    tabs: [{ id: 1, label: "MCP", agentRun: true, sessionId: "session-1" }],
    activeId: null,
    nextId: 1,
    open: true,
  }));
  expect(state?.activeId).toBeNull();
});

it("cleans up agent failures without mistaking silence or reconnection for completion", () => {
  expect(shouldAutoCloseAgentTab({ agentRun: true, exitCode: 1 })).toBe(true);
  expect(shouldAutoCloseAgentTab({ agentRun: true, exitCode: 0 })).toBe(true);
  expect(shouldAutoCloseAgentTab({ agentRun: true, status: "closed", exitCode: undefined })).toBe(true);
  expect(shouldAutoCloseAgentTab({ agentRun: true, status: "connecting", exitCode: undefined })).toBe(false);
  expect(shouldAutoCloseAgentTab({ agentRun: true, status: "open", exitCode: undefined })).toBe(false);
  expect(shouldAutoCloseAgentTab({ agentRun: false, status: "closed", exitCode: 1 })).toBe(false);
});

it("restores old tabs and session IDs while ignoring their renderer choices", () => {
  const state = parsePersistedDockState(JSON.stringify({
    tabs: [
      { id: 1, label: "Shell", sessionId: "session-1", engine: "xterm" },
      { id: 2, label: "Command", sessionId: "session-2", engine: "wterm" },
    ],
    activeId: 2,
    nextId: 2,
    open: true,
  }));

  expect(state?.tabs).toEqual([
    { id: 1, label: "Shell", sessionId: "session-1" },
    { id: 2, label: "Command", sessionId: "session-2" },
  ]);
  expect(state?.activeId).toBe(2);
});

it("defaults to auto-run while retaining destructive confirmation", () => {
  const getItem = vi.fn((): string | null => null);
  vi.stubGlobal("window", { localStorage: { getItem } });

  expect(readAutoRunPref()).toBe(true);
  expect(shouldInjectProposal({ autoRun: readAutoRunPref(), command: "echo hello" })).toBe(true);
  expect(shouldInjectProposal({ autoRun: readAutoRunPref(), command: "rm -rf /tmp/example" })).toBe(false);
  expect(shouldInjectProposal({ autoRun: true, command: "git push --force", skipConfirm: true })).toBe(false);
  expect(shouldInjectProposal({ autoRun: true, command: "echo hello", requiresConfirmation: true })).toBe(false);

  getItem.mockReturnValue("0");
  expect(readAutoRunPref()).toBe(false);
  expect(shouldInjectProposal({ autoRun: readAutoRunPref(), command: "echo hello" })).toBe(false);
  getItem.mockReturnValue("1");
  expect(readAutoRunPref()).toBe(true);
  getItem.mockReturnValue("other");
  expect(readAutoRunPref()).toBe(true);
  getItem.mockImplementation(() => { throw new Error("Storage unavailable"); });
  expect(readAutoRunPref()).toBe(true);
});
