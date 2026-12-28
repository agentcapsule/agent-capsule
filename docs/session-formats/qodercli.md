# Qoder CLI portable transcript format

This describes the [parser and archive validation](../../src/harnesses/qoder/format.ts) for Qoder CLI 1.2.5. This layer does not register Qoder CLI as a source or receiver.

## Native records and checkpoints

Project transcripts are JSONL. The producer is identified by `entrypoint: "cli"` and `version: "1.2.5"`. `sessionId` and `cwd` bind records to the session and workspace; `uuid` and `parentUuid` form the main chain. The parser admits an assistant stream only when its fragments agree on the response group and native message ID. A completed turn ends with `stop_reason: "end_turn"` and has no outstanding tool results.

A compaction boundary links back to the preceding main leaf. Its preserved segment must be contiguous, and any required active-leaf record must commit the matching boundary and leaf. A summary can also start a session. Summaries are context, not human prompts. A preceding completed prefix or an initial unanswered question is conversation-only; a separately observed workspace is not a same-turn checkpoint.

## Sanitization and portable view

The parser retains admitted main-chain user and assistant text in order. It omits known host context, sidechains, reasoning and executable profile state without stripping literal tags in submitted text. A tool call and result pair retain their ID, argument object, output and error status. Bounded inline media can be retained; an external media reference is not fetched or saved as a URL.

Capsule v1 stores sanitized native rows and a derived message view with separate summary positions. Admission reconstructs the view from the native stream and checks its messages, summary positions, workspace and session identity against the archive. A supplied view cannot override those bindings.
