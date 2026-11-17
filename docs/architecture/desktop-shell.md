---
title: Desktop shell
description: How Tauri starts the bundled core and UI, separates resources from data, and shuts down its own processes.
order: 12
icon: AppWindow
tags: [architecture, desktop]
related:
  - contributing/desktop-development
  - getting-started/desktop-app
  - architecture/desktop-windows-wsl
---

# Desktop shell

The Tauri shell owns the native window, startup, process lifecycle and updates. Product logic stays in the Node core server and React dashboard.

For installation, read [Desktop app](../getting-started/desktop-app.md). For build commands, read [Desktop development](../contributing/desktop-development.md). Startup failures are covered by [Recovery](../guides/desktop-recovery.md).

## Runtime

```text
Tauri shell
  bundled Node runtime
    services/supervisor.mjs
      server/core-server.mjs
        server/ui/dist/
      terminal peer
  read-only resources
  separate writable app data
```

The shell checks ports, starts its own process group and waits for authenticated DevHub health before showing the dashboard. The UI is served over loopback. Shutdown targets the processes this instance owns; it must never kill an unrelated listener by port.

Development Attach uses a checkout server instead of the packaged sidecar. UI changes can hot reload there; Rust, runtime and packaging changes need a rebuild.

## The path contract

| Variable | Installed app | Checkout |
| --- | --- | --- |
| `DEVHUB_RESOURCE_ROOT` | Read-only bundled resources | Repo root |
| `DEVHUB_APP_DATA` | Writable OS app-data directory | Repo root by default |
| `REPO_ROOT` | Optional linked checkout | Repo root |
| `DEVHUB_REPOS_DIR` | Chosen code folder | Parent of the checkout by default |
| `DEVHUB_ENV_FILE` | `<app-data>/config/.env.local` | `apps/ui/.env.local` |
| Content directories | App-data defaults or configured locations | Repo folders or overrides |

Default app data is `~/Library/Application Support/DevHub` on macOS and `~/.local/share/devhub` on Linux. The Windows backend uses the selected WSL distribution's data directories; see [Windows app](desktop-windows-wsl.md#paths).

TypeScript resolves runtime paths in `apps/core/src/lib/desktop/runtime-paths.ts`; Rust startup uses `apps/desktop/src-tauri/src/paths.rs`. The sidecar environment carries that contract between them. A linked checkout must actually contain Git metadata before Git-backed actions can use it.

Updates replace application resources, while writable content stays separate. The app can run without Git or a GitHub account; a private-repo backup is optional.

## Security boundaries

- A random per-launch bootstrap token reaches the sidecar through its environment. The bootstrap route exchanges it for an HttpOnly, SameSite=Strict desktop session and redirects to a clean URL.
- The shell validates DevHub-specific authenticated health, rather than trusting anything that answers on the port.
- The terminal requires a short-lived ticket and an exact allowed loopback origin. It provides a local interactive shell.
- The native bridge exposes specific lifecycle, log, folder and update operations. It isn't a generic command runner.
- Resource staging uses an allowlist and checks provenance, payload digests and personal-data exclusions before signing.

The webview's loopback origin doesn't make the API a hosted or multi-user service. Preserve the [API guards](../reference/api-routes.md#access).

## Builds and updates

`apps/desktop/scripts/stage-all.mjs` stages the verified Node runtime, tools, resources, icons and the core/Vite build. The Tauri build packages that payload. Reviewed runtime plugins remain separate from core source.

The release workflow validates staged artifacts, runs Rust checks and the packaged self-test, signs where configured, and produces signed updater metadata. Keep the updater signing key backed up privately: existing clients rely on its identity.

Signing and platform behaviour differ. See [macOS permissions](../guides/macos-permissions.md), [Windows app](desktop-windows-wsl.md) and [Desktop development](../contributing/desktop-development.md) for their checks.

## Migration and verification

The Electron importer detects existing content locations and offers to keep or copy them. It preserves the old installation and separates unrecognised environment entries from active configuration. See [Coming from the old Electron app](../getting-started/desktop-app.md#coming-from-the-old-electron-app).

The packaged `--self-test` uses temporary app data to check resources, runtime startup, authenticated health, storage, terminal startup and cleanup. It doesn't replace testing a real window, updates or platform-specific setup on the target machine.
