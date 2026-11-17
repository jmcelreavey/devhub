import { expect, it } from "vitest";
import { detectUiChange, isUiPath, planPaths } from "./ui-detect";

/** Files from the PTF-5509 paywall catalogue-order change (PR #276). */
const PTF_5509_FILES = [
  "docs/subscriptions.md",
  "src/data/subscriptions/subscription-campaigns.spec.ts",
  "src/data/subscriptions/use-subscription-options.spec.ts",
  "src/data/subscriptions/use-subscription-options.ts",
  "src/screens/subscription/subscription-campaign.spec.tsx",
];

/** Backend dependency/compatibility diff from PTF-5525 (PR #491). */
const PTF_5525_FILES = [
  "apps/cms-feedback-api/src/feedback/feedback.controller.ts",
  "apps/cms-homepages-api/src/schemas/event.schema.ts",
  "apps/cms-newsletters-api/src/issues/issues.controller.ts",
  "apps/cms-newsletters-api/src/newsletters/newsletters.controller.ts",
  "apps/cms-newsletters-api/src/schemas/event.schema.ts",
  "apps/cms-newsletters-api/src/schemas/newsletter-digest.schema.ts",
  "apps/cms-newsletters-api/src/schemas/newsletter-issue.schema.ts",
  "apps/cms-notifications-api/package.json",
  "apps/cms-notifications-api/src/notifications/notification-request.schema.ts",
  "apps/cms-stories-api/src/schemas/event.schema.ts",
  "apps/cms-stories-api/src/schemas/wiredownload.schema.ts",
  "apps/cms-user-api/package.json",
  "apps/cms-user-api/src/ephemeral-keys/ephemeral-keys.service.ts",
  "apps/cms-user-api/src/permissions/permissions.service.ts",
  "apps/cms-user-api/src/schemas/permission.schema.ts",
  "apps/cms-user-api/src/schemas/team-event.schema.ts",
  "apps/cms-user-api/src/schemas/user-bookmarks.schema.ts",
  "apps/cms-user-api/src/schemas/user-event.schema.ts",
  "apps/cms-user-api/src/schemas/user.schema.ts",
  "apps/cms-user-api/src/teams/teams.service.ts",
  "apps/cms-user-api/src/users/users.controller.ts",
  "apps/cms-user-api/src/users/users.service.ts",
  "packages/cms-mongoose-schemas/package.json",
  "packages/jest-config/nest.ts",
  "packages/utils/package.json",
  "packages/utils/src/mongo-errors.ts",
  "packages/utils/src/ts-rest-error-response.ts",
  "packages/utils/src/zod-to-mongoose.ts",
  "pnpm-lock.yaml",
];

it("does not send the PTF-5525 backend dependency upgrade to browser QA", () => {
  expect(detectUiChange({ changedFiles: PTF_5525_FILES })).toEqual({
    detected: false,
    reason: "29 changed files, none of them UI",
    source: "changes",
  });
});

it("treats the PTF-5509 hook that shapes paywall plan order as a UI change", () => {
  expect(isUiPath("src/data/subscriptions/use-subscription-options.ts")).toBe(true);
  expect(detectUiChange({ changedFiles: PTF_5509_FILES })).toEqual({
    detected: true,
    reason: "changes src/data/subscriptions/use-subscription-options.ts",
    source: "changes",
  });
});

it("does not treat the PTF-5509 docs and tests alone as UI", () => {
  const withoutHook = PTF_5509_FILES.filter((file) => !file.endsWith("use-subscription-options.ts"));
  expect(withoutHook.map(isUiPath)).toEqual([false, false, false, false]);
  expect(detectUiChange({ changedFiles: withoutHook })).toEqual({
    detected: false,
    reason: "4 changed files, none of them UI",
    source: "changes",
  });
});

it.each([
  "app/page.tsx",
  "src/screens/subscription/Paywall.tsx",
  "src/components/PlanCard.tsx",
  "src/hooks/use-subscription-options.ts",
  "src/features/paywall/selectors.ts",
  "apps/web/src/pages/search.ts",
  "src/data/subscriptions/plan-order.ts",
  "src/view-models/subscription-view-model.ts",
  "lib/use-subscription-options.ts",
  "packages/paywall/plan-selectors.ts",
  "app/styles/paywall.css",
])("detects %s as UI", (file) => {
  expect(isUiPath(file)).toBe(true);
});

it.each([
  "docs/subscriptions.md",
  "docs/components/example.tsx",
  "README.md",
  "src/data/subscriptions/use-subscription-options.spec.ts",
  "src/screens/subscription/subscription-campaign.spec.tsx",
  "src/components/PlanCard.stories.tsx",
  "src/__tests__/paywall.ts",
  "e2e/paywall.spec.ts",
  ".github/workflows/ci.yml",
  ".circleci/config.yml",
  "fastlane/Fastfile",
  "ci/run.sh",
  "server/index.ts",
  "src/api/checkout.ts",
  "app/api/route.ts",
  "scripts/deploy.ts",
  "src/types.d.ts",
  "package.json",
  "apps/worker/src/main.ts",
  "src/mongo-errors.ts",
])("does not treat %s as UI", (file) => {
  expect(isUiPath(file)).toBe(false);
});

it("skips QA for docs-, test-, or CI-only diffs", () => {
  expect(detectUiChange({
    changedFiles: [
      "docs/subscriptions.md",
      "src/data/subscriptions/use-subscription-options.spec.ts",
      ".github/workflows/app-ci.yml",
    ],
  })).toEqual({ detected: false, reason: "3 changed files, none of them UI", source: "changes" });
});

it("uses changed files over planned paths once an implementation exists", () => {
  expect(detectUiChange({
    changedFiles: PTF_5509_FILES,
    planPaths: ["docs/subscriptions.md"],
  }).detected).toBe(true);
});

it("falls back to planned paths before any files change", () => {
  expect(detectUiChange({
    planPaths: planPaths("## Plan\n\nUpdate `src/data/subscriptions/use-subscription-options.ts` so Monthly stays first.\n"),
  })).toEqual({
    detected: true,
    reason: "plan touches src/data/subscriptions/use-subscription-options.ts",
    source: "plan",
  });
});
