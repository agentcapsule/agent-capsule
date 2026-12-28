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

### Office chats

Default collection, `--harness all` and SSH leave office clients out. Select local clients with `cap recall --local --harness workbuddy,qwenwork,dumate` or import a Doubao Work or CLI export with `cap recall import chat.json --harness doubao`.

Run `cap recall export --harness workbuddy -o office.hcapsule` to package indexed chats. For multiple accounts, select one client and pass its short ID with `--profile`. To include both indexed web and office chats, use `cap recall export --harness gemini,doubao -o selected.hcapsule`. Omit `--index` when selecting office chats. [Supported files and profile selection (Chinese)](OFFICE-RECAP.md)

## Import web chats

Collect on the computer where you sign in to ChatGPT or Gemini. Capsule saves chats locally in plain text. `cap recall --local` skips websites. Check `cap recall --help` for the options in your installed version.

### Collect from your browser

#### In chat

> Use cap to collect my ChatGPT and Gemini web chats from the past year on this computer. Tell me how many messages have dates for each site.

If you sign in only through Safari on your Mac, try “Use Safari to collect just my Gemini web chats from the past year.” If your agent runs on a remote server, collect on the computer with the browser and transfer the history archive as described below. Sign in and complete verification in the browser. Keep passwords and codes out of chat.

#### In the terminal

Run `cap recall` on your desktop, select sources, use the left and right arrows to change the web range and press Enter. Or choose one command below.

| What to collect | Command |
| --- | --- |
| Both sites with the browser extension | `cap recall --harness chatgpt,gemini` |
| Only ChatGPT from the past year with the extension | `cap recall --harness chatgpt --web-range year` |
| Both sites in Safari on a Mac | `cap recall --safari` |
| Only Gemini from the past year in Safari | `cap recall --safari --harness gemini --web-range year` |

Both methods support `--web-range`. The default, `since`, collects all visible sidebar chats on the first run and saves new or changed chats on later runs. Use `year` for dated messages from the past 12 months or `all` to reread all visible chats. Safari and the extension track progress separately and write to the same local History.

#### Chrome, Chromium, Edge and Brave

Cap uses your default browser if it is one of these four. If it is incompatible or fails to open, Cap looks for another supported browser on this computer. If a link opens in Firefox or Safari, choose **Copy this link** and paste it into a supported browser on the same computer. The private link expires in five minutes. You can also use Safari as described below or [import an official ZIP](#import-an-official-zip).

1. Keep the setup page open. Open the extensions page shown in the guide in a new tab, enable **Developer mode** and choose **Load unpacked**.
2. Select **Show folder** to locate `extension`. On Mac, Finder highlights it inside the hidden directory. You can also copy its path and paste it in the folder picker using Cmd + Shift + G on Mac or Ctrl + L on Linux. On Windows, paste it in the address bar.
3. Grant access to the selected sites and sign in if prompted. Collection is still pending when the terminal reports that the page opened. Keep the collection tab and work window open until the browser shows results.

#### Safari on a Mac

Specify `--safari` even when Safari is your default browser. No extension is needed. Run the command on the Mac itself. Collect native clients and SSH sources separately.

1. In Safari → Settings → Advanced, turn on **Show features for web developers**. Choose **Develop → Allow JavaScript from Apple Events**. Safari remembers this setting until you turn it off.
2. When macOS asks, allow the app running the command to control Safari. If you previously declined, open **System Settings → Privacy & Security → Automation**. This gives the app control over web pages. Only grant access to trusted apps.
3. Keep the terminal and the new Safari window open. Sign in or complete verification there if prompted. Wait for the results in the terminal. If the command stops with a permission error, grant the missing permission and rerun the same command.

#### Check results and transfer chats

Run `cap history --status` to check message counts and date coverage for each site. If a site rate-limits you, Cap continues with other sites and retries automatically, up to twice per site. If the wait exceeds an hour or retries run out, follow the prompt and rerun with the same range.

When collection finishes, run `cap recall export --harness chatgpt,gemini -o web.hcapsule` to export both sites from History, including previously saved chats. Transfer the unencrypted file securely and run `cap recall import web.hcapsule` on the other computer.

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
