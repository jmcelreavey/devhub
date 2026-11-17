/**
 * `scripts/dev.mjs` starts core, Vite and the terminal detached, so they outlive a supervisor that is
 * SIGKILLed or loses its terminal. Orphans kept their ports and notes watchers for days. Each child
 * exits once the supervisor that started it is gone. Unset outside `npm run dev`, so a no-op elsewhere.
 */
export function exitWithDevSupervisor(env: NodeJS.ProcessEnv = process.env): void {
  const supervisor = Number(env.DEVHUB_DEV_SUPERVISOR_PID);
  if (!Number.isInteger(supervisor) || supervisor <= 1) return;
  setInterval(() => {
    try { process.kill(supervisor, 0); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") process.exit(0);
    }
  }, 2_000).unref();
}
