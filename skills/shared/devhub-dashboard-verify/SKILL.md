---
name: devhub-dashboard-verify
description: Check DevHub dashboard UI changes in a browser against the checkout's dev server, never the installed app on 1337. Use when dashboard UI changed or you are asked to check a page.
metadata:
  short-description: Don't test dashboard UI on :1337
---

# DevHub Dashboard Verify

## Overview

On this machine, **localhost:1337 is the packaged desktop app** from
`/Applications/DevHub.app`. The checkout runs a separate core server and Vite
dashboard, normally on 1437. Checkout edits do not update the packaged app.

## When To Use

- Browser / Playwright / screenshot verification of dashboard UI
- "is my change live?", HMR, or "why didn't the page update?"
- Anything that would `open http://localhost:1337`

## Workflow

1. **Do not use :1337 for checkout testing.** Treat it as production.
2. Confirm who owns a port before hitting it:

   ```bash
   lsof -nP -iTCP:1337 -sTCP:LISTEN
   # packaged: cwd is /Applications/DevHub.app/Contents/Resources/server
   # checkout: scripts/dev.mjs supervises core, Vite and the terminal
   ```

3. From the repo root, start a checkout on **free** dashboard, terminal and MCP
   ports. Prefer a new DevHub terminal tab when its MCP is connected. Example:

   ```bash
   PORT=1567 TERMINAL_PORT=1569 DEVHUB_MCP_HTTP_PORT=1570 DEVHUB_SCHEDULER=0 DEVHUB_STORYBOARD_AUTO=0 DEVHUB_MCP_HTTP=0 DEVHUB_PHONE_AUTOSTART=0 npm run dev
   ```

   Wait for core and Vite to be ready, then verify against that origin. Keep
   scheduled jobs, task auto mode and MCP advertisement off in secondary review servers.
   `DEVHUB_PHONE_AUTOSTART=0` leaves the saved phone gateway with its current
   owner; omit it only when deliberately testing phone access.
4. **Do not kill 1337** unless the user asks — that process is the daily driver.
   Stop or restart only the review server you started. Core changes need a
   restart; Vite reloads UI changes.
5. Check the rendered page, navigation, failed requests and browser errors at
   desktop and phone widths. If Vite updates obscure a route problem, compare
   a production build on another free port using `npm run start`. Keep review
   assets outside the checkout and point `DEVHUB_UI_DIST` at that directory.
6. For phone access, test full app startup through the paired HTTPS origin.
   A successful API probe alone does not prove the app can finish loading.
   Keep temporary pairing credentials private and remove them after review.

## Rules

- Check port ownership rather than assuming that a running server uses this
  checkout. Leave other sessions' servers and the installed app running.
- A working page on 1337 does not mean your working-tree change shipped.
- Reloading or reopening the packaged app does not rebuild checkout changes.
