import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { runBackground } from "@devhub/core/http/background";
import type { BatchMember } from "../../../../../packages/shared/ui-lib/storyboard/batches";
import { batchConcurrency } from "../../../../../packages/shared/ui-lib/storyboard/batches";
import { execExternal } from "../exec-external";
import { getNotesDir } from "../notes/dir";
import { worktreeFingerprint, artifactContentFingerprint } from "../workflows/fingerprint";
import { readWorkflow, updateWorkflow, invalidateEvidence } from "../workflows/store";
import { mutateBatch, readBatch } from "./store";
import { repositoryRuntime, repositoryVerificationScripts, repositoryPackageResolver, verificationScriptGraph } from "./runtime";
import { executeNativeBuild, readNativeBuildLease, validateNativeVerification, NATIVE_POLICY_FILE, nativePolicySchema } from "./native-work";
import { withAgentAdmission } from "../agent-runs/claims";
import { withPluginMutationLock } from "../plugins/lock";
import { batchWorkSlots } from "./capacity";
import { activeHeavyJobCount } from "../storyboard/heavy-jobs";
import { HEAVY_JOB_LIMIT } from "../storyboard/auto-mode";
import { commandProcessIdentity, processAlive, recoverCommandProcess } from "./command-process";
import { baselineTestGap, endsWithJest, ENV_FLAKE } from "./preexisting-check";

export const VERIFICATION_BLOCKER = "Verification failed or was interrupted. Inspect its log, fix the artifact and retry.";
export class BatchVerificationFailure extends Error {
  readonly findings: string[];
  constructor(findings: string[]) {
    super(VERIFICATION_BLOCKER);
    this.findings = findings.slice(0, 39).map((finding) => finding.slice(0, 500));
  }
}

const runningChecks = new Map<string, AbortController>();
/** Abort only controllers created by this process; never signal the dashboard PID saved in a receipt. */
export function cancelBatchChecks(batchId: string) {
  for (const [key, controller] of runningChecks) if (key.startsWith(batchId + ":")) controller.abort();
}

/** An absent host is not proof that its detached check or launch attempt stopped. */
export async function recoverBatchChecks(batchId: string, member: BatchMember, cancel = false) {
  const controller = runningChecks.get(batchId + ":" + member.taskId);
  if (controller) { if (cancel) controller.abort(); return; }
  if (!member.verification) return;
  return withPluginMutationLock(path.join(getNotesDir(), ".config", "orchestration-batches", "checks", batchId, member.taskId), async () => {
    const current = runningChecks.get(batchId + ":" + member.taskId);
    if (current) { if (cancel) current.abort(); return; }
    return recoverOwnedChecks(batchId, readBatch(batchId).members.find((item) => item.taskId === member.taskId)!, cancel);
  });
}
async function recoverOwnedChecks(batchId: string, member: BatchMember, cancel = false) {
  if (!member.verification) return;
  const checks = readWorkflow(member.taskId).checks.filter((check) => member.verification!.checkIds.includes(check.id) && check.outcome === "running");
  for (const check of checks) {
    if (check.batchId && check.batchId !== batchId) throw new Error("Check belongs to another batch. Ownership remains reserved.");
    if (processAlive(check.ownerPid)) { if (cancel) throw new Error("Another live host owns this check. Cancel it through that owner."); return; }
    await recoverCommandProcess(check.commandPid, check.commandProcess, check.cwd ?? member.repo!.cwd, cancel);
    await updateWorkflow(member.taskId, undefined, (workflow) => {
      const saved = workflow.checks.find((item) => item.id === check.id)!;
      Object.assign(saved, { outcome: "interrupted", finishedAt: new Date().toISOString(), detail: "Host restarted. Proved the saved command group stopped; Auto can repair and rerun verification." });
      workflow.status = "blocked"; return "Recovered stopped batch command";
    });
  }
}

