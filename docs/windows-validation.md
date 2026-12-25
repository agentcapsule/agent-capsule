# Windows compatibility checks

Native Windows migration is a preview for local Codex and Claude Code receivers.
Use the [CI workflow](../.github/workflows/ci.yml) for a repeatable assessment.
Record the commit, runner image, Node version, failed steps and skipped tests.
Only compare runs of the same commit when checking for intermittent failures.

The 1.4 CLI keeps plain Windows session listings read-only. Verify that a fresh
profile has no `store` or `recent` directory after `cap.cmd sessions`. To use
numbers, run `cap.cmd sessions --remember` and confirm the row in that list.
Check that a later plain listing leaves the remembered selection untouched.
An explicit session ID can also be used without remembering a list.

## Automated coverage

| Environment | Evidence required |
| --- | --- |
| Ubuntu | Build from pinned sources, type and documentation checks, core and CLI regressions, npm tarball and a synthetic source session |
| Windows Server 2022 and 2025, each on Node 22.13.0 and 24 | Install the same tarball in a Unicode path, run both npm commands, test five history readers, restore local sessions, execute resume commands in Windows PowerShell and PowerShell Core, receive the Unix session |
| Both Windows images on Node 24 | Rebuild from pinned sources and run the Bun regression selection, including Git, SQLite, archives, concurrent writes, caches and the history index |
| Ubuntu and macOS | Install the same tarball and restore the archive exported by Windows Server 2025 on Node 24 into Codex and Claude layouts |

The exchange tests check the source and target platform, relocated working directory,
Unicode, CRLF, binary payloads, omitted files, Unix file modes and rejection of a
truncated archive. The two Windows tests use generated user profiles. The resume
commands launch probes that check arguments, process environment and working
directory. They do not send messages to a provider. Automatic skill refresh and
update checks are disabled during installation. Skill setup is exercised explicitly.
Treat inherited Windows permissions as private only when the parent is private.

## Reproduce from a clean Windows checkout

Use Git, Node 22.13+ with npm, Bun 1.4.5 and PowerShell 7. Run in a temporary
checkout with a writable local NTFS directory. The build downloads pinned source
trees. The npm prefix below stays inside a fresh temporary directory.

```powershell
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$env:CAPSULE_DEV_SETUP_SKIP_DEPS = '1'
$env:CAPSULE_AUTO_REFRESH_SKILLS = '0'
$env:CAPSULE_NO_UPDATE_CHECK = '1'
$env:CAPSULE_TEST_PWSH = (Get-Command pwsh.exe).Source
$scratch = New-Item -ItemType Directory -Path (Join-Path $env:TEMP ([guid]::NewGuid().ToString()))
$prefix = Join-Path $scratch.FullName '用户 A'
bun install --frozen-lockfile --ignore-scripts
bun run build
$package = npm.cmd pack --ignore-scripts --silent --pack-destination $scratch.FullName
npm.cmd install --global --prefix $prefix --foreground-scripts --no-audit --no-fund (Join-Path $scratch.FullName $package)
& (Join-Path $prefix 'cap.cmd') --version
& (Join-Path $prefix 'capsule.cmd') --version
$installed = Join-Path $prefix 'node_modules/agent-capsule'
node test/history-windows-runner.cjs $installed
node test/migration-windows-runner.cjs $installed
node test/portable-exchange.cjs send $installed (Join-Path $scratch.FullName 'windows.capsule')
```

On a separate checkout of the same commit, install the same tarball. Copy only the
generated archive as session input. Run `node test/portable-exchange.cjs receive <installed-package-directory> windows.capsule win32`.
Run the reverse direction with the Unix sender and pass `linux` or `darwin` to the
Windows receiver. The default push workflow uses Linux as the Unix sender.
Use the exact Bun file list in the workflow for parity. Some tests require
`AGENT_GO_PI_RUNTIME` and `AGENT_GO_DSH_RUNTIME` pointing to the pinned runtimes
with their dependencies installed. Report these skips separately.

## Release decision

Require every job to pass on the candidate commit. If a run fails, preserve the
first failure and investigate before rerunning. A skipped or queued job leaves
that combination unverified. Before expanding the preview, also verify clean
Windows 10 and 11 desktops with standard users, ARM64 if targeted, restricted
symlink privileges, network and sync folders, and the supported real client
versions. Check that a restored conversation can resume and persist another turn
in each client. Use synthetic sessions and disposable profiles for destructive
tests. Remote migration, plugin installation and sandbox rebuild remain outside
the native Windows preview.
