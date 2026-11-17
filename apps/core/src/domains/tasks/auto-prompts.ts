import { buildTaskPlanPrompt, TASK_FOCUSED_CHECK_INSTRUCTION, TASK_NATIVE_QA_INSTRUCTION, TASK_NOTE_MAINTENANCE_LINE, TASK_QA_IMPLEMENT_INSTRUCTION, taskImplementPlanUrl, type TaskImplementPromptInput } from "../../../../../packages/shared/ui-lib/tasks/implement-prompt";

/**
 * Prompts for Storyboard auto mode. Publication requires explicit opt-in;
 * local-only runs leave changes uncommitted. Open questions pause the loop.
 */

export const AUTO_MODE_LINE =
  "DevHub auto mode: the user started this task on auto, which approves implementing it, committing on a task branch and opening a pull request that is ready for review (never a draft). Do not ask before those steps. Never merge, never push to the default branch, and never touch Jira. Implementation edits, commits and pushes stay inside this task's repo checkout. You may also create or repair the repo's stored upstart and preview configuration in DevHub's private upstarts/<repo>/ directory, and update its task handoff and reusable recovery notes. Follow devhub-implement-task/preflight.md: check repos_list and the configured repos folder before cloning a missing repo from the same git organisation into that folder. Fetch once before investigation and resolve the actual remote default branch. Switch and pull --ff-only only in a clean, unused reference checkout; otherwise read the fetched default branch or use a separate worktree. Never switch this task off its implementation branch, disturb another task's checkout or service, or edit, commit or push source in reference repos. These local preparation steps are authorised without asking. If something only the user can answer blocks you, add_question on the task note (pass options with the short answers you would offer, so they can pick one) and stop: DevHub pauses at Needs you and resumes when they answer. Lines in the plan or note that ask for the user's approval before local focused checks or installing dependencies in the working tree are already satisfied: go ahead without asking. Verify with focused unit, lint and typecheck for the files you changed. Do not start a simulator, emulator, Maestro or native/device build: the QA phase owns device verification. If a focused check genuinely can't be run from here, record it in the note as a remaining check with the exact steps, and carry on with the rest instead of stopping to ask. Stop only for credentials, spending money, publishing, pushing to shared branches, or anything destructive outside the working tree. DevHub starts the next step itself when you finish.";

const AUTO_LOCAL_MODE_LINE =
  "DevHub auto mode: the user started this task on auto, approving implementation and local verification without publication. Stay in the task checkout. Do not stage, commit, push, open a PR, merge, fetch, change Jira, or disturb another checkout or service unless the user explicitly asks. If a decision requires the user's answer, add a question to the task note and stop. DevHub starts the next step when you finish.";

/** Added to local-mode prompts when the launch chose to ship straight to the default branch. */
export const AUTO_PUSH_TO_MAIN_LINE =
  "Publishing: this launch ships straight to the default branch, with no PR. DevHub commits exactly the files you changed and pushes them itself once review and QA pass, so leave everything uncommitted. This overrides any line in the task note or a skill that says to commit, push or open a PR yourself.";

const AUTO_LOCAL_REVIEW_LINE =
  "Auto review ownership: DevHub launches the selected independent reviewer after implementation and after fixes. Do not launch a second reviewer or wait for review during implementation. Run focused checks and leave verification evidence for that reviewer.";

export const AUTO_REVIEW_LINE =
  "Auto review ownership: DevHub launches the selected independent reviewer after the PR step and after fixes. Skip the implementation skill's pre-commit review gate on Auto: do not call tasks_implement_review, launch a reviewer, write a second self-review note, or wait for a review during implementation. Run focused checks and leave exact verification evidence for that reviewer; DevHub runs the repo's required checks once on the finished code. DevHub alone advances the review/fix loop; leave the PR ready for review.";

export function buildAutoPlanPrompt(input: TaskImplementPromptInput & { createPr?: boolean }): string {
  if (input.createPr !== false) return buildTaskPlanPrompt(input);
  const prompt = buildTaskPlanPrompt({ ...input, cwd: undefined, isolated: false });
  const checkout = input.cwd ? ` in ${input.cwd}` : " in the checkout provided";
  return `${prompt}\n\nLocal-only auto task: investigate${checkout} without changing source. Do not fetch, clone, switch branches, stage, commit, push or open a PR.`;
}

