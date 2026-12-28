# Workspace Policy & Verified Rebuilds

A full capture without path overrides carries a versioned policy manifest (`policy-manifest.json`) that records how each path in your workspace was classified—kept, omitted, referenced externally, or marked for deterministic sandbox rebuild—along with the recovery contract needed on the receiving machine.

Capture records physical disk allocation at snapshot time and reuses that sample on later named checkpoints as long as path rules, logical sizes, and the recovery contract haven’t changed. Because filesystems can flush delayed extents after `close()`, run `cap plan` whenever you want a live readout of logical vs. allocated bytes (including sparse files).

On macOS, Capsule ships a compact universal helper binary (`sh scripts/build-workspace-stat.sh` reproduces it from source) that scans directory metadata—names, device/inode pairs, timestamps, modes, and sizes—for fast incremental checkpoints, falling back automatically to the TypeScript walker on other platforms or unsupported filesystem trees.

## Choosing what to save

`cap save` chooses `git` at a Git project root and `used` elsewhere. Multiple sessions from one workspace share a single snapshot. The ordered collection points to an ordinary v1 image for each session.

| Mode | Contents |
| --- | --- |
| `none` | An empty workspace tree without Git history (explicit `-I` paths are still included). |
| `used` | Existing workspace files identified in the selected sessions’ tool calls. |
| `git` | A delta from a required base commit. Includes local commits, staged and unstaged patches, eligible untracked files and explicit file selections. |
| `all` | Filtered project files without `.git`. Use this for a private, offline working copy. |

Project instructions and skills are selected independently with `-s none|local|auto` (default `local`), conversation detail with `-c text|calls|full` (default `full`), and path handling with `-p keep|remap|mask` (default `keep`). The `--share` preset combines `-c text -w none -s auto -p remap`.

Repeat `-I <path>` or `-X <path>` to include or exclude project-relative files and directories. Exclusions take precedence. Protected paths and project policy still apply. File discovery in `used` recognizes explicit tool arguments, patch headers and simple command arguments. Use `-I` for paths computed by scripts or shell expansions.

### Saving and restoring a Git delta

Capsule records the branch or detached HEAD, object format, HEAD commit and a base commit. It looks for the tracking branch, then the matching branch on `origin`, then the default branch on `origin`. The merge base with that reference becomes the prerequisite. Without a usable reference, the receiver needs the exact saved HEAD. An unborn branch has no base and can be restored from its patches and files alone.

The archive carries only commits after the base in `local.bundle`. If HEAD equals the base there is no bundle. Capsule stores `staged.patch` and `unstaged.patch` separately. The workspace tree contains filtered untracked files and paths requested with `-I`. For example, `cap save -t review -w git -I README.md -X drafts` explicitly carries the README even if it is tracked. With `-X`, `-s none`, or path rewriting, Git mode saves patches against `HEAD` and omits `local.bundle`; restore needs that exact `HEAD`. `cap plan -w git` reports the workspace files only. Its byte count excludes the Git objects and patches.

Use `cap load review pi -d ./review-clone` to apply the delta to a clean clone on the saved branch at the base or saved HEAD. Capsule checks the destination before writing, reconstructs the index and working tree separately, and leaves untracked files unstaged. A dirty checkout, a branch or commit mismatch, or a collision with an ignored local file stops the restore. With multiple sessions, the delta is applied once.

For a new directory, Capsule tries to fetch the missing base commit from the recorded origin URLs. Only load archives from sources you trust. A private repository may require a separate authenticated clone. If the base is unavailable, clone or fetch the repository first and check out the base on the saved branch. For a self-contained offline backup, save with `-w all`.

Git mode strips credentials, query strings and fragments from network origin URLs and omits local remote paths, personal Git configuration, signing settings, hooks and reflogs. **Repository names, commit authors, messages and committed file contents can still be private.** Path exclusions affect workspace files and patches. They cannot rewrite local commits. Review the retained conversation and Git changes before sharing.

## Default Exclusions & Symlinks

Out of the box, `save` skips untracked local environments and build outputs at any directory depth—even outside a Git repository:

`.venv`, `venv`, `node_modules`, `__pycache__`, `.pytest_cache`, `.mypy_cache`, `.ruff_cache`, `.tox`, `.next`, `.nuxt`, `dist`, `build`, `target`

In `all` mode, tracked files in these directories are still captured along with their parent folders. Pass `--include-ephemeral` if you explicitly want untracked build or environment folders included (`.capsuleignore`, credential redaction, and `.capsule-policy.json` rules still apply). `.git` is always omitted from the workspace file tree and `-w all` does not preserve commit history.

Symbolic links pointing outside the workspace root—including chains that escape through an intermediate link—are skipped by default and listed under `report.skippedExternalSymlinks` as well as in the policy manifest. Pruned cache directories aren’t traversed just to inventory internal symlinks (their entries carry `allocationIncomplete`). Pass `--strict-symlinks` during capture to abort on the first escaping symlink; on restore, Capsule always rejects any archive containing an escaping link.

## Configuring `.capsuleignore` and `.capsule-policy.json`

Use `.capsuleignore` for quick `.gitignore`-style rules (blank lines and `#` comments are ignored; prefix a pattern with `!` to force `keep`), or add `.capsule-policy.json` when you need `rebuild` and `reference` contracts alongside `keep` and `omit`:

