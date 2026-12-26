# Run on a disposable Windows CI runner with PowerShell 7.
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
[Console]::OutputEncoding = [Text.UTF8Encoding]::new()
$root = Join-Path $env:RUNNER_TEMP ("Capsule's 测试 " + [guid]::NewGuid())
New-Item -ItemType Directory -Path $root | Out-Null
$prefix = Join-Path $root 'npm'
$nodeDir = Split-Path (Get-Command node.exe).Source
try {
    $env:CAPSULE_AUTO_REFRESH_SKILLS = '0'
    $env:CAPSULE_NO_UPDATE_CHECK = '1'
    $pack = npm.cmd pack --json --ignore-scripts --pack-destination $root | ConvertFrom-Json
    $archive = Join-Path $root $pack[0].filename
    npm.cmd install --global --prefix $prefix --no-audit --no-fund $archive
    bun examples/quickstart/setup.ts $root
    $env:HOME = $env:USERPROFILE = $root
    $env:CAPSULE_HOME = Join-Path $root 'state'
    $env:CODEX_HOME = Join-Path $root 'codex'
    $env:CLAUDE_CONFIG_DIR = Join-Path $root 'claude'
    $env:PATH = "$prefix;$nodeDir;$env:SystemRoot\System32;$env:SystemRoot"
    $env:CAPSULE_CODEX_BIN = Join-Path $prefix 'codex.cmd'
    $env:PI_CODING_AGENT_DIR = Join-Path $root 'pi'
    # Record what the generated resume command passes to an isolated client.
    Set-Content -LiteralPath (Join-Path $prefix 'codex.cmd') -Encoding ascii -Value @'
@echo off
if "%~1"=="--version" (
    echo 0.135.0
    exit /b 0
)
if not "%~1"=="resume" exit /b 1
node -e "console.log(JSON.stringify([process.argv[1], process.cwd(), process.env.CODEX_HOME]))" "%~2"
'@
    Push-Location -LiteralPath $root
    try {
        cap.cmd --help
        capsule.cmd --help
        $setup = cap.cmd setup --skills --json | ConvertFrom-Json
        $again = cap.cmd setup --skills --json | ConvertFrom-Json
        if ($again.installed.Count -ne 0 -or $again.command -ne $setup.command) {
            throw 'Repeated setup changed the Skill installation'
        }
        & $setup.command --help
        $env:CAP_LAUNCHER = $setup.command
        cmd.exe /d /c 'call "%CAP_LAUNCHER%" --help'
        $report = cap.cmd doctor --json | ConvertFrom-Json
        $codex = $report.harnesses | Where-Object name -eq 'codex'
        if ($codex.version -ne '0.135.0' -or !$report.integrations.launcherPath) {
            throw 'Doctor missed the batch client or Skill launcher'
        }
        $pi = cap.cmd setup --pi --json | ConvertFrom-Json
        $repeat = cap.cmd setup --pi --json | ConvertFrom-Json
        if ($pi.pi.status -ne 'installed' -or $repeat.pi.status -ne 'already-installed') {
            throw 'Pi registration must be idempotent'
        }
        $saved = cap.cmd save -t first --session rollout.jsonl --dir project -w all --harness codex --json | ConvertFrom-Json
        cap.cmd export first -o sample.capsule --json
        $inspected = capsule.cmd inspect sample.capsule --json | ConvertFrom-Json
        $loaded = cap.cmd load first --to codex --isolated-state --into restored --json | ConvertFrom-Json
        if (!$saved.image -or $inspected.id -ne $saved.image -or $loaded.image -ne $saved.image) {
            throw 'Archive and restore must refer to the saved image'
        }
        $pathBefore = $env:PATH
        $before = $env:CODEX_HOME
        $resume = & ([scriptblock]::Create($loaded.resume)) | ConvertFrom-Json
        if ($resume[0] -ne $loaded.sessionId -or $resume[1] -ne $loaded.workspace -or $resume[2] -ne $loaded.codexHome) {
            throw 'PowerShell passed the wrong session, directory or client state'
        }
        if ($env:PATH -ne $pathBefore -or $env:CODEX_HOME -ne $before -or $PWD.Path -ne $root) {
            throw 'PowerShell resume leaked client state or changed the working directory'
        }
        cmd.exe /d /c 'capsule.cmd --help && cap.cmd setup --skills --json && cap.cmd doctor --json'
        cmd.exe /d /c 'cap.cmd save -t second --session rollout.jsonl --dir project -w all --harness codex --json && cap.cmd load second --to codex --isolated-state --into copy --json'
        foreach ($name in 'restored','copy') {
            if ((Get-FileHash "$name/workspace/AGENTS.md").Hash -ne (Get-FileHash 'project/AGENTS.md').Hash) {
                throw "Restored file mismatch in $name"
            }
        }
    } finally { Pop-Location }
} finally { Remove-Item -LiteralPath $root -Recurse -Force }
