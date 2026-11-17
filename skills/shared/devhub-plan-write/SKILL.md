---
name: devhub-plan-write
description: Turn a draft DevHub task into an implementation-ready plan. Use when asked to plan a draft task, or the prompt includes a plan URL to fill in.
metadata:
  short-description: Write the plan for a draft task
---

# DevHub Plan Write

A draft task is a captured idea. Your job is to turn it into a plan that a
fast coding agent can run **without asking design questions** — or to say
clearly what is still open. You do not write code, create branches or commit.

## 1. Read what was captured

1. Curl the plan URL from the prompt (`GET /api/tasks/implement/plan?taskId=&date=`).
   It gives the task, `notePath`, links, Jira, and the linked neighbourhood.
2. `notes_read` the task note. `## Captured` is the original ask;
   `## Context snapshot` lists related notes, PRs, earlier tasks and alerts
   found at capture time. Read the ones that matter.
3. If there is a Jira key, `jira_ticket_get` it. Use `recall` for prior
   sessions on the same topic, and look at earlier *done* tasks in the snapshot:
   how was this solved last time?

## 2. Investigate until you can name the change

Read [the implementation preflight](../devhub-implement-task/preflight.md).
Use its repository and recovery checks; start services only when reproduction
or a concrete design question needs them. Reuse the environment in the handoff.

- **A bug or incident:** prove the cause. Read the code in the linked repo
  (read-only), check recent merges and deploys (`git log`, `gh pr list
  --state merged`), and Datadog if it's an alert (`datadog_investigate`). Name
  the change that fixes it.
- **A feature:** write the spec — behaviour the user will see, edge cases, what is out of scope. Name the public seam the tests should hit. Prefer one existing seam, the highest that still sees the behaviour. Confirm that seam with the user before any test is written.
- Follow a factual claim back to the doc, ticket, or code that owns it, and cite that source in the note. Adapted from Matt Pocock's `research` skill (MIT). The seam and the vertical slices below are adapted from his `to-spec` and `to-tickets` skills (MIT).
- Link exactly one repo to the task (`tasks_update` links) if it isn't already.
  Linking a repo or later brief edits can make the reviewed Jira brief stale
  even when the Jira snapshot itself is unchanged. After those edits, re-read
  the plan payload and check `tasks_implement_ready`. If source review is stale,
  leave the task in draft and report the current source and brief revisions.
  In a host-owned batch, leave acknowledgement and any batch-grant update to
  the host; nested workers must not mutate or approve the batch, or force readiness.

An investigation that ends without a change to make is still useful: write
what you found and leave the task as a draft.

## 3. Write the plan into the task note

Read the note first and keep what's there. Add or replace:

```markdown
## Plan
- The change, in the files it touches (paths).
- The public seam the tests hit.
- Steps in order. Prefer a step someone can demo on its own, and name what it waits on. A wide mechanical change (a rename that breaks every caller) is three steps: add the new form, migrate callers in batches, then delete the old form.
- The exact commands that prove it worked (tests, lint, a curl, a query).

## Acceptance
- Observable outcomes a reviewer can check.

## Verification
- Required checks and who owns final UI evidence (implementer or Jev).
- Add the standalone line Baseline capture: required only when the user wants before/after evidence or a visual reproduction needs it. Otherwise omit it.

## Open questions
- [ ] Anything only the user can decide.
```

Write with `notes_write` (full note) — never drop existing sections. Keep it
short: the implementer reads this cold.

For a UI task, use `task_note_update` with `op: "set_qa_scenario"` to declare
up to five specific, non-sensitive text or visibility assertions for the
preview's initial page. Pass `qaScenario: {goals: [{description, assertion,
selector, expected}]}`; omit `expected` for `visible`. The scoped planning
peer accepts the same `qaScenario` via `task_plan_update`. Set
`baselineRequired: true` during planning only when before evidence is needed.
Do not supply URLs, actions or credentials; preserve any named QA scenario.
Only declare one for a known non-production preview with test data and no real
submissions or destructive writes. Loading a page can change data; a selector
isn't a safety boundary. Auto QA uses an opt-in DevHub-managed preview, not a
task URL; that provenance does not isolate page scripts or network requests.
Model-assisted QA may send the page URL, text and screenshots;
keep private data and credentials out of the preview and scenario. If safety is
unknown, leave QA unset and record the safety gap and manual check. If no
initial-page assertion is justified, record the manual check instead of
inventing one. A pass covers only those assertions.

## 4. Ready, or not

Before marking ready, finish all edits to the task brief, then check its Jira
source-context receipt. Reading Jira or citing the snapshot in the note does
not by itself record this review.

- If the plan payload has `sourceContext.snapshot`, compare that source and
  the final saved brief. Reconcile any differences in the plan first.
- After actually reviewing the current source and final brief, record the
  matching revisions with `POST /api/tasks/source-context`:
  `{taskId, action: "acknowledge", revision: snapshot.revision, briefRevision}`.
  Use the supported scoped peer when it exposes this operation; otherwise use
  the dashboard API with its normal authentication and matching Origin.
- This receipt acknowledges source/brief review; it is not human approval of
  the plan and does not authorise implementation. Never acknowledge unread
  content. On 409, reread and reconcile the changed source/brief before retrying.
  If the operation is unavailable, report the readiness gap and leave draft.
- Later edits to the free-form brief, including a repo link, invalidate the
  receipt. Complete those edits, then call `tasks_implement_ready` and
  acknowledge again before the normal readiness checklist.

- If `## Open questions` has unchecked items, **stop**: leave the task as a
  draft and ask the user those questions.
- Otherwise call `tasks_set_stage` with `stage: "ready"`. It runs the
  checklist (plan/acceptance, no open questions, one repo, no open
  prerequisites, matching Jira source/brief review receipt) and fails listing the gaps — fix them or report them. Only
  pass `force: true` if the user tells you to.
- If source review is stale or the readiness check is rejected, leave the task
  in draft, record the blocker and host action, and report it. Do not treat a
  saved plan as ready while the stage endpoint still blocks.

Finish with a three-line summary: the cause or spec, the change, and whether
the task is now ready.

Write the task note so a busy reader can understand it at a glance. The
Summary (and `statusUpdate.summary`) is a 1–2 sentence ELI5 TL;DR: what is
going on, whether work is needed, and what that work is. Keep SHAs,
file:line refs and commands for Points of interest (`Label: finding.
Evidence: …`). Decision text may use `##` headings and lists; do not jam
`## Plan` into one line.

## Task milestone updates

For a linked DevHub task, call `task_note_update op: "set_status_update"` with
`statusUpdate: {summary, whatChanged, currentState, nextStep}` at each milestone
(plan ready, failure), in short plain sentences without logs.
`summary` must be that same 1–2 sentence ELI5 TL;DR.
Capture new UI evidence only for an uncovered risk or changed behaviour
(`add_media {localFile, caption, phase: "after"}`); otherwise reuse what exists.

On Auto, a planning run finishes the plan and summary, then stops; never
approve your own plan or start implementing. Revision requests re-plan and stop.
