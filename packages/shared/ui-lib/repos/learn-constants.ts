/** Hidden user message that triggers the tutor's opening calibration question. */
export const REPO_LEARN_TUTOR_START = "[start-tutor-session]";

export const REPO_LEARN_NOT_CONFIGURED_MSG =
  "Connect Paseo and choose a ready provider under Agents → Connection, or configure the HTTP API under Setup → AI Provider.";


export function repoLearnApiPath(repoName: string, suffix = ""): string {
  return `/api/repos/${encodeURIComponent(repoName)}/learn${suffix}`;
}
