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

**Switch coding agents or computers without starting over.** Agent Capsule moves a conversation, tool results and work in progress between clients. Use the CLI or a chat plugin to search past decisions or share the exchange that solved a bug.

## Install

On macOS, Linux or WSL2, use Node.js 22+ and npm. This installs the stable release and configures detected clients.

```sh
npm install -g agent-capsule@latest && cap setup && cap doctor
```

Prefer chat? Send this to your agent.

> Follow https://github.com/agentcapsule/agent-capsule/blob/main/INSTALL.md to install Agent Capsule. If it’s already installed, check for updates and ask before upgrading. Tell me which clients are ready and what to try first.

[Native Windows](docs/USAGE.md#native-windows) supports chat history with Node.js 22.13+. Use WSL2 for transfers. The npm preview is `agent-capsule@next`. [Build from source](docs/README.md#build-from-source) to try `next/1.4`.

## Continue in another client

Fixed a bug in Codex? Hand the session to DeepSeek Harness (DSH) for the regression test. In your project, run the first line, then replace `1` with a completed session’s row number.

<!-- quickstart:begin -->
```sh
cap sessions
cap move 1 --to dsh
```
<!-- quickstart:end -->

Open the new chat in DSH and ask “Can you add a test for the bug we just fixed?” Your edits stay in place. If you see `queued`, open DSH with the Capsule plugin enabled.

Codex, Claude Code, DSH and Pi support two-way transfers. Antigravity can export sessions and accept project context only. Transfers make no model calls. Normal rates apply when you resume. [Tested routes](docs/MIGRATION-MATRIX.md)

[Try a sample with just Codex](docs/USAGE.md#try-a-sample) · [Offline walkthrough without an account](examples/quickstart/README.md) · [Watch a handoff](docs/assets/demos/claude-to-codex-cli.mp4)

## More ways to use Capsule

- **[Change computers](docs/USAGE.md#change-computers).** Pack a session and project files into a `.capsule`. Restore trusted files to a new folder or back up local edits first.
- **[Search past chats](docs/USAGE.md#search-across-computers).** Run `cap recall --local`, then `cap history "cache"`. Local messages are stored in plain text. History exports (`.hcapsule`) are unencrypted.
- **[Share a solution](docs/USAGE.md#share-a-solution).** Select a few exchanges, omit project files and audit the result. Read the messages for private details before sending.

For a year-end reflection, try asking your agent in a new chat.

> Use cap to look beyond our most recent chats. What did I change my mind about this year, and which conversations show it?

## Project

[Build and test](docs/README.md#build-from-source) · [Session formats](docs/session-formats/README.md) · [WeChat group](docs/assets/readme/wechat-group.png)

After building, `npm pack --ignore-scripts` produces `agent-capsule-1.3.0.tgz` from this checkout.

Independent community project, unaffiliated with the client vendors. [MIT](LICENSE) · [Benchmark data license](benchmark/context-bench/LICENSE) · [Attribution](benchmark/NOTICE.md)
