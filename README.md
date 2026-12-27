<div align="center">
  <p><a href="README.zh-CN.md">简体中文</a> · English</p>
  <h1><img src="docs/assets/logo-mark.svg" width="36" height="36" alt="Capsule logo"> Agent Capsule</h1>
  <p><strong>Switch coding agents or computers without starting over.</strong></p>
  <p>Pack a conversation, tool results and uncommitted edits into one <code>.capsule</code> file.<br>
  Use the CLI or a chat plugin to search past chats across clients or share the exchange that solved a bug.</p>
  <p><a href="#installation"><strong>Get started</strong></a> · <a href="#switch-clients">Switch clients</a> · <a href="#change-computers">Change computers</a> · <a href="#search-past-chats">Search chats</a> · <a href="#share-a-solution">Share a solution</a></p>
  <img src="docs/assets/readme/en/hero-v3.webp" width="600" alt="A dataset build continues from shard 7 in Codex to shard 8 in DeepSeek Harness">
</div>

## Installation

Install the [stable CLI](https://www.npmjs.com/package/agent-capsule) and set up detected clients on **macOS, Linux or WSL2** with Node.js 22+ and npm. We recommend Node 24.

```sh
npm install -g agent-capsule@latest && cap setup && cap doctor
```

**Prefer chat?** Send this to your agent. If you install just the DeepSeek Harness (DSH) or Pi plugin, try `/cap sessions` in chat after reloading.

> Follow https://github.com/agentcapsule/agent-capsule/blob/main/INSTALL.md to install Agent Capsule. If it’s already installed, check for updates and ask before upgrading. Tell me which clients are ready and how to try it in a new chat.

**Native Windows** supports chat history in Codex, Claude Code and Antigravity. [Set up history in PowerShell](docs/USAGE.md#native-windows) with Node.js 22.13+. Use WSL2 for transfers and the Pi and DSH plugins.

Use `agent-capsule@next` for the npm preview. [Build `next/1.4` from source](docs/README.md#build-from-source) to list local sessions on native Windows with `cap.cmd sessions -a`. [Client setup and updates](docs/USAGE.md#set-up-a-client)

## Switch clients

Fixed a bug in Codex? Hand the session to DSH for the regression test. Run the first line in your project folder, then replace `1` with the number of a completed session.

<!-- quickstart:begin -->
```sh
cap sessions
cap move 1 --to dsh
```
<!-- quickstart:end -->

Open the new chat in DSH and ask “Can you add a test for the bug we just fixed?” Your edits stay in the same folder. If you see `queued`, open DSH with the Capsule plugin enabled.

**Codex, Claude Code, DSH and Pi** can send and receive sessions. [Antigravity](docs/USAGE.md#set-up-a-client) can export a session and accept project context only. Transfers make no model calls. Normal rates apply when you resume. [Tested routes](docs/MIGRATION-MATRIX.md)

**Only have Codex, or no previous chats?** Download the [paper review sample](docs/samples/systems-paper-reviewer.capsule). From the download folder, check its contents and load it into a new project.

```sh
cap inspect ./systems-paper-reviewer.capsule
cap load ./systems-paper-reviewer.capsule --to codex --into ./review-demo
```

Look for `4 turns` in the inspection summary. Follow the printed resume command to open the review in Codex. [Offline walkthrough without an account](examples/quickstart/README.md)

## Change computers

1. In your project, run `cap sessions`. To pack the first session and eligible files, including uncommitted edits, run `cap save 1 -w all -o ../handoff.capsule`.
2. Transfer `handoff.capsule` privately. On the other computer, run `cap load ./handoff.capsule --to codex --into ./project-copy` from the folder containing the file. Follow the printed command to resume in Codex.

`-w all` leaves out `.git`. Without it, saving at a Git root creates a delta that needs the matching base commit. Only load trusted files and back up local edits before restoring into an existing project. [Workspace and Git options](docs/WORKSPACE-POLICY.md#choosing-what-to-save)

## Search past chats

Why did we drop the cache? Collect this computer’s chats, then search across projects and clients. Replace `cache` with a word you remember.

```sh
cap recall --local
cap history "cache"
```

Capsule stores chat history locally in **plain text**. To resume work, use the original session or a `.capsule`.

For offline search on another computer, run `cap recall export -o chats.hcapsule` in a private folder outside your project. The file contains only this computer’s chats and is **unencrypted**.

[Transfer history or use SSH](docs/USAGE.md#search-across-computers) · [Import ChatGPT or Gemini exports](docs/USAGE.md#import-web-chats)

For a year-end reflection, try asking your agent in a new chat.

> Use cap to look beyond our most recent chats. Write me a year-end letter about something I changed my mind about. Which conversations made you notice?

## Share a solution

Check the session number with `cap sessions`. This example keeps only the first exchange from session 1 and omits project files, rules and skills.

```sh
cap save 1 --share --turns 1 -w none -s none -o ../lesson.capsule
cap audit ../lesson.capsule
```

Before sending the file, read the selected messages for pasted secrets, code and private paths, even if the audit passes. [Share more turns or include skills](docs/WORKFLOW-SHARING.md)

## Learn more

- [Watch Claude Code hand off a fix to Codex](docs/assets/demos/claude-to-codex-cli.mp4) · [Transcript](docs/assets/demos/claude-to-codex-cli.txt) · [More demos](docs/USAGE.md#watch-the-workflows)
- [User guide](docs/USAGE.md) · [How context travels](docs/ARCHITECTURE.md#what-persists) · [Technical docs](docs/README.md)
- [Build and test](docs/README.md#build-from-source) · `npm pack --ignore-scripts` produces `agent-capsule-1.3.0.tgz` from this checkout.

Agent Capsule is an independent community project, unaffiliated with the client vendors. [MIT license](LICENSE) · [Benchmark data license](benchmark/context-bench/LICENSE) · [Attribution](benchmark/NOTICE.md)

<p align="center">
  Join the Agent Capsule community on WeChat<br>
  <img src="docs/assets/readme/wechat-group.png" width="160" alt="QR code for the Agent Capsule WeChat group">
</p>
