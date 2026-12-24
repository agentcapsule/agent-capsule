// This entry runs on the SSH host before Capsule is available. Only the
// client's pinned version is passed in. stdout is reserved for the CLI path.
import {spawnSync} from 'node:child_process';
import {accessSync,constants,lstatSync,readFileSync,realpathSync} from 'node:fs';
import {dirname,join,resolve,sep} from 'node:path';
import lt from 'semver/functions/lt';
import valid from 'semver/functions/valid';
import {installLoginCommands,remotePrefix} from './ssh-login.ts';

const home=process.env.HOME!,prefix=join(home,remotePrefix),target=process.argv[1];
const executable=(file:string)=>{
  try{accessSync(file,constants.X_OK);return lstatSync(file).isFile()||lstatSync(file).isSymbolicLink();}
  catch{return false;}
};

function version(cli:string){
  const result=spawnSync(cli,['--version'],{encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:15000});
  if(result.status!==0)throw Error('Could not check the remote Capsule version. '+(result.stderr||'').trim());
  const installed=valid(result.stdout.trim());
  if(!installed)throw Error('Could not identify the remote Capsule version. Check the launcher on the SSH host.');
  return installed;
}

// Only update an npm prefix owned by this user and by this exact package.
// An unrelated program, a linked checkout or a system install stays intact.
function userPrefix(cli:string){
  const dir=resolve(dirname(cli),'..');
  const pkg=join(dir,'lib','node_modules','agent-capsule');
  try{
    if(!realpathSync(dir).startsWith(realpathSync(home)+sep) || !lstatSync(pkg).isDirectory() ||
       lstatSync(pkg).uid!==process.getuid?.() || !['bin.cjs','cli.js'].some(
         entry=>realpathSync(cli)===join(realpathSync(pkg),'lib',entry)))return;
    if(JSON.parse(readFileSync(join(pkg,'package.json'),'utf8')).name==='agent-capsule')return dir;
  }catch{/* Other launcher or package layout. */}
}

function prepare(){
  if(!valid(target))throw Error('Invalid local Capsule version.');
  const path=(process.env.PATH||'').split(':').filter(dir=>dir.startsWith('/'));
  const candidates=new Set([
    ...path.map(dir=>join(dir,'capsule')).filter(executable).slice(0,1),
    join(prefix,'bin','capsule'),
    join(home,'.capsule','bin','cap'),join(home,'.local','bin','capsule'),
  ]);
  let destination:string|undefined;
  for(const cli of candidates){
    if(cli===join(prefix,'commands','capsule') || !executable(cli))continue;
    const installed=version(cli);
    if(!lt(installed,target))return cli;
    destination??=userPrefix(cli);
  }
  // A working CLI above needs no package manager. Ask the shell for a
  // private Node + npm pair only if an installation is actually necessary.
  if(process.versions.bun || spawnSync('npm',['--version'],{stdio:'ignore'}).status!==0)process.exit(42);
  const dir=destination??prefix,cli=join(dir,'bin','capsule');
  const result=spawnSync('npm',['install','-g','--prefix',dir,'--ignore-scripts','--no-audit','--no-fund',
    'agent-capsule@'+target],{stdio:['ignore',2,2]});
  if(result.status!==0 || version(cli)!==target)
    throw Error('Remote Capsule installation failed. Check the npm registry and permissions on the SSH host.');
  if(dir===prefix){
    try{installLoginCommands(home);}
    catch{throw Error('Remote Capsule was installed. Check the login profile, add ~/'+remotePrefix+'/commands to PATH and run cap setup on the SSH host.');}
  }
  if(spawnSync(cli,['setup','--json'],{stdio:['ignore','ignore',2]}).status!==0){
    const command=dir===prefix?'~/'+remotePrefix+'/commands/capsule':'capsule';
    throw Error('Remote Capsule was installed but setup failed. Resolve the error and run '+command+' setup on the SSH host.');
  }
  return cli;
}

try{process.stdout.write(prepare());}
catch(error){
  console.error(error instanceof Error?error.message:'Remote Capsule setup failed.');
  process.exitCode=1;
}
