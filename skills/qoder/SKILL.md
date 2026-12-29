---
name: cap
description: Use only for explicit /cap requests to save, inspect, restore, move, search, or share local Capsule sessions and images. 支持Qoder聊天中的保存、恢复、迁移、搜索和选轮分享。
---

# Capsule for Qoder CLI

Use `~/.capsule/bin/cap` in the current project. Execute only the command matching the explicit request:

| Request | Command |
| --- | --- |
| `/cap` or `/cap save` | `~/.capsule/bin/cap save --harness qoder --allow-active-caller-turn --caller-id ${QODER_SESSION_ID} -w none -s none --json` |
| `/cap sessions` | `~/.capsule/bin/cap sessions --harness qoder --json` |
| `/cap images` | `~/.capsule/bin/cap images --json` |
| `/cap save observed` | `~/.capsule/bin/cap save --harness qoder --allow-active-caller-turn --caller-id ${QODER_SESSION_ID} --observe-workspace -w all -s local --json` |
| `/cap save observed MODE [SKILLS]` | `~/.capsule/bin/cap save --harness qoder --allow-active-caller-turn --caller-id ${QODER_SESSION_ID} --observe-workspace -w MODE -s SKILLS --json` |
| `/cap move-current TARGET NEW-DIR MODE [SKILLS]` with files or skills | `~/.capsule/bin/cap move --harness qoder --allow-active-caller-turn --caller-id ${QODER_SESSION_ID} --observe-workspace -w MODE -s SKILLS --to TARGET --into ../NEW-DIR --isolated-state --json` |
| `/cap move-current TARGET NEW-DIR none` or `none none` | `~/.capsule/bin/cap move --harness qoder --allow-active-caller-turn --caller-id ${QODER_SESSION_ID} -w none -s none --to TARGET --into ../NEW-DIR --isolated-state --json` |
| `/cap save-project SESSION` | `~/.capsule/bin/cap save SESSION --harness qoder --dir . -w all -s local --json` |
| `/cap export IMAGE` | `~/.capsule/bin/cap export IMAGE -o ./IMAGE.capsule --json` |
| `/cap move IMAGE TARGET NEW-DIR` | `~/.capsule/bin/cap move --image IMAGE --to TARGET --into ../NEW-DIR --isolated-state --json` |
| `/cap move IMAGE qoder NEW-DIR with-resources` | `~/.capsule/bin/cap move --image IMAGE --to qoder --into ../NEW-DIR --isolated-state --activate-resources --json` |
| `/cap inspect INPUT` | `~/.capsule/bin/cap inspect INPUT --json` |
| `/cap load INPUT NEW-DIR` | `~/.capsule/bin/cap load INPUT --to qoder --into ../NEW-DIR --json` |
| `/cap load INPUT NEW-DIR with-resources` | `~/.capsule/bin/cap load INPUT --to qoder --into ../NEW-DIR --activate-resources --json` |
| `/cap attach INPUT` | `~/.capsule/bin/cap load INPUT --to qoder --attach . --on-conflict fail --json` |
| `/cap share IMAGE TURNS OUTPUT` | `~/.capsule/bin/cap save --from IMAGE --turns TURNS --share -s none -o ./OUTPUT --json` |
| `/cap sessions all` | `~/.capsule/bin/cap sessions --all --harness qoder --json` |
| `/cap candidates SOURCE` | `~/.capsule/bin/cap sessions --dir SOURCE --json` |
| `/cap grab SOURCE SESSION NEW-DIR` | `~/.capsule/bin/cap move SESSION --dir SOURCE --to qoder --into ../NEW-DIR --isolated-state --json` |
| `/cap search QUERY` | `~/.capsule/bin/cap history QUERY --harness qoder --json` |
| `/cap recall` | `~/.capsule/bin/cap recall --local --json` |

For save and move-current, use the concrete UUID expanded into the command by Qoder. If it is missing or not a UUID, do not guess or select another session. Run the save command once, as one literal Bash call with no earlier tool calls in the turn. Do not paste raw arguments into a command or use pipes, substitutions, or shell operators.

For save-project, require the UUID of a different completed session listed in this project. Do not use the UUID of this live chat. Explain that the files are captured as they are on disk now, not as they were at that previous turn. Do not select a session on the user’s behalf.

For export, move or move-current, require explicit values and check each supplied name against `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`. Restrict TARGET to `qoder`, `claude`, `codex`, `pi`, or `dsh`. Use the existing local image and an unused sibling directory for move; never add force or remote options. Report the resulting archive path or resume command. Named move transfers files already in the image. Use move-current to transfer a fresh capture using the requested scope. Use `with-resources` only if explicitly requested for a trusted image; it enables the selected packages in the new isolated Qoder profile, not this profile.

Plain save keeps only the previous completed conversation. Use observed save or move-current only for the exact explicit request. MODE is `used` (files referenced by the conversation), `all` (working files admitted by policy), `git` (Git changes and untracked files), or `none`. SKILLS is `none` or `local`. If omitted, use `local` except with `/cap move-current TARGET NEW-DIR none`, which defaults to `none`. For `/cap save observed`, do not accept `none none`; ask the user to use plain `/cap save` instead. Never add flags or change command order.

Report the saved image name. For plain save or history-only move-current, say it is conversation-only. When observed save or move-current includes files or skills, explain that they were observed separately from the completed conversation, not saved in a same-turn snapshot.

If the dispatch cannot be verified, stop and ask the user to finish the turn and save the session manually. Do not silently capture a different session. Do not install, change permissions, or send data to a remote host.

For inspect, load and attach, INPUT is a local image name/digest or `./name.capsule` with a name matching the same rule. No URLs or parent traversal. Use an unused sibling directory for load. Attach only when explicitly requested: it can add workspace files to this project, stops on conflicts, and still returns a separate Qoder resume command. Never claim it has switched the active chat.

For share, IMAGE is an existing local image name/digest. TURNS is a comma-separated list of positive turn numbers/ranges (up to 120 characters, such as `1,3-4`; no whitespace or shell metacharacters). OUTPUT is an unused single filename matching the name rule and ending in `.capsule`. Use the returned share review and archive path. This command excludes workspace files and skills. Do not publish the archive, and do not call an automated audit proof that it contains no sensitive text.

For candidates and grab, SOURCE must be an explicitly named local project directory: use only letters, digits, `.`, `_`, `-` and `/`, no `..` components, and no flag or URL. Quote the complete path as a single argument. For grab require a precise SESSION ID verified by listing that project; never choose the newest conversation yourself. Use an unused sibling directory for the target.

For search, QUERY is a single quoted argument of 1–120 characters containing only letters (including Unicode letters), numbers, spaces, `.`, `_` and `-`, and not starting with `-`. Search the local index; it can be stale. Refresh with recall only on a separate explicit request. Recall never contacts SSH hosts.
