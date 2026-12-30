<div align="center">
  <img src="apps/agent-web/public/pwa/icon-512.png" alt="ZeroAsh's Agent Gear Logo" width="88" height="88" />
  <h1>ZeroAsh's Agent Gear</h1>
  <p>
    <strong>An all-in-one, multi-device AI coding agent orchestration &amp; workspace platform.</strong>
  </p>
  <p>
    Manage local machines, remote SSH servers, and Kubernetes cloud containers from a single workbench — with ACP &amp; native TUI agents, visual DAG workflows, multi-agent workgroups, persistent bots, and bidirectional IM integrations.
  </p>

  <p>
    <a href="https://dev.fffdan.com"><img src="https://img.shields.io/badge/website-dev.fffdan.com-006ead" alt="Website: dev.fffdan.com" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-blue.svg" alt="License: AGPL-3.0" /></a>
    <a href="https://www.npmjs.com/package/agent-gear"><img src="https://img.shields.io/npm/v/agent-gear?label=agent-gear&color=863bff" alt="npm version" /></a>
    <img src="https://img.shields.io/badge/node-%3E%3D24.0.0-339933?logo=node.js&logoColor=white" alt="Node.js 24+" />
    <img src="https://img.shields.io/badge/pnpm-12-F69220?logo=pnpm&logoColor=white" alt="pnpm 12" />
    <img src="https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white" alt="TypeScript" />
    <img src="https://img.shields.io/badge/protocol-ACP%20%7C%20MCP-006ead" alt="ACP & MCP" />
  </p>

  <p>
    <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a>
  </p>

  <p>
    <a href="https://dev.fffdan.com"><strong>Website</strong></a> ·
    <a href="#key-features">Features</a> ·
    <a href="#architecture">Architecture</a> ·
    <a href="#quick-start">Quick Start</a> ·
    <a href="#connect-a-controller-agent-gear-cli">Connect a Controller</a> ·
    <a href="#development--testing">Development</a> ·
    <a href="#license">License</a>
  </p>
</div>

---

## Overview

Modern AI-assisted engineering spans laptops, remote dev boxes, and ephemeral cloud environments. **ZeroAsh's Agent Gear (ZAG)** brings all of them into a unified, self-hostable control plane so you can run, supervise, and automate coding agents anywhere — from a browser, mobile device, or chat app.

Whether you are steering a single interactive coding session with live app preview and Git checkpoints, coordinating a multi-agent workgroup across isolated Git worktrees, or running scheduled DAG workflows with human-in-the-loop IM approvals, Agent Gear provides the runtime, protocol bridge, and workspace UI out of the box.

## Key Features

### Multi-Device & Cloud Execution
- **Local & Remote Controllers (`agent-gear`)**: Lightweight Node.js daemon for Linux (`systemd`), macOS (`LaunchAgent`), and Windows (Task Scheduler), plus one-command **SSH remote bootstrap** to enroll dev boxes without leaking keys into shell history or argv.
- **Kubernetes Cloud Containers (`cloud-controller`)**: Spin up on-demand worker containers with persistent cloud storage (archive, restore, fork), hibernate & wake-on-demand, cgroup v2 process isolation, and pluggable **Harness** workloads.

