// npm invokes this before the platform's shims exist.
if (process.platform === 'win32') {
  console.warn('Native Windows supports cap recall, cap history and local Codex/Claude migration (preview) with Node 22.13+. Use WSL2 for remote migration, plugins and sandbox rebuilds.');
  if (parseInt(process.versions.node,10)<22 || /^22\.(?:\d|1[0-2])\./.test(process.versions.node))process.exitCode=1;
}
