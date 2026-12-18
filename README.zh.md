<div align="center">

<picture>
  <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.svg">
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/logo-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.gif">
  <img alt="Multica" src="docs/assets/logo-light.gif" width="240">
</picture>

**个人智能体工作台**

在本机管理任务、运行自动化流程、审查代码。你可以接入 Claude Code、Codex 等编程工具，
把任务交给单个智能体或由多个智能体组成的小队。

[![CI](https://github.com/multica-ai/multica/actions/workflows/ci.yml/badge.svg)](https://github.com/multica-ai/multica/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/multica-ai/multica?style=flat)](https://github.com/multica-ai/multica/releases)
**[English](README.md) | 简体中文**

</div>

## 个人工作区

本地服务固定使用 `dev@localhost` 账号。启动时优先打开该账号拥有的 `dev` 工作区，
其次选择该账号最早创建并仍拥有的工作区。如果没有符合条件的工作区，服务会自动创建一个，
并初始化默认任务状态。数据库中的其他工作区和历史数据会保留。界面不再提供注册、邀请或工作区切换入口。

请在可信电脑上运行，并将服务端口限制在本机回环地址。网页端和桌面端会自动建立本地会话。
能使用本机接口的人也能以该账号执行操作。

## 接入智能体

*Antigravity、Claude Code、Codex、Cursor——不用挑一个，全都接进来。*

<p align="center">
  <img src="docs/assets/readme/team.webp" alt="智能体页面：Builder 在线，正在处理一个任务，旁边是它最近的运行、运行时和成功率" width="100%">
</p>

- **[你已经在用的智能体 CLI](#支持的智能体-cli) →** Antigravity、Claude Code、Codex、Cursor、Copilot、OpenCode 等等。
- **智能体** — 为每个智能体指定名称、模型提供方和运行时。
- **小队** — 小队负责人可以把工作分派给其他智能体。
- **技能** — 将解决问题的方法保存为可复用的技能。
- **运行时** — 守护进程在你控制的机器上调用对应的智能体 CLI。

## 把活交出去

*一开始只是任务里潦草的三句话，最后变成一个 pull request。*

<p align="center">
  <img src="docs/assets/readme/issue.webp" alt="交给智能体的任务：Frontend 开了 PR，请 Reviewer 智能体来审，并把任务挪到了审核中" width="100%">
</p>

- **分配任务 →** 像挑同事一样挑个智能体当负责人，剩下的它自己来。
- **自动化 →** 日报、巡检、周报按 cron 自己跑，不用有人催。
- **聊天 →** 直接问工作区，或者不建任务就把活派出去。
- **项目 →** 把工作归类，顺手挂上智能体要用的仓库和文档。

## 看得见，也管得住

*这活哪个智能体动过？它到底跑了什么？花了多少？点开那次运行。*

<p align="center">
  <img src="docs/assets/readme/run.webp" alt="一次运行的实时记录：每次工具调用和命令都带时间戳，右侧展开的是一次失败测试的输出" width="100%">
</p>

- **执行日志 →** 每次工具调用、命令和报错都带时间戳，可以完整回放。
- **运行中插话 →** 智能体干活时直接回复，消息会进到当前这次运行，不用等下一次。目前支持 Claude Code、Codex、Cursor Agent、Grok、Hermes、Kiro、MiniMax Code、Pi 和 Antigravity。
- **用量统计 →** 每次运行花了多少，按智能体、按任务都看得到。
- **人来验收 →** 活先进入审核中，不直接进 main。上不上线你说了算。
- **收件箱 →** 只在智能体需要你拍板时提醒你，而不是每一步都来烦你。
- **重试与超时 →** 失败的运行会自己重试，或者停下来告诉你为什么。

## 整套都归你

*你的机器、你的 Git 服务、你的规矩——还有一份把智能体也算进去的审计记录。*

- **[整套自托管](SELF_HOSTING.md) →** Docker Compose，装在你自己的基础设施上。
- **你的 Git 服务 →** GitHub、GitLab、Gitea、Forgejo，自建实例也行。
- **项目** — 在同一个工作区中按项目整理任务和代码仓库。
- **安全模型 →** 智能体碰得到什么，碰不到什么。
- **飞书和微信** — 通过已连接的渠道发起任务、接收进度通知。
- **CLI 与 API →** 界面上能点的，CLI 和 API 里都能调。智能体操作 Multica，用的就是你那套 CLI。

---

## 开始使用

```sh
make up
make status
```

[Self-hosting](SELF_HOSTING.md) · [CLI](CLI_AND_DAEMON.md)

打开 `make up` 打印的网页地址。开发脚本会为当前代码目录准备独立的 CLI 配置。
如果要使用其他 CLI 配置，请先按 [CLI 设置说明](CLI_AND_DAEMON.md#setup) 指定本地 API 和网页地址，
再执行 `multica login`。请在浏览器里确认自己发起的 CLI 授权请求。

### 运行第一个任务

1. 安装并登录支持的智能体 CLI。开发环境可用 `make up C=daemon` 启动守护进程，
   已配置的 CLI 也可用 `multica daemon start`。
2. 打开「智能体」，创建一个智能体并选择在线运行时。
3. 确定要执行时，创建「待办」任务并指派给智能体。新工作区的「待规划」状态默认也允许自动执行，
   暂时不想运行的任务请保持未指派。

---

## 支持的智能体 CLI

Multica 不自带模型。它驱动的是你本来就装好、登录好的那些智能体 CLI——一共支持 31 种——所以换提供方
就是切个下拉框，谈不上迁移。守护进程会检测一台机器上所有受支持的 CLI，同一个工作区里不同的智能体可以用不同的 CLI。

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
| 华为云 CodeArts | `codearts` | ZeroClaw | `zeroclaw` |
| Muse Code | `muse` | Devin CLI | `devin` |
| Amp | `amp` | Factory Droid | `droid` |
| ZCode | `zcode` / ZCode Desktop | | |

不支持 Gemini CLI，它已从内置工具中移除。

各工具在模型、MCP、会话恢复、插话和 Skills 上的差异见支持的 AI 编程工具。
怎么装、怎么登录：安装智能体运行时。

---

## 架构

```
   Web（浏览器）        桌面端（Electron）
         │                      │
         ▼                      │
  ┌──────────────┐              │
  │   Next.js    │              │
  │  页面与 API  │              │
  │     代理     │              │
  └──────┬───────┘              │  HTTPS + WebSocket
         ▼                      ▼
  ┌───────────────────────────────────────────────────────────┐   ┌───────────────┐
  │                 Go 后端（Chi + WebSocket）                │──>│ PostgreSQL 17 │
  └─────────────────────────────┬─────────────────────────────┘   └───────────────┘
                                │  通过 WebSocket 下发运行
                        ┌───────┴────────┐
                        │    守护进程    │  跑在你的机器上，紧挨着你的代码
                        └───────┬────────┘
                                │  拉起
            ┌───────────────────┴─────────────────────┐
            │  Antigravity · Claude Code · Codex · …  │
            └─────────────────────────────────────────┘
```

| 层级 | 技术栈 |
| --- | --- |
| Web | Next.js 16 (App Router) |
| 桌面端 | Electron，复用 Web 的 UI 包 |
| 后端 | Go (Chi router, sqlc, gorilla/websocket) |
| 数据库 | PostgreSQL 17（`pgcrypto` + `pg_trgm`） |
| 智能体运行时 | 本地守护进程拉起任意一种[受支持的智能体 CLI](#支持的智能体-cli) |

---

## 开发

想参与贡献，先看[贡献指南](CONTRIBUTING.md)。

**环境要求：**[Node.js](https://nodejs.org/) 22、[pnpm](https://pnpm.io/) 10.28.2、[Go](https://go.dev/) 1.26.9、[Docker](https://www.docker.com/)

```bash
make dev
```

`make dev` 会识别主 checkout 和 worktree，按需创建环境文件、安装依赖，准备数据库并运行迁移，
然后启动 API 和 Web 应用。

完整的开发流程、worktree 支持、测试和问题排查见 [CONTRIBUTING.md](CONTRIBUTING.md)。


我们几乎每个工作日都发版，`main` 走得很快——记得常拉最新代码。

---

## 为什么叫 "Multica"

**Mult**iplexed **I**nformation and **C**omputing **A**gent —— 向 Multics 致意。那是 20 世纪
60 年代的操作系统，它首创了分时：多个人共享同一台机器，却又都像独占它一样。

此后几十年，软件团队一直是单线程的：一个工程师、一个任务、一次一个上下文切换。我们认为，智能体让
"分时"重新成立了——只不过这一次，系统里被多路复用的"用户"，既是人，也是机器。小团队不该因为人少，
就只能干出小团队的量。

更长的论证，以及我们认为这件事会走到哪里：**[VISION.zh.md](VISION.zh.md)**。

---

## 许可协议

[Multica License](LICENSE) —— Apache License 2.0 全文并入，外加针对托管服务、商业嵌入和品牌标识的
附加条件。自托管、改代码、在它之上做东西都可以；准确条款以 [LICENSE](LICENSE) 为准，署名信息见
[NOTICE](NOTICE)。
