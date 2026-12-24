import {readFileSync} from 'node:fs';
import {shellWord} from './cli-paths.ts';
import {remotePrefix} from './ssh-login.ts';
import {selectRuntime} from './ssh-runtime.ts';
import {cliVersion} from './integration-files.ts';

export const remoteSetupNotice='Selected SSH hosts automatically install or upgrade Capsule to the local version when needed, download private Node.js if necessary, configure login commands and run cap setup. Newer versions are kept.';

// The first protocol frames or the history reader may already be on stdin.
// Keep all probes and installer output off both protocol descriptors.
export function prepareRemote(){
  const installer=readFileSync(new URL('../lib/ssh-bootstrap.cjs',import.meta.url),'utf8');
  return `
prefix="$HOME/${remotePrefix}"
prepare_capsule() {
  case "$HOME" in /*) ;; *) echo 'Remote installation needs an absolute HOME.'; return 1 ;; esac
  export CAPSULE_NO_UPDATE_CHECK=1
  run_installer() {
    "$1" -e ${shellWord(installer)} ${shellWord(cliVersion)}
  }
  ${selectRuntime}
  cli=$(run_installer node) || return 1
}
`;
}

// Only explicit push/pull and selected recall hosts opt into setup. Other
// operations (including move and sync) retain their existing lookup only.
export function remoteTransport(install:boolean){
  if(install)return prepareRemote()+`
prepare_capsule </dev/null >&2 || exit 1
exec "$cli" transport-stdio`;
  return `if command -v capsule >/dev/null 2>&1; then exec capsule transport-stdio; fi
if command -v agent-go >/dev/null 2>&1; then exec agent-go transport-stdio; fi
prefix="$HOME/${remotePrefix}"
if [ -n "$HOME" ]; then
  for cli in "$HOME/.capsule/bin/cap" "$HOME/.local/bin/capsule"; do
    if [ -x "$cli" ]; then exec "$cli" transport-stdio; fi
  done
  if [ -x "$prefix/bin/capsule" ]; then
    if [ -x "$prefix/commands/capsule" ]; then exec "$prefix/commands/capsule" transport-stdio; fi
    exec "$prefix/bin/capsule" transport-stdio
  fi
fi
echo 'Capsule was not found on the SSH host. Install agent-capsule or set CAPSULE_SSH_REMOTE_BIN.' >&2
exit 127`;
}
