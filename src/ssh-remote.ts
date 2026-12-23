import {shellWord} from './cli-paths.ts';
import {cliVersion,name} from './integration-files.ts';

export type RemoteInstall = true | (()=>Promise<void>);
export const remotePackage=name+'@'+cliVersion;
export const remotePrefix='.local/share/agent-capsule/ssh';
export const missingRemote='CAPSULE_SSH_HELPER_MISSING';

// Only the package shipped with this client determines the install command.
// Never put a host, store, selector or response from the peer in shell code.
// The first protocol frames may already be waiting on stdin. Keep npm and
// setup off the transport pipes and discard the private setup receipt.
export function remoteTransport(install:boolean){
  const bootstrap=`
case "$HOME" in /*) ;; *) echo 'Remote installation needs an absolute HOME.' >&2; exit 1 ;; esac
if ! command -v npm >/dev/null 2>&1 || ! node -e 'process.exit(parseInt(process.versions.node) >= 22 ? 0 : 1)' </dev/null >/dev/null 2>&1; then
  echo 'Remote installation requires Node.js 22+ and npm on the SSH PATH.' >&2
  exit 1
fi
if ! npm install -g --prefix "$prefix" --ignore-scripts --no-audit --no-fund ${shellWord(remotePackage)} </dev/null >&2 || [ ! -x "$prefix/bin/capsule" ]; then
  echo 'Remote Capsule installation failed. Check the npm registry and permissions on the SSH host.' >&2
  exit 1
fi
if ! "$prefix/bin/capsule" setup --json </dev/null >/dev/null; then
  echo 'Remote Capsule was installed but setup failed. Resolve the error and run ~/${remotePrefix}/bin/capsule setup on the SSH host.' >&2
  exit 1
fi
exec "$prefix/bin/capsule" transport-stdio`;
  return `if command -v capsule >/dev/null 2>&1; then exec capsule transport-stdio; fi
if command -v agent-go >/dev/null 2>&1; then exec agent-go transport-stdio; fi
prefix="$HOME/${remotePrefix}"
if [ -n "$HOME" ]; then
  for cli in "$HOME/.capsule/bin/cap" "$HOME/.local/bin/capsule" "$prefix/bin/capsule"; do
    if [ -x "$cli" ]; then exec "$cli" transport-stdio; fi
  done
fi
${install?bootstrap:`echo '${missingRemote}' >&2; exit 127`}`;
}
