<div align="center">
  <img src="docs/assets/logo-mark.svg" width="72" height="72" alt="Agent Capsule 图标">
  <h1>Agent Capsule</h1>
  <p>
    <a href="https://www.npmjs.com/package/agent-capsule"><img src="docs/assets/readme/package.svg" alt="agent-capsule 的 npm 包"></a>
    <a href="LICENSE"><img src="docs/assets/readme/license.svg" alt="MIT 许可证"></a>
    <a href="docs/MIGRATION-MATRIX.md"><img src="docs/assets/readme/harnesses.svg" alt="Codex、Claude Code、DSH、Pi 和 Antigravity 的迁移实测"></a>
  </p>
  <p>
    <a href="README.md">English</a> · <a href="https://agent-capsule.ai/">官网</a> · <a href="docs/USAGE.zh-CN.md">用户手册</a> · <a href="docs/README.md">开发文档</a>
  </p>
</div>

**换个 Agent，换台电脑，接着上次的工作。** Agent Capsule 能把对话、工具记录和改到一半的代码一起带走。你也可以跨编程和办公客户端找回过去的讨论，把解决问题的那几轮问答分享给同事。

## 安装

**在聊天里**，把这句话发给 Agent。

```text
请按 https://github.com/agentcapsule/agent-capsule/blob/main/INSTALL.md 安装 Agent Capsule。
```

客户端弹出权限确认时点「允许」。经常用的话，可以为 cap 选「始终允许」，或把当前会话切到自动执行模式。

**在终端里**，准备好 Node.js 22.13+ 和 npm。[Windows PowerShell](docs/USAGE.zh-CN.md#原生-windows) 下请统一用 `npm.cmd` 和 `cap.cmd`。

```sh
npm install -g agent-capsule@latest
cap setup
cap doctor
```

## 换个客户端续聊

**在聊天里**，对 Codex 说「用 cap 把这段对话转到 DeepSeek Harness（DSH）」，或在新对话里问「用 cap 列出这个项目最近的对话」。

**在终端里**，在项目目录运行第一行，选一条已完成的会话。把第二行的 `1` 换成对应编号，在同一个终端运行并确认交接。

<!-- quickstart:begin -->
```sh
cap sessions
cap move 1 --to dsh
```
<!-- quickstart:end -->

在 DSH 里打开新会话，直接说「给刚才修的 bug 补个回归测试吧」。改过的代码还在原目录。如果显示 `queued`，请打开 DSH 并启用 Capsule 插件，等待会话出现。

Codex、Claude Code、DSH 和 Pi 支持双向迁移。Antigravity 能导出会话，接收时只能挂载项目上下文。迁移不调用模型，续聊由目标客户端计费。[迁移实测](docs/MIGRATION-MATRIX.md)

[只用 Codex 体验样例](docs/USAGE.zh-CN.md#体验样例) · [免账号离线体验](examples/quickstart/README.md) · [观看交接演示](docs/assets/demos/claude-to-codex-cli.mp4)

## 找回之前的讨论

**在聊天里**，先说「用 cap 汇总这台电脑上的聊天」。看到收录的编程和办公客户端、办公账号数后，接着问「当时为什么把缓存过期时间设得这么短？帮我找到原来的对话，我想接着做。」

**在终端里**，在任意目录运行以下两行。

```sh
cap recall --local
cap history "缓存"
```

有桌面环境时，汇总结果会附上 [ChatGPT 和 Gemini 收集链接](docs/USAGE.zh-CN.md#导入网页聊天)。想把网页聊天也收进来，5 分钟内点开即可，不需要就忽略。链接可用 Chrome、Chromium、Edge 或 Brave 打开。Mac 用户也可以运行 `cap recall --safari`，用 Safari 免扩展收集。

[跨项目查找](docs/USAGE.zh-CN.md#日常汇总与回查) · [跨设备检索](docs/USAGE.zh-CN.md#跨设备检索)

## 还能做什么

- **[换台电脑继续工作](docs/USAGE.zh-CN.md#跨设备交接)**。把会话和项目文件打包成 `.capsule`，在另一台电脑上恢复到新目录。
- **[分享解决方案](docs/USAGE.zh-CN.md#分享解决方案)**。只选有用的几轮问答，去掉项目文件。

**隐私提醒**　本机历史和导出的 `.hcapsule` 都未加密。只加载可信文件，分享前检查聊天内容里有没有私人信息。

### 年度汇总

新开一个对话，试着这样问 Agent。

> 请使用 cap 尽可能回顾这一年来你所认识的我。有哪些事让我改变了想法？你是从哪几次对话里发现的？

## 项目资料

[构建与测试](docs/README.md#build-from-source) · [会话格式](docs/session-formats/README.md)

独立社区项目，与各客户端厂商无隶属关系。[MIT 许可证](LICENSE) · [评测数据许可证](benchmark/context-bench/LICENSE) · [来源声明](benchmark/NOTICE.md)

<p align="center">
  用微信扫码加入 Agent Capsule 用户交流群。<br>
  <img src="docs/assets/readme/wechat-group.png" width="240" alt="Agent Capsule 微信交流群二维码">
</p>
