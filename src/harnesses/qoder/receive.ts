import {createHash,randomUUID} from 'node:crypto';
import {accessSync,chmodSync,closeSync,constants,copyFileSync,cpSync,fstatSync,linkSync,lstatSync,mkdirSync,mkdtempSync,openSync,readdirSync,readFileSync,realpathSync,renameSync,rmdirSync,rmSync,unlinkSync,writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {basename,dirname,isAbsolute,join,relative,resolve} from 'node:path';
import {parseDocument,stringify} from 'yaml';
import {attachRoot,bootstrapResources,checkOverlayPlan,checkOverlayWrites,planStagedOverlay,preflightOverlay} from '../../attach.ts';
import {claudeVisibility} from '../../claude-checkpoint.ts';
import {rewriteClaudeArchive} from '../../claude-transcript.ts';
import type {QoderLaunch} from '../../cli-paths.ts';
import {restoreViewMessages} from '../../convert-stream.ts';
import {desktopMessages} from '../../desktop-text.ts';
import {targetBuiltinTools,type ToolHandoff} from '../../dialect-stream.ts';
import type {LoadOptions} from '../../image.ts';
import {validateDistributionGraph,type AdmissionView,type IncomingAdmission} from '../../distribution.ts';
import {assertGitDestination,preflightGitRestore} from '../../git-state.ts';
import {qoderHostSupported,qoderVersion} from '../../harness-compatibility.ts';
import {packageRoot} from '../../integration-files.ts';
import {inside,relocate,scrubJson} from '../../paths.ts';
import {unansweredNote} from '../../save-boundary.ts';
import {assertStamp,fileBuffers,jsonLines,rowsFromFile,stamp,verifiedObjectBuffers,type SourceStamp} from '../../session-io.ts';
import {executable} from '../../host-locations.ts';
import {parseQoderSuccessor,projectQoderHistory,qoderCodexFrameCounts,qoderProfilePath,qoderProjectKey,qoderSuccessorRecord,rebindQoderMessage} from './adapter.ts';
import {qoderHistoryBoundary,scanQoderTranscript} from './format.ts';
import {DatabaseSync} from '../../sqlite.ts';
import type {Store} from '../../store.ts';
import type {Harness,Image,Json,RecordValue,TreeNode} from '../../types.ts';
import {physicalPath} from '../../receiving-project.ts';
import {workspaceRestoreMappings} from '../../tool-paths.ts';
import {assertTreeNamesFit,restoreTree} from '../../tree.ts';
import {harnessHome} from '../catalog.ts';

export function assertQoderWorkspaceTarget(workspace:string):string {
  const physical=physicalPath(workspace);
  qoderProjectKey(physical);
  if([harnessHome('qoder'),harnessHome('qoder',{})].map(physicalPath).some(root=>
    inside(root,physical)||inside(physical,root)))throw new Error('Keep the target workspace separate from existing Qoder profiles.');
  return physical;
}

export function assertQoderResumeScope():void {
  if(!qoderHostSupported())
    throw new Error('Qoder CLI '+qoderVersion+' resume is supported only on Linux or Apple Silicon macOS.');
}

export function assertQoderDestinationUnused(destination:string):void {
  if(lstatSync(resolve(destination),{throwIfNoEntry:false}))throw new Error('Destination already exists');
}

function assertQoderImageScope(image:Image):void {
  assertQoderResumeScope();
  const darwin=process.platform==='darwin';
  if(!isAbsolute(image.cwd)||image.platform?.os!==process.platform||darwin&&image.platform.arch!=='arm64'||
    image.harness==='qoder'&&image.harnessVersion!==qoderVersion)
    throw new Error('Qoder resume requires an admitted '+(darwin?'Apple Silicon macOS':'Linux')+' image (Qoder histories must be from CLI '+qoderVersion+').');
  if(image.git && !image.gitState)throw new Error('Qoder import does not restore raw Git metadata. Save with -w all or -w git.');
  if(image.artifacts||image.externalServices?.length)
    throw new Error('Qoder import does not restore host artifacts or external services.');
}

export function assertQoderDestination(storeRoot:string,sourceWorkspace:string,destination:string,options:LoadOptions={}) {
  if(options.desktop||options.attach&&options.qoderHere)throw new Error('Qoder resume requires one workspace destination.');
  const requested=resolve(destination);
  assertQoderDestinationUnused(requested);
  const into=physicalPath(requested);
  const home=harnessHome('qoder');
  const defaultHome=harnessHome('qoder',{});
  if([sourceWorkspace,storeRoot,home,defaultHome].map(physicalPath).some(path=>inside(path,into)||inside(into,path)))
    throw new Error('Keep the Qoder destination outside the original workspace, Capsule store and existing Qoder profiles.');
  const bound=options.attach??options.qoderHere;
  const workspace=options.sharedWorkspace?.cwd??(bound?attachRoot(bound,into,storeRoot):join(into,'workspace'));
  return {into,workspace:assertQoderWorkspaceTarget(workspace)};
}

function restoreParent(into:string):string {
  let parent=dirname(physicalPath(into));
  while(!lstatSync(parent,{throwIfNoEntry:false}))parent=dirname(parent);
  if(!lstatSync(parent).isDirectory())throw new Error('Restore state directory needs a directory parent');
  return parent;
}

export function admitQoderWorkspace(view:AdmissionView,image:Image,
  destination:{workspace?:string;project?:string;into:string;storeRoot:string},options:LoadOptions,receiver:Harness='qoder'):void {
  if(options.sharedWorkspace)return;
  const {workspace,project,into,storeRoot}=destination,policy=options.onConflict??'fail';
  const target=workspace&&options.attach?attachRoot(workspace,into,storeRoot):undefined;
  if(image.gitState&&!(target&&policy==='skip-workspace')){
    preflightGitRestore(view,image,workspace,!!options.fetchGitBase,restoreParent(into),options.observedGitBase);
    return;
  }
  if(image.gitState)assertGitDestination(workspace,image.gitState,true,true);
  if(!target&&workspace)return;
  const parent=restoreParent(into);
  if(!target){
    for(const tree of [image.workspace,image.git,receiver==='qoder'?undefined:image.resources])if(tree)assertTreeNamesFit(view,tree,parent);
    if(project){
      const projectParent=restoreParent(project);
      if(projectParent!==parent)assertTreeNamesFit(view,image.workspace,projectParent);
    }
    return;
  }
  checkOverlayWrites(target,[],parent);
  for(const [directory,label] of [[target,'project'],[parent,'state directory parent']]){
    try{accessSync(directory,constants.W_OK|constants.X_OK);}
    catch(error){
      if(['EACCES','EPERM','EROFS'].includes((error as NodeJS.ErrnoException).code??''))
        throw new Error('Attach '+label+' is not writable');
      throw error;
    }
  }
  if(policy!=='skip-workspace'&&receiver==='qoder'){
    preflightOverlay(view,image.workspace,target,policy,parent);
    assertTreeNamesFit(view,image.workspace,parent);
    return;
  }
  // Preview on the sidecar's filesystem so name lookup agrees with installation.
  const preview=mkdtempSync(join(parent,'.capsule-setup-'));
  try{
    const source=join(preview,'workspace');
    restoreTree(view,image.workspace,source,[],[]);
    const resources=receiver!=='qoder'&&image.resources?join(preview,image.resourceRoot===image.cwd?'workspace':'resources'):undefined;
    if(resources&&resources!==source)restoreTree(view,image.resources!,resources,[],[]);
    const setup=bootstrapResources(resources,source,receiver,target,image.harness);
    const {ops}=planStagedOverlay(source,target,policy,setup);
    checkOverlayPlan(target,ops,parent);
  }finally{rmSync(preview,{recursive:true,force:true});}
}

function qoderRestorePlan(view:AdmissionView,storeRoot:string,image:Image,destination:string,options:LoadOptions) {
  assertQoderImageScope(image);
  if(options.activateResources&&(options.desktop||!image.resources))
    throw new Error('Resource activation requires a local Qoder restore with a resource pack.');
  const plan=assertQoderDestination(storeRoot,image.cwd,destination,options);
  if(options.fetchGitBase&&(options.attach||options.qoderHere||options.sharedWorkspace||!image.gitState?.origins?.length))
    throw new Error('Git base fetch requires a new Qoder workspace and an image with verified Git origins.');
  if(options.observedGitBase&&(image.harness!=='qoder'||qoderHistoryBoundary(view.json<RecordValue>(image.view.header))!=='observed-workspace'||
    image.derivedFrom||!image.gitState||options.attach||options.qoderHere||options.sharedWorkspace||options.fetchGitBase||options.observedGitBase!==image.cwd))
    throw new Error('A local Git base must belong to the freshly observed Qoder project.');
  admitQoderWorkspace(view,image,{into:plan.into,storeRoot,
    workspace:options.attach||options.qoderHere?plan.workspace:undefined},options);
  if(image.resources)assertTreeNamesFit(view,image.resources,restoreParent(plan.into));
  return plan;
}

export function admitQoderRestore(view:AdmissionView,storeRoot:string,image:Image,destination:string,options:LoadOptions) {
  const plan=qoderRestorePlan(view,storeRoot,image,destination,options);
  if(options.qoderProfile)inspectQoderProfile(options.qoderProfile,plan.into,plan.workspace,storeRoot);
  if(options.activateResources)preflightQoderResources(view,image,plan,options);
  const resources=join(plan.into,'resources');
  if(image.harness==='qoder'){
    const paths={sourceCwd:image.cwd,cwd:plan.workspace,
      resources:image.resources&&image.resourceRoot?{source:image.resourceRoot,target:resources}:undefined};
    for(const row of nativeHistoryRows(view,image)){
      if(row.type!=='active-leaf'&&row.type!=='system')rebindQoderMessage(row,paths);
    }
  }else{
    const header=view.json<RecordValue>(image.view.header);
    const mappings=workspaceRestoreMappings(image,plan.workspace,resources,header);
    const rows=prepareQoderProjection(view,image,plan.workspace,header,mappings,options).project(randomUUID(),[]);
    function* bytes(){for(const row of rows)yield Buffer.from(JSON.stringify(row)+'\n');}
    scanQoderTranscript(jsonLines(bytes()),{archive:true,allowUnanswered:true});
  }
  return plan;
}

export function qoderResumeDestination(store:Store,id:string,image:Image,destination:string,options:LoadOptions):string {
  validateDistributionGraph(store,id);
  return qoderRestorePlan(store,store.root,image,destination,options).into;
}

export function qoderTransferAdmission(storeRoot:string,destination:string,target:Harness|undefined,options:LoadOptions={}):IncomingAdmission|undefined {
  if(target && target!=='qoder')return;
  if(target==='qoder'){
    assertQoderResumeScope();
    assertQoderDestinationUnused(destination);
  }
  return (view,id)=>{
    const collection=view.collection(id);
    if(collection){
      if(target==='qoder'||collection.members.some(member=>member.harness==='qoder'))
        throw new Error('Qoder transfer restores require a single image. Select one session to restore.');
      return;
    }
    const image=view.image(id);
    if((target??image.harness)==='qoder')admitQoderRestore(view,storeRoot,image,destination,options);
  };
}

interface QoderPublication { home:string; bucket:string; session:string; sessionId:string; cwd:string; binary:string;
  selection:'current'|'separate'; dev:string; ino:string; projects?:{dev:string;ino:string};
  old?:{session:string;id:string;stamp:SourceStamp} }

function runDarwinPublication(target:Pick<QoderPublication,'home'|'dev'|'ino'|'projects'|'bucket'>,job?:[string,QoderPublication]){
  const {home,dev,ino,projects,bucket}=target;
  const result=spawnSync(join(packageRoot,'lib','workspace-stat-darwin'),[
    job?'--qoder-publish':'--qoder-preflight',home,dev,ino,projects?.dev??'-',projects?.ino??'-',bucket,job?.[1].old?'1':'0',
    process.execPath,join(packageRoot,'lib','native-io.js'),job?'--qoder-publication':'--qoder-publication-check',
  ],{input:job?JSON.stringify(job):'',encoding:'utf8',maxBuffer:32*1024,env:{LANG:'en_US.UTF-8',ELECTRON_RUN_AS_NODE:'1'}});
  if(result.error)throw result.error;
  if(result.signal)throw new Error('Darwin Qoder publication stopped ('+result.signal+').');
  if(result.status!==0)throw new Error(result.stderr.trim()||'Qoder profile publication failed.');
  if(!job&&result.stdout!=='qoder-publication-v1\n')throw new Error('Incompatible Darwin Qoder publication worker.');
}

export function qoderExecutable():string|undefined {
  const binary=executable('qoder')??executable('qodercli');
  return binary?resolve(binary):undefined;
}

function inspectQoderProfile(path:string,directory:string,workspace:string,storeRoot:string):Omit<QoderPublication,'session'|'sessionId'|'cwd'|'old'> {
  assertQoderResumeScope();
  const selection=path==='current'?'current':'separate';
  const home=resolve(selection==='current'?harnessHome('qoder'):path),stat=lstatSync(home,{bigint:true,throwIfNoEntry:false});
  if(!stat?.isDirectory()||realpathSync(home)!==home||Number(stat.uid)!==process.getuid?.()||(stat.mode&0o022n)!==0n)
    throw new Error('Choose an existing, private Qoder profile without symlink traversal.');
  const overlaps=(paths:string[])=>paths.map(physicalPath).some(root=>inside(root,home)||inside(home,root));
  if(overlaps([directory,workspace,storeRoot]))throw new Error('Keep the Qoder profile separate from the store and workspace.');
  if(selection==='separate' && overlaps([harnessHome('qoder'),harnessHome('qoder',{})]))
    throw new Error('Choose a profile separate from the active and default profiles, or pass --qoder-profile current explicitly.');
  const projects=lstatSync(join(home,'projects'),{bigint:true,throwIfNoEntry:false});
  if(projects?(!projects.isDirectory()||projects.uid!==stat.uid||(projects.mode&0o022n)!==0n):selection==='separate')
    throw new Error('Expected a private Qoder projects directory.');
  const bucket=qoderProjectKey(workspace);
  const project=lstatSync(join(home,'projects',bucket),{bigint:true,throwIfNoEntry:false});
  if(project&&(!project.isDirectory()||project.uid!==stat.uid||(project.mode&0o022n)!==0n))
    throw new Error('Expected a private Qoder project directory.');
  const binary=qoderExecutable();
  if(!binary)throw new Error('Qoder CLI '+qoderVersion+' must be available on PATH for file publication.');
  const scratch=mkdtempSync(join(tmpdir(),'capsule-qoder-version-'));
  try{
    const checked=spawnSync(binary,['--version'],{encoding:'utf8',cwd:scratch,timeout:4000,maxBuffer:32768,
      env:{PATH:process.env.PATH,LANG:'C.UTF-8',HOME:scratch,TMPDIR:scratch,XDG_CONFIG_HOME:scratch,QODER_CONFIG_DIR:scratch}});
    const version=(checked.stdout??'').match(/\b\d+\.\d+\.\d+(?:[-+][\w.-]+)?\b/)?.[0];
    if(checked.status!==0||version!==qoderVersion)throw new Error('Qoder file publication requires CLI '+qoderVersion+'.');
  }finally{rmSync(scratch,{recursive:true,force:true});}
  const profile={home,bucket,binary,selection,dev:String(stat.dev),ino:String(stat.ino),
    ...(projects?{projects:{dev:String(projects.dev),ino:String(projects.ino)}}:{})} satisfies Omit<QoderPublication,'session'|'sessionId'|'cwd'|'old'>;
  if(process.platform==='darwin')runDarwinPublication(profile);
  else {
    const destination=project?join(home,'projects',bucket):projects?join(home,'projects'):home;
    try{accessSync(destination,constants.W_OK|constants.X_OK);}
    catch{throw new Error('Qoder publication directory is not writable.');}
  }
  return profile;
}

export function planQoderPublication(path:string,directory:string,workspace:string,storeRoot:string,sessionId:string):QoderPublication {
  const profile=inspectQoderProfile(path,directory,workspace,storeRoot);
  return {...profile,session:join(profile.home,'projects',profile.bucket,sessionId+'.jsonl'),sessionId,cwd:workspace};
}

export function planQoderSupersession(target:QoderPublication,store:Store,image:Image,sourceId:string):void {
  if(image.harness!=='qoder'||target.cwd!==image.cwd||!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(sourceId)||
    image.derivedFrom||image.workflow)throw new Error('A predecessor requires an original Qoder image for this exact workspace.');
  const session=join(dirname(target.session),sourceId+'.jsonl');
  if(!lstatSync(session,{throwIfNoEntry:false})?.isFile()||realpathSync(session)!==session)
    throw new Error('The original Qoder session must exist in the chosen profile without symlink traversal.');
  const oldStamp=stamp(session),oldHash=createHash('sha256'),imageHash=createHash('sha256');
  const observe=(hash:ReturnType<typeof createHash>)=>(row:RecordValue)=>hash.update(JSON.stringify(scrubJson(row).value)+'\n');
  const source=scanQoderTranscript(rowsFromFile(session),{identity:identity=>{
    if(identity.id!==sourceId||identity.cwd!==target.cwd)throw new Error('Qoder predecessor identity does not match.');
  },native:observe(oldHash)});
  function* bytes(){for(const id of image.native)yield* verifiedObjectBuffers(store.objectPath(id),id);}
  scanQoderTranscript(jsonLines(bytes()),{archive:true,native:observe(imageHash)});
  assertStamp(session,oldStamp);
  if(source.partial||!source.businessTurns||oldHash.digest('hex')!==imageHash.digest('hex'))
    throw new Error('Qoder predecessor must be closed and unchanged since the original save.');
  target.old={session,id:sourceId,stamp:oldStamp};
}

function withSuccessorLock(bucket:string,publish:()=>void){
  const fd=openSync(join(bucket,'.capsule-successor-lock.sqlite'),constants.O_RDWR|constants.O_CREAT|constants.O_NOFOLLOW|constants.O_NONBLOCK,0o600);
  try{
    const stat=fstatSync(fd);
    if(!stat.isFile()||stat.uid!==process.getuid?.()||(stat.mode&0o077)!==0||stat.nlink!==1)
      throw new Error('Expected a private Capsule successor lock.');
    const db=new DatabaseSync('/proc/self/fd/'+fd);
    try{
      try{db.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE');}
      catch{throw new Error('Cannot lock Qoder successor publication for this workspace.');}
      publish();
    }finally{db.close();}
  }finally{closeSync(fd);}
}

function staleQoderSuccessor(path:string,old:NonNullable<QoderPublication['old']>){
  const current=lstatSync(path,{bigint:true,throwIfNoEntry:false});
  if(!current)return;
  const invalid=()=>new Error('The existing Qoder successor marker cannot be verified.');
  if(!current.isFile()||Number(current.uid)!==process.getuid?.()||(current.mode&0o022n)!==0n||current.size>16384n)throw invalid();
  const before=stamp(path),fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  let link;
  try{
    const opened=fstatSync(fd,{bigint:true});
    if(opened.dev!==current.dev||opened.ino!==current.ino||opened.size!==current.size)throw invalid();
    try{link=parseQoderSuccessor(readFileSync(fd,'utf8'),old.id,old.stamp);}catch{throw invalid();}
  }finally{closeSync(fd);}
  if(!link)throw invalid();
  assertStamp(path,before);
  const session=join(dirname(path),link.target+'.jsonl');
  if(lstatSync(session,{throwIfNoEntry:false}))throw new Error('A Qoder successor already exists for this session.');
  return {stamp:before,session};
}

function publishToBucket(source:string,target:QoderPublication,dest:string,verify:()=>void,lock:(publish:()=>void)=>void){
  verify();
  const temporary=mkdtempSync(join(dest,'.capsule-'));
  const staged=join(temporary,'session'),replacement=join(temporary,'successor');
  try{
    copyFileSync(source,staged,constants.COPYFILE_EXCL);
    chmodSync(staged,0o600);
    const identity=scanQoderTranscript(rowsFromFile(staged),{archive:true,allowUnanswered:true});
    if(identity.id!==target.sessionId||identity.cwd!==target.cwd)throw new Error('Qoder publication identity does not match its recovery.');
    const session=join(dest,basename(target.session)),predecessor=target.old;
    if(!predecessor){verify();linkSync(staged,session);return;}
    const old=join(dest,basename(predecessor.session)),record=qoderSuccessorRecord(old);
    const hash=createHash('sha256');for(const bytes of fileBuffers(staged))hash.update(bytes);
    const stagedStat=lstatSync(staged,{bigint:true});
    writeFileSync(replacement,JSON.stringify({version:1,source:predecessor.id,target:target.sessionId,sourceStamp:predecessor.stamp,
      targetBytes:Number(stagedStat.size),targetHash:hash.digest('hex'),businessTurns:identity.businessTurns})+'\n',{flag:'wx',mode:0o600});
    lock(()=>{
      verify();
      assertStamp(old,predecessor.stamp);
      const stale=staleQoderSuccessor(record,predecessor);
      linkSync(staged,session);
      try{
        assertStamp(old,predecessor.stamp);
        if(stale){
          assertStamp(record,stale.stamp);
          if(lstatSync(stale.session,{throwIfNoEntry:false}))throw new Error('A Qoder successor already exists for this session.');
          renameSync(replacement,record);
        }else linkSync(replacement,record);
      }catch(error){
        const current=lstatSync(session,{bigint:true,throwIfNoEntry:false});
        if(current?.dev===stagedStat.dev&&current.ino===stagedStat.ino&&current.size===stagedStat.size&&current.mtimeNs===stagedStat.mtimeNs)
          unlinkSync(session);
        throw error;
      }
    });
  }finally{
    // A late staging cleanup failure cannot roll back a published session or replace its original error.
    for(const path of [staged,replacement])try{unlinkSync(path);}catch{}
    try{rmdirSync(temporary);}catch{}
  }
}

// Darwin pins the working directory with fchdir; resolving children against an absolute path would lose that anchor.
export function publishPinnedQoderSession(source:string,target:QoderPublication):void {
  if(process.platform!=='darwin'||!qoderHostSupported())throw new Error('Qoder publication worker requires Apple Silicon macOS.');
  publishToBucket(source,target,'.',()=>{
    if(realpathSync.native('.')!==dirname(target.session))throw new Error('Qoder project bucket changed before publication.');
  },publish=>publish());
}

export function publishQoderSession(source:string,target:QoderPublication):void {
  if(process.platform==='darwin')return runDarwinPublication(target,[resolve(source),target]);
  const handles:number[]=[];
  const fdPath=(fd:number)=>'/proc/self/fd/'+fd;
  const openDirectory=(path:string)=>{
    const fd=openSync(path,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
    handles.push(fd);
    const s=fstatSync(fd);
    if(s.uid!==process.getuid?.()||(s.mode&0o022)!==0)throw new Error('Qoder profile path is not private.');
    return fd;
  };
  try{
    const root=openDirectory(target.home),stat=fstatSync(root,{bigint:true});
    if(String(stat.dev)!==target.dev||String(stat.ino)!==target.ino||realpathSync(fdPath(root))!==target.home)
      throw new Error('Qoder profile changed before publication.');
    const projectsPath=join(fdPath(root),'projects');
    if(!target.projects)mkdirSync(projectsPath,{mode:0o700});
    const projects=openDirectory(projectsPath),projectsStat=fstatSync(projects,{bigint:true});
    if(target.projects && (String(projectsStat.dev)!==target.projects.dev||String(projectsStat.ino)!==target.projects.ino))
      throw new Error('Qoder projects directory changed before publication.');
    const bucket=join(fdPath(projects),target.bucket);
    if(!lstatSync(bucket,{throwIfNoEntry:false}))mkdirSync(bucket,{mode:0o700});
    const dest=fdPath(openDirectory(bucket));
    publishToBucket(source,target,dest,()=>{
      if(realpathSync(dest)!==dirname(target.session))throw new Error('Qoder project bucket changed before publication.');
    },publish=>withSuccessorLock(dest,publish));
  }finally{for(const fd of handles.reverse())closeSync(fd);}
}

export function qoderResumeHome(directory:string):string{return join(directory,qoderProfilePath);}

function skillDocument(file:string,name:string){
  const stat=lstatSync(file);
  if(!stat.isFile()||stat.size>1024*1024)throw new Error('Invalid Qoder skill entry: '+name);
  const text=readFileSync(file,'utf8');
  const match=/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if(!match)throw new Error('Qoder skill requires YAML frontmatter: '+name);
  const doc=parseDocument(match[1]);
  if(doc.errors.length||doc.warnings.length)throw new Error('Invalid Qoder skill frontmatter: '+name);
  const meta=doc.toJS({maxAliasCount:0});
  if(!object(meta)||meta.name!==name||typeof meta.description!=='string'||!meta.description.trim()||
    meta.description.length>1024||/[\r\n]/.test(meta.description)||
    [meta['user-invocable'],meta.user_invocable,meta.userInvocable].some(value=>value!==undefined&&value!==true))
    throw new Error('Expected a named, user-invocable skill with a single-line description: '+name);
  return '---\n'+stringify({name,description:meta.description,'disable-model-invocation':true})+'---\n'+text.slice(match[0].length);
}

function assertSkillFiles(root:string){
  const directories=[root];
  while(directories.length){
    const dir=directories.pop()!;
    for(const entry of readdirSync(dir,{withFileTypes:true})){
      if(entry.isDirectory())directories.push(join(dir,entry.name));
      else if(!entry.isFile())throw new Error('Qoder resource activation does not follow skill symlinks or special files.');
    }
  }
}

const invalidInstruction='Qoder activation requires a regular, bounded instruction file.';

function qoderInstructionPaths(source:Harness){
  return ['workspace/AGENTS.md','resources/AGENTS.md',...(source==='claude'?['workspace/CLAUDE.md','resources/CLAUDE.md']:[])];
}

function qoderResourceInstruction(staging:string,source:Harness,includeWorkspace:boolean):string|undefined {
  for(const candidate of qoderInstructionPaths(source)){
    if(!includeWorkspace&&candidate.startsWith('workspace/'))continue;
    const path=join(staging,candidate),stat=lstatSync(path,{throwIfNoEntry:false});
    if(!stat)continue;
    if(!stat.isFile()||stat.size>1024*1024)throw new Error(invalidInstruction);
    return path;
  }
}

function* qoderResourceSkills(resources:string){
  const directory=join(resources,'skills'),stat=lstatSync(directory,{throwIfNoEntry:false});
  if(!stat)return;
  if(!stat.isDirectory())throw new Error('Qoder resource activation requires a regular skills directory.');
  for(const entry of readdirSync(directory,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
    if(!entry.isDirectory())continue;
    const name=entry.name,pack=join(directory,name),entrypoint=join(pack,'SKILL.md');
    if(!lstatSync(entrypoint,{throwIfNoEntry:false})||name==='cap'||name==='capsule')continue;
    if(!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name))throw new Error('Invalid Qoder skill name: '+name);
    const text=skillDocument(entrypoint,name);
    assertSkillFiles(pack);
    yield {name,pack,text};
  }
}

function preflightQoderResources(view:AdmissionView,image:Image,plan:{into:string;workspace:string},options:LoadOptions){
  const preview=mkdtempSync(join(tmpdir(),'capsule-qoder-resources-'));
  try{
    const resources=join(preview,'resources');
    const mappings=workspaceRestoreMappings(image,plan.workspace,join(plan.into,'resources'),view.json<RecordValue>(image.view.header));
    restoreTree(view,image.resources!,resources,mappings,[]);
    const readsWorkspace=!options.attach&&!options.qoderHere&&!options.sharedWorkspace;
    if(readsWorkspace&&!image.gitState){
      const entries=view.json<TreeNode>(image.workspace).entries;
      for(const candidate of qoderInstructionPaths(image.harness)){
        if(candidate.startsWith('resources/')){
          if(lstatSync(join(preview,candidate),{throwIfNoEntry:false}))break;
          continue;
        }
        const name=basename(candidate),entry=entries.find(item=>item.name===name);
        if(!entry)continue;
        if(entry.kind!=='file')throw new Error(invalidInstruction);
        restoreTree(view,image.workspace,join(preview,'workspace'),image.workflow?mappings:[],[],{omit:path=>path!==name});
        break;
      }
    }
    // A Git checkout may supply a higher-priority instruction than the resource pack.
    if(!readsWorkspace||!image.gitState)qoderResourceInstruction(preview,image.harness,readsWorkspace);
    const skills=qoderResourceSkills(resources);
    while(!skills.next().done){}
  }finally{rmSync(preview,{recursive:true,force:true});}
}

export function activateQoderResources(staging:string,source:Harness,includeWorkspace:boolean,profileSession?:string) {
  const root=profileSession?join(staging,'qoder-launch'):qoderResumeHome(staging);
  const plugin=profileSession?join(root,'plugin'):root;
  const installed:string[]=[],launch:QoderLaunch={};
  const instruction=qoderResourceInstruction(staging,source,includeWorkspace);
  if(instruction){
    mkdirSync(root,{recursive:true,mode:0o700});
    const target=join(root,'AGENTS.md');
    copyFileSync(instruction,target,constants.COPYFILE_EXCL);chmodSync(target,0o600);
    installed.push(relative(staging,target));
    if(profileSession)launch.instructions=relative(staging,target);
  }
  let hasSkills=false;
  for(const {name,pack,text} of qoderResourceSkills(join(staging,'resources'))){
    const target=join(plugin,'skills',name);
    mkdirSync(dirname(target),{recursive:true,mode:0o700});
    mkdirSync(target,{mode:0o700});
    for(const child of readdirSync(pack))if(child!=='SKILL.md')
      cpSync(join(pack,child),join(target,child),{recursive:true,errorOnExist:true,force:false,verbatimSymlinks:true});
    writeFileSync(join(target,'SKILL.md'),text,{mode:0o600,flag:'wx'});
    installed.push(relative(staging,target));hasSkills=true;
  }
  if(hasSkills){
    const settings=join(root,'settings.json');
    writeFileSync(settings,JSON.stringify({skills:{disableShellExecution:true}})+'\n',{mode:0o600,flag:'wx'});
    if(profileSession){
      const metadata=join(plugin,'.qoder-plugin');mkdirSync(metadata,{mode:0o700});
      writeFileSync(join(metadata,'plugin.json'),JSON.stringify({name:'capsule-'+profileSession.slice(0,8),version:'1.0.0'})+'\n',
        {mode:0o600,flag:'wx'});
      launch.plugin=relative(staging,plugin);launch.settings=relative(staging,settings);
    }
  }
  return {installed,launch:profileSession?launch:undefined};
}

export function prepareQoderProjection(view:AdmissionView,image:Image,workspace:string,header:RecordValue,mappings:[string,string][],options:LoadOptions){
  const stored=()=>restoreViewMessages(view,image,mappings,true,true);
  const display=image.harness==='claude'?claudeVisibility(()=>rewriteClaudeArchive(nativeHistoryRows(view,image),row=>row),stored,header):undefined;
  const messages=()=>desktopMessages(display?display(stored()):stored());
  const environment=header.agentGoEnvironment as RecordValue|undefined;
  const provenance=(relocate(header,mappings) as RecordValue).agentGoToolDialect as RecordValue|undefined;
  if(provenance&&(provenance.version!==1||provenance.harness!==image.harness))throw new Error('Invalid captured tool dialect provenance');
  const builtins=provenance?.provenance!=='schema-inferred'&&Array.isArray(provenance?.builtins)?provenance.builtins.map(String):undefined;
  const custom=Array.isArray(provenance?.custom)?provenance.custom.map(String):undefined;
  const sourceHome=environment?.version===1&&typeof environment.home==='string'?environment.home:undefined;
  const availableTargetTools=options.availableTargetTools&&targetBuiltinTools('qoder',options.availableTargetTools);
  return {messages,project(sessionId:string,changes:string[],handoff?:ToolHandoff){
    return projectQoderHistory(messages(),workspace,sessionId,image.harness,changes,handoff,builtins,custom,{
      allowQuestion:image.workspaceMode==='none'&&image.notes.includes(unansweredNote),
      codexShellFrames:image.harness==='codex'&&options.rewriteBuiltins!==false?qoderCodexFrameCounts(messages()):undefined,
      sourceCwd:image.cwd,sourceHome,pathMappings:mappings,rewriteBuiltins:options.rewriteBuiltins,
      availableTargetTools,sourceArchive:'view.json',
    });
  }};
}

function nativeHistoryRows(view:Pick<AdmissionView,'objectPath'>,image:Image){
  function* bytes(){for(const id of image.native)yield* verifiedObjectBuffers(view.objectPath(id),id);}
  return jsonLines(bytes());
}

function object(value:unknown):value is RecordValue {
  return !!value && typeof value==='object' && !Array.isArray(value);
}