```json
{
  "version": 1,
  "rules": [
    {"pattern": "notes/local.md", "action": "keep"},
    {
      "pattern": "cache/",
      "action": "rebuild",
      "reason": "Generated from the kept source and lock file",
      "rebuild": {
        "id": "compile-cache",
        "argv": ["bun", "--no-env-file", "build.mjs"],
        "cwd": ".",
        "locks": [{"path": "project.lock"}],
        "outputs": [{"path": "cache/generated.bin"}]
      }
    },
    {
      "pattern": "assets/model.bin",
      "action": "reference",
      "reference": {
        "missing": "defer",
        "source": "https://assets.example.invalid/model.bin"
      }
    },
    {"pattern": "run/", "action": "omit"}
  ]
}
```

### Pattern Matching & Precedence

- Patterns use case-sensitive relative POSIX paths: `*` matches within a path segment, `?` matches a single character, and `**` spans across directories.
- A pattern containing `/` anchors at the workspace root; a bare name matches at any depth; a trailing `/` targets a directory and everything beneath it.
- `.capsuleignore` loads first and `.capsule-policy.json` loads second—the **last matching rule wins**.
- An explicit `keep`, `rebuild`, or `reference` rule on a nested path will traverse into a parent folder that would otherwise have been skipped by default cache exclusions. However, declaring an ancestor directory `omit`, `rebuild`, or `reference` and then trying to `keep` a child inside it is rejected—keep the parent directory instead and classify its children individually. Protected credential files and `.git` cannot be overridden.

## Policy Actions

| Action | At Capture Time | On Restore |
| --- | --- | --- |
| `keep` | File chunks are stored in the content-addressed store (CAS). | Restored into the target workspace. |
| `rebuild` | Cache bytes are omitted; lockfile and expected-output SHA-256 digests are recorded. | Re-created on demand inside `srt` and verified against the recorded digests. |
| `reference` | Expected path, byte size, SHA-256, and `missing` policy are recorded without bundling bytes. | Verified against the recorded fingerprint when present on the target machine. |
| `omit` | Decision and disk allocation are logged; file bytes are skipped. | Left out of the restored workspace. |

Each manifest entry records which rule file, rule index, pattern, and reason matched, tracking logical bytes (including sparse holes) separately from physical filesystem block allocation without double-counting overlapping directory subtrees. Policy rules govern the workspace root, whereas `--resources` directories follow resource selection rules.

`reference` rules apply to regular files and hash their source bytes via bounded descriptor reads: `"missing": "error"` requires the file to exist when verified, whereas `"missing": "defer"` records a deferred check if the external asset hasn’t been downloaded yet.

## Sandboxed Rebuild Contract

A `rebuild` rule specifies an `argv` array (never a raw shell string—if you need a shell, declare the interpreter binary and arguments explicitly), a workspace-relative `cwd`, kept `locks` outside the omitted cache, and expected `outputs` inside the cache. At capture time, Capsule records the byte length and SHA-256 of every lockfile and expected output.

Restoring a capsule writes the contract into `recovery.json` (`policyManifest` points to `policy-manifest.json`) without running any build code automatically. When you explicitly authorize a rebuild:

```sh
cap rebuild --recovery /path/to/restored/recovery.json --sandbox
```

Capsule runs `argv` inside `srt`. It requests read access to the workspace, write access to the declared cache paths and an empty network allowlist. It verifies lockfile digests both before and after execution, checks every output’s byte count and SHA-256, and writes the pass/fail verdict atomically to `rebuild-verification.json`.

### Windows isolation limits

Use the [native Windows setup](../INSTALL.md#optional-native-windows-rebuild) on x64 or ARM64. Prefer a portable declaration such as `["node", "build.mjs"]` with a machine-wide runtime. Arguments are passed literally. Batch files need an explicit interpreter. A Linux executable path in a saved command still requires a compatible environment.

Node normally inspects every parent directory when it loads a script. If Windows denies that lookup, Capsule adds `--preserve-symlinks-main` only for a direct Node script whose regular file resolves to the same path through the Windows filesystem API. The script receives its original arguments. This does not grant access to the parent directories or change dependency resolution.

Windows uses the alpha `srt-win` backend. The build runs as a dedicated local user with its own profile, a restricted token and a process job. SRT checks the Windows Filtering Platform rules before launch. Direct connections and proxy requests are restricted, but the filter does not cover every Windows service, including traffic sent on behalf of a process by the SMB client. The account can still read files already accessible to it and write to its own profile and publicly writable locations. Use trusted builds on a private machine.

Capsule refuses an existing SRT profile read grant, grants literal output paths and rejects links along declared paths. For a missing single-file target it first creates an empty file so the parent directory stays read-only. Prefer a directory rule for tools that create temporary siblings or rename files into place. After the command, Capsule resets SRT and asks it to forget newly granted write paths. An interruption can leave permissions behind. Inspect `srt-win.exe user status` before removing a specific stale grant with `srt-win.exe acl forget <path>`. Other SRT sessions on the machine can read a retained write directory.

## Regression Coverage

Automated policy tests cover override precedence, protected credential paths, sparse file accounting, symlink containment, offline `reference` verification, and manifest tampering. In the sandboxed rebuild test suite, a 32 MiB generated cache is omitted from capture, rebuilt inside `srt` on restore, and verified byte-for-byte by SHA-256—while mutated lockfiles or mismatched outputs fail verification as expected.
