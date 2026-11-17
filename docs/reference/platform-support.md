---
title: Platform support
description: Supported local installs and the tools needed for source development.
order: 4
icon: MonitorSmartphone
tags: [reference]
related:
  - getting-started/desktop-app
  - getting-started/installation
---

# Platform support

| Platform | Install |
| --- | --- |
| macOS | Packaged desktop app, or source checkout |
| Windows | Native desktop window with the server in WSL2; source development also runs in WSL |
| Linux | x86_64 AppImage or `.deb`, or source checkout |

See [Desktop app](../getting-started/desktop-app.md) for installation and platform-specific behaviour. The packaged Linux app quits when its window closes.

## Tools for a source checkout

Use the Node version in `.nvmrc`; the workspace requires Node `>=22.23.5` and npm `>=10 <11`. Git is needed for the checkout, sync and repository features.

The desktop app bundles its server runtime. Building it from source additionally needs Rust and the platform build tools listed in [Desktop development](../contributing/desktop-development.md).

Optional integrations add their own requirements: GitHub CLI for PR workflows, 1Password CLI for secret loading, and the tools or credentials declared by enabled plugins.

## Network access

Basic local use needs loopback access. Integrations need access to their services. DevHub has no multi-user login; do not expose it directly to the public internet.
