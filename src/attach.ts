import {applyDirectoryMode} from './host-fs.ts';
import {randomUUID} from 'node:crypto';
import {accessSync,closeSync,constants,copyFileSync,cpSync,linkSync,lstatSync,mkdirSync,openSync,readdirSync,readFileSync,readlinkSync,realpathSync,renameSync,rmdirSync,symlinkSync,unlinkSync} from 'node:fs';
import {basename,dirname,join,relative,resolve,sep} from 'node:path';
import {assertContainedLink,inside} from './paths.ts';
import {instructions,skillRoots} from './workspace-mode.ts';
import type {Store} from './store.ts';
import type {TreeNode} from './types.ts';

export type ConflictAction='fail'|'backup'|'skip-workspace';
export const defaultAttachDestination=(path:string) => join(dirname(resolve(path)),'.capsule-'+basename(resolve(path))+'-'+randomUUID());
const stat=(path:string)=>lstatSync(path,{throwIfNoEntry:false});

function realDirectory(path:string) {
  if (!stat(path)?.isDirectory() || realpathSync(path)!==path) throw new Error('Expected an existing directory without symlink traversal: '+path);
}
function directories(root:string,path:string,create:boolean) {
  let current=root;
  for (const part of relative(root,path).split(sep).filter(Boolean)) {
    current=join(current,part);
    const state=stat(current);
    if (!state && create) mkdirSync(current,{mode:0o700});
    else if (!state?.isDirectory()) throw new Error('Resource path must be a directory: '+current);
  }
}

/** Materialize only portable skill packages. Existing project skills and instructions take precedence. */
export function bootstrapResources(resources:string|undefined,workspace:string,harness:string,receiver?:string,sourceHarness?:string) {
  const added:string[]=[];
  const nativeRoots=harness==='claude'?['.claude/skills']:harness==='codex'?['.agents/skills']:
    [harness==='dsh'?'.dsh/skills':'.pi/skills','.agents/skills'];
  const projectSkills=harness==='claude'?'.claude/skills':'.agents/skills';
  for(const name of instructions){
    if(receiver && stat(join(receiver,name)))continue;
    if(resources && stat(join(resources,name))?.isFile()&&!stat(join(workspace,name)))
      copyFileSync(join(resources,name),join(workspace,name),constants.COPYFILE_EXCL);
    if(stat(join(workspace,name))?.isFile())added.push(name);
  }
  if (sourceHarness && sourceHarness!==harness && (harness==='claude' || sourceHarness==='claude')) {
    const [sourceName,destinationName]=harness==='claude'?['AGENTS.md','CLAUDE.md']:['CLAUDE.md','AGENTS.md'];
    const origin=join(workspace,sourceName), target=join(workspace,destinationName);
    if (stat(origin)?.isFile() && !stat(target) && !(receiver&&stat(join(receiver,destinationName)))) {
      copyFileSync(origin,target,constants.COPYFILE_EXCL);
      added.push(destinationName);
    }
  }
  const roots=[
    ...skillRoots.slice(1).map(prefix=>({base:workspace,prefix})),
    ...(resources?skillRoots.map(prefix=>({base:resources,prefix})):[]),
  ];
  for (const {base,prefix} of roots) {
    const source=join(base,prefix);
    if (!stat(source)?.isDirectory()) continue;
    directories(base,source,false);
    for(const name of readdirSync(source).sort()){
      const skill=join(source,name);
      if(!stat(skill)?.isDirectory() || !stat(join(skill,'SKILL.md'))?.isFile())continue;
      if(receiver&&nativeRoots.some(p=>stat(join(receiver,p,name))))continue;
      const active=nativeRoots.find(p=>stat(join(workspace,p,name)));
      if(active){
        const path=join(active,name);
        if(!added.includes(path))added.push(path);
        continue;
      }
      const path=join(projectSkills,name);
      directories(workspace,join(workspace,projectSkills),true);
      const validate=(dir:string)=>{
        for(const child of readdirSync(dir)){
          const source=join(dir,child),state=lstatSync(source);
          if(state.isDirectory())validate(source);
          else if(state.isSymbolicLink())assertContainedLink(skill,source,readlinkSync(source));
          else if(!state.isFile())throw new Error('Unsupported skill resource');
        }
      };
      validate(skill);
      cpSync(skill,join(workspace,path),{recursive:true,errorOnExist:true,force:false,verbatimSymlinks:true});
      added.push(path);
    }
  }
  return added;
}

