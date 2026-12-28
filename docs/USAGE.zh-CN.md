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

**没有 SSH 时**，在私人目录运行 `cap recall export -o chats.hcapsule`，在 next/1.4 中，默认导出本机原生会话和已入库的 ChatGPT、Gemini 聊天。等网页采集完成后再导出。文件未加密，请安全传到另一台电脑，再运行 `cap recall import chats.hcapsule`。导入的历史可供检索，不会出现在客户端侧栏。

**通过 SSH**，用可信的 SSH 别名替换 `workstation`。运行 `cap recall --host workstation` 同时汇总本机和指定远端。要传输上面保存的 `handoff` 镜像，可运行 `cap push handoff --to workstation`，再从另一台电脑用 `cap pull handoff --from workstation` 拉取。

- **1.3.0** 直接运行 `cap recall` 会尝试连接所有显式配置的 SSH 别名。只查本机请加 `--local`。
- **1.3.1-dev.2 和 next/1.4** 交互运行 `cap recall` 可选机器，`cap recall --list-hosts` 仅列出别名，不发起连接。为 recall、push 或 pull 选定远端后，会按需[准备私有运行时、安装或升级 Capsule 并执行 setup](REGISTRY-PROTOCOL-V1.md#serverless-ssh-transport)，保留远端较新的版本。用 `cap history --status` 查看上次本机汇总时间。

### 办公助手

默认收集、`--harness all` 和 SSH 均不包含办公助手。用 `cap recall --local --harness workbuddy,qwenwork,dumate` 选择本机客户端，或用 `cap recall import chat.json --harness doubao` 导入豆包工作或 CLI 的导出文件。

用 `cap recall export --harness workbuddy -o office.hcapsule` 打包已入库的会话。有多个账号时，指定一个客户端并加 `--profile` 和提示中的短编号。用 `cap recall export --harness gemini,doubao -o selected.hcapsule` 可以一起导出已收录的网页和办公聊天。选择办公助手时请省略 `--index`。[支持的文件及账号选择](OFFICE-RECAP.md)

## 导入网页聊天

在登录 ChatGPT 或 Gemini 的电脑上收集。聊天以明文保存在本机 History，`cap recall --local` 会跳过网页。先看 `cap recall --help`，确认安装的版本支持下方选项。

### 从浏览器收集

#### 在聊天中发起

> 用 cap 收集这台电脑上 ChatGPT 和 Gemini 网页端近一年的聊天，完成后告诉我各有多少条消息带日期。

只在 Mac 的 Safari 登录时，可以直接说「用 Safari，只收 Gemini 网页端近一年的聊天」。如果 Agent 运行在远程服务器上，请在有浏览器的电脑上按下方步骤收集，再传输历史包。登录和验证都在浏览器里完成，不要把密码或验证码发到聊天里。

#### 在终端中发起

在桌面终端运行 `cap recall`，选中来源，用左右方向键切换网页时间范围，按回车开始。也可以直接选一条命令。

| 想收集的内容 | 命令 |
| --- | --- |
| 两个网站，使用浏览器扩展 | `cap recall --harness chatgpt,gemini` |
| 仅 ChatGPT 近一年，使用浏览器扩展 | `cap recall --harness chatgpt --web-range year` |
| 两个网站，使用 Mac 上的 Safari | `cap recall --safari` |
| 仅 Gemini 近一年，使用 Safari | `cap recall --safari --harness gemini --web-range year` |

两种方式都支持 `--web-range`。默认 `since` 首次收集侧栏可见的全部会话，以后只保存新增或变化的内容。`year` 只收过去 12 个月有日期的消息，`all` 重新读取全部可见会话。扩展和 Safari 各自记录进度，写入同一份 History。

#### Chrome、Chromium、Edge 和 Brave

Cap 优先使用这四种浏览器中已设为默认的那一个。默认浏览器不兼容或启动失败时，Cap 会寻找本机安装的其他兼容浏览器。手动点击链接后若打开了 Firefox 或 Safari，点「复制本页链接」，在同一台电脑的兼容浏览器中粘贴。链接仅供本机使用，五分钟内有效。也可以用下方的 Safari 方式或[导入官方 ZIP](#从官方-zip-导入)。

1. 保留引导页，另开标签页访问引导页给出的扩展管理地址。打开「开发者模式」（Edge 中叫「开发人员模式」），选择加载未打包的扩展。
2. 点击「定位文件夹」找到 `extension`。Mac 上 Finder 会选中隐藏目录里的文件夹。也可以复制路径，在文件选择框按 Cmd + Shift + G（Mac）或 Ctrl + L（Linux）粘贴。Windows 直接粘贴到地址栏。
3. 首次使用时允许扩展访问所选网站，按提示登录。终端显示收集页已打开时，任务还在进行。保留收集页和工作窗口，直到浏览器显示结果。

#### 在 Mac 上使用 Safari

即使 Safari 是默认浏览器，也要明确指定 `--safari`。无需安装扩展。请在 Mac 本机运行，其他客户端和 SSH 来源分开收集。

1. 在 Safari「设置 → 高级」勾选「显示网页开发者功能」，再在菜单栏「开发」勾选「允许来自 Apple 事件的 JavaScript」。勾选一次后会保留，随时可以关闭。
2. macOS 询问时，允许运行命令的应用控制 Safari。之前拒绝过，可在「系统设置 → 隐私与安全性 → 自动化」中修改。此权限可以控制网页，只授权给可信应用。
3. 保持终端和新开的 Safari 窗口打开。在这个窗口按需登录或完成验证，等终端显示收集结果。如果命令因权限不足退出，开启相应权限后重新运行原命令。

#### 检查结果与迁移

用 `cap history --status` 核对每个网站的消息数和日期覆盖情况。遇到限流时，Cap 先收集其他网站，稍后自动续收，每站最多重试两次。若需等待超过一小时或重试后仍受限，按提示用相同范围重试。

等收集结束后，用 `cap recall export --harness chatgpt,gemini -o web.hcapsule` 导出已入库的两个网站的历史。导出包括此前收录的记录。文件未加密，请安全传到另一台电脑，再运行 `cap recall import web.hcapsule`。

### 从官方 ZIP 导入

从 [ChatGPT 数据控制](https://chatgpt.com/#settings/DataControls) 或 [Google Takeout](https://takeout.google.com/)（我的活动 → Gemini 应用）下载 ZIP。在下载目录运行以下命令，把 `export.zip` 换成实际文件名，无需解压。

```sh
cap recall import "export.zip"
```

用 `cap history --status` 查看收集或导入结果。缺少日期的消息仍可搜索，但不计入年度统计。

<details>
<summary>已解压的文件和旧版扩展</summary>

- ChatGPT 用 `cap recall import conversations.json`。有多个分卷时，传入所在目录。
- Gemini 用 `cap recall import MyActivity.json` 只导入提问。`1.3.1-dev.2` 和 `next/1.4` 还支持 `MyActivity.html`，可保留单轮问答。
- 已保存的扩展预览用 `cap recall import chat.capchat` 导入。

</details>

## 操作演示

以下录屏中的部分命令已经变更，操作请以上文示例为准。

[换客户端续聊](assets/demos/demo-hero-relay-compact.svg) · [跨设备同步改动](assets/demos/demo-hot-sync-compact.svg) · [分享审稿经验](assets/demos/demo-mentor-capsule-compact.svg)
