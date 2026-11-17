import { main } from "../apps/core/src/http/main";
import { exitWithDevSupervisor } from "../apps/core/src/local/dev-supervisor";

exitWithDevSupervisor();

main().catch(error => { console.error("[core-http] startup failed", error); process.exitCode = 1; });
