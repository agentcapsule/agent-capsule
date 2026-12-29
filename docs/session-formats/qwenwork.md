# QwenWork

| Field | Value |
| --- | --- |
| Analyzed Harness Version | Desktop 2.7.1 · qwenwork-text-v1 · qwenwork-files-v1 |
| Spec Revision | 1.1.0 |
| Last Verified Date | 2026-12-29 |
| Verification Status | Partial / Preview |
| Capsule Adapter Entrypoints | [Source adapter](../../src/harnesses/qwenwork/adapter.ts), [admission](../../src/harnesses/qwenwork/format.ts) |

## 1. Discovery

Refresh the local index with `cap recall --local --harness qwenwork`. `cap sessions --harness qwenwork` then lists the locally indexed conversations without reading other hosts. Default session discovery does not enumerate them. Imported history files and archive copies are not migration sources.

## 2. Archive records

The native plane contains a Capsule-defined transcript, not the original SQLite records. The header uses `type: "qwenwork-transcript"`, `version: 1` and the digest-based index identity. Each following row contains `role`, one text `content` block and, when known, a millisecond `timestamp`.

## 3. Consistent reads

Discovery enumerates identities and timestamps from the index before opening transcript files. A damaged transcript is marked skipped without blocking other sessions. Selection by ID or by a previously listed number reads only the matching transcripts. Capture rechecks the indexed revision and JSONL digest before publishing an image. Run Recall again to reflect edits made since indexing. Capture does not write the office database or index.

## 4. History boundaries

Keep text starting at the first visible user message and ending at the last visible assistant message. A trailing unanswered question is omitted. A missing question or answer, or an indexed conversation with known gaps, makes the source unselectable. This is a visible text boundary, not proof of a closed native tool transaction.

## 5. Projection

The admitted conversation view must equal the transcript row for row. The archive rejects alternate message roles, non-text blocks, inconsistent views, model metadata and a nonempty workspace plane. The Pi receiver writes a new JSONL v3 session and preserves the admitted text, order and known message timestamps. It does not reinterpret literal text as another client's envelopes or relocate the placeholder workspace path inside it. `qwenwork-files-v1` uses the same transcript plus a separate `artifacts` plane containing only explicitly selected files.

## 6. Attachments and internal messages

No file bytes travel unless explicitly selected. `cap inspect ID --harness qwenwork` resolves the indexed account and conversation against the original database. The visible transcript must still match the index. `--attachment NAME` accepts a unique name from a visible user message in the completed portion of the transcript. Supported file parts reference an existing regular file under a recognized local upload directory; remote URLs and inline data are not fetched. An absolute cache filename is shown as a basename only when it matches the validated source reference. The history reader omits internal envelopes, reasoning and tool activity; it does not construct synthetic tool results.

## 7. Tools and workspace

Tool roster: None in the exported stream.

`-I FILE` is relative to the source session's canonical local directory. Only individual regular files can be selected; protected paths, links and directory trees are refused. Capture allows up to 64 files, 50 MiB per file and 128 MiB total. The receiving project is chosen on the Pi side. The files are restored under `artifacts/workspace/` and `artifacts/attachments/`, not over the receiving project. The Pi session includes the resolved paths as import context. Files are not embedded in the historical messages. Skills and tool activity remain unsupported. Deriving a share, selected turns, masked/remapped paths, or an explicit `-w none` from a saved image removes its selected files.

## 8. Transfer

`cap move ID --harness qwenwork --to pi --here` and the saved `.capsule` route do not call a model. Run the returned `pi --session` command to open it. Pi uses its own tools and model settings when a new turn is submitted. Native SSH handoff rejects other destinations before sending the transcript. No QwenWork receiver is available.

## 9. Evidence

On macOS arm64, a controlled QwenWork 2.7.1 desktop conversation with a pasted PNG and a selected workspace text file was moved directly and imported from a `.capsule` into a fresh store. Each copy matched the source bytes and the target project was unchanged. Pi 1.5.2 reopened the archive import and used its `read` tool for both files in a live continuation; the PNG read returned an image block. The [QwenWork migration tests](../../test/qwenwork-migration.test.ts) cover explicit selection, bundle import, Pi projection and refusals. Set `CAPSULE_QWEN_PI_BINARY` to an installed Pi executable to exercise the first continuation request against a loopback provider. [Office history regressions](../../test/history-office.test.ts) separately cover SQLite v1/v2, legacy JSONL and text imports.
