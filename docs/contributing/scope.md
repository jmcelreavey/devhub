---
title: Scope and constraints
description: What belongs in DevHub, where extensions belong, and the checks expected for a change.
order: 1
icon: Compass
tags: [contributing, scope]
related:
  - architecture/overview
  - architecture/plugins
  - contributing/testing
---

# Scope and constraints

DevHub is a local workspace for one person on a trusted machine. Add features when they remove friction in real use, and keep the implementation small enough to maintain.

## Boundaries

- Notes and tasks work without optional integrations or a coding-agent daemon.
- The installed app includes its runtime; a checkout needs the tools listed in [Installation](../getting-started/installation.md).
- Team-specific workflows belong in a [plugin](../architecture/plugins.md).
- Hosted deployment and multiple users need authentication, authorisation and workspace isolation beyond the current local-access guards.
- Keep personal data in a private mirror. Follow the personal-data boundary in `CONTRIBUTING.md` before publishing generic changes.

Use existing components, contracts and storage before adding a parallel implementation. Keep refactors separate unless the feature needs them. Revisit deferred ideas when a concrete use case or measurement changes the tradeoff.

## Verification

Run checks appropriate to the change from the repo root:

```sh
npm run lint
npm run typecheck
npm run test
npm run build
```

`npm run verify` runs tests; it doesn't include lint, typecheck or the production build. See [Testing](testing.md) before adding tests.

For documentation, run `npm run docs:links`, plus `npm run docs:diagrams` when Mermaid changes.

For UI changes, check the rendered page, keyboard navigation, narrow layouts and loading, empty and error states. Use a free checkout port with scheduled jobs disabled; leave the installed app running. See [Installation](../getting-started/installation.md#run-the-dashboard).
