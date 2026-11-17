import { afterEach, describe, expect, it } from "vitest";
import {
  beginExternalCall,
  endExternalCall,
  listInFlightCalls,
  listRecentCalls,
  listSlowCalls,
  redactArgs,
  resetExecRegistry,
} from "./exec-registry";

afterEach(() => resetExecRegistry());

describe("redactArgs", () => {
  /**
   * This output is rendered in a page and returned by an MCP tool, so a token
   * reaching it would be a real leak rather than cosmetic noise.
   */
  it("redacts token-shaped arguments", () => {
    expect(redactArgs(["api", "ghp_abcdefghijklmnop"])).toEqual(["api", "‹redacted›"]);
    expect(redactArgs(["--token=supersecret"])).toEqual(["--token=‹redacted›"]);
    expect(redactArgs(["--password=hunter2"])).toEqual(["--password=‹redacted›"]);
  });

  /**
   * The DB client hands `mongosh`/`psql` URIs that carry credentials inline —
   * an Atlas SigV4 URI embeds the whole STS session token. Keep the host,
   * because that is what makes a stuck query identifiable.
   */
  it("redacts credentials from database URIs but keeps the host", () => {
    expect(
      redactArgs([
        "mongodb+srv://user:password@cluster0.example.mongodb.net/appdb?authMechanism=MONGODB-AWS",
      ]),
    ).toEqual(["mongodb+srv://‹redacted›@cluster0.example.mongodb.net/…"]);
    expect(redactArgs(["postgresql://user:password@db.example.com:5432/appdb"])).toEqual([
      "postgresql://‹redacted›@db.example.com:5432/…",
    ]);
  });

  it("redacts password-shaped env assignments passed as argv", () => {
    expect(redactArgs(["PGPASSWORD=iam-auth-token", "psql"])).toEqual([
      "PGPASSWORD=‹redacted›",
      "psql",
    ]);
  });

  it("leaves ordinary arguments intact", () => {
    expect(redactArgs(["status", "--porcelain", "-C", "/repos/atlas"])).toEqual([
      "status",
      "--porcelain",
      "-C",
      "/repos/atlas",
    ]);
  });

  it("redacts secret values passed separately from their option", () => {
    expect(redactArgs(["--token", "private-value", "--password", "private-password", "status"]))
      .toEqual(["--token", "‹redacted›", "--password", "‹redacted›", "status"]);
  });
});

describe("exec registry", () => {
  it("separates service lifetime from command latency while retaining timeout evidence", () => {
    const id = beginExternalCall({ file: "node", args: [], timeoutMs: 1000, managedService: true });
    expect(listInFlightCalls()).toEqual([]);
    expect(listInFlightCalls(true)).toHaveLength(1);
    endExternalCall(id, { ok: false, timedOut: true });
    expect(listSlowCalls()[0].timedOut).toBe(true);
  });
  it("reports a call as in flight until it ends", () => {
    const id = beginExternalCall({ file: "git", args: ["status"], timeoutMs: 1000 });
    expect(listInFlightCalls().map((c) => c.command)).toEqual(["git status"]);
    endExternalCall(id, { ok: true, timedOut: false });
    expect(listInFlightCalls()).toEqual([]);
  });

  /** A fast, successful call is noise; recording every one would bury the offenders. */
  it("does not record a fast successful call as slow", () => {
    const id = beginExternalCall({ file: "git", args: ["status"], timeoutMs: 1000 });
    endExternalCall(id, { ok: true, timedOut: false });
    expect(listSlowCalls()).toEqual([]);
    expect(listRecentCalls()).toMatchObject([{ id, command: "git status", ok: true }]);
  });

  it("always records a timeout, however short", () => {
    const id = beginExternalCall({ file: "gh", args: ["search"], timeoutMs: 1000 });
    endExternalCall(id, { ok: false, timedOut: true });
    expect(listSlowCalls().map((c) => [c.command, c.timedOut])).toEqual([["gh search", true]]);
  });
});
