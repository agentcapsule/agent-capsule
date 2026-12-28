# Agent Capsule 使用指南

[快速上手](../README.zh-CN.md) · [English](USAGE.md)

## 接入客户端

在客户端所在的环境里安装。独立插件可以直接在聊天框里用，终端里的 `cap` 需另行安装。详见[安装与更新](../INSTALL.md)。

| 客户端 | 装好后怎么用 |
| --- | --- |
| Codex | 新开对话，试试「$cap 把当前对话保存到桌面」。 |
| Claude Code | 新开对话用 `/cap`，也可安装[原生插件](../integrations/claude/README.md)。 |
| DeepSeek Harness | [启用桌面版或 Web 插件](../integrations/dsh/README.zh-CN.md)后输入 `/cap sessions`。终端安装提示 `locked` 时，退出桌面版再运行 `cap setup --dsh-profile desktop`。 |
| Pi | 重启或输入 `/reload`。只给 Pi 安装可用 `pi install npm:agent-capsule`。 |
| Antigravity | 运行 `cap setup --antigravity` 或加载[插件](../integrations/antigravity/README.md)，新开对话用 `/cap`。[支持导出会话](reports/antigravity-migration.md)，接入时可挂载规则、Skill 和上下文摘录，不会创建原生聊天。 |

在 macOS、Linux 或 WSL2 用 `cap update --check` 检查全局 CLI 版本，运行 `cap update` 确认升级。手动升级后重跑 `cap setup`。若 npm 超时，可用国内镜像 `npm install -g agent-capsule@latest --registry=https://registry.npmmirror.com`，再运行 `cap setup && cap doctor`。