### Unified Agent Workbench (`agent-web`)
- **ACP & Native TUI Dual-Track Sessions**: Full [Agent Client Protocol (ACP)](https://agentclientprotocol.com/) support (protocol-native subagent trees, streaming output, prompt queues & mid-run steering, session forking, portable cross-harness handoff) alongside **native TUI takeover** and zero-code **`PTY_CLI` terminal harnesses**.
- **Live App Preview & Visual Element Picker (Design Mode Lite)**: Split-pane live preview with Dev Server proxying, WebSocket/HMR passthrough, zero-reload hover element picking, partial screenshots, and inline Monaco / Markdown / HTML annotations.
- **Integrated Git & GitHub Delivery Loop**: Automatic turn-level Git checkpoints with one-click revert, full diff review, AI-generated commit messages, push & PR creation, and in-app **GitHub Issue / PR panels** that inject failed CI logs and unresolved review threads directly into your session.
- **Multi-Pane Layout & Needs You Inbox**: Drag-and-drop split panes, global `Cmd/Ctrl+K` quick jump, embedded interactive Web PTY terminal, voice input, and a unified **`/needs-you`** inbox aggregating approvals, questions, reviews, human workflow gates, and stalled workgroup members.

### Orchestration & Automation
- **Visual DAG Workflows**: Three-tier **Template → Configured → Instance** engine with AI nodes, human approval gates, rework loops, per-controller concurrency limits with FIFO queuing, execution-epoch durability, and process-level **`ResourceScope`** cleanup.
- **Multi-Agent Workgroups**: Role-based multi-agent collaboration with `@human` participation, shared or per-member Git worktrees, urgent vs. queued message delivery, runtime model switching, and automatic stall detection.
- **Cron & Webhook Automation**: Standard 5-field Cron (IANA timezones) and HMAC-SHA256 / Bearer inbound webhooks (with presets for GitLab, Linear, Jira, and alerting systems) targeting workflows, sessions, workgroups, or bots.

### Persistent Bots & IM Integration
- **Workspace & Project Bots**: Long-lived bots with a hosted tool-loop runtime, versioned hierarchical long-term memory (and `.zag/bots/` repo-backed knowledge), and strict per-user session isolation.
- **Bidirectional IM Channels**: Connect **Slack**, **Feishu (Lark)**, **QQ Official Bot**, **WeChat (iLink)**, and **WeCom** to chat with bots and approve/reject agent interactions or workflow human gates directly from IM — complemented by Web Push and Webhook notifications.

### Platform Governance & Extensibility (`admin-web` / `admin-api`)
- **Multi-Tenant Control Plane**: Tenant & workspace isolation, OAuth / OIDC login, and Personal Access Tokens (PAT) exposing platform capabilities via **MCP** to external clients.
- **Model Gateway & Metering**: Centralized LLM provider/model provisioning, per-session credentials, usage metering, and RabbitMQ-backed billing pipelines.
- **Vault, Custom MCP & Knowledge Bases**: Encrypted secret vault, custom MCP/tool registry, platform + Git repository knowledge bases, and built-in **OpenTelemetry** tracing & metrics.

## Architecture

```mermaid
flowchart TB
    subgraph Clients["Clients & Channels"]
        Web["agent-web<br/>(Workbench UI)"]
        AdminWeb["admin-web<br/>(Admin Console)"]
        IM["IM & External<br/>(Slack / Feishu / WeCom /<br/>Webhooks / MCP)"]
    end

    subgraph ControlPlane["Control Plane"]
        AgentAPI["agent-api<br/>(GraphQL + SSE + MCP)"]
        AdminAPI["admin-api<br/>(GraphQL)"]
        ControllerAPI["controller-api<br/>(Socket.IO Gateway)"]
        CloudCtrl["cloud-controller<br/>(K8s Orchestrator)"]
    end

    subgraph Infra["Data & Messaging"]
        Mongo[(MongoDB)]
        Redis[(Redis)]
        Rabbit[(RabbitMQ)]
    end

    subgraph Execution["Execution Plane"]
        Local["agent-gear Daemon<br/>(Linux / macOS / Windows)"]
        K8s["K8s Cloud Workers<br/>(ACP / TUI / PTY / Worktrees)"]
    end

    Web -->|GraphQL / SSE / WS| AgentAPI
    AdminWeb -->|GraphQL| AdminAPI
    IM -->|Webhooks / IM / MCP| AgentAPI

    AgentAPI <--> ControllerAPI
    AgentAPI <--> CloudCtrl
    AdminAPI <--> CloudCtrl

    AgentAPI --> Mongo & Redis
    AdminAPI --> Mongo & Redis & Rabbit
    ControllerAPI --> Mongo & Redis
    CloudCtrl --> Mongo & Rabbit

    ControllerAPI <-->|Socket.IO| Local
    ControllerAPI <-->|Socket.IO| K8s
    CloudCtrl <-->|K8s API & /worker WS| K8s
```

### Repository Structure

```text
z-agent-gear/
├── apps/
│   ├── agent-web/           # React 19 + TypeScript + Vite workbench frontend
│   └── admin-web/           # React 19 + TypeScript + Vite admin console
├── servers/
│   ├── agent-api/           # Express 5 + GraphQL Yoga + Mongoose core API
│   ├── admin-api/           # Express 5 + GraphQL Yoga admin & billing API
│   ├── controller-api/      # Express 5 + Socket.IO controller & session gateway
│   └── cloud-controller/    # Express 5 + Socket.IO + Kubernetes worker controller
├── packages/
│   ├── agent-controller/    # `agent-gear` CLI daemon & ACP/PTY runtime bridge
│   └── observability/       # Shared OpenTelemetry & Pino logging module
├── deploy/
│   ├── images/worker/       # Default cloud worker container image
│   ├── images/archiver/     # Cloud storage archiver image
│   └── k8s/                 # Kubernetes manifests (cloud-controller, OTel collector)
├── aspire/
│   ├── AgentGear.AppHost/   # .NET Aspire orchestrator
│   └── manifest/            # Generated Docker Compose deployment manifests
├── contracts/               # GraphQL, WebSocket, CLI, Webhook & OTel contracts
├── docs/
│   ├── knowledges/domain/   # Domain model knowledge base (15 bounded contexts)
│   ├── engineering/         # Architecture, design & testing guidelines
│   └── product/             # Product requirements & specifications
└── tests/                   # API integration & E2E test suites
```

## Tech Stack

| Layer | Technologies |
| --- | --- |
| **Frontend** | React 19, TypeScript, Vite 8, Tailwind CSS v4, Apollo Client v4, React Router v7, Monaco Editor, xterm.js, React Flow (`@xyflow/react`), shadcn / Base UI |
| **Backend** | Node.js 24+, TypeScript (strict ESM), Express 5, GraphQL Yoga, Socket.IO, Mongoose, `@agentclientprotocol/sdk`, `@modelcontextprotocol/sdk` |
| **CLI / Runtime** | `agent-gear` (`commander`, `node-pty`, `socket.io-client`, `smol-toml`), Node.js >= 20 |
| **Data & Messaging** | MongoDB 7, Redis 8, RabbitMQ 3 |
| **Orchestration & Cloud** | .NET Aspire 13 (.NET 10), Docker Compose, Kubernetes (`@kubernetes/client-node`) |
| **Observability & Testing** | OpenTelemetry (OTLP), Pino, Vitest, Playwright, Testing Library |

## Quick Start

### Prerequisites

- **Node.js 24+** for backend & frontend services (the standalone `agent-gear` CLI supports **Node.js >= 20**)
- **pnpm 12** (`pnpm@12.16.1`) — run `corepack enable` or `npm install -g pnpm@12.16.1`
- **Docker** (or Podman) for MongoDB, Redis, and RabbitMQ containers
- **.NET 10 SDK & Aspire CLI** (for the recommended Aspire workflow)

### Option 1: .NET Aspire (Recommended for Local Development)

Aspire orchestrates all services (`agent-api`, `admin-api`, `controller-api`, `cloud-controller`, `agent-web`, `admin-web`) together with MongoDB, Redis, RabbitMQ, and a built-in OpenTelemetry dashboard:

```bash
git clone https://github.com/Deliay/z-agent-gear.git
cd z-agent-gear

# Start all services and infrastructure containers
aspire start

# Inspect running service endpoints
aspire describe

# Stop all services
aspire stop
```

> [!IMPORTANT]
> **Security & Initial Admin Password**: Sensitive parameters (`admin-jwt-secret`, `internal-api-token`, `admin-initial-password`, etc.) have **no hardcoded defaults** committed to the repository. Aspire generates random values on every startup, and `admin-api` prints the one-time initial admin password to stdout during first-time seeding.
>
> To inject fixed values (e.g. for local testing), pass them via environment variables:
> ```bash
> Parameters__admin-initial-password=<password> \
> Parameters__internal-api-token=<token> \
> Parameters__admin-jwt-secret=<secret> \
> aspire start
> ```

> [!CAUTION]
> Because the one-time initial admin password is printed to stdout in plaintext, **do not** let log collectors or aggregators ingest/retain `admin-api` bootstrap logs. Stream startup logs directly to a terminal or redact them, and change the admin password immediately after first login.

### Option 2: Docker Compose

Generate a production-ready Docker Compose stack from the Aspire AppHost:

```bash
aspire publish -o aspire/manifest
rm -f aspire/manifest/*.Dockerfile

# Edit aspire/manifest/.env with your image registries and runtime parameters
# (including ADMIN_API_URL, INTERNAL_API_TOKEN, WORKER_IMAGE, PUBLIC_WS_ENDPOINT)

docker compose -f aspire/manifest/docker-compose.yaml up -d

# Tear down
docker compose -f aspire/manifest/docker-compose.yaml down
```

For Kubernetes cloud-worker deployments, see [`deploy/k8s/cloud-controller.yaml`](deploy/k8s/cloud-controller.yaml).

### Option 3: Manual Local Startup

Make sure MongoDB, Redis, and (optionally) RabbitMQ are running locally, then install dependencies and start each workspace:

```bash
# Install dependencies (using pnpm 12)
for dir in servers/agent-api servers/admin-api servers/controller-api servers/cloud-controller apps/agent-web apps/admin-web; do
  (cd "$dir" && pnpm install)
done

# Run each service in its own terminal
cd servers/agent-api && pnpm run dev
cd servers/admin-api && pnpm run dev
cd servers/controller-api && pnpm run dev
cd servers/cloud-controller && pnpm run dev
cd apps/agent-web && pnpm run dev
cd apps/admin-web && pnpm run dev
```

> [!NOTE]
> In Vite dev mode (`pnpm run dev` without `VITE_API_URL` / `VITE_CONTROLLER_API_URL`), `agent-web` skips online entry discovery and defaults to local endpoints (`agent-api` at `http://localhost:4000`, `controller-api` at `http://localhost:4001`). Set `VITE_API_URL` / `VITE_CONTROLLER_API_URL` explicitly to override.

## Connect a Controller (`agent-gear` CLI)

Generate a controller key in the `agent-web` UI, then connect your local machine or any remote SSH host in one command.

### Local Machine (One-Command Daemon Setup)

```bash
# Recommended: pass the key via stdin so it never enters shell history or argv
npx -y agent-gear@latest service install --server <controller-api-url> --key-stdin --name my-workstation
```

This idempotently registers a native user-level daemon (`systemd` on Linux, `LaunchAgent` on macOS, Task Scheduler on Windows), stores credentials in `~/.zag/config.toml` with restricted permissions, and verifies the live connection.

### Remote Server via SSH Bootstrap

```bash
agent-gear ssh-bootstrap user@dev-box --server <controller-api-url> --key-stdin --name dev-box
# Optional flags: --port 2222 --identity ~/.ssh/id_ed25519 --install-node
```

### Daemon Management

```bash
agent-gear service status      # Check daemon state, PID, and connection status
agent-gear service logs -f     # Stream rotating daemon logs
agent-gear service uninstall   # Stop process tree and unregister daemon (keeps config.toml)
```

For full CLI documentation, see [`packages/agent-controller/README.md`](packages/agent-controller/README.md).

## Development & Testing

Agent Gear follows a **contract-first** and **TDD (Red-Green-Refactor)** development workflow:

1. **Contracts First**: Define or update API, WebSocket, CLI, or webhook schemas in [`contracts/`](contracts/) before implementation.
2. **Domain Model Sync**: Keep the 15-context domain model knowledge base in [`docs/knowledges/domain/`](docs/knowledges/domain/00-领域模型库-索引.md) in sync with architectural changes.
3. **Verify Locally**:
   ```bash
   # Run inside any package, server, or app directory
   pnpm run build    # TypeScript compilation / production build
   pnpm run lint     # ESLint checks
   pnpm test         # Vitest unit & component tests
   ```
   Full API integration and Playwright E2E suites live under `tests/api/` and `tests/e2e/`.

### Documentation

- [Official Website](https://dev.fffdan.com) — Hosted platform &amp; product home
- [Domain Model Index](docs/knowledges/domain/00-领域模型库-索引.md) — Bounded contexts, aggregates, and state machines
- [API & Protocol Contracts](contracts/) — GraphQL schemas, WebSocket protocols, CLI & Webhook specs
- [Agent Controller CLI Guide](packages/agent-controller/README.md) — Daemon setup, SSH bootstrap & troubleshooting
- [Changelog](CHANGELOG.md) — Release history and feature highlights

## License

Copyright (C) 2026 Zero Ash.

This project is licensed under the **[GNU Affero General Public License v3.0](LICENSE)** (SPDX: `AGPL-3.0-only`).

You are free to use, modify, and distribute this project under the terms of the AGPL-3.0. If you distribute a modified version or offer it as a network service to third parties, you must make the complete corresponding source code available under the same license. For closed-source commercial licensing, please contact the author.
