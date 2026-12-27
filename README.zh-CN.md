<div align="center">
  <p>简体中文 · <a href="README.md">English</a></p>
  <h1><img src="docs/assets/logo-mark.svg" width="36" height="36" alt="Capsule 标志"> Agent Capsule</h1>
  <p><strong>换个 Agent 客户端，换台电脑，接着上次的工作。</strong></p>
  <p>用命令行或聊天插件，把对话、工具结果和改到一半的代码装进一个 <code>.capsule</code> 文件。<br>
  也能跨客户端找回过去的讨论，或只把解决问题的那几轮问答分享给同事。</p>
  <p><a href="#安装"><strong>快速上手</strong></a> · <a href="#换客户端续聊">换客户端续聊</a> · <a href="#换台电脑继续工作">跨设备交接</a> · <a href="#检索聊天记录">检索聊天记录</a> · <a href="#分享解决方案">分享经验</a></p>
  <img src="docs/assets/readme/zh/hero-v3.webp" width="600" alt="在 Codex 里完成数据集的第 7 个分片，换到 DeepSeek Harness 从第 8 个分片继续">
</div>

## 安装

在 **macOS、Linux 或 WSL2** 中准备好 Node.js 22+ 和 npm，推荐 Node 24。下面的命令会安装[正式版 CLI](https://www.npmjs.com/package/agent-capsule)，自动配置并检查本机客户端。

```sh
npm install -g agent-capsule@latest && cap setup && cap doctor
```

**也可以让 Agent 帮你装。** 把下面这段话发给它。如果只装了 DeepSeek Harness（DSH）或 Pi 插件，重载后可在聊天框输入 `/cap sessions` 试试。

> 请按 https://github.com/agentcapsule/agent-capsule/blob/main/INSTALL.md 帮我安装 Agent Capsule。如果已经装过，先检查更新，等我确认再升级。完成后告诉我哪些客户端可以用，新开对话后怎么试。

**原生 Windows** 支持在 Codex、Claude Code 和 Antigravity 中回顾聊天记录，需用 Node.js 22.13+，详见 [PowerShell 安装步骤](docs/USAGE.zh-CN.md#原生-windows)。迁移会话和使用 Pi、DSH 插件请用 WSL2。

npm 预览版是 `agent-capsule@next`。[从源码构建 `next/1.4`](docs/README.md#build-from-source) 后，还可以在原生 Windows 用 `cap.cmd sessions -a` 直接列出本机会话。[客户端配置、国内镜像与更新](docs/USAGE.zh-CN.md#接入客户端)

## 换客户端续聊

假设你刚在 Codex 里修好一个 bug，想让 DSH 接手写回归测试。在项目目录先运行第一行，选一条已完成的会话，再把第二行的 `1` 换成对应编号。

<!-- quickstart:begin -->
```sh
cap sessions
cap move 1 --to dsh
```
<!-- quickstart:end -->

在 DSH 里打开新会话，直接问「给刚才修的 bug 补个回归测试吧」。改过的代码还在原目录。如果显示 `queued`，请打开 DSH 并启用 Capsule 插件，等待会话出现。

**Codex、Claude Code、DSH 和 Pi** 支持双向迁移。[Antigravity](docs/USAGE.zh-CN.md#接入客户端) 能导出会话，接收时只能挂载项目上下文。迁移不调用模型，续聊由目标客户端计费。[迁移实测](docs/MIGRATION-MATRIX.md)

**只有 Codex，或还没有会话？** 下载[论文审稿样例](docs/samples/systems-paper-reviewer.capsule)，在下载目录查看胶囊信息，再把四轮问答导入新的 Codex 项目。

```sh
cap inspect ./systems-paper-reviewer.capsule
cap load ./systems-paper-reviewer.capsule --to codex --into ./review-demo
```

第一步会显示 `4 turns`，第二步会给出续聊命令，照着运行就能在 Codex 里打开这段对话。[免账号离线体验](examples/quickstart/README.md)

## 换台电脑继续工作

1. 在原电脑的项目目录运行 `cap sessions`。以第 1 条会话为例，用 `cap save 1 -w all -o ../handoff.capsule` 把它和允许收录的项目文件一起打包，包括还没提交的修改。
2. 把 `handoff.capsule` 安全传到另一台电脑，在文件所在目录运行 `cap load ./handoff.capsule --to codex --into ./project-copy`。按提示运行续聊命令，在 Codex 中继续。

`-w all` 不包含 `.git`。省略它时，在 Git 根目录默认保存增量，恢复时需要匹配的基准提交。只加载可信文件，恢复到已有项目前请先备份本地改动。[工作区与 Git 选项](docs/WORKSPACE-POLICY.md#choosing-what-to-save)

## 检索聊天记录

还记得当时为什么去掉缓存吗？先汇总本机聊天，再跨项目、跨客户端搜索。试用时把「缓存」换成你记得的关键词。

```sh
cap recall --local
cap history "缓存"
```

聊天记录以**明文**保存在本机，供检索使用。续聊请用原会话或 `.capsule`。

要在另一台电脑离线检索，请先切换到项目外的私人目录，再运行 `cap recall export -o chats.hcapsule`。导出文件只含本机聊天，**未加密**。

[传输历史或通过 SSH 汇总](docs/USAGE.zh-CN.md#跨设备检索) · [导入 ChatGPT 或 Gemini 记录](docs/USAGE.zh-CN.md#导入网页聊天)

年底想回顾这一年，也可以新开对话问 Agent。

> 请使用 cap 尽可能回顾这一年来你所认识的我，写一封年终信给我。有哪些事让我改变了想法？你是从哪几次对话里发现的？

## 分享解决方案

先在项目目录用 `cap sessions` 核对编号。下面只分享第 1 条会话中第一轮问答的文字，去掉项目文件、规则和 Skill。

```sh
cap save 1 --share --turns 1 -w none -s none -o ../lesson.capsule
cap audit ../lesson.capsule
```

即使审计通过，发送前也请人工检查选中的对话里有没有粘贴过的密钥、代码或私人路径。[多轮分享与附带 Skill](docs/WORKFLOW-SHARING.md)

## 了解更多

- [看 Claude Code 把修复交给 Codex](docs/assets/demos/claude-to-codex-cli.mp4) · [演示文字稿](docs/assets/demos/claude-to-codex-cli.txt) · [更多演示](docs/USAGE.zh-CN.md#操作演示)
- [使用指南](docs/USAGE.zh-CN.md) · [如何保留上下文](docs/ARCHITECTURE.md#what-persists) · [技术文档](docs/README.md)
- [构建与测试](docs/README.md#build-from-source) · 在当前源码中运行 `npm pack --ignore-scripts` 生成 `agent-capsule-1.3.0.tgz`。

Agent Capsule 是独立社区项目，与各客户端厂商无隶属关系。[MIT 许可证](LICENSE) · [评测数据许可证](benchmark/context-bench/LICENSE) · [来源声明](benchmark/NOTICE.md)

<p align="center">
  欢迎用微信扫码加入 Agent Capsule 用户交流群<br>
  <img src="docs/assets/readme/wechat-group.png" width="160" alt="Agent Capsule 微信用户群二维码">
</p>