export function buildAutoImplementPrompt(input: TaskImplementPromptInput & { skipPlan?: boolean; createPr?: boolean; pushToMain?: boolean }): string {
  const lines = [
    `Use the devhub-implement-task skill to implement this DevHub task end to end${input.repoName ? ` in the ${input.repoName} repo` : ""}, following its brief${input.skipPlan ? " and any existing plan" : " and saved plan"}.`,
    `Plan URL (curl it first - linked notes/repos, Jira ticket, note path): ${taskImplementPlanUrl(input)}`,
  ];
  if (input.cwd) lines.push(`Working tree: ${input.cwd}. Stay in it.`);
  if (input.jiraKey) lines.push(`Jira ticket: ${input.jiraKey} (read only).`);
  if (input.skipPlan) lines.push("Choose the smallest workflow justified by the task and repository. For a routine dependency bump, inspect the installed and target versions, compatibility notes and existing CI, update the manifest and lockfile with the repo's package manager, and run the relevant existing checks. No separate plan, approval or new tests are needed just to change a version. If investigation reveals migration work, breaking changes or an unclear approach, write a short Plan and Acceptance before making those changes and continue within the approved scope. Ask only for essential information or permission outside that scope; record deferred PR CI as pending, never as passed.");
  lines.push(
    input.createPr === false ? AUTO_LOCAL_MODE_LINE : AUTO_MODE_LINE,
    input.createPr === false ? AUTO_LOCAL_REVIEW_LINE : AUTO_REVIEW_LINE,
    TASK_QA_IMPLEMENT_INSTRUCTION,
    TASK_FOCUSED_CHECK_INSTRUCTION,
    input.createPr === false
      ? "Implement the plan, run focused checks, and leave the changes uncommitted for local review. Do not stage, commit, push or open a PR. Record the working-tree state, commands, UI evidence, environment and any recovery checkpoint in the handoff."
      : "Reuse the task branch DevHub created; create one only if still on the default branch. Read devhub-implement-task/preflight.md before preparing the environment. Implement the plan, run focused checks for what you changed (DevHub runs the repo's required checks afterwards; do not run the full suite yourself), then commit with a clear message. Keep hooks enabled. Do not push and do not open a PR: the next step does that. Record the verified commit, commands, UI evidence, environment and any recovery checkpoint in the handoff.",
    TASK_NOTE_MAINTENANCE_LINE,
  );
  if (input.createPr === false && input.pushToMain) lines.push(AUTO_PUSH_TO_MAIN_LINE);
  return lines.join("\n");
}

export function buildAutoDraftPrPrompt(input: TaskImplementPromptInput & { branch?: string }): string {
  const lines = [
    `Use the create-pr skill to open a pull request that is ready for review (not a draft)${input.repoName ? ` for the ${input.repoName} repo` : ""} from the task branch the implementation just committed${input.branch ? ` (${input.branch})` : ""}.`,
    `Plan URL (task, note path, Jira): ${taskImplementPlanUrl(input)}`,
  ];
  if (input.cwd) lines.push(`Working tree: ${input.cwd}.`);
  lines.push(
    AUTO_MODE_LINE,
    "Read the implementation handoff and reuse its checks and UI evidence for the unchanged commit. Do not rerun tests, take screenshots or start another review merely to open the PR. Check the actual checked-out branch and commit rather than relying on an older launch branch name. Keep hooks enabled. If source changes are needed, record a blocker instead of editing code in this publishing step.",
    "Push the task branch and open the PR ready for review against the repo's default branch: run `gh pr create` without `--draft`, and if the PR already exists as a draft, run `gh pr ready` on it. Title and body come from the task and its note (what changed, how it was checked). Don't ask for a title or base. If there is nothing committed to open a PR from, add_question on the task note saying so and stop.",
    `DevHub task id ${input.taskId} on ${input.date}: pass that exact id/date through the skill's DevHub sync step.`,
    TASK_NOTE_MAINTENANCE_LINE,
    "Task note: once the ready PR is verified, set_meta addLinks with the PR, set_status ready-for-review and set_status_update with what the PR does.",
  );
  return lines.join("\n");
}