**预览版与源码。** 在 `1.3.1-dev.2` 和 `next/1.4` 中，[Pi Roam](../integrations/pi-roam/README.md) 只迁移文字，[T3 Code](session-formats/t3code.md#receive-in-t3-code) 通过 Codex 或 Claude Code 接收会话。用 `cap move --help` 查看当前版本可用的目标。

## 体验样例

**只有 Codex，或还没有会话？** 下载[论文审稿样例](samples/systems-paper-reviewer.capsule)，在下载目录查看胶囊信息，再把四轮问答导入新的 Codex 项目。

```sh
cap inspect ./systems-paper-reviewer.capsule
cap load ./systems-paper-reviewer.capsule --to codex --into ./review-demo
```

第一步会显示 `4 turns`，第二步会给出续聊命令，照着运行就能在 Codex 里打开这段对话。[免账号离线体验](../examples/quickstart/README.md)

## 原生 Windows

准备好 Node.js 22.13+（推荐 24）和 npm。在 PowerShell 中安装正式版并配置 Skill，即可在 Codex、Claude Code 和 Antigravity 中回顾聊天记录。

```powershell
npm.cmd install -g agent-capsule@latest
cap.cmd setup --skills
```

用 `cap.cmd recall --local` 汇总本机记录，再用 `cap.cmd history "缓存"` 搜索。汇总会以明文保存私人聊天。

**迁移会话。** 先检查 `cap.cmd load --help` 是否列出 `--into`。如果没有，请[从当前分支构建](README.md#build-from-source)并[安装生成的包](../INSTALL.md#native-windows)，再使用下面的命令。运行 `cap.cmd setup` 和 `cap.cmd doctor` 配置并检查本机客户端。用 `cap.cmd sessions -a` 可以跨项目浏览本机会话，无需先汇总历史。

在发送端的项目目录运行前两条命令，用一条已完成会话的编号替换 `1`。将归档文件安全传到接收端，在文件所在目录运行最后一条命令。

```powershell
cap.cmd sessions
cap.cmd save 1 -t handoff -w all -o ..\handoff.capsule
cap.cmd load .\handoff.capsule codex --into .\restored
```

按输出的 PowerShell 命令续聊。迁移无需 WSL2 或沙箱。若项目声明了需要重新生成的文件，可另行配置[原生 Windows 沙箱重建](../INSTALL.md#optional-native-windows-rebuild)。

## 跨设备交接

1. **选择会话。** 用 `cap sessions --all` 跨项目查找，或用 `cap sessions --dir ./subproject` 指定目录。用最近一次列表里的编号，标有 `skipped` 的行不能选。
2. **留一份私人副本。** 用 `cap save 1 -w all -t handoff -o ../handoff.capsule` 把第 1 条会话和允许收录的项目文件存到项目外。省略 `-w all` 时，[Git 根目录默认保存增量](WORKSPACE-POLICY.md#saving-and-restoring-a-git-delta)，其他目录默认保存会话用过的文件。恢复增量需要匹配的基准提交，尤其在用 `--here` 应用改动前请备份本地修改。
3. 在另一台电脑安装 Capsule，把 `handoff.capsule` 安全传过去，在文件所在目录运行 `cap load ./handoff.capsule --to codex --into ./project-copy`。按提示运行续聊命令。这里的 `-w all` 包含未提交的文件改动，不含 `.git`。

### 其他打开方式与选项

- **不带文件和 Skill。** 用 `cap save 1 -w none -s none -o ../chat.capsule`。对话里仍可能有私密的工具输出。只想把几轮问答交给同事时，参阅[分享指南](WORKFLOW-SHARING.md)。
- **挂载到已有项目。** 只加载可信文件，先用 `cap inspect ./team.capsule` 查看内容。在目标项目中运行 `cap load ./team.capsule --attach . --to pi`，遇到同名文件冲突默认中止。
- **在聊天框打开文件。** 在 `1.3.1-dev.2` 和 `next/1.4` 中输入 `/cap load `，在 DSH 桌面版点「＋ → 文件」或在 Pi 用 `@` 补全选取文件，再加 `--into ./team-copy` 恢复到新目录。

## 分享解决方案

先在项目目录用 `cap sessions` 核对编号。下面只分享第 1 条会话中第一轮问答的文字，去掉项目文件、规则和 Skill。

```sh
cap save 1 --share --turns 1 -w none -s none -o ../lesson.capsule
cap audit ../lesson.capsule
```

即使审计通过，发送前也请人工检查选中的对话里有没有粘贴过的密钥、代码或私人路径。[多轮分享与附带 Skill](WORKFLOW-SHARING.md)

## 跨设备检索

`cap recall --local` 汇总本机 Codex、Claude Code、DSH、Pi 和 Antigravity 的未归档会话。用 `cap history "缓存" --role user` 搜自己说过的话，把结果里的编号代入 `cap history --session SESSION_ID` 查看原文。离线来源的记录可能已过期。

**没有 SSH 时**，在私人目录运行 `cap recall export -o chats.hcapsule`，仅导出本机聊天。文件未加密，请安全传到另一台电脑，再运行 `cap recall import chats.hcapsule`。导入的历史可供检索，不会出现在客户端侧栏。

**通过 SSH**，用可信的 SSH 别名替换 `workstation`。运行 `cap recall --host workstation` 同时汇总本机和指定远端。要传输上面保存的 `handoff` 镜像，可运行 `cap push handoff --to workstation`，再从另一台电脑用 `cap pull handoff --from workstation` 拉取。

- **1.3.0** 直接运行 `cap recall` 会尝试连接所有显式配置的 SSH 别名。只查本机请加 `--local`。
- **1.3.1-dev.2 和 next/1.4** 交互运行 `cap recall` 可选机器，`cap recall --list-hosts` 仅列出别名，不发起连接。为 recall、push 或 pull 选定远端后，会按需[准备私有运行时、安装或升级 Capsule 并执行 setup](REGISTRY-PROTOCOL-V1.md#serverless-ssh-transport)，保留远端较新的版本。用 `cap history --status` 查看上次本机汇总时间。

## 导入网页聊天

先解压官方导出包，再到文件所在目录运行命令。

- [ChatGPT](https://help.openai.com/en/articles/7260999-how-do-i-export-my-chatgpt-history-and-data) · `cap recall import conversations.json` 读取当前分支。若有多个带编号的文件，可传入所在目录。
- [Gemini 的 Google Takeout 导出](https://support.google.com/gemini/answer/16920332?hl=en) · `cap recall import MyActivity.json` 只读取能识别的提问。`1.3.1-dev.2` 和 `next/1.4` 还可用 `cap recall import MyActivity.html` 保留可识别的单轮问答。

上述预览版和源码还包含 Chrome 扩展，运行 `cap setup --browser` 查看加载方法。用 `cap recall import chat.capchat` 导入保存的预览文件，或在同一台电脑上用 `cap recall --web` 配对。导入前请核对预览，网页只收录可见文字，可能缺少前文和日期。

## 操作演示

以下录屏中的部分命令已经变更，操作请以上文示例为准。

[换客户端续聊](assets/demos/demo-hero-relay-compact.svg) · [跨设备同步改动](assets/demos/demo-hot-sync-compact.svg) · [分享审稿经验](assets/demos/demo-mentor-capsule-compact.svg)