/** Persist the command claimant before starting it. Recovery never reruns an uncertain check. */
export async function ensureBatchChecks(batchId: string, member: BatchMember, cwd: string, runId: string): Promise<boolean> {
  await (await import("../qa/service")).qaRunsWithRecovery();
  return withPluginMutationLock(path.join(getNotesDir(), ".config", "orchestration-batches", "checks", batchId, member.taskId), () => ensureOwnedChecks(batchId, member.taskId, cwd, runId));
}
async function ensureOwnedChecks(batchId: string, taskId: string, cwd: string, runId: string): Promise<boolean> {
  const batch = readBatch(batchId);
  const member = batch.members.find((item) => item.taskId === taskId)!;
  const base = member.repo!.sha;
  if (member.verification) {
    const checks = readWorkflow(member.taskId).checks.filter((check) => member.verification!.checkIds.includes(check.id));
    if (checks.length !== member.verification.checkIds.length) throw new Error("Verification evidence is missing.");
    // An edit invalidates the result, not ownership of commands that are still running.
    if (checks.some((check) => check.outcome === "running")) {
      if (!runningChecks.has(batchId + ":" + member.taskId)) await recoverOwnedChecks(batchId, member);
      return false;
    }
  }
  const fingerprint = await worktreeFingerprint(cwd);
  const content = await artifactContentFingerprint(cwd, base);
  if (member.verification?.fingerprint === fingerprint) {
    const checks = readWorkflow(member.taskId).checks.filter((check) => member.verification!.checkIds.includes(check.id));
    const stopped = checks.filter((check) => check.outcome !== "passed" || check.stale);
    if (stopped.some((check) => check.batchId !== batchId)) throw new Error("Failed check belongs to another batch. Ownership remains reserved.");
    if (stopped.some((check) => check.runId === runId)) throw new BatchVerificationFailure(stopped.map((check) => `${check.command}: ${check.stale ? "stale" : check.outcome}.${check.logPath ? ` Log: ${check.logPath}` : ""} ${check.detail ?? ""}`));
    if (!stopped.length) return true;
    // A completed repair may fix the environment without changing tracked bytes.
    // Its new run id authorises fresh checks; prior failed receipts remain intact.
  }
  const runtime = await repositoryRuntime(cwd);
  const resolvePackage = repositoryPackageResolver(cwd, runtime.packageManagerVersion, runtime.packageManager);
  const commandFor = (script: string) => `${runtime.packageManager} run ${script}`;
  let commands: string[];
  try { commands = repositoryVerificationScripts(runtime.scripts, batch.settings.localBuilds, runtime.instructions, resolvePackage, runtime.packageManager); }
  catch (error) {
    const gap = error instanceof Error ? error.message : String(error);
    await mutateBatch(batchId, (current) => { const item = current.members.find((candidate) => candidate.taskId === taskId)!; if (!item.gaps.includes(gap)) item.gaps.push(gap); });
    throw error;
  }
  const graph = verificationScriptGraph(runtime.scripts, commands, resolvePackage, runtime.packageManager);
  const native = validateNativeVerification(graph, member.repo!.native);
  if (native) {
    const currentPolicy = nativePolicySchema.parse(JSON.parse(fs.readFileSync(path.join(cwd, NATIVE_POLICY_FILE), "utf8")));
    if (JSON.stringify(currentPolicy) !== JSON.stringify(member.repo!.native)) throw new Error("Native target policy changed after launch preparation. Prepare a new scope before running it.");
  }
  const now = new Date().toISOString();
  const prior = readWorkflow(member.taskId).checks;
  const reusable = commands.flatMap((script) => {
    const check = prior.findLast((check) => check.command === commandFor(script) && check.fingerprint === fingerprint && check.outcome === "passed" && !check.stale && check.runtime === runtime.label);
    return check ? [check] : [];
  });
  const checks = commands.filter((script) => !reusable.some((check) => check.command === commandFor(script))).map((script) => ({ id: randomUUID(), batchId, runId, cwd, fingerprint, contentFingerprint: content, base, runtime: runtime.label, command: commandFor(script), startedAt: now, exitCode: null, outcome: "running" as const, executionStarted: false, ownerPid: process.pid, timeoutMs: 900_000 }));
  const claimed = await withAgentAdmission(async () => {
  if (readBatch(batchId).state === "cancelled") return false;
  if (checks.length && (batchWorkSlots(readBatch(batchId)) >= batchConcurrency(batch) || activeHeavyJobCount() >= HEAVY_JOB_LIMIT)) return false;
  await updateWorkflow(member.taskId, undefined, (workflow) => {
    invalidateEvidence(workflow, fingerprint); workflow.checks.push(...checks); workflow.stage = "verify"; workflow.status = "active";
    return "Batch verification started";
  });
  await mutateBatch(batchId, (current) => {
    const item = current.members.find((item) => item.taskId === member.taskId)!;
    item.verification = { fingerprint, checkIds: [...reusable, ...checks].map((check) => check.id) };
    if (!batch.settings.localBuilds && !item.gaps.includes("Local build disabled by this run's policy.")) item.gaps.push("Local build disabled by this run's policy.");
  });
  return true;
  });
  if (!claimed) return false;
  if (!checks.length) return true;
  const controller = new AbortController();
  const ownerKey = batchId + ":" + member.taskId;
  runningChecks.set(ownerKey, controller);
  runBackground("batch/checks", async () => {
    try {
    for (const check of checks) {
      if (controller.signal.aborted) {
        await updateWorkflow(member.taskId, undefined, (workflow) => { Object.assign(workflow.checks.find((item) => item.id === check.id)!, { outcome: "interrupted", finishedAt: new Date().toISOString(), detail: "Cancelled before this command started." }); return `${check.command}: cancelled before starting`; });
        continue;
      }
      if (await worktreeFingerprint(cwd) !== fingerprint) throw new Error("Artifact changed before the next owned command. Checks must be prepared again.");
      const logPath = path.join(getNotesDir(), ".config", "orchestration-batches", "logs", batchId, check.id + ".log");
      fs.mkdirSync(path.dirname(logPath), { recursive: true, mode: 0o700 });
      fs.writeFileSync(logPath, "", { mode: 0o600 });
      await updateWorkflow(member.taskId, undefined, (workflow) => {
        const saved = workflow.checks.find((item) => item.id === check.id)!;
        saved.startedAt = new Date().toISOString(); saved.executionStarted = true; saved.logPath = logPath;
        return `${check.command}: command started with ${runtime.label}`;
      });
      const script = check.command.slice(`${runtime.packageManager} run `.length);
      let exitCode: number | null = 0;
      let output = "";
      let nativeDetail: string | undefined;
      let observed: Promise<void> = Promise.resolve();
      for (let attempt = 0; ; attempt++) {
      const earlier = output;
      exitCode = 0;
      try {
        const options = { cwd, env: runtime.env, timeoutMs: 900_000, maxBuffer: 16 * 1024 * 1024, label: "batch:verify", signal: controller.signal, managedService: true,
          onStdout: (chunk: Buffer) => { fs.appendFileSync(logPath, chunk); }, onStderr: (chunk: Buffer) => { fs.appendFileSync(logPath, chunk); },
          onSpawn: (pid: number) => {
            observed = updateWorkflow(taskId, undefined, (workflow) => { workflow.checks.find((item) => item.id === check.id)!.commandPid = pid; return "Owned command PID saved"; }).then(async () => {
              const identity = await commandProcessIdentity(pid);
              if (identity) await updateWorkflow(taskId, undefined, (workflow) => { workflow.checks.find((item) => item.id === check.id)!.commandProcess = identity; return "Owned command process identity saved"; });
            }).catch((error) => { controller.abort(); throw error; });
            void observed.catch(() => {});
          },
        };
        const result = native && validateNativeVerification(verificationScriptGraph(runtime.scripts, [script], resolvePackage, runtime.packageManager), member.repo!.native)
          ? await executeNativeBuild({ batchId, taskId, cwd, policy: member.repo!.native!, beforeLaunch: async () => { if (await worktreeFingerprint(cwd) !== fingerprint) throw new Error("Artifact changed while waiting for the native slot. Prepare checks again."); }, onQueued: async () => { await updateWorkflow(taskId, undefined, (workflow) => { Object.assign(workflow.checks.find((item) => item.id === check.id)!, { executionStarted: false, detail: "Queued for the host's serialized native device/build slot. Cancel remains available." }); return "Native check queued for its owned device/build slot"; }); }, onStarted: async (lease) => { nativeDetail = JSON.stringify(lease); await updateWorkflow(taskId, undefined, (workflow) => { Object.assign(workflow.checks.find((item) => item.id === check.id)!, { executionStarted: true, startedAt: lease.startedAt, detail: "Native lease: " + nativeDetail, commandPid: lease.pid, commandProcess: lease.process }); return "Owned native command started"; }); } }, runtime.node, [...runtime.packageManagerArgs, "run", script], options)
          : await execExternal(runtime.node, [...runtime.packageManagerArgs, "run", script], options);
        output = result.stdout + result.stderr;
      } catch (error) {
        const failure = error as { code?: unknown; stdout?: string; stderr?: string; message?: string };
        exitCode = typeof failure.code === "number" ? failure.code : null;
        output = (failure.stdout ?? "") + (failure.stderr ?? "") + (failure.message ?? "");
      }
      try { await observed; } catch (error) { exitCode = null; output += "\n" + (error instanceof Error ? error.message : String(error)); }
      if (earlier) output = earlier + "\n[devhub] Retrying once: the failure matches a known test-environment signature.\n" + output;
      if (attempt > 0 || !exitCode || controller.signal.aborted || !ENV_FLAKE.test(output)) break;
      }
      if (nativeDetail) { const lease = readNativeBuildLease(); if (lease?.batchId === batchId && lease.taskId === taskId) nativeDetail = JSON.stringify(lease); output = "Native lease: " + nativeDetail + "\n" + output; }
      fs.writeFileSync(logPath, output, { mode: 0o600 });
      const unchanged = await worktreeFingerprint(cwd).then((value) => value === fingerprint, () => false);
      // A failure the approved base shares is a recorded gap, not a fix round for this change.
      const preexisting = exitCode && unchanged && !controller.signal.aborted && endsWithJest(runtime.scripts[script])
        ? await baselineTestGap(cwd, base, output, (dir, specs) => execExternal(runtime.node, [...runtime.packageManagerArgs, "run", "test", ...(runtime.packageManager === "npm" ? ["--"] : []), "--ci", "--watchman=false", ...specs], { cwd: dir, env: runtime.env, timeoutMs: 300_000, maxBuffer: 16 * 1024 * 1024, label: "batch:baseline", signal: controller.signal })
          .then((result) => result.stdout + result.stderr, (error: { stdout?: string; stderr?: string }) => error.stdout || error.stderr ? (error.stdout ?? "") + (error.stderr ?? "") : null)).catch(() => null)
        : null;
      if (preexisting) {
        fs.appendFileSync(logPath, "\n[devhub] " + preexisting + "\n");
        await mutateBatch(batchId, (current) => { const item = current.members.find((entry) => entry.taskId === taskId)!; if (!item.gaps.includes(preexisting)) item.gaps.push(preexisting); });
      }
      await updateWorkflow(member.taskId, undefined, (workflow) => {
        const saved = workflow.checks.find((item) => item.id === check.id)!;
        Object.assign(saved, { finishedAt: new Date().toISOString(), exitCode, logPath, outcome: (exitCode === 0 || preexisting) && unchanged ? "passed" : exitCode === null || !unchanged ? "interrupted" : "failed" });
        if (preexisting) saved.detail = preexisting;
        if (nativeDetail) saved.detail = "Native lease: " + nativeDetail;
        workflow.status = saved.outcome === "passed" ? "waiting-user" : "blocked";
        return `${check.command}: ${saved.outcome}`;
      });
    }
    } catch (error) {
      await updateWorkflow(member.taskId, undefined, (workflow) => {
        for (const check of workflow.checks) if (checks.some((owned) => owned.id === check.id) && check.outcome === "running") Object.assign(check, { outcome: "interrupted", finishedAt: new Date().toISOString(), detail: error instanceof Error ? error.message : String(error) });
        workflow.status = "blocked";
        return "Owned batch verification interrupted; inspect receipts before retrying";
      });
    } finally { if (runningChecks.get(ownerKey) === controller) runningChecks.delete(ownerKey); }
  });
  return checks.length === 0;
}