export function buildAutoFixPrompt(input: TaskImplementPromptInput & { round: number; maxRounds: number; findings: string[]; branch?: string; createPr?: boolean; pushToMain?: boolean }): string {
  const findings = input.findings.length ? input.findings.map((finding, index) => {
    const safe = !finding.startsWith("QA: ") || /^QA: (?:Assertion (?:[1-9]|[12]\d|30) failed|Additional assertions failed|Runner reported \d{1,3} errors?)$/.test(finding)
      ? finding : "QA: A previous QA finding needs review in the local receipt.";
    return `${index + 1}. ${safe}`;
  }) : ["(see the open bugs in the task note)"];
  const lines = [
    `Fix round ${input.round} of ${input.maxRounds} for this DevHub task: the code review and QA found these problems.`,
    ...findings,
    `Plan URL: ${taskImplementPlanUrl(input)}`,
  ];
  if (input.cwd) lines.push(`Working tree: ${input.cwd}${input.branch ? ` on branch ${input.branch}` : ""}. Stay in it.`);
  lines.push(
    input.createPr === false ? AUTO_LOCAL_MODE_LINE : AUTO_MODE_LINE,
    input.createPr === false ? AUTO_LOCAL_REVIEW_LINE : AUTO_REVIEW_LINE,
    TASK_FOCUSED_CHECK_INSTRUCTION,
    "Read devhub-implement-task/preflight.md and the existing review note first. Reuse the recorded environment and recovery guidance. Check each finding against the current code; fix the cause, run focused checks for what the fix changed (DevHub reruns the required checks), and refresh only the UI evidence the fix invalidates. Record any new recovery checkpoint before handing back. If the finding is resolved without a code change, preserve valid passing checks.",
    input.createPr === false
      ? "Fix each finding and leave changes uncommitted. Do not stage, commit, push or open a PR. On the task note, set_bug_status fixed for each bug you fixed, with a resolution. If a finding is wrong, set_bug_status wontfix with a resolution and add_decision if it settles a choice."
      : "Fix each finding, commit when files changed, and push to the same branch so the PR updates. On the task note, set_bug_status fixed for each bug you fixed, with a resolution: one sentence on what you changed and where, so the finding reads as resolved with its summary. If a finding is wrong, set_bug_status wontfix with a resolution saying why, and add_decision if it settles a choice. Don't open a new PR.",
    TASK_NOTE_MAINTENANCE_LINE,
  );
  if (input.createPr === false && input.pushToMain) lines.push(AUTO_PUSH_TO_MAIN_LINE);
  return lines.join("\n");
}

export function buildAutoNativeQaPrompt(input: TaskImplementPromptInput & { previewReason?: string }): string {
  const lines = [
    `Run native QA for this DevHub task${input.repoName ? ` in the ${input.repoName} repo` : ""}. You are the QA phase, not the implementer or reviewer. Do not edit product code, stage, commit, push or open a PR.`,
    `Plan URL (curl it first - task, acceptance, what changed): ${taskImplementPlanUrl(input)}`,
  ];
  if (input.cwd) lines.push(`Working tree: ${input.cwd}. Stay in it.`);
  if (input.jiraKey) lines.push(`Jira ticket: ${input.jiraKey} (read only).`);
  if (input.previewReason) lines.push(`There is no web preview (${input.previewReason.replace(/\.$/, "")}). Use the repo upstart or a simulator/emulator instead.`);
  lines.push(
    TASK_NATIVE_QA_INSTRUCTION,
    "Record failures with task_note_update add_bug (severity and exact steps). append_log with the verdict, the platform, the debug build, and the flows you ran. If a flow is left undone at the time cap, record it as a remaining manual check with exact steps, not as a pass.",
    TASK_NOTE_MAINTENANCE_LINE,
  );
  return lines.join("\n");
}
