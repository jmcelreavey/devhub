import { listCapacityRuns } from "../agent-runs/store";
import { listRuns } from "../qa/store";
import { readBatchLedger } from "../orchestration-batches/store";
import { batchMemberChecksRunning } from "../orchestration-batches/capacity";

/** Shared host pool: reservations are persisted before commands or agent/QA execution. */
export function activeHeavyJobCount(): number {
  return listCapacityRuns().length
    + listRuns().filter((run) => run.state === "running").length
    + readBatchLedger().batches.reduce((count, batch) => count + batch.members.filter(batchMemberChecksRunning).length, 0);
}
