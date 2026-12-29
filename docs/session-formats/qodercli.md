# Qoder CLI project transcripts

| Version and provenance | Value |
| --- | --- |
| Spec Revision | 0.11.0 |
| Last Verified Date | 2026-12-28 |
| Analyzed Harness Version | `1.2.5` · official Qoder CLI · project JSONL |
| Verification Status | Partial / Preview |
| Capsule Adapter Entrypoints | [Reader and projector](../../src/harnesses/qoder/adapter.ts) · [Receiver](../../src/harnesses/qoder/receive.ts) · [Skill integration](../../src/harnesses/qoder/integration.ts) |

## 1. Storage layout and workspace indexing

Qoder CLI stores project transcripts at `projects/<project-key>/<session-uuid>.jsonl` under `QODER_CONFIG_DIR` (default `~/.qoder`). Discovery checks the native `cwd` against the project and its linked Git worktrees and matches `sessionId` to the filename. It does not infer identity from the project key. Use `cap sessions --harness qoder --all` to list sessions across projects. On restore, Capsule derives the key from the physical target workspace path by replacing each non-ASCII-alphanumeric UTF-16 code unit with `-`. The path must be absolute, at most 180 code units long and free of control characters. Qoder Desktop is not covered by this adapter.

## 2. Envelope and event stream

A native row carries the session UUID and workspace in `sessionId` and `cwd`. `uuid` identifies a record; `parentUuid` links it to the previous record on the main chain. `entrypoint: "cli"` and `version: "1.2.5"` identify the admitted producer. Assistant text fragments without a stop reason are joined to a terminating record only when the native message ID and response group both match. A user row can hold either submitted text or tool results. Example submitted prompt:

```jsonl
{"type":"user","cwd":"/work/demo","version":"1.2.5","entrypoint":"cli","isSidechain":false,"sessionId":"00000000-0000-4000-8000-000000000006","uuid":"00000000-0000-4000-8001-000000000001","parentUuid":null,"timestamp":"2000-01-01T00:01:00Z","message":{"role":"user","content":[{"type":"text","text":"启动控制台。"}],"stop_reason":null},"humanInput":{"text":"启动控制台。","mode":"prompt"},"origin":{"kind":"human"},"requestSetId":"00000000-0000-4000-8001-000000000101"}
```

The archive contains admitted, sanitized JSONL, not a backup of the profile or a record of the effective provider request. Captured workspace and resource directories must be disjoint from both the configured profile and the default `~/.qoder` profile. `requestSetId` does not establish which system instructions, tool declarations or parameters reached the model.

## 3. Turn lifecycle and compaction

A completed turn has continuous main-chain ancestry, paired tool results and final assistant text with `stop_reason: "end_turn"`. An initial unanswered prompt with no tool activity and a preceding completed prefix of an unfinished conversation are saved without workspace files or skills by default. Derivation keeps that scope. Explicit requests for files or skills in either case are rejected. Capsule does not select arbitrary leaves or recover sidechain conversations.

A `system/compact_boundary` must refer to the previous main leaf through `logicalParentUuid`. A preserved segment must be a contiguous suffix, and any required `active-leaf` commit must identify the matching boundary and retained leaf. A committed summary can also start a restored session. Compaction committed during an unfinished turn invalidates the earlier cutoff; compaction committed at rest can remain in a completed prefix.

## 4. Ambient context and human input

Capsule omits known host attachments, non-user context and sidechain records. Submitted text can contain literal XML-like tags and keeps that text on export, including when selecting turns or projecting to another harness. Compaction summaries are carried as context, not submitted questions. `cap recall --local` indexes visible user and assistant text, not summaries, tool arguments or results.

## 5. Tool calls and results

Tool roster: `Read`, `Write`, `Edit`, `Bash`.

An assistant `tool_use` carries `id`, `name` and object `input`; a user `tool_result` uses `tool_use_id` and an optional `is_error`. Other named tools, including MCP calls, can be retained as paired history when the inputs and results match the supported envelope. Capsule translates only recognized portable argument shapes and file paths. When projecting from Qoder to another host, `Bash` stays historical, as does `Read` with a `limit` above 2,000 lines. When projecting into Qoder, persistent DSH shell calls stay historical. In each case the recorded result is retained.

Foreign projection preserves the order of supported Codex narration. A recorded shell call is split into multiple commands only when the output can be attributed. Each projected pair uses its recorded exit status; an outer error is reported separately. `--target-tools` limits cross-harness mapping to supplied nonempty, unique names. `--no-tool-rewrite` retains admissible source names and argument shapes; workspace paths are still rebound. Neither option registers a tool, grants permissions or runs historical calls.

## 6. Reasoning, media and artifacts

Reasoning, provider replay state and native sidecars are not restored. Tool results may contain text or bounded inline images. A recognized media block that cannot be embedded is reported in recovery separately from the tool's recorded success or failure. For a Qoder `image_file` that only refers to external media, Capsule records the omission without fetching the bytes or saving the URL.

