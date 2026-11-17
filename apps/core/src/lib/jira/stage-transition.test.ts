import { beforeEach, expect, it, vi } from "vitest";
import { applyTransition, getTicket, getTransitions } from "./client";
import { applyJiraStageTransition, resolveJiraStageTransition } from "./stage-transition";

vi.mock("./client", () => ({ getTicket: vi.fn(), getTransitions: vi.fn(), applyTransition: vi.fn() }));

const ticket = (name: string, category?: string) => ({
  status: { name, ...(category ? { statusCategory: { key: category } } : {}) },
}) as Awaited<ReturnType<typeof getTicket>>;

beforeEach(() => {
  vi.mocked(getTicket).mockReset();
  vi.mocked(getTransitions).mockReset();
  vi.mocked(applyTransition).mockReset();
});

it("picks the Code Review transition when a standalone ticket is still In Progress", async () => {
  vi.mocked(getTicket).mockResolvedValue(ticket("In Progress", "indeterminate"));
  vi.mocked(getTransitions).mockResolvedValue([
    { id: "10", name: "Start Review", to: "Code Review", statusCategory: "indeterminate" },
    { id: "11", name: "Done", to: "Done", statusCategory: "done" },
  ] as Awaited<ReturnType<typeof getTransitions>>);
  await expect(resolveJiraStageTransition("PTF-5509", "publication")).resolves.toMatchObject({
    status: "In Progress",
    transition: { id: "10", to: "Code Review" },
  });
});

it("is a no-op when the ticket is already in Code Review", async () => {
  vi.mocked(getTicket).mockResolvedValue(ticket("Code Review", "indeterminate"));
  await expect(resolveJiraStageTransition("PTF-5509", "publication")).resolves.toEqual({ status: "Code Review" });
  expect(getTransitions).not.toHaveBeenCalled();
});

it("applies the Code Review transition and confirms the new status", async () => {
  vi.mocked(getTicket)
    .mockResolvedValueOnce(ticket("In Progress", "indeterminate"))
    .mockResolvedValueOnce(ticket("Code Review", "indeterminate"));
  vi.mocked(getTransitions).mockResolvedValue([
    { id: "10", name: "Start Review", to: "Code Review", statusCategory: "indeterminate" },
  ] as Awaited<ReturnType<typeof getTransitions>>);
  await expect(applyJiraStageTransition("PTF-5509", "publication")).resolves.toBe("Code Review");
  expect(applyTransition).toHaveBeenCalledWith("PTF-5509", "10");
});