function inspectOverlayEntry(target:string,local:string,directory:boolean,policy:ConflictAction,bootstrap:readonly string[]=[]){
  const name=basename(local);
  if(name.toLowerCase()==='.git'||name==='.agent-go-attach.lock')throw new Error('Reserved overlay path '+local);
  if(policy==='skip-workspace'&&!bootstrap.some(path=>path===local||local.startsWith(path+sep)||path.startsWith(local+sep)))return 'skip';
  const dest=stat(join(target,local));
  if(dest&&directory!==dest.isDirectory())throw new Error('Attach file/directory conflict: '+local);
  if(dest&&!directory&&policy!=='backup')throw new Error('Attach conflict: '+local);
  return !!dest;
}

export function checkOverlayWrites(target:string,paths:Iterable<string>,stateParent:string){
  const dev=lstatSync(target).dev,checked=new Set<string>();
  const incompatible=()=>new Error('Choose an attach state directory on the project filesystem for atomic backups and installation');
  const mountAt=(path:string):string|undefined=>{
    if(process.platform!=='linux')return;
    // Linux O_PATH obtains the real mount ID without opening a file or device for reading.
    const fd=openSync(path,0o10000000|constants.O_NOFOLLOW);
    try{
      const id=readFileSync('/proc/self/fdinfo/'+fd,'utf8').match(/^mnt_id:\s*(\d+)$/m)?.[1];
      if(id===undefined)throw new Error('Cannot determine the attach filesystem');
      return id;
    }finally{closeSync(fd);}
  };
  const mount=mountAt(target);
  if(lstatSync(stateParent).dev!==dev||mountAt(stateParent)!==mount)throw incompatible();
  for(const local of paths){
    const destination=join(target,local),entry=stat(destination);
    if(entry&&(entry.dev!==dev||mountAt(destination)!==mount))throw incompatible();
    let parent=dirname(destination),current=stat(parent);
    while(!current){parent=dirname(parent);current=stat(parent);}
    if(checked.has(parent))continue;
    if(current.dev!==dev||mountAt(parent)!==mount)throw incompatible();
    try{accessSync(parent,constants.W_OK|constants.X_OK);}
    catch(error){
      if(['EACCES','EPERM','EROFS'].includes((error as NodeJS.ErrnoException).code??''))
        throw new Error('Attach directory is not writable: '+relative(target,parent));
      throw error;
    }
    checked.add(parent);
  }
}

export function preflightOverlay(view:Pick<Store,'json'>,tree:string,target:string,policy:ConflictAction,stateParent:string){
  realDirectory(target);
  const writes:string[]=[];
  function inspect(id:string,prefix:string){
    for(const entry of view.json<TreeNode>(id).entries){
      const local=join(prefix,entry.name),directory=entry.kind==='tree';
      const exists=inspectOverlayEntry(target,local,directory,policy);
      if(exists==='skip')continue;
      if(!exists||!directory)writes.push(local);
      if(directory)inspect(entry.id!,local);
    }
  }
  inspect(tree,'');
  checkOverlayWrites(target,writes,stateParent);
}

type OverlayEntry={local:string;dir:boolean;exists:boolean};
export function planStagedOverlay(source:string,target:string,policy:ConflictAction,bootstrap:readonly string[]){
  const ops:OverlayEntry[]=[],skipped:string[]=[];
  const inspect=(prefix:string)=>{
    for(const name of readdirSync(join(source,prefix)).sort()){
      const local=join(prefix,name),dir=lstatSync(join(source,local)).isDirectory();
      const exists=inspectOverlayEntry(target,local,dir,policy,bootstrap);
      if(exists==='skip'){skipped.push(local);continue;}
      if(!exists||!dir)ops.push({local,dir,exists});
      if(dir)inspect(local);
    }
  };
  inspect('');
  return {ops,skipped};
}