## 7. Skills, instructions and active callers

On Linux and Apple Silicon macOS, `cap setup qoder` explicitly installs the [`/cap` Skill](../../skills/qoder/SKILL.md) into the selected profile. General setup does not opt it in. Automatic refresh updates only unmodified Capsule-managed files. With a nondefault profile, set `QODER_CONFIG_DIR` so the Skill and Capsule read the same log.

For `/cap save` and `/cap move-current`, Capsule matches the expanded native session UUID, workspace, submission and linked Skill record to a pending Bash dispatch. Qoder can run Bash before logging the call; Capsule waits briefly for the matching append-only records, including the stop marker for a split dispatch. If it cannot verify the call, it publishes no checkpoint. Finish the turn and save from the terminal instead. Plain `/cap save` captures through the previous completed business turn and leaves out the current request, trailing Capsule administration turns, files and skills.

Observed save and move can pair that conversation with separately captured files or local skills. They are not same-turn snapshots. Capsule rechecks the transcript and selected inputs before publication; an observed save uses a fresh ref rather than reusing its warm capture cache. Use plain `/cap save` for history alone; `/cap move-current TARGET NEW-DIR none` likewise moves only the conversation.

`-s auto` does not collect user skills from the Qoder profile. Only capture a portable skill or instruction as a project resource when it is intended to travel.

Restore stages resource packs without enabling them. `--activate-resources` enables portable instructions and normalized manual skills from a trusted local image with a resource pack. Imported skills do not expand shell commands. When publishing to an existing profile, activation applies only to the launch made with the returned resume command; a bare `--resume` does not enable those resources. Resource activation does not copy source profile credentials, settings, hooks, permissions or MCP servers.

## 8. Mapping to and from the Capsule image

| Native state | Qoder → image | Image → Qoder |
| --- | --- | --- |
| Main-chain dialogue | Sanitized native rows and ordered portable messages | Fresh session and record IDs, with workspace paths rebound |
| Committed compaction | Native boundary and summary, with summary rows distinguished from questions | Supported summary text becomes committed native context, including a summary at the root |
| Tool I/O | Paired call, input, result and error status | Native historical pairs with supported tool and path mappings |

### Isolated restore

```sh
cap save --harness qoder -w all -s none -o ./demo.capsule
cap load ./demo.capsule --to qoder --into ../restored
```

The destination must be unused and separate from the source workspace, Capsule store and existing Qoder profiles. Capsule creates `workspace` and `state/qoder` below it and returns a resume command for Qoder CLI 1.2.5. Sign in to the isolated profile separately if needed. Omitting `--into` uses a private Capsule restore directory. By default, no existing profile is changed.

