import { workOrchestrationsStart } from "../../../../../../../../packages/shared/actions/orchestration-batches";
import { batchHttp } from "../../../../../lib/orchestration-batches/http";
export const POST = batchHttp(workOrchestrationsStart);
