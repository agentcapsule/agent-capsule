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

Use PowerShell, npm and Node.js 22.13+ (24 recommended). For chat history in Codex, Claude Code and Antigravity, install the stable release and set up the Skills.

```powershell
npm.cmd install -g agent-capsule@latest
cap.cmd setup --skills
```

To search local chats, run `cap.cmd recall --local` and then `cap.cmd history "cache"`. Collection stores private messages in plain text.

**Session transfers.** Check for `--into` in `cap.cmd load --help`. If it is missing, [build this branch](README.md#build-from-source) and [install the resulting package](../INSTALL.md#native-windows) before using the commands below. Run `cap.cmd setup` and `cap.cmd doctor` to configure and check detected clients. Use `cap.cmd sessions -a` to browse sessions across projects without collecting history first.

Run the first two commands in the source project. Replace `1` with a completed session's number. Copy the archive privately to the receiver and run the last command from the folder containing it.

```powershell
cap.cmd sessions
cap.cmd save 1 -t handoff -w all -o ..\handoff.capsule
cap.cmd load .\handoff.capsule codex --into .\restored
```

Follow the printed PowerShell command to resume. Transfers require no WSL2 or sandbox setup. Projects that omit generated files can use [optional native sandbox rebuilds](../INSTALL.md#optional-native-windows-rebuild).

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

**Without SSH**, run `cap recall export -o chats.hcapsule` in a private folder. On next/1.4 the default export includes local native chats and indexed ChatGPT and Gemini conversations. Wait for browser collection to finish before exporting. Transfer the unencrypted file securely, then run `cap recall import chats.hcapsule` on the other computer. Imported history is searchable and stays out of client sidebars.

**Over SSH**, replace `workstation` with a trusted SSH alias. Use `cap recall --host workstation` to include that machine alongside this one. To transfer the saved `handoff` image instead, run `cap push handoff --to workstation` and, on the other computer, `cap pull handoff --from workstation`.

- In **1.3.0**, plain `cap recall` tries all explicit SSH aliases. Use `--local` to stay on this machine.
- In **1.3.1-dev.2 and next/1.4**, interactive `cap recall` offers a host picker. `cap recall --list-hosts` lists aliases without connecting. Selecting a host for recall, push or pull can [install a private runtime, install or upgrade Capsule and run setup](REGISTRY-PROTOCOL-V1.md#serverless-ssh-transport). Newer remote versions are kept. Check the last local scan with `cap history --status`.

### Pi and Pi Roam history

Classic Pi uses the last entry saved to disk to select the active branch. Run `cap recall --local --harness pi`, then find the main History ID with `cap history --harness pi`. Default search and annual totals use the active branch.

- List other paths with `cap history --branches MAIN_ID` or search just those paths with `cap history "phrase" --branches MAIN_ID`. Use `cap history --session BRANCH_ID` to read a branch from its shared beginning.
- If the active path has no visible text, find alternatives with `cap history --harness pi --include-internal`. **Pi History stores alternate branches in plaintext and includes them in exports and SSH collection.** Check earlier wording before sharing. [Branches and edits](session-formats/pi.md#offline-history)

For Pi Roam, explicitly run `cap recall --local --harness pi-roam`, then `cap history --harness pi-roam`. Choose a named instance with `CAPSULE_PI_ROAM_INSTANCE`. The read-only scan saves verified user and assistant text since the latest reset to plaintext Capsule History, including turns before compaction. Edits and omissions still apply. Find other verified paths with `cap history --branches MAIN_ID`. Annual totals count only main-path messages with original dates.

Default scans, `--harness all`, SSH and History exports skip Roam. Native handoff sends only active text and any current context summary. Earlier turns recovered by History and alternate paths stay local. Refreshing retires obsolete search entries, though older plaintext files may remain on disk. [Coverage and limits](session-formats/pi-roam.md#local-history)

### Office chats

Default collection, `--harness all` and SSH leave office clients out. Select local clients with `cap recall --local --harness workbuddy,qwenwork,dumate` or import a Doubao Work or CLI export with `cap recall import chat.json --harness doubao`.

Run `cap recall export --harness workbuddy -o office.hcapsule` to package indexed chats. For multiple accounts, select one client and pass its short ID with `--profile`. To include both indexed web and office chats, use `cap recall export --harness gemini,doubao -o selected.hcapsule`. Omit `--index` when selecting office chats. [Supported files and profile selection (Chinese)](OFFICE-RECAP.md)

## Import web chats

On `next/1.4`, you can collect chats from your browser or import a ZIP. Capsule saves chats locally in plain text.

### Collect from your browser

Tell your agent “Use cap to collect my ChatGPT and Gemini chats from the web” or run this command on your computer.

```sh
cap recall --harness chatgpt,gemini
```

1. On first use, keep the setup page open in Chrome, Edge or Brave. Open the extensions page in a new tab, enable **Developer mode** and choose **Load unpacked**. Select the `extension` folder shown during setup.
2. Grant access to the selected sites and sign in if prompted. Keep the collection tab and work window open until the browser shows the results.

The first run collects chats visible in the sidebar. Later runs save only new or changed chats. Run `cap recall` to choose sites or a date range. The `--local` option skips the browser.

**If a site rate-limits you**, Cap continues with other sites and retries automatically, up to twice per site. If the wait exceeds an hour or retries run out, follow the prompt and rerun with the same range. For a large first import, use an official ZIP.

### Import an official ZIP

Download your ZIP from [ChatGPT Data Controls](https://chatgpt.com/#settings/DataControls) or [Google Takeout](https://takeout.google.com/) (My Activity → Gemini Apps). Run the following command in your downloads folder, replacing `export.zip` with your filename. No extraction is needed.

```sh
cap recall import "export.zip"
```

Check the results of either method with `cap history --status`. Messages without dates remain searchable but do not count toward annual totals.

<details>
<summary>Extracted files and older extension previews</summary>

- For ChatGPT, run `cap recall import conversations.json`. For numbered files, pass their folder.
- For Gemini, `cap recall import MyActivity.json` imports prompts only. In `1.3.1-dev.2` and `next/1.4`, `MyActivity.html` can also preserve individual replies.
- Import a saved extension preview with `cap recall import chat.capchat`.

</details>

## Watch the workflows

These recordings use older commands. Use the examples above when following along.

[Switch clients](assets/demos/demo-hero-relay-compact.svg) · [Sync changes](assets/demos/demo-hot-sync-compact.svg) · [Share a review](assets/demos/demo-mentor-capsule-compact.svg)