Linux and Apple Silicon macOS accept same-OS images; a Mac target requires an arm64 image. Restore can accept compatible foreign histories with closed turns and paired tools, or an explicitly marked first unanswered question without files. Qoder rejects foreign views with unresolved calls or unsupported control records and images with host artifacts or external services. T3 Code and Pi Roam logical histories transfer text, but [T3 text archives can include attachment files](t3code.md#8-transfer) that must be omitted before a Qoder restore. A local collection restore can receive all members or a selection with `--pick`; these Qoder restrictions apply to selected members sent to Qoder. Cross-OS restores and Intel Mac receivers are not supported.

### Existing workspaces and profiles

`--here` binds the session to an existing workspace; `--attach` uses the [shared conflict policies](../WORKFLOW-SHARING.md) for archived project files, including instructions and skills. `fail` stops on conflicts, `backup` keeps copies of replaced files, and `skip-workspace` leaves existing files alone and can add missing setup files from the workspace snapshot. A saved Git delta can update `HEAD`, the index and working files of a clean matching checkout with either binding. In a collection only the first selected member writes the shared workspace. If later members publish native sessions, the shared project must be readable, writable and searchable after the first restore, and separate from receiving profiles and Capsule state. Use an existing writable project or an isolated restore if the archived project is read-only. Recovery state stays separate. Qoder keeps resource packs out of the workspace overlay and checks the physical workspace path for overlap with configured profiles.

`--qoder-profile current` explicitly adds a new log to the current private configuration, with the pinned CLI on `PATH`. An existing separate private profile can also be chosen. This is file publication, not native registration through a Qoder API. Use `cap move --image IMAGE --to qoder` with `--here`, `--qoder-profile` and `--supersede-source` to mark an unchanged original in that workspace and profile. Git-delta images are not eligible. The default listing hides it only after a verified successor completes a new business turn. A changed source, missing successor or changed successor prefix makes the source visible again; `--include-internal` also includes it. SSH restores only to isolated state. Before publishing restore objects, Capsule checks that the directory where it needs to create a log or subdirectory is writable. On macOS, profile directories must not have extended ACLs. The Darwin helper pins the directory while publishing files.

### Restore admission and derived images

Before publishing incoming objects or refs, Capsule checks the destination, resource and profile requirements, and whether history can be rebound or projected. For an attach, Capsule checks archive names in staging and in the receiving project, and checks links against the planned combination. The staging area must share the receiving project's mount.

Capsule reconstructs Git deltas with an available local or embedded base in a temporary repository before publication. It checks receiving paths and write permissions before updating an existing checkout. Qoder restores do not install raw source Git metadata or run the receiving checkout's Git filters. Use an isolated restore if the delta would modify a filter-managed path, change its filter assignment, or modify the receiving checkout's configured attribute file.

For a trusted image and a new workspace, `--fetch-git-base` permits fetching the recorded base. If that base is not available locally, the archive may already be imported when Capsule checks the reconstructed paths. Checkout and session publication still wait for that check.

A live terminal move into Qoder stages the capture before updating the sender's store. A local move checks the destination before publishing the capture; an isolated SSH move requires a successful receiver receipt. Refusal during admission leaves existing refs and permanent objects unchanged. Later I/O failures or concurrent changes do not carry that guarantee. Pure import and transport do not apply restore-specific checks.

Use `cap save --from IMAGE` with `--turns`, `-c text`, `-c calls` or `--share` to derive a smaller image. `--share` uses the shared archive-only preset: no workspace files by default, but it can keep captured skills and instructions. Pass `-s none` for dialogue without a resource pack, as `/cap share` does. If observed files or skills are explicitly kept, the derived image retains the observation warning. Sharing an unanswered first question requires explicit turn selection.

## 9. Verification

The adapter is pinned to Qoder CLI 1.2.5 and uses the existing Capsule v1 container. The [native replay tests](../../test/native-replay.test.ts) cover identity rebinding, historical tool paths and refusal of branch selection. The [format smoke tests](../../test/session-format-smoke.test.ts) use the example above for capture, offline distribution and projection. The [route tests](../../test/chat-surface-matrix.test.ts) check native files produced from synthetic histories, not model continuation. The route fixtures also exercise text-only imports from T3 Code and Pi Roam on Linux and Apple Silicon macOS. The [caller tests](../../test/caller-checkpoint.test.ts) check pending-dispatch admission and refusal.

- **Linux x86-64, Qoder CLI 1.2.5:** Native Qoder-to-Qoder and Claude Code-to-Qoder restores were reopened and continued. The Claude Code import used its retained `Read` result to write a target file, completed a turn and was captured again. Separate native runs covered compaction, first-question and summary roots, selected-turn sharing, private-profile append and succession, and use of explicitly activated skills and instructions. These continuation runs used a test login; the original native `/cap` runs preceded the stricter pending-dispatch check.
- **Linux x86-64, stricter dispatch check:** With an independently signed-in source, two `/cap save observed used local` calls produced distinct refs to the same archive. Git-scope `/cap move-current` preserved `HEAD`, index, working changes and untracked files. The target CLI listed the session offline; it was not signed in or continued in this run.
- **Apple Silicon macOS 12.6.2, Qoder CLI 1.2.5:** After separate sign-in, the isolated receiver used a retained `Read` result to write a file and complete another turn. Both turns and the file were recaptured and restored into a second fresh profile, where the native CLI listed the session offline. The experiment was on one Mac.

- **Same-Mac parity, Apple Silicon macOS 12.6.2, Qoder CLI 1.2.5:** The compiled CLI restored synthetic Qoder and Claude Code archives into both an isolated profile and an explicitly selected test profile. The official CLI listed the restored sessions offline. Existing session bytes and profile settings remained unchanged. These parity checks did not repeat sign-in or model continuation.

- **Signed-in same-Mac continuation, Apple Silicon macOS 12.6.2, Qoder CLI 1.2.5:** In the disposable test profile, native `/cap save` retained the completed `Read` exchange but omitted the active command, workspace files, and skills. Qoder-to-Qoder and Claude Code-to-Qoder then resumed from fresh sessions appended to the explicitly selected profile. Each used a retained tool result to write the expected file and complete a new turn. The original session remained unchanged.
- **Same-Mac Git handoff:** Native `/cap move-current` retained the completed conversation and tool result, and restored `HEAD`, staged and unstaged file bytes, and an untracked file into an isolated workspace and profile. The source Git state remained unchanged. The official CLI listed the transferred session offline; we did not run a model turn in that Git destination.

- **Cross-device pure session, Qoder CLI 1.2.5:** A Mac mini and MacBook signed in independently. With Capsule at `e3cf635`, only the session archive was transferred; the MacBook used the saved `Read` result to write the original UUID. This did not test a Git worktree transfer or the opposite direction.

Other Qoder CLI versions are unverified. An offline list, reopening a session, completing a new turn and successful tool use are separate checks.