export interface AttachReceipt {policy:ConflictAction;added:string[];backedUp:string[];skipped:string[]}
export function overlay(staged:string,target:string,sidecar:string,policy:ConflictAction,bootstrap:string[],modes:Map<string,number>) {
  if(!['fail','backup','skip-workspace'].includes(policy))throw new Error('Invalid attach conflict policy');
  realDirectory(target);
  if(lstatSync(staged).dev!==lstatSync(target).dev)throw new Error('Choose an attach state directory on the project filesystem for atomic backups and installation');
  const source=join(staged,'workspace');
  const identity=(path:string)=>{
    const entry=lstatSync(path,{bigint:true,throwIfNoEntry:false});
    if(!entry)return;
    const key=entry.dev+':'+entry.ino;
    return entry.isDirectory()?key:key+':'+entry.size+':'+entry.mtimeNs;
  };
  const project=identity(target);
  const receipt:AttachReceipt={policy,added:[],backedUp:[],skipped:[]};
  const lock=join(target,'.agent-go-attach.lock');
  mkdirSync(lock,{mode:0o700});
  const lockId=identity(lock);
  let held=true;
  const release=()=>{
    if(held && identity(target)===project && identity(lock)===lockId)rmdirSync(lock);
    held=false;
  };
  const backups:string[]=[], added:OverlayEntry[]=[], installed=new Map<string,string>();
  const undo=(container:string)=>{
    // Activation may await the client's registration. Preserve replacements and
    // the backup directory if another writer took over in the meantime.
    const conflict=()=>new Error('Receiving files changed during restore. Review the retained recovery directory: '+container);
    if(identity(target)!==project || identity(lock)!==lockId)throw conflict();
    for(const op of added){
      const dest=join(target,op.local);
      directories(target,dirname(dest),false);
      if(identity(dest)!==installed.get(op.local))throw conflict();
    }
    for(const local of backups)if(!installed.has(local)&&stat(join(target,local)))throw conflict();
    for(const op of added)if(op.dir)applyDirectoryMode(join(target,op.local),0o700);
    for(const op of [...added].reverse()){
      const dest=join(target,op.local);
      if(op.dir)rmdirSync(dest);else unlinkSync(dest);
    }
    for(const local of [...backups].reverse())renameSync(join(container,'backups',local),join(target,local));
  };
  try {
    const {ops,skipped}=planStagedOverlay(source,target,policy,bootstrap);
    receipt.skipped=skipped;
    for(const op of ops){
      const src=join(source,op.local),dest=join(target,op.local);
      directories(target,dirname(dest),false);
      if(op.exists){
        const backup=join(staged,'backups',op.local);
        mkdirSync(dirname(backup),{recursive:true,mode:0o700});
        renameSync(dest,backup);
        backups.push(op.local);receipt.backedUp.push(op.local);
      }
      if(op.dir)mkdirSync(dest,{mode:0o700});
      else if(lstatSync(src).isSymbolicLink())symlinkSync(readlinkSync(src),dest);
      else linkSync(src,dest);
      installed.set(op.local,identity(dest)!);
      added.push(op);
      receipt.added.push(op.local);
    }
    for(const op of added)if(!op.dir && lstatSync(join(target,op.local)).isSymbolicLink())assertContainedLink(target,join(target,op.local),readlinkSync(join(target,op.local)));
    for(const op of [...added].reverse())if(op.dir)applyDirectoryMode(join(target,op.local),modes.get(join(source,op.local))??(lstatSync(join(source,op.local)).mode&0o777));
    return {receipt,release,rollback:(published=false)=>undo(published?sidecar:staged)};
  }catch(error){try{undo(staged);}finally{release();}throw error;}
}

export function attachRoot(path:string,sidecar:string,store:string) {
  const target=realpathSync(resolve(path));
  realDirectory(target);
  const physical=(path:string):string=>{
    const parent=dirname(path);
    return stat(path)?realpathSync(path):join(physical(parent),basename(path));
  };
  sidecar=physical(resolve(sidecar));store=physical(resolve(store));
  if (inside(target,sidecar)||inside(sidecar,target)||inside(target,store)||inside(store,target)||inside(sidecar,store)||inside(store,sidecar)) throw new Error('Attach project, state directory and Store must be disjoint');
  return target;
}
