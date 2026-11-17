import { expect, it } from "vitest";
import { DEFAULT_MODEL_TIERS, choiceForStep } from "./model-tiers-shared";
import { parseNumstat, pickAutoTier } from "./auto-tiers";

it("defaults implement to Sol low and review to Sol high", () => {
  expect(choiceForStep(DEFAULT_MODEL_TIERS, "implement")).toMatchObject({
    tier: "mid",
    provider: "codex",
    model: "gpt-6.1-sol",
    effort: "low",
  });
  expect(choiceForStep(DEFAULT_MODEL_TIERS, "review")).toMatchObject({
    tier: "heavy",
    provider: "codex",
    model: "gpt-6.1-sol",
    effort: "high",
  });
});

it("excludes generated lockfiles from diff size so dependency bumps pick the lighter review tier", () => {
  const diff = parseNumstat("1\t1\tpackage.json\n1420\t980\tpackage-lock.json\n");
  expect(diff).toEqual({ files: 1, lines: 2 });
  expect(pickAutoTier({ settings: DEFAULT_MODEL_TIERS, phase: "verify", attempt: 0, round: 0, diff })).toMatchObject({
    tier: "cheap",
    reason: "Lighter model (heavy → cheap): small change (2 lines, 1 file)",
  });
  expect(parseNumstat("500\t400\tpnpm-lock.yaml\n")).toEqual({ files: 1, lines: 1 });
});
