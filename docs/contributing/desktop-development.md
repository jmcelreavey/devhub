---
title: Working on the desktop app
description: "Stage, build, sign and test the desktop app from a checkout."
order: 4
icon: Hammer
tags: [desktop]
related:
  - architecture/desktop-shell
  - guides/desktop-recovery
---

# Working on the desktop app

The desktop shell lives under `apps/desktop/`. It serves the core HTTP server
and Vite UI over loopback; product logic stays outside Rust.

## Prerequisites

```bash
npm run desktop:doctor
```

Tells you what is missing and the command to fix it. In short: Rust
(<https://rustup.rs>), the Tauri CLI
(`cargo install tauri-cli --version "^2" --locked`), Xcode command line tools,
and `npm install` having been run from the repo root.

## Running against your checkout

The installed app can attach to a checkout dev server from **View → Attach to
Dev Server…**. It checks `http://localhost:1337/api/desktop/health` first; if
no process is listening, it starts `npm run dev` from the checkout recorded in
`~/Library/Application Support/DevHub/repo-path.txt`, waits up to 90 seconds
for health, then attaches. The app restarts against that server and keeps the
choice until **View → Use Packaged Server** is selected. Switching either way
is automatic: Attach stops the packaged sidecar before starting development;
Use Packaged Server stops a shell-managed development process, or a verified
DevHub checkout listener (matching the checkout's `apps/ui/` cwd and known
DevHub supervisor script), then waits for ports 1337 and 1339 before restarting.
Unknown listeners are left alone and produce a clear failure instead of killing
some unrelated server because it had the bad luck to choose the same port.

```bash
DEVHUB_DEV_SERVER_URL=http://127.0.0.1:1337 \
  /Applications/DevHub.app/Contents/MacOS/devhub-desktop
```

The shell skips the packaged sidecar entirely and loads your dev server, so you
get hot reload _inside the real window_ — which is the only way to work on the
boot page, the folder picker, or the update banner.

Attach first opens a small checkout-owned page that unregisters DevHub's
service worker and deletes its `devhub-*` caches before loading the app. This
matters because Packaged and Attach share `localhost:1337`: production static
assets are immutable and cacheable, but Vite development asset URLs are not.
Without this handoff, a cached stylesheet could make Attach show an older
working tree.

There is no bootstrap token in attach mode, so the bridge routes report browser
mode and the terminal falls back to origin checking. That is the same posture
`npm run dev` already has in a browser tab, which is why it does not weaken
anything.

On macOS, Windows, Linux and WSL, an unsupervised checkout `npm run dev` defaults to dashboard port
1437, terminal port 1439 and MCP port 1440, so it can run beside the installed app on 1337 and
1339/1340. The checkout is secondary by default: its scheduled jobs and shared
dashboard discovery are off, leaving the installed app as the primary. Existing
environment and `.env.local` overrides take precedence. With no other DevHub
instance running, set `DEVHUB_SCHEDULER=1` when starting the checkout if it
should own background work.

Shell-supervised Attach keeps its existing ports. The Windows app may select a
different port when availability changes. A changed WebView origin leaves unsent
task drafts and focus sessions at the old origin; they are not migrated.

Dashboard TypeScript, CSS, and `public/` assets hot reload in attach mode; no
desktop rebuild is needed. Rust shell, menu, boot-page, bundled Node/runtime,
or macOS icon/splash changes require `npm run desktop:build` followed by
`npm run desktop:install`.

## Collecting desktop logs

Use **Settings → Logs** in the dashboard (`/logs`) for a live tail with source filters, or **View → Show Logs** in the desktop app to open the log folder. On disk:

```text
~/Library/Application Support/DevHub/logs/
```

The directory contains bounded, rotating logs (the previous 2 MiB file ends in
`.log.1`):

- `shell.log` — desktop startup, window, and menu events.
- `sidecar.log` — packaged apps/ui/service output, or output from a dev
  server the shell started while attaching.
- `renderer.log` — dashboard-to-Tauri bridge events, including external-link
  interception and `openInBrowser` detection, invocation, and failures.

`renderer.log` is written only when the dashboard is inside the Tauri webview.
In **Attach to Dev Server** mode it still captures bridge events, but if you
started `npm run dev` yourself, its server output remains in that terminal
rather than `sidecar.log`. A normal browser tab has no Tauri bridge, so it
cannot write `renderer.log`.

After an external link or toast CTA fails, reproduce it once, then attach
`renderer.log`, `shell.log`, and `sidecar.log` (plus matching `.log.1` files if
the failure was not recent). The renderer log records timestamps, bridge phase,
URL host, and a scrubbed error message; it deliberately does not record URL
paths, query strings, or credentials.

## The loop

```bash
npm run desktop:stage     # build the dashboard + stage everything the bundle needs
npm run desktop:dev       # stage, then run the shell with a live window
npm run desktop:build     # stage, build a release bundle (macOS: .app only), sign it
npm run desktop:selftest  # run the built app's own --self-test
npm run desktop:verify    # the pre-signing gate (leak checks, manifest)
npm run desktop:install   # replace /Applications/DevHub.app, safely
```

Staging builds the core server and the Vite UI.
If you are only changing Rust, stage once and then use `cargo` directly in
`apps/desktop/src-tauri/`.

`desktop:stage` also runs `apps/desktop/scripts/stage-icons.mjs`. The bundled icon
always uses the core DevHub Shift Dock mark (`apps/ui/public/icon-master.png`).
The staged `plugin.png` is the core fallback. Generated icons go into the gitignored `apps/desktop/staging/icons/` directory.

```bash
cd apps/desktop/src-tauri
cargo test
cargo clippy --all-targets -- -D warnings
cargo fmt
```

On Windows, run `node apps/desktop/scripts/test-windows.mjs` from the repo root
instead of plain `cargo test`. It uses the installed Windows SDK's `mt.exe` to
embed Common Controls v6 in the test executables before running the tests.
This works around [Tauri's test-loader issue](https://github.com/tauri-apps/tauri/issues/13419).

## How a launch actually works

1. Rust creates the window (hidden) and loads a self-contained boot page.
2. It creates the app-data tree at `0700` and checks ports 1337 and 1339. If
   either is occupied it **stops and says so** — it never kills a listener.
3. It mints a random 32-byte bootstrap token and spawns
   `services/supervisor.mjs` with the bundled Node, in its own process group.
4. The supervisor loads `DEVHUB_ENV_FILE`, starts the core HTTP server
   and the PTY server, and emits one JSON line per state change on stdout.
5. Rust polls `/api/desktop/health` **with the token** until it answers. A port
   that merely accepts connections is not enough — that is how you get a white
   window.
6. It navigates to `/api/desktop/bootstrap?token=…`, which swaps the token for
   an `HttpOnly` cookie and redirects to `/`.
7. On quit, it signals the process group it created. Nothing else.

## Staging pipeline

`apps/desktop/scripts/stage-all.mjs` stages the runtime, tools, resources, icons,
wake helper and dashboard in dependency order:

**`stage-node-runtime.mjs`** downloads the Node runtime pinned in
`apps/desktop/node-runtime.json`, verifies it against a committed SHA-256, extracts
only `bin/node`, and names it with the Rust target triple Tauri expects.

**`stage-github-cli.mjs`** downloads the GitHub CLI version pinned in
`apps/desktop/github-cli.json`, verifies its committed SHA-256 and stages the binary
and licence beside Node.

**`stage-resources.mjs`** copies generic assets using an **allowlist**. This
repo is the private mirror — notes and a personal identity file are committed
next to the code — so a denylist would be one forgotten pattern away from
shipping somebody's notes in a public installer. It also writes
`MANIFEST.json` with a digest per file.

**`stage-dashboard.mjs`** builds the core HTTP server and Vite UI once, then
stages their runtime dependencies, the terminal server, the matching `node-pty`
prebuild and the terminal WASM. The server serves `server/ui/dist` directly.
The build does not materialise plugin sources. Release staging requires checkout inputs
to be committed and match the Git index; unknown files and skip-worktree inputs stop staging. Installed packages must match the workspace
lockfile's version and cached archive integrity, and each used file must match the
archive. The generated provenance records input and output digests, and
`--no-build` verifies them before reuse.

The installed rebuild snapshots tracked and non-ignored untracked build inputs, including
working-tree edits, into a temporary isolated checkout. It records that snapshot without
changing the source repository's index or history, and keeps the same dependency and
payload provenance checks. It rejects older Next
releases instead of changing them in place. WSL payloads are versioned and
previous releases remain available for rollback. User data stays outside the
payload. The installed rebuild logs the retained server, services and resource
backups; the local installer also keeps its previous app backup.

The Linux Docker builder stages the same layout inside its isolated dependency
volumes. Windows packages the Linux payload for WSL and keeps WebView2 on the
shell-selected loopback origin. The release workflow verifies each staged payload
before signing; it does not replace earlier release artifacts.

## The pre-signing gate

`npm run desktop:verify` runs before anything is signed, in CI and locally:

1. Core/Vite provenance and staged payload digests match.
2. Every staged resource is in the manifest and its digest matches.
3. No personal-data paths, plugin copies or credential-shaped files are staged.
4. The packaged identity and writing style are generic.
5. Native binaries and symlinks are suitable for the target.

A signed public release cannot be taken back. That is the whole reason this
runs before signing rather than after.

## `--self-test`

The shipped binary can verify itself:

```bash
/Applications/DevHub.app/Contents/MacOS/devhub-desktop --self-test
```

It uses a **temporary** app-data directory and kernel-assigned ports, so it
never reads or touches real user data. It checks staged resources, the bundled
runtime, sidecar startup, authenticated health, that an _unauthenticated_
request is rejected, a storage round-trip, the PTY listening, and that nothing
is left holding a port afterwards.

CI runs it on every build. `install-local.mjs` runs it twice — once on the
build, once from `/Applications` after installing.

## Cutting a release

Update `CHANGELOG.md` **before release**. Move the changes being shipped out of
`Unreleased` into `## X.Y.Z — YYYY-MM-DD`, matching the tag exactly. Keep the
notes user-facing and leave changes that aren't shipping under `Unreleased`.
Don't rewrite earlier releases.

Check the entry before tagging:

```bash
node apps/desktop/scripts/extract-release-notes.mjs 2.1.0
```

Tagged builds fail before the expensive platform builds if that entry is missing,
empty or duplicated. Dry-run dispatches warn instead, so test versions such as
`0.0.0-dmgtest` still work. The same section becomes the GitHub release body and
`latest.json` notes; commit lists are not used as a fallback.

Tag and push:

```bash
git tag v2.1.0 && git push origin v2.1.0
```

`.github/workflows/release-desktop.yml` does the rest: leak scan, version
injection, staging, the pre-signing gate, Rust checks, build + sign + notarise,
self-test, signature verification, and `latest.json` generation.

### Proving a macOS Intel DMG change without a release

`Actions → Release desktop → Run workflow`, tick **macos_intel_only**, and give any
`version` (for example `0.0.0-dmgtest`). Only the `macOS (Intel)` job runs; Linux,
Windows and Apple Silicon are skipped and `publish` cannot run, even on a tag ref.
It is mutually exclusive with **windows_only**. Download the
`devhub-x86_64-apple-darwin` artifact for the DMG, and `hdiutil-diagnostics-x86_64-apple-darwin`
for the wrapper's log (create/convert timings and every detach attempt).

Why the Intel job carries an `hdiutil` wrapper: Tauri's bundled `bundle_dmg.sh`
retries `hdiutil detach` only on exit code 16, but the Intel runner fails with exit 1
(`detach: timeout for DiskArbitration expired`). The script is regenerated on every
build, so the workflow puts `apps/desktop/scripts/hdiutil-resilient.sh` first on `PATH` as
`hdiutil` for that job. It retries the detach with escalation and logs timings; the
header of that file has the details. Apple Silicon keeps the stock tool and its
Finder-styled layout.

### Secrets

| Secret                               | Purpose                                   |
| ------------------------------------ | ----------------------------------------- |
| `TAURI_SIGNING_PRIVATE_KEY`          | Signs updates. **Back this up offline.**  |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Password for the above                    |
| `APPLE_CERTIFICATE`                  | Developer ID cert, base64 `.p12`          |
| `APPLE_CERTIFICATE_PASSWORD`         | Password for the `.p12`                   |
| `APPLE_SIGNING_IDENTITY`             | `Developer ID Application: Name (TEAMID)` |
| `APPLE_ID` / `APPLE_PASSWORD`        | Apple ID + app-specific password          |
| `APPLE_TEAM_ID`                      | Team identifier                           |

The Apple secrets are optional — without them the build still succeeds and
skips signing and notarisation. The result is ad-hoc signed. On macOS 15 and later, right-click → Open does not get past the prompt; use **Open Anyway** under **System Settings → Privacy & Security** (see [Unsigned installers](../getting-started/desktop-app.md#unsigned-installers)).

The updater key is **not** optional in the same way. Losing it means installed
clients can never be updated again: a new key produces signatures the old
binaries reject, by design. It lives in the GitHub secret, in
`~/.tauri/devhub-updater.key`, and should live in one place that is neither.

### Adding a target

1. Add the Node artifact and its verified SHA-256 to `apps/desktop/node-runtime.json`.
2. Add a matrix leg to `release-desktop.yml`.
3. Run the packaged `--self-test` on that architecture before advertising it.

Do not advertise a target you have not self-tested. Cross-compiled bundles
build cleanly and fail at runtime for reasons that only appear on the target
machine.

## Path contract

Two implementations of one contract, because Rust owns process startup and
TypeScript owns everything after it:

- `apps/core/src/lib/desktop/runtime-paths.ts`
- `apps/desktop/src-tauri/src/paths.rs`

`sidecar_env()` is the single seam between them. If you add a path, add it in
both and add a test asserting it resolves under app data — the property that
makes auto-update safe is that **nothing writable resolves inside the resource
root**, which gets replaced wholesale on every update.

In a checkout everything falls back to the old behaviour, so `npm run dev` is
unchanged.

## Security notes for contributors

The page in the window is a **remote origin**. Anything the webview can call,
that origin can call, and "it's only localhost" is not authentication — any
local process reaches the same port, and so does any web page that can be
tricked into fetching it.

Practical consequences when adding a feature:

- **Do not add a command that takes an arbitrary path or command string.** The
  existing commands are narrow on purpose: `open_logs` opens one known
  directory; `pick_folder` returns a path _the user chose in an OS dialog_.
- **New desktop bridge routes must check `isAuthenticatedDesktopRequest`.**
- **The terminal WebSocket requires a ticket _and_ exact origin.** Not the
  bootstrap cookie — WKWebView does not attach it to a `ws://` handshake on a
  different port, and assuming it did shipped a completely broken terminal. The
  dashboard fetches a short-lived ticket over same-origin HTTP (where the cookie
  works) and passes it on the WebSocket URL. Origin checks must compare exactly:
  `http://127.0.0.1.evil.com` starts with `http://127.0.0.1`.
- **Never LAN-proxy port 1339.** It exposes an interactive shell; exact loopback-origin checks and desktop tickets keep it local.
- **Never kill a process merely because it owns a port.** Mode switching may
  stop only a listener verified as this checkout's DevHub development server.
  Startup classifies holders via `lsof` + ancestor command lines (packaged app
  bundle marker vs checkout dev markers), not via `GET /api/desktop/health` —
  a browser server answers `{ devhub: true, desktop: false }` and must not
  trigger "Another DevHub is already using port 1337".

## Testing

```bash
npm run lint
npm run typecheck
npm run verify                                    # unit tests
npm run test:e2e -w apps/ui                        # Chromium + WebKit
npm exec -w apps/ui -- playwright test --project=webkit
cd apps/desktop/src-tauri
cargo test
```

WebKit is not optional. The desktop app renders in the OS webview — WKWebView
on macOS, WebKitGTK on Linux — so a Chromium-only suite tests an engine the
product does not use. It has already caught a real defect: the skip link was
unreachable by keyboard, because WebKit omits links from the tab order unless
macOS Full Keyboard Access is enabled.
