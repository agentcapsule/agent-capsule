import {execFileSync,type ExecFileSyncOptions} from 'node:child_process';
import {accessSync,constants,existsSync,lstatSync,mkdirSync,mkdtempSync,realpathSync,rmSync} from 'node:fs';
import {basename,dirname,join,resolve} from 'node:path';
import {devNull,tmpdir} from 'node:os';
import {inside} from './paths.ts';
import {physicalPath} from './receiving-project.ts';
import {contentDefinedChunks} from './cdc.ts';
import {verifiedObjectBuffers} from './session-io.ts';
import {projectMetadata,workspaceFilter,workspacePath} from './workspace-mode.ts';
import {loadPolicy} from './policy.ts';
import {assertProjectNamesFit,assertTreeNamesFit,exclusionReason,restoreTree,snapshotTree,workspaceGit} from './tree.ts';
import type {Store} from './store.ts';
import {gitOrigin,type FileNode,type Image,type TreeNode} from './types.ts';

type GitState=NonNullable<Image['gitState']>;

// Never inherit a caller's index, object directory or configuration when
// assembling a new repository. Only the source repository is queried in place.
function repository(cwd:string,overrides:NodeJS.ProcessEnv={},filterFree=false,input?:string){
  // Git for Windows accepts the DOS device name, but rejects Node's device namespace path.
  const sink=process.platform==='win32'?'NUL':devNull;
  const env:NodeJS.ProcessEnv={PATH:process.env.PATH,LANG:'C',GIT_CONFIG_NOSYSTEM:'1',
    GIT_CONFIG_GLOBAL:sink,GIT_OPTIONAL_LOCKS:'0',
    GIT_NO_REPLACE_OBJECTS:'1',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0',...overrides};
  const options=(args:string[]):Omit<ExecFileSyncOptions,'encoding'>=>({cwd,env,input,
    stdio:[input===undefined?'ignore':'pipe','pipe','pipe'],maxBuffer:64*1024*1024,
    timeout:args.includes('fetch')?30000:undefined});
  const command=(config:string[])=>{
    const argv=(args:string[])=>['-c','core.fsmonitor=false','-c','core.hooksPath='+sink,
      '-c','gc.auto=0','-c','core.quotePath=true',...config,...args];
    return Object.assign((...args:string[])=>execFileSync('git',argv(args),{...options(args),encoding:'utf8'}).trimEnd(),{
      strictText(...args:string[]){
        const bytes=execFileSync('git',argv(args),options(args));
        try{return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}
        catch{throw new Error('Cannot unambiguously check Git names on the receiving filesystem.');}
      },
    });
  };
  const run=command([]);
  if(!filterFree)return run;
  // Status can run checkout filters even when Git hooks are disabled.
  const keys=filterKeys(run);
  if(!keys.length)return run;
  if(keys.some(key=>key.includes('=')))throw new Error('Cannot disable a receiving Git filter. Use -d <new-dir>.');
  const disabled=[...new Set(keys)].flatMap(key=>['-c',key+'='+(key.endsWith('.required')?'false':'')]);
  return command(disabled);
}

function gitConfig(git:Git,...args:string[]):string {
  try{return git('config','--includes','--null',...args);}
  catch(error){
    const result=error as {status?:number;stdout?:string;stderr?:string};
    if(result.status===1&&!result.stdout&&!result.stderr)return '';
    throw error;
  }
}
function filterKeys(git:Git):string[]{
  return gitConfig(git,'--name-only','--get-regexp','^filter\\..*\\.(clean|smudge|process|required)$').split('\0').filter(Boolean);
}
function optional(git:ReturnType<typeof repository>,...args:string[]){
  try{return git(...args);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')throw error;}
}
function branchRef(git:ReturnType<typeof repository>){
  return optional(git,'symbolic-ref','-q','HEAD');
}

export function captureGitState(store:Store,cwd:string,report:Image['redactions'],exclude:string[]=[],requireHead=false){
  const layout=workspaceGit(cwd);
  if(!layout || layout.root!==realpathSync(cwd))throw new Error('Git mode needs a repository root. Use -w used or -w all.');
  const policy=loadPolicy(cwd);
  if(policy.decide('.git','directory','git-metadata-separate').explicit)
    throw new Error('Git metadata is excluded by project policy. Use -w used.');
  const git=repository(cwd);
  const head=optional(git,'rev-parse','--verify','HEAD');
  const branch=branchRef(git);
  const format=git('rev-parse','--show-object-format');
  if(format!=='sha1'&&format!=='sha256')throw new Error('Unsupported Git object format');
  if(git('ls-files','--unmerged'))throw new Error('Resolve merge conflicts before saving Git state, or use -w used.');
  const upstream=optional(git,'rev-parse','--verify','@{upstream}');
  const remote=upstream??(branch && optional(git,'rev-parse','--verify','refs/remotes/origin/'+branch.slice('refs/heads/'.length)))
    ??optional(git,'rev-parse','--verify','refs/remotes/origin/HEAD');
  const common=!requireHead && head && remote?optional(git,'merge-base',head,remote):undefined;
  // Without a known tracking point there is no evidence that any particular
  // commit is unpublished. Require HEAD instead of shipping every ancestor.
  const base=common??head;
  const urls=optional(git,'config','--local','--null','--get-all','remote.origin.url')??'';
  const origins=[...new Set(urls.split('\0').map(gitOrigin)
    .filter((url):url is string=>!!url && url.length<=2048))].slice(0,8);
  const state:GitState={head,branch,base,format,origins,
    basis:common?(upstream?'upstream':'remote-default'):head?'head':'unborn'};
  const temp=mkdtempSync(join(tmpdir(),'capsule-git-'));
  try{
    const data=join(temp,'data'),scratch=join(temp,'scratch');
    mkdirSync(data);
    if(head && base && head!==base){
      // Only the synthetic tip ref and objects not reachable from base travel.
      mkdirSync(scratch);
      const reader=repository(scratch,{GIT_ALTERNATE_OBJECT_DIRECTORIES:join(layout.common,'objects')});
      reader('init','-q','--bare','--template=','--object-format='+format);
      reader('update-ref','refs/heads/local',head);
      reader('bundle','create',join(data,'local.bundle'),'refs/heads/local','^'+base);
    }
    // Tracked paths no longer pass through the workspace walker. Apply
    // policy to both sides of each diff, including files deleted on disk.
    const omit=new Set(exclude.map(workspacePath));
    const diff=['diff','--no-ext-diff','--no-textconv','--no-renames','--no-color'];
    for(const side of [[],['--cached']]){
      const changed=git(...diff,...side,'--name-only','-z','--');
      for(const file of changed.split('\0')){
        if(!file)continue;
        for(let path=file;path!=='.';path=dirname(path)){
          const decision=policy.decide(path,path===file?'file':'directory',exclusionReason(basename(path),'workspace'));
          if(decision.action!=='keep'){omit.add(path);break;}
        }
      }
    }
    const paths=[...omit].map(p=>':(exclude,literal)'+p);
    for(const staged of [true,false]){
      const path=join(data,staged?'staged.patch':'unstaged.patch');
      git(...diff,'--binary','--full-index','--src-prefix=a/','--dst-prefix=b/',
        ...(staged?['--cached']:[]),'--output='+path,'--',...paths);
    }
    if(head!==optional(git,'rev-parse','--verify','HEAD') || branch!==branchRef(git))
      throw new Error('Git HEAD changed during capture');
    return {state,tree:snapshotTree(store,data,report,'git')};
  }finally{rmSync(temp,{recursive:true,force:true});}
}

// captureGitState always emits --no-renames --src-prefix=a/ --dst-prefix=b/.
// Check both names, including Git's C-quoted UTF-8, before admitting a section.
function patchPath(line:string){
  const raw=/^diff --git a\/(.+) b\/\1$/.exec(line);
  if(raw)return workspacePath(Buffer.from(raw[1],'latin1').toString());
  const quoted=/^diff --git "a\/(.+)" "b\/\1"$/.exec(line);
  if(!quoted)throw new Error('Cannot filter an unfamiliar Git patch. Choose -w used or none.');
  const escapes:Record<string,string>={a:'\x07',b:'\b',t:'\t',n:'\n',v:'\v',f:'\f',r:'\r','"':'"','\\':'\\'};
  const bytes=quoted[1].replace(/\\([0-7]{3}|.)/g,(_,code:string)=>code.length===3?String.fromCharCode(parseInt(code,8)):escapes[code]);
  return workspacePath(Buffer.from(bytes,'latin1').toString());
}

function* selectedPatch(store:Store,file:FileNode,accept:(path:string)=>boolean){
  // Latin-1 keeps arbitrary patch bytes reversible. Only decode the header.
  let line='',keep:boolean|undefined;
  for(const id of file.chunks)for(const chunk of verifiedObjectBuffers(store.objectPath(id),id)){
    const data=line+chunk.toString('latin1');
    let start=0;
    for(let end=data.indexOf('\n');end!==-1;end=data.indexOf('\n',start)){
      if(data.startsWith('diff --git ',start))keep=accept(patchPath(data.slice(start,end)));
      if(keep===undefined)throw new Error('Missing Git patch header');
      if(keep)yield Buffer.from(data.slice(start,end+1),'latin1');
      start=end+1;
    }
    line=data.slice(start);
    if(line.length>64*1024*1024)throw new Error('Git patch line exceeds the streaming record bound');
  }
  if(line)throw new Error('Incomplete Git patch');
}

// A filtered save cannot rewrite already committed Git objects. Bind to the
// saved HEAD instead of carrying a bundle that can reintroduce omitted bytes.
export function selectGitDelta(store:Store,image:Image,exclude:string[],omitSkills:boolean,portable:boolean){
  const state=image.gitState!;
  if(!exclude.length&&!omitSkills&&!portable)return {git:image.git,gitState:state};
  const tree=store.json<TreeNode>(image.git!);
  const accept=workspaceFilter('all',[],omitSkills?[...exclude,...projectMetadata]:exclude);
  tree.entries=tree.entries.filter(entry=>entry.name==='staged.patch'||entry.name==='unstaged.patch');
  for(const entry of tree.entries){
    if(entry.kind!=='file')throw new Error('Invalid Git patch entry');
    if(!exclude.length&&!omitSkills)continue;
    const file=store.json<FileNode>(entry.id!);
    const chunks:string[]=[];
    for(const chunk of contentDefinedChunks(selectedPatch(store,file,accept)))chunks.push(store.put(chunk));
    entry.id=store.putJson({...file,chunks});
  }
  const gitState:GitState={...state,base:state.head,basis:state.head?'head':'unborn',origins:state.origins??[]};
  return {git:store.putJson(tree),gitState};
}

type Git=ReturnType<typeof repository>;
const currentHead=(git:Git)=>optional(git,'rev-parse','--verify','HEAD');
const hasCommit=(git:Git,id:string)=>optional(git,'cat-file','-t',id)==='commit';
function missingBase(state:GitState){
  return new Error('Missing Git base '+state.base+'. Clone or fetch the source repository first, or re-save with -w all for offline restore.');
}

export function assertGitDestination(cwd:string|undefined,state:GitState,allowFetch=true,filterFree=false){
  if(cwd===undefined){
    if(state.base && state.origins && (!allowFetch || !state.origins.length))throw missingBase(state);
    return;
  }
  if(!existsSync(join(cwd,'.git'))){
    if(state.base)throw missingBase(state);
    throw new Error('Git restore needs a clean clone or an unused directory. Use -d <new-dir>.');
  }
  const git=repository(cwd,{},filterFree);
  const head=currentHead(git);
  if(filterFree){
    const hasGitlink=(entries:string)=>entries.split('\0').some(entry=>entry.startsWith('160000 '));
    if(hasGitlink(git('ls-files','--stage','-z')) || head&&hasGitlink(git('ls-tree','-r','-z',head)))
      throw new Error('Git submodules require their own agent image capture. Use -d <new-dir>.');
  }
  if(git('status','--porcelain','--untracked-files=normal',...(filterFree?['--ignore-submodules=all']:[])))
    throw new Error('Dirty Git worktree. Commit or stash changes, or use -d <new-dir>.');
  if(branchRef(git)!==state.branch || git('rev-parse','--show-object-format')!==state.format ||
     head!==state.head && head!==state.base && head!==undefined)
    throw new Error('Incompatible Git branch or commit. Check out the saved branch at its base or HEAD, or use -d <new-dir>.');
  if(state.base && !hasCommit(git,state.base) && !state.origins?.length)throw missingBase(state);
  return head;
}

function ensureBase(cwd:string,git:Git,state:GitState,localOnly:boolean){
  const {base}=state;
  if(!base || hasCommit(git,base))return;
  if(localOnly)throw missingBase(state);
  for(const origin of state.origins??[]){
    // Never run arbitrary remote helpers or use the sender's credentials.
    const protocol=new URL(origin).protocol.slice(0,-1);
    const fetch=repository(cwd,{GIT_ALLOW_PROTOCOL:protocol,
      GIT_SSH_COMMAND:'ssh -F none -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=8'});
    optional(fetch,'-c','http.followRedirects=false','-c','http.extraHeader=','-c','credential.helper=','fetch','--no-tags',
      '--no-write-fetch-head','--no-recurse-submodules','--',origin,base);
    if(hasCommit(git,base))return;
  }
  throw missingBase(state);
}

// read-tree may overwrite ignored files. Check new paths and each parent
// explicitly, without following symlinks in the receiver's checkout.
function guardAdditions(cwd:string,git:Git,from:string,to:string,checkNames=false){
  const args=['diff-tree','--no-renames','--diff-filter=A','-r','--name-only','-z',from,to];
  const additions=(checkNames?git.strictText(...args):git(...args)).split('\0').filter(Boolean);
  for(const file of additions){
    let path=cwd;
    for(const part of file.split('/')){
      path=join(path,part);
      const entry=lstatSync(path,{throwIfNoEntry:false});
      if(!entry)break;
      if(!entry.isDirectory() || path===join(cwd,file))
        throw new Error('Git restore would overwrite an existing file. Use -d <new-dir>.');
    }
  }
  if(checkNames)assertProjectNamesFit(cwd,additions);
}

function guardGitWrites(cwd:string,git:Git,from:string,to:string){
  const changed=git.strictText('diff-tree','--no-commit-id','--no-renames','-r','--name-only','-z',from,to).split('\0').filter(Boolean);
  const checked=new Set<string>();
  for(const path of changed){
    let directory=cwd;
    for(const part of path.split('/').slice(0,-1)){
      const next=join(directory,part),entry=lstatSync(next,{throwIfNoEntry:false});
      if(!entry)break;
      if(!entry.isDirectory())throw new Error('Git restore requires a real project directory. Use -d <new-dir>.');
      directory=next;
    }
    if(checked.has(directory))continue;
    try{accessSync(directory,constants.W_OK|constants.X_OK);}
    catch(error){
      if(['EACCES','EPERM','EROFS'].includes((error as NodeJS.ErrnoException).code??''))
        throw new Error('Git restore would write to a project directory that is not writable. Use -d <new-dir>.');
      throw error;
    }
    checked.add(directory);
  }
}

function guardGitTreeNames(git:Git,workspace:string,trees:readonly string[]){
  for(const tree of new Set(trees)){
    const names=git.strictText('ls-tree','-r','--name-only','-z',tree);
    assertProjectNamesFit(workspace,names.split('\0').filter(Boolean));
  }
}

function guardGitFilters(cwd:string,source:string,staging:string,env:NodeJS.ProcessEnv,old:string,ends:readonly string[]){
  const receivingGit=repository(cwd);
  const drivers=new Set(filterKeys(receivingGit).map(key=>key.slice(7,key.lastIndexOf('.'))));
  const sourceGit=repository(source,env),trees=[...new Set(ends.filter(tree=>tree!==old))];
  const reject=()=>{throw new Error('Git restore would change a filter-managed path. Use -d <new-dir>.');};
  const names=(value:string)=>value.split('\0').filter(Boolean);
  const touched=new Set(trees.flatMap(tree=>names(sourceGit.strictText('diff-tree','--no-commit-id','--no-renames','-r','--name-only','-z',old,tree))));
  if(!touched.size)return;
  const custom=gitConfig(receivingGit,'--path','--get','core.attributesFile').split('\0')[0];
  if(custom){
    const path=resolve(cwd,custom),physical=physicalPath(path);
    for(const name of touched){
      const changed=resolve(cwd,name);
      if(inside(changed,path)||inside(physicalPath(changed),physical))reject();
    }
  }
  const attributePaths=[...touched].filter(path=>basename(path).toLowerCase()==='.gitattributes');
  if(attributePaths.some(path=>basename(path)!=='.gitattributes'))reject();
  const paths=attributePaths.length?new Set([...touched,...[old,...trees].flatMap(tree=>names(sourceGit.strictText('ls-tree','-r','--name-only','-z',tree)))]):touched;
  const input=[...paths].join('\0')+'\0';
  const attributes=(git:Git,cached=false)=>{
    const fields=git.strictText('check-attr',...(cached?['--cached']:[]),'-z','--stdin','filter').split('\0');
    const managed=new Map<string,string>();
    for(let i=0;i+2<fields.length;i+=3){
      const value=fields[i+2];
      if((value!=='unset'&&value!=='unspecified')||drivers.has(value))managed.set(fields[i],value);
    }
    return managed;
  };
  const live=repository(cwd,{},false,input),baseline=attributes(live,true),worktree=attributes(live);
  for(const path of touched)if(baseline.has(path)||worktree.has(path))reject();
  if(!attributePaths.length)return;
  // Read the future index in the receiver repository so local attributes still apply.
  const scratch={...env,GIT_INDEX_FILE:join(staging,'attributes-index'),
    GIT_OBJECT_DIRECTORY:resolve(source,sourceGit('rev-parse','--git-path','objects'))};
  const index=repository(cwd,scratch),prospective=repository(cwd,scratch,false,input);
  for(const tree of trees){
    index('read-tree',tree);
    const managed=attributes(prospective,true);
    for(const path of paths)if(touched.has(path)?managed.has(path):managed.get(path)!==baseline.get(path)||managed.get(path)!==worktree.get(path))reject();
  }
}

type GitRestoreSource=Parameters<typeof restoreTree>[0];

function buildGitRestoreTrees(store:GitRestoreSource,image:Image,staging:string,workspace:string,previous:string|undefined,
  localOnly:boolean,observedBase?:string,env:NodeJS.ProcessEnv={},isolatedOverlay=false,exactNames=isolatedOverlay){
  const state=image.gitState!,{head,format,base}=state;
  const data=join(staging,'git-state'),files=join(staging,'git-files');
  restoreTree(store,image.git!,data,[],undefined,{sourceOS:image.platform?.os});

  const file=(name:string)=>{
    const path=join(data,name);
    if(!lstatSync(path).isFile())throw new Error('Invalid Git payload');
    return path;
  };
  const git=repository(workspace,env);
  // Old v1 snapshots had no origins field and supplied their own base.
  if(base && !state.origins && !hasCommit(git,base))git('bundle','unbundle',file('base.bundle'));
  if(base && observedBase && !hasCommit(git,base)){
    const layout=workspaceGit(observedBase);
    if(!layout||layout.root!==realpathSync(observedBase)||!hasCommit(repository(observedBase),base))throw missingBase(state);
    const temporary=mkdtempSync(join(staging,'observed-base-'));
    try{
      const reader=repository(temporary,{GIT_ALTERNATE_OBJECT_DIRECTORIES:join(layout.common,'objects')});
      reader('init','-q','--bare','--template=','--object-format='+format);
      reader('update-ref','refs/heads/base',base);
      const bundle=join(temporary,'base.bundle');
      reader('bundle','create',bundle,'refs/heads/base');
      git('bundle','unbundle',bundle);
    }finally{rmSync(temporary,{recursive:true,force:true});}
  }
  ensureBase(workspace,git,state,localOnly);
  if(head && head!==base && !hasCommit(git,head))git('bundle','unbundle',file('local.bundle'));
  if(head && !hasCommit(git,head))throw new Error('Missing Git delta tip');
  if(head && base && optional(git,'merge-base','--is-ancestor',base,head)===undefined)
    throw new Error('Git delta does not descend from its base');
  restoreTree(store,image.workspace,files,[],undefined,{sourceOS:image.platform?.os});
  const old=previous??git('hash-object','-w','-t','tree','--stdin');
  const scratch={...env,GIT_INDEX_FILE:join(staging,'git-index')};
  const exact=exactNames?['-c','core.ignoreCase=false']:[];
  const runIndex=repository(workspace,scratch),index=(...args:string[])=>runIndex(...exact,...args);
  index('read-tree',head??old);
  const apply=(name:string)=>{
    const path=file(name);
    if(lstatSync(path).size)index('apply','--cached','--whitespace=nowarn',path);
  };
  apply('staged.patch');
  const staged=index('write-tree');
  if(state.origins)apply('unstaged.patch');
  const overlayRepo=isolatedOverlay?join(staging,'git-overlay'):undefined;
  if(overlayRepo){
    mkdirSync(overlayRepo);
    // The archive overlay must not invoke the receiving checkout's clean filters.
    repository(overlayRepo)('init','-q','--bare','--template=','--object-format='+format);
  }
  const overlay=repository(files,{...scratch,GIT_DIR:overlayRepo??git('rev-parse','--absolute-git-dir'),GIT_WORK_TREE:files,
    ...(overlayRepo?{GIT_OBJECT_DIRECTORY:resolve(workspace,git('rev-parse','--git-path','objects'))}:{})});
  overlay(...exact,'add','-f','--ignore-removal','--','.');
  return {old,staged,working:index('write-tree'),data,files,indexPath:scratch.GIT_INDEX_FILE,overlayRepo};
}

export function preflightGitRestore(store:GitRestoreSource,image:Image,existing:string|undefined,allowFetch=false,stagingParent?:string,observedBase?:string){
  const state=image.gitState!,previous=observedBase&&!existing?undefined:assertGitDestination(existing,state,allowFetch,true);
  if(!existing&&!observedBase&&state.base&&state.origins){
    // The explicitly authorized fetch is done only during restore, before checkout.
    if(stagingParent){
      assertTreeNamesFit(store,image.workspace,stagingParent);
      assertTreeNamesFit(store,image.git!,stagingParent);
    }
    return;
  }
  const objects=existing?resolve(existing,repository(existing)('rev-parse','--git-path','objects')):undefined;
  const staging=mkdtempSync(join(stagingParent??tmpdir(),'.capsule-git-admit-'));
  try{
    const workspace=join(staging,'repo');mkdirSync(workspace);
    // A private index alone still writes objects to the existing checkout.
    const env=objects?{GIT_ALTERNATE_OBJECT_DIRECTORIES:JSON.stringify(objects)}:{};
    const git=repository(workspace,env);
    git('init','-q','--template=','--object-format='+state.format);
    const {old,staged,working}=buildGitRestoreTrees(store,image,staging,workspace,previous,true,observedBase,env,false,true);
    if(existing){
      guardAdditions(existing,git,old,working,true);
      guardGitWrites(existing,git,old,working);
      guardGitFilters(existing,workspace,staging,env,old,[staged,working]);
    }else guardGitTreeNames(git,workspace,[staged,working]);
  }finally{rmSync(staging,{recursive:true,force:true});}
}

export function restoreGitState(store:GitRestoreSource,image:Image,staging:string,existing?:string,localOnly=false,observedBase?:string,isolatedOverlay=false){
  const state=image.gitState!,{head,branch,format}=state;
  const workspace=existing??join(staging,'workspace'),git=repository(workspace,{},!!existing&&isolatedOverlay);
  const previous=existing?assertGitDestination(existing,state,true,isolatedOverlay):undefined;
  if(!existing){
    mkdirSync(workspace);
    git('init','-q','--template=','--object-format='+format);
    if(branch){
      git('check-ref-format',branch);
      git('symbolic-ref','HEAD',branch);
    }
  }
  const {old,staged,working,data,files,indexPath,overlayRepo}=buildGitRestoreTrees(store,image,staging,workspace,previous,
    localOnly,observedBase,{},!!existing&&isolatedOverlay,isolatedOverlay);
  if(existing && assertGitDestination(existing,state,true,isolatedOverlay)!==previous)throw new Error('Git destination changed during restore');
  guardAdditions(workspace,git,old,working,!!existing&&isolatedOverlay);
  if(isolatedOverlay){
    if(existing){
      guardGitWrites(existing,git,old,working);
      guardGitFilters(existing,workspace,staging,{},old,[staged,working]);
    }else guardGitTreeNames(git,workspace,[staged,working]);
  }
  git('read-tree','-u','-m',old,working);
  const ref=branch??'HEAD';
  const changeHead=head && head!==previous;
  let advanced=false,stagedInstalled=false;
  const rollback=()=>{
    // Native application registration can fail after files were published.
    // Preserve any edits or index changes made while awaiting its response.
    if(currentHead(git)!==(advanced?head:previous) || branchRef(git)!==branch ||
       git('write-tree')!==(stagedInstalled?staged:working))
      throw new Error('Git destination changed during restore. Review the checkout before retrying.');
    const probe=mkdtempSync(join(tmpdir(),'capsule-rollback-'));
    try{
      const check=repository(workspace,{GIT_INDEX_FILE:join(probe,'index')},isolatedOverlay);
      check('read-tree',working);
      check('update-index','--refresh');
    }finally{rmSync(probe,{recursive:true,force:true});}
    guardAdditions(workspace,git,working,old);
    git('read-tree',working);
    git('update-index','--refresh');
    git('read-tree','-u','-m',working,old);
    if(advanced){
      if(previous)git('update-ref','--no-deref',ref,previous,head!);
      else git('update-ref','--no-deref','-d',ref,head!);
    }
  };
  try{
    git('read-tree',staged);
    stagedInstalled=true;
    if(changeHead){
      git('update-ref','--no-deref',ref,head,previous??'0'.repeat(head.length));
      advanced=true;
    }
    for(const path of [data,files,indexPath,overlayRepo])if(path)rmSync(path,{recursive:true,force:true});
  }catch(error){
    if(existing)rollback();
    throw error;
  }
  return rollback;
}
