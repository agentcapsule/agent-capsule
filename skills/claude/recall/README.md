# Collect conversation history

Use the scope the user requested. For “把所有会话汇总到本机”, run `~/.capsule/bin/cap recall --json` once. This reads the current account and concrete SSH aliases non-interactively. Add `--local` for this machine alone or `--host <alias>` for this machine and one named SSH host. It skips archived sessions and retains visible user and assistant text. A remote reader runs through Node or Bun without installing software.

Report the returned `machine`, `directory`, complete and partial counts, and any source issues. The directory belongs to the machine executing the command. It contains private plaintext JSONL and a `manifest.json` for this run. Leave the files there. Stop after the receipt unless the user asks for more.
