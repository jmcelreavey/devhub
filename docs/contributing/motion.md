---
title: Motion and loading states
description: Shimmer for arriving content, spin for a requested action, and respect the motion controls.
order: 5
icon: Zap
tags: [ui]
related:
  - guides/theming
  - reference/ui-vocabulary
---

# Motion and loading states

Motion should explain a change. Keep healthy, settled screens still.

## Loading

Use a skeleton shaped like the content that will replace it. Reuse `SkeletonRows`, `PageSkeleton` or `RouteLoading`; a data panel shouldn't spin while it fetches.

Reserve a spinner for an action the user triggered, such as refresh or submit. Buttons can use the existing `aria-busy` treatment. Keep a useful label and prevent duplicate submissions.

A failed request needs a visible error and a retry action. An empty result needs an empty state. Neither should keep animating.

## Transitions

Prefer existing styles in `apps/ui/app/globals.css`, including `fade-rise`, rather than adding another animation.

Keep transitions around 150–350 ms with `cubic-bezier(.22,1,.36,1)`. Prefer transform and opacity; avoid layout work just to animate decoration. Completion feedback should run once.

## Motion controls

Respect both `prefers-reduced-motion` and `body[data-motion="off"]`. The command palette's **Toggle animations** action controls the latter. Theme effects have their own controls; see [Theming](../guides/theming.md).

Check the rendered change with reduced motion and with animations disabled. Content, focus and action results must remain clear when nothing moves. See [UI vocabulary](../reference/ui-vocabulary.md) for the available primitives.
