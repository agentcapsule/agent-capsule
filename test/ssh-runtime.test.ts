import {afterEach,expect,test} from 'bun:test';
import {execFileSync,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {remotePrefix,remoteTransport} from '../src/ssh-remote.ts';

const roots:string[]=[];
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
const shell=Bun.which('sh')!;
const node=process.env.CAPSULE_NODE24??Bun.which('node')!;

function fixture(system='Linux',machine='x86_64',target='linux-x64'){
  const home=mkdtempSync(join(process.env.AGENT_GO_TEST_TMP??tmpdir(),'cap ssh-'));
  roots.push(home);
  const bin=join(home,'bin'),prefix=join(home,remotePrefix),runtime=join(prefix,'runtime');
  const install=remoteTransport(true),base='node-'+install.match(/base="node-(v[\d.]+)-/)![1]+'-'+target;
  const archive=join(home,'node.tar.gz'),tools=join(home,base,'bin');
  mkdirSync(bin);
  for(const cmd of ['cp','tar','gzip','mktemp','mkdir','rm',Bun.which('sha256sum')?'sha256sum':'shasum']){
    symlinkSync(Bun.which(cmd)!,join(bin,cmd));
  }
  const script=(name:string,body:string)=>writeFileSync(join(bin,name),'#!'+shell+'\n'+body+'\n',{mode:0o700});
  script('uname','if [ "$1" = -s ]; then echo '+system+'; else echo '+machine+'; fi');
  script('curl',`
[ "$4" = '=https' ] && [ "$5" = -o ] || exit 2
echo "$7" >> "$HOME/downloads"
cp "$HOME/node.tar.gz" "$6"
`);
  mkdirSync(tools,{recursive:true});
  symlinkSync(node,join(tools,'node'));
  // Only npm and the helper are stand-ins. Real tar, hashing, Node and shell
  // exercise the bootstrap over the same descriptors as transport-stdio.
  writeFileSync(join(tools,'npm'),'#!'+shell+`
if [ "$1" = --version ]; then exit 0; fi
[ "$1" = install ] && [ "$3" = --prefix ] || exit 3
echo "$0" >> "$HOME/installed"
mkdir -p "$4/bin"
cp "$HOME/helper" "$4/bin/capsule"
`,{mode:0o700});
  writeFileSync(join(home,'helper'),'#!'+shell+`
command -v node >/dev/null || exit 5
if [ "$1" = setup ]; then echo 'setup'; exit 0; fi
IFS= read -r frame
echo "$1 $frame"
`,{mode:0o700});
  execFileSync('tar',['-czf',archive,'-C',home,base]);
  const digest=createHash('sha256').update(readFileSync(archive)).digest('hex');
  const bootstrap=install.replace(/expected=[0-9a-f]{64}/g,'expected='+digest);
  const run=(command=bootstrap,env:Record<string,string>={})=>spawnSync(shell,['-c',command],{
    env:{HOME:home,PATH:bin,...env},encoding:'utf8',input:'hello\n',timeout:5000,
  });
  return {home,bin,prefix,runtime,run,script,base};
}

test('SSH bootstraps a verified private runtime and reuses it without a system node or a Skill launcher',()=>{
  const f=fixture(),probe=remoteTransport(false);
  expect(f.run(probe).status).toBe(127);
  expect(existsSync(f.prefix)).toBe(false);
  const first=f.run();
  expect(first.status,first.stderr).toBe(0);
  expect(first.stdout).toBe('transport-stdio hello\n');
  expect(readFileSync(join(f.home,'downloads'),'utf8')).toEndWith('/'+f.base+'.tar.gz\n');
  expect(readFileSync(join(f.home,'installed'),'utf8').trim()).toBe(join(f.runtime,'bin','npm'));
  expect(readdirSync(f.prefix).some(file=>file.startsWith('.node.'))).toBe(false);
  f.script('curl','exit 4');
  expect(f.run(probe).stdout).toBe(first.stdout);
  // If the CLI is removed, prefer the working private pair over another npm.
  rmSync(join(f.prefix,'bin','capsule'));
  symlinkSync(node,join(f.bin,'node'));
  f.script('npm','exit 6');
  const again=f.run();
  expect(again.status,again.stderr).toBe(0);
  expect(again.stdout).toBe(first.stdout);
});

test('SSH rejects a bad checksum before extraction, cleans staging and allows a retry',()=>{
  const f=fixture();
  const failed=f.run(remoteTransport(true));
  expect(failed.status).toBe(1);
  expect(failed.stdout).toBe('');
  expect(failed.stderr).toContain('SHA-256');
  expect(readdirSync(f.prefix)).toEqual([]);
  expect(existsSync(join(f.home,'installed'))).toBe(false);
  expect(f.run().status).toBe(0);
});

test('SSH rejects unavailable downloads and unsupported targets before npm runs',()=>{
  const f=fixture();
  f.script('curl','exit 7');
  expect(f.run().stderr).toContain('nodejs.org');
  expect(readdirSync(f.prefix)).toEqual([]);
  const other=fixture('OtherOS','other');
  expect(other.run().stderr).toContain('No private Node.js build');
  expect(existsSync(join(other.home,'downloads'))).toBe(false);
});

test('SSH selects the archive for the remote host when Node is too old or npm is broken',()=>{
  for(const [system,arch,target] of [['Darwin','arm64','darwin-arm64'],['Darwin','x86_64','darwin-x64'],['Linux','aarch64','linux-arm64']]){
    const f=fixture(system,arch,target);
    if(system==='Linux')symlinkSync(node,join(f.bin,'node'));
    else f.script('node','exit 1');
    f.script('npm',system==='Linux'?'exit 1':'exit 0');
    const result=f.run();
    expect(result.status,result.stderr).toBe(0);
    expect(readFileSync(join(f.home,'downloads'),'utf8')).toEndWith('/'+f.base+'.tar.gz\n');
  }
});
