/** Detailed narrative output; structured workflow records always stay in the task note. */
export type TaskOutputFormat = "notes" | "webpage";

export interface TaskOutputContext {
  origin: string;
  taskId: string;
  date: string;
  profile?: string;
}

export function taskWebpageOutputInstruction(context: TaskOutputContext): string {
  const endpoint = new URL("/api/tasks/webpage", context.origin);
  if (context.profile) endpoint.searchParams.set("taskProfile", context.profile);
  return `Detailed output format: webpage (the user selected this for this task).
Create a portable, self-contained HTML report for the detailed findings, plan or implementation handoff. Keep the task note short: a summary and the report link. Preserve existing notes and all structured plan steps, acceptance criteria, questions, decisions, status and verification fields needed by orchestration. Those machine-readable fields still belong in the task note.
Lead the report with the outcome, risks and next decisions. Make the detail easy to review with a contents list, expandable evidence, useful comparisons and interactive diagrams or filters where they explain something. Include references and clickable source links next to claims. Separate verified facts, assumptions and open questions; do not invent measurements or certainty. Use semantic HTML, keyboard-accessible controls, responsive layouts, reduced-motion support and a useful print view. Keep the full report readable if JavaScript is disabled.
Embed CSS and JavaScript; no external runtime dependencies, remote fonts, analytics, frames or network requests. Links to sources may leave the page. Never include credentials or unrelated private data. Review the rendered report at desktop and mobile sizes and exercise its controls before publishing. Keep a short record of the approach and checks in the report for possible reuse in a future skill; do not create or edit skills unless requested.
Publish only the finished report with POST ${endpoint.href}, Content-Type: application/json and Origin: ${endpoint.origin}. Send JSON ${JSON.stringify({ requestId: "Generate a fresh UUID once per report; reuse it for retries", taskId: context.taskId, date: context.date, title: "A short report title", html: "<!doctype html>…complete HTML…" })}. Build the JSON from the HTML file with a JSON serializer; never interpolate HTML into shell commands. This endpoint stores the portable HTML outside the target repository, adds its link to the task note without replacing the note, and opens it in the user's browser. It returns url, downloadUrl and opened. Reuse the returned link in your final response; if opened is false, mention that the page was saved and provide the link. If publication fails, report the error and keep the generated HTML for recovery. Do not claim publication or browser opening succeeded without checking the response.`;
}

export function taskOutputPrompt(prompt: string, format: TaskOutputFormat | undefined, context: TaskOutputContext): string {
  return format === "webpage" ? `${prompt}\n\n${taskWebpageOutputInstruction(context)}` : prompt;
}
