import type { QaRunRecord } from "@shared/qa/run-types";

interface QaResponse {
  run?: QaRunRecord;
  error?: string;
}

export async function postQa(body: unknown): Promise<QaResponse> {
  const response = await fetch("/api/qa", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await response.json() as QaResponse;
  if (!response.ok) throw new Error(data.error ?? "QA request failed.");
  return data;
}
