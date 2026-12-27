# Using Agent Capsule

[Quickstart](../README.md) · [简体中文](USAGE.zh-CN.md)

## Set up a client

Install Capsule where your client runs. A standalone plugin can handle chat commands without adding `cap` to your terminal. See [installation and updates](../INSTALL.md) for details.

| Client | After installation |
| --- | --- |
| Codex | Start a new chat and ask “$cap, save this conversation to my Desktop.” |
| Claude Code | Open a new chat and use `/cap`. A [native plugin](../integrations/claude/README.md) is also available. |
| DeepSeek Harness | [Enable the Desktop or Web plugin](../integrations/dsh/README.md) and try `/cap sessions`. If terminal setup reports `locked`, quit Desktop and run `cap setup --dsh-profile desktop`. |
| Pi | Restart or run `/reload`. For Pi alone, use `pi install npm:agent-capsule`. |
| Antigravity | Run `cap setup --antigravity` or load the [plugin](../integrations/antigravity/README.md). Use `/cap` in a new chat. [Export a session or attach rules, skills and an excerpt](reports/antigravity-migration.md). Attaching creates no native chat. |

For the global CLI on macOS, Linux or WSL2, check for updates with `cap update --check` and confirm with `cap update`. Rerun `cap setup` after a manual upgrade. If npm times out, try `npm install -g agent-capsule@latest --registry=https://registry.npmmirror.com`, then `cap setup && cap doctor`.

**Preview and source builds.** With `1.3.1-dev.2` or the `next/1.4` source, [Pi Roam](../integrations/pi-roam/README.md) transfers text only. [T3 Code](session-formats/t3code.md#receive-in-t3-code) receives sessions through Codex or Claude Code. Check `cap move --help` for the targets in your build.

## Try a sample

**Only have Codex, or no previous chats?** Download the [paper review sample](samples/systems-paper-reviewer.capsule). From the download folder, check its contents and load it into a new project.

```sh
cap inspect ./systems-paper-reviewer.capsule
cap load ./systems-paper-reviewer.capsule --to codex --into ./review-demo
```

Look for `4 turns` in the inspection summary. Follow the printed resume command to open the review in Codex. [Offline walkthrough without an account](../examples/quickstart/README.md)

## Native Windows

With Node.js 22.13+ and npm, run these commands one at a time in PowerShell. The stable release supports history in Codex, Claude Code and Antigravity. Use WSL2 for session transfers.

```powershell
npm.cmd install -g agent-capsule@latest
cap.cmd setup --skills
```

To search local chats, run `cap.cmd recall --local` and then `cap.cmd history "cache"`. Collection stores private messages in plain text. Skip `cap doctor` on native Windows. [PowerShell troubleshooting](../INSTALL.md#native-windows-history-setup)

Builds from `next/1.4` also let you browse local sessions with `cap.cmd sessions -a` without first collecting history. Row numbers on native Windows are for display only.

## Change computers

1. **Pick a session.** Run `cap sessions --all` across projects or `cap sessions --dir ./subproject` for a specific folder. Use a number from the latest list. A skipped row cannot be selected.
2. **Keep a private copy.** Run `cap save 1 -w all -t handoff -o ../handoff.capsule` to save the first session and eligible project files outside the project. Omit `-w all` for a [Git delta at a repository root](WORKSPACE-POLICY.md#saving-and-restoring-a-git-delta) or just the files used by the session elsewhere. Git deltas need the matching base commit. Back up edits before restoring, especially with `--here`.
3. Install Capsule on the receiving computer and transfer `handoff.capsule` privately. From the folder containing the file, run `cap load ./handoff.capsule --to codex --into ./project-copy`. Follow the printed command to resume. The `-w all` example includes uncommitted edits and omits `.git`.

### Other ways to save and open a session

- **Leave files and skills behind.** Use `cap save 1 -w none -s none -o ../chat.capsule`. The conversation can still contain private tool results. To pass on selected exchanges, follow the [sharing guide](WORKFLOW-SHARING.md).
- **Attach to an existing project.** Only load trusted files. Check `cap inspect ./team.capsule` first. In the destination project, `cap load ./team.capsule --attach . --to pi` stops on file conflicts by default.
- **Open a file in chat.** In `1.3.1-dev.2` and `next/1.4`, type `/cap load `, select the file with **+ → File** in DSH Desktop or `@` completion in Pi, then add `--into ./team-copy` for a new folder.

## Share a solution

Check the session number with `cap sessions`. This example keeps only the first exchange from session 1 and omits project files, rules and skills.

```sh
cap save 1 --share --turns 1 -w none -s none -o ../lesson.capsule
cap audit ../lesson.capsule
```

Before sending the file, read the selected messages for pasted secrets, code and private paths, even if the audit passes. [Share more turns or include skills](WORKFLOW-SHARING.md)

## Search across computers

`cap recall --local` reads unarchived chats from Codex, Claude Code, DSH, Pi and Antigravity on this computer. Search your own messages with `cap history "cache" --role user`, then read a result with `cap history --session SESSION_ID`, substituting the ID shown. Offline sources may have stale results.

**Without SSH**, run `cap recall export -o chats.hcapsule` in a private folder. It exports only this computer’s chats. Transfer the unencrypted file securely, then run `cap recall import chats.hcapsule` on the other computer. Imported history is searchable and stays out of client sidebars.

**Over SSH**, replace `workstation` with a trusted SSH alias. Use `cap recall --host workstation` to include that machine alongside this one. To transfer the saved `handoff` image instead, run `cap push handoff --to workstation` and, on the other computer, `cap pull handoff --from workstation`.

- In **1.3.0**, plain `cap recall` tries all explicit SSH aliases. Use `--local` to stay on this machine.
- In **1.3.1-dev.2 and next/1.4**, interactive `cap recall` offers a host picker. `cap recall --list-hosts` lists aliases without connecting. Selecting a host for recall, push or pull can [install a private runtime, install or upgrade Capsule and run setup](REGISTRY-PROTOCOL-V1.md#serverless-ssh-transport). Newer remote versions are kept. Check the last local scan with `cap history --status`.

## Import web chats

Extract the official export first. Run the command in the folder with the extracted file.

- [ChatGPT](https://help.openai.com/en/articles/7260999-how-do-i-export-my-chatgpt-history-and-data) · `cap recall import conversations.json` follows the active branch. For numbered files, pass their folder.
- [Gemini via Google Takeout](https://support.google.com/gemini/answer/16920332?hl=en) · `cap recall import MyActivity.json` reads recognizable prompts only. In `1.3.1-dev.2` and `next/1.4`, `cap recall import MyActivity.html` can also preserve individual replies.

Those preview and source builds include a Chrome extension. Run `cap setup --browser` for loading instructions. Import a saved preview with `cap recall import chat.capchat` or pair on the same computer with `cap recall --web`. Check the preview before importing. It contains only visible text and may miss earlier messages or dates.

## Watch the workflows

These recordings use older commands. Use the examples above when following along.

[Switch clients](assets/demos/demo-hero-relay-compact.svg) · [Sync changes](assets/demos/demo-hot-sync-compact.svg) · [Share a review](assets/demos/demo-mentor-capsule-compact.svg)
