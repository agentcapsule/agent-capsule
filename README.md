<div align="center">
  <img src="docs/assets/logo-mark.svg" width="72" height="72" alt="Agent Capsule logo">
  <h1>Agent Capsule</h1>
  <p>
    <a href="https://www.npmjs.com/package/agent-capsule"><img src="docs/assets/readme/package.svg" alt="agent-capsule on npm"></a>
    <a href="LICENSE"><img src="docs/assets/readme/license.svg" alt="MIT license"></a>
    <a href="docs/MIGRATION-MATRIX.md"><img src="docs/assets/readme/harnesses.svg" alt="Tested transfers for Codex, Claude Code, DSH, Pi and Antigravity"></a>
  </p>
  <p>
    <a href="README.zh-CN.md">简体中文</a> · <a href="https://agent-capsule.ai/en/">Website</a> · <a href="docs/USAGE.md">User guide</a> · <a href="docs/README.md">Dev docs</a>
  </p>
</div>

**Switch agents or computers without starting over.** Take your conversation, tool results and unfinished work with you. Search chats across coding and office apps to find a decision or share the exchange that fixed a bug.

## Install

**In chat** · Send your agent this line.

```text
Install Agent Capsule using https://github.com/agentcapsule/agent-capsule/blob/main/INSTALL.md
```

Approve access when prompted. For repeated use, you can choose **Always allow** for cap or switch the current chat to Auto.

**In a terminal** · Use Node.js 22.13+ and npm. In [Windows PowerShell](docs/USAGE.md#native-windows), use `npm.cmd` and `cap.cmd` throughout.

```sh
npm install -g agent-capsule@latest
cap setup
cap doctor
```

## Continue in another client

**In chat** · In Codex, ask “Use cap to move this conversation to DeepSeek Harness (DSH),” or in a new chat ask “Use cap to list recent chats in this project.”

**In a terminal** · In your project, run the first line. Replace `1` with a completed session’s number, then run the second line in the same terminal.

<!-- quickstart:begin -->
```sh
cap sessions
cap move 1 --to dsh
```
<!-- quickstart:end -->

Open the new chat in DSH and ask “Can you add a test for the bug we just fixed?” Your edits stay in place. If you see `queued`, open DSH with the Capsule plugin enabled.

Codex, Claude Code, DSH and Pi support two-way transfers. Antigravity can export sessions and accept project context only. Transfers make no model calls. Normal rates apply when you resume. [Tested routes](docs/MIGRATION-MATRIX.md)

[Try a sample with just Codex](docs/USAGE.md#try-a-sample) · [Offline walkthrough without an account](examples/quickstart/README.md) · [Watch a handoff](docs/assets/demos/claude-to-codex-cli.mp4)

## Find a past decision

**In chat** · Ask “Use cap to collect chats on this computer.” You’ll see which coding and office apps were included and how many local office accounts were found. Then ask “Why did we choose a short cache lifetime? Find the original discussion so I can pick it up.”

**In a terminal** · Run these from any folder.

```sh
cap recall --local
cap history "cache"
```

On a desktop, the result includes a [ChatGPT and Gemini link](docs/USAGE.md#import-web-chats). Open it within five minutes to include web chats, or ignore it. Open the link in Chrome, Chromium, Edge or Brave. On a Mac, run `cap recall --safari` to collect in Safari without an extension.

[Search across projects](docs/USAGE.md#find-past-chats) · [Search across computers](docs/USAGE.md#search-across-computers)

## More ways to use Capsule

- **[Change computers](docs/USAGE.md#change-computers).** Pack a session and project files into a `.capsule` and restore it to a new folder.
- **[Share a solution](docs/USAGE.md#share-a-solution).** Pick a few exchanges and leave out project files.

**Privacy** · Local history and `.hcapsule` exports are unencrypted. Only restore trusted files and review messages for private details before sharing.

### Your year in review

Try this in a new chat.

> Use cap to look beyond our most recent chats. What did I change my mind about this year, and which conversations show it?

## Project

[Build and test](docs/README.md#build-from-source) · [Session formats](docs/session-formats/README.md)

Independent community project, unaffiliated with the client vendors. [MIT](LICENSE) · [Benchmark data license](benchmark/context-bench/LICENSE) · [Attribution](benchmark/NOTICE.md)

<p align="center">
  Scan with WeChat to join the Agent Capsule user group.<br>
  <img src="docs/assets/readme/wechat-group.png" width="240" alt="QR code for the Agent Capsule WeChat group">
</p>
