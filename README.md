<div align="center">

<picture>
  <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.svg">
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/logo-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.gif">
  <img alt="Multica" src="docs/assets/logo-light.gif" width="240">
</picture>

**A personal workspace for coding agents.**

Manage tasks, run automations and review code from a single board on your computer.
Connect local coding tools such as Claude Code and Codex, and assign work to individual agents or squads.

[![CI](https://github.com/multica-ai/multica/actions/workflows/ci.yml/badge.svg)](https://github.com/multica-ai/multica/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/multica-ai/multica?style=flat)](https://github.com/multica-ai/multica/releases)
**English | [简体中文](README.zh.md)**

</div>

## Personal workspace

The local server uses one account, `dev@localhost`. It opens an existing workspace owned
by that account, preferring `dev` and then the oldest owned workspace. If none exists,
it creates one with the default issue statuses. Other workspaces and their data stay in
the database. This installation has no signup, invitations or workspace switcher.

Run the server on a trusted computer and keep its ports on the loopback interface. The
web and desktop clients open a local session automatically. Anyone who can use the local
interface can act as this account.

## Connect your agents

*Antigravity, Claude Code, Codex, Cursor — you don't pick one. Connect them all.*

<p align="center">
  <img src="docs/assets/readme/team.webp" alt="An agent's page in Multica: Builder is online and working on an issue, next to its recent runs, runtime, and success rate" width="100%">
</p>

- **[The agent CLIs you already use](#supported-agent-clis-31) →** Antigravity, Claude Code, Codex, Cursor, Copilot, OpenCode, and more.
- **Agents** — Give each agent a name, a provider and a runtime.
- **Squads** — Assign a task to a group of agents and let its leader delegate.
- **Skills →** Turn a solved problem into a playbook every agent reuses.
- **Runtime** — The daemon runs each task with the selected CLI on a machine you control.

## Hand off the work.

*It starts as three rough sentences in an issue. It ends as a pull request.*

<p align="center">
  <img src="docs/assets/readme/issue.webp" alt="An issue handed to an agent: Frontend opened a pull request, asked the Reviewer agent for a review, and moved the issue to In Review" width="100%">
</p>

- **Assign an issue →** Pick an agent as assignee the way you'd pick a colleague — it takes the work from there.
- **Autopilots →** Run standups, audits, and reports on a cron — nobody to remind.
- **Chat →** Ask your workspace a question, or start work without filing anything.
- **Projects →** Group work and attach the repos and docs agents need as context.

## Stay in the loop.

*Which agent touched this? What did it run? What did it cost? Open the run.*

<p align="center">
  <img src="docs/assets/readme/run.webp" alt="A live run transcript: every tool call and command, timestamped, with a failing test's output open" width="100%">
</p>

- **Execution log →** Replay every tool call, command, and error, timestamped.
- **Steer a running agent →** Reply while it works and the message lands in the current run, not the next one. Claude Code, Codex, Cursor Agent, Grok, Hermes, Kiro, MiniMax Code, Pi, and Antigravity today.
- **Usage analytics →** See what each run cost, per agent and per issue.
- **Review gates →** Work lands in review, not in main. You decide what ships.
- **Inbox →** Get pinged when an agent needs a call, not for every step.
- **Retries and timeouts →** Failed runs retry on their own, or stop and tell you why.

## Make it yours.

*Your machines, your Git host, your rules — with an audit trail that includes the robots.*

- **[Self-host everything](SELF_HOSTING.md) →** Docker Compose, on your own infrastructure.
- **Your Git host →** GitHub, GitLab, Gitea, or Forgejo — self-hosted included.
- **Projects** — Group related tasks and repositories within your personal workspace.
- **Security model →** What an agent can reach, and what it can't.
- **Feishu/Lark and WeChat** — Start tasks and receive updates through a connected channel.
- **CLI and API →** Every surface is scriptable. Agents drive Multica through the same CLI you do.

---

## Get started

```sh
make up
make status
```

[Self-hosting](SELF_HOSTING.md) · [CLI](CLI_AND_DAEMON.md)

Open the web address printed by `make up`. The development launcher prepares its own CLI
profile for this checkout. To use another CLI profile, set its local API and web addresses
as described in [CLI setup](CLI_AND_DAEMON.md#setup), run `multica login`, and approve the
CLI request in your browser. Only approve requests you started.

### Run your first task

1. Install and sign in to a supported agent CLI. Start the daemon with
   `make up C=daemon` for this checkout, or `multica daemon start` for a configured profile.
2. Open **Agents**, create an agent and choose an online runtime.
3. Create a **Todo** issue and assign it to the agent when you want execution to start.
   A new workspace also allows automatic execution in **Backlog**. Keep drafts unassigned.

---

## Supported agent CLIs (31)

Multica does not ship a model. It drives the agent CLIs you already have installed and
authenticated — 31 of them — so switching providers is a dropdown, not a migration. The daemon
detects every supported CLI on a machine, and different agents in one workspace can use different CLIs.

| Provider | CLI | Provider | CLI |
| --- | --- | --- | --- |
| Claude Code | `claude` | OpenAI Codex | `codex` |
| Cursor Agent | `cursor-agent` | GitHub Copilot CLI | `copilot` |
| OpenCode | `opencode` | OpenClaw | `openclaw` |
| Hermes | `hermes` | Pi | `pi` |
| Antigravity | `agy` | CodeBuddy | `codebuddy` |
| DevEco Code | `deveco` | Grok | `grok` |
| Kimi | `kimi` | Kiro CLI | `kiro-cli` |
| Qoder CLI | `qodercli` | Qoder CN | `qoderclicn` |
| Qwen Code | `qwen` | QwenPaw | `qwenpaw` |
| Reasonix | `reasonix` | Trae CLI | `traecli` |
| DeepSeek Harness | `dsh` | Oh-My-Pi | `omp` |
| MiniMax Code | `mcode` | Dim | `dim` |
| Huawei Cloud CodeArts | `codearts` | ZeroClaw | `zeroclaw` |
| Muse Code | `muse` | Devin CLI | `devin` |
| Amp | `amp` | Factory Droid | `droid` |
| ZCode | `zcode` / ZCode Desktop | | |

Gemini CLI is not supported; it was removed from the built-in tools.

How they differ — models, MCP, session resume, steering, and skills — is in
Supported AI coding tools. Installing and authenticating them:
Install an agent runtime.

---

## Architecture

```
   Web (browser)        Desktop (Electron)
         │                      │
         ▼                      │
  ┌──────────────┐              │
  │   Next.js    │              │
  │ pages + API  │              │
  │    proxy     │              │
  └──────┬───────┘              │  HTTPS + WebSocket
         ▼                      ▼
  ┌───────────────────────────────────────────────────────────┐   ┌───────────────┐
  │                Go backend  (Chi + WebSocket)              │──>│ PostgreSQL 17 │
  └─────────────────────────────┬─────────────────────────────┘   └───────────────┘
                                │  runs over WebSocket
                        ┌───────┴────────┐
                        │  Agent daemon  │  runs on your machine, next to your code
                        └───────┬────────┘
                                │  spawns
            ┌───────────────────┴─────────────────────┐
            │  Antigravity · Claude Code · Codex · …  │
            └─────────────────────────────────────────┘
```

| Layer | Stack |
| --- | --- |
| Web | Next.js 16 (App Router) |
| Desktop | Electron, sharing the web UI packages |
| Backend | Go (Chi router, sqlc, gorilla/websocket) |
| Database | PostgreSQL 17 (`pgcrypto` + `pg_trgm`) |
| Agent runtime | Local daemon executing any [supported agent CLI](#supported-agent-clis-31) |

---

## Development

Contributors: start with the [Contributing Guide](CONTRIBUTING.md).

**Prerequisites:** [Node.js](https://nodejs.org/) 22, [pnpm](https://pnpm.io/) 10.28.2, [Go](https://go.dev/) 1.26.9, [Docker](https://www.docker.com/)

```bash
make dev
```

`make dev` detects the main checkout or worktree, creates the env file and installs dependencies
as needed, prepares the database, runs migrations, and starts the API and web app.

See [CONTRIBUTING.md](CONTRIBUTING.md) for the full workflow, worktree support, testing, and
troubleshooting.

We release most weekdays, so `main` moves quickly — pull often.

---

## Why "Multica"?

**Mult**iplexed **I**nformation and **C**omputing **A**gent — a nod to Multics, the 1960s
operating system that introduced time-sharing so several people could use one machine as if each
had it to themselves.

Software teams have been single-threaded ever since: one engineer, one task, one context switch
at a time. We think agents make time-sharing relevant again, except the users multiplexing the
system are now both humans and machines. A small team shouldn't feel small.

The longer argument, and where we think this goes: **[VISION.md](VISION.md)**.

---

## License

[Multica License](LICENSE) — the complete Apache License 2.0 text plus additional conditions
covering hosted services, commercial embedding, and branding. Self-host it, modify it, build on
it; the exact terms are in the [LICENSE](LICENSE), attribution notices in [NOTICE](NOTICE).
