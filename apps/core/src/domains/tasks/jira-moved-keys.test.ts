import { beforeEach, expect, it, vi } from "vitest";
import { currentJiraKey, refreshMovedJiraKeys, resetMovedJiraKeys } from "./jira-moved-keys";

type Lookup = NonNullable<Parameters<typeof refreshMovedJiraKeys>[2]>;
const ticket = (key: string) => ({ key }) as Awaited<ReturnType<Lookup>>;

beforeEach(() => resetMovedJiraKeys());

// Shipped regression: tickets moved from PTF to BI stopped matching their tasks, and adding one made a duplicate.
it("maps a moved ticket's old key to its current key, and asks Jira once", async () => {
  const lookup = vi.fn<Lookup>(async (key) => ticket(key === "PTF-5509" ? "BI-8703" : key));
  await refreshMovedJiraKeys(["PTF-5509", "PTF-1", "PTF-5509"], 1_000, lookup);
  expect(currentJiraKey("PTF-5509")).toBe("BI-8703");
  expect(currentJiraKey("PTF-1")).toBe("PTF-1");
  await refreshMovedJiraKeys(["PTF-5509", "PTF-1"], 1_000, lookup);
  expect(lookup).toHaveBeenCalledTimes(2);
});

it("keeps the stored key when Jira can't be reached", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  await refreshMovedJiraKeys(["PTF-2"], 1_000, async () => { throw new Error("offline"); });
  expect(currentJiraKey("PTF-2")).toBe("PTF-2");
});
