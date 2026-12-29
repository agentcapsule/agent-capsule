import {publishDirectory} from './host-fs.ts';
import {receiveT3,reusableT3Directory} from './harnesses/t3code/receiver.ts';
import {t3Provider} from './harnesses/t3code/target.ts';
import {harnessHome} from './harnesses/catalog.ts';
import {piSessionDirectory} from './harnesses/pi/session-dir.ts';
import {admitQoderRestore,admitQoderWorkspace,assertQoderResumeScope} from './harnesses/qoder/receive.ts';
import {attachRoot} from './attach.ts';
import {homedir} from 'node:os';
import {progress} from './progress.ts';
import {getReceiver} from './harnesses/registry.ts';
import {submitDshImport,importReceipt,dshReceiptPath,dshImportRoute,type DshReceipt,type DshProfile} from './dsh-inbox.ts';
import {constants,copyFileSync,cpSync,linkSync,lstatSync,mkdirSync,mkdtempSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {basename,dirname,join,resolve} from 'node:path';
import {withStoreActivity} from './store-activity.ts';
import {validateDistributionGraph,type AdmissionView} from './distribution.ts';
import {capsuleHome,restoreDestination} from './capsule-paths.ts';
import {resumeTarget} from './restore-receipt.ts';
import {roamTarget} from './harnesses/pi-roam/target.ts';
import {acknowledgement,enqueue,inbox} from '../integrations/pi-roam/inbox.ts';
import {rowsFromFile} from './session-io.ts';
import {assertGitDestination} from './git-state.ts';
import {load,type LoadOptions} from './image.ts';
import {inside} from './paths.ts';
import type {Store} from './store.ts';
import type {CollectionMember,Harness,TreeNode} from './types.ts';
import {canonicalDirectory,worktreeRoots} from './worktree-roots.ts';
import {windowsCodex,codexResumeArgs} from './host-locations.ts';
import {indexCodexSession} from './codex-index.ts';
import {isolatedCodexDestination} from './codex-rollout.ts';
import {registerRestoredHistory} from './restore-history.ts';
import {assertReceivingProject,assertReceivingProjectLocation,captureReceivingProject,receivingProject} from './receiving-project.ts';

// Copy on the receiver filesystem, then link without replacing any existing file.
// A failed or interrupted copy never appears in the receiver's session listing.
// NTFS file IDs can exceed Number.MAX_SAFE_INTEGER. Keep the exact identity
// through registration and rollback, as captureReceivingProject does.
interface PublishedIdentity {dev:bigint;ino:bigint}
interface PublishedTranscript extends PublishedIdentity {path:string}
function publishTranscript(source:string,destination:string,home:string):PublishedTranscript {
  mkdirSync(home,{recursive:true,mode:0o700});
  const tmp=mkdtempSync(join(home,'.capsule-import-'));
  try{
    const staged=join(tmp,'log');
    copyFileSync(source,staged,constants.COPYFILE_EXCL);
    mkdirSync(dirname(destination),{recursive:true,mode:0o700});
    if(!inside(realpathSync(home),realpathSync(dirname(destination))))throw new Error('Native transcript destination escapes receiver home');
    linkSync(staged,destination);
    const stat=lstatSync(destination,{bigint:true});return {path:destination,dev:stat.dev,ino:stat.ino};
  }finally{rmSync(tmp,{recursive:true,force:true});}
}

export interface DshDirectRequest {
  profile?:DshProfile;
  workspace:string;
  session:string;
  sessionId:string;
  cross:boolean;
  submittedAt:number;
}
export type RegisterDsh = (request:DshDirectRequest)=>Promise<DshReceipt>;

export interface DesktopOptions extends LoadOptions {
  registerDsh?:RegisterDsh;
  dshProfile?:DshProfile;
  waitForDshReceipt?:boolean;
  liveHandoff?:boolean;
  recoveryDirectory?:string;
}

function desktopRecoveryDirectory(selector:string,into?:string,attach?:string){
  return attach&&into?resolve(into):restoreDestination(selector);
}

function assertDesktopBinding(captured:string,project:string,into?:string,here=false,attach?:string){
  if(!into&&!attach&&!here&&!worktreeRoots(project).has(canonicalDirectory(captured)??''))
    throw new Error('The capsule belongs to another project. Use --here to bind this directory, or --into an unused directory.');
}

export async function desktopRestore(store:Store,selector:string,harness:Harness|undefined,project:string,
  into:string|undefined,here:boolean,options:DesktopOptions={}) {
  const id=store.resolve(selector),image=store.image(id),requested=harness??image.harness;
  if(requested==='qoder')return load(store,id,into??restoreDestination(id,requested),requested,{...options,
    qoderHere:options.qoderHere??(here&&!options.attach&&!options.sharedWorkspace?project:undefined)});
  assertDesktopBinding(image.cwd,project,into,here,options.attach);
  const publish=()=>publishNative(store,id,selector,requested,project,into,options);
  return requested==='t3code'?receiveT3(store,id,options.attach??into??project,options,publish):publish();
}

function desktopWorkspace(project:string,into:string|undefined,attached:string|undefined,hasGitState:boolean){
  const existing=into && !attached ? lstatSync(resolve(into),{throwIfNoEntry:false}) : undefined;
  const clone=existing?.isDirectory() && hasGitState ? into : undefined;
  if(existing && !clone)throw new Error('Destination already exists');
  const newProject=!!into && !attached && !clone;
  const cwd=newProject?resolve(realpathSync(dirname(resolve(into!))),basename(resolve(into!))):realpathSync(clone??attached??project);
  return {cwd,newProject};
}

async function publishNative(store:Store,id:string,selector:string,requested:Harness,project:string,into:string|undefined,options:DesktopOptions){
  const image=store.image(id);
  const host=requested==='t3code'?t3Provider(image.harness,options.t3Provider):requested;
  const receiver=getReceiver(host);
  const home=harnessHome(host);
  const roam=host==='pi-roam'?roamTarget(home):undefined;
  const sessionId=receiver.newId(),timestamp=new Date().toISOString();
  const attached=options.attach;
  const {cwd,newProject}=desktopWorkspace(project,into,attached,!!image.gitState);
  if(roam && [roam.config,roam.instance].some(root=>inside(root,cwd)||inside(cwd,root)))
    throw new Error('Choose a project separate from the Pi Roam instance');
  // Keep local settings for existing targets, before an overlay can edit them.
  let piDirectory=host==='pi' && !newProject
    ?piSessionDirectory(home,process.env,process.env.HOME??homedir(),cwd,options.sharedWorkspace?.created):undefined;
  const proof=newProject?undefined:captureReceivingProject(cwd,store.root);
  const verifyDestination=()=>{
    if(proof)return assertReceivingProject(proof,store.root);
    const target=receivingProject(cwd,store.root);
    if(target.existing||target.project!==cwd)throw new Error('Destination changed during restore');
  };
  if(newProject)verifyDestination();
  if(image.gitState && !options.sharedWorkspace)assertGitDestination(newProject?undefined:cwd,image.gitState,true,!!options.filterFreeGit);
  const directory=options.recoveryDirectory??desktopRecoveryDirectory(selector,into,options.attach);
  let undo:(()=>void)|undefined,commit:(()=>void)|undefined;
  const restored=load(store,id,directory,requested,{...options,desktop:{cwd,home,sessionId,keepWorkspace:!newProject&&!attached,timestamp,verifyDestination},
    onAttachRollback:(rollback,release)=>{undo=rollback;commit=release;}});
  let submitted=false;
  const published:PublishedTranscript[]=[];
  progress('publish');
  let workspaceInode:PublishedIdentity|undefined;
  try{
    verifyDestination();
    if(newProject){
      const staging=mkdtempSync(join(dirname(cwd),'.capsule-workspace-'));
      try{
        const workspace=join(staging,'project');
        const source=join(directory,'workspace');
        if(lstatSync(source).dev===lstatSync(staging).dev)renameSync(source,workspace);
        else cpSync(source,workspace,{recursive:true,verbatimSymlinks:true,preserveTimestamps:true,mode:constants.COPYFILE_FICLONE});
        verifyDestination();
        publishDirectory(workspace,cwd);
        workspaceInode=lstatSync(cwd,{bigint:true});
        rmSync(source,{recursive:true,force:true});
      }finally{rmSync(staging,{recursive:true,force:true});}
    }
    if(newProject && host==='pi')piDirectory=piSessionDirectory(home,process.env,process.env.HOME??homedir(),cwd,true);
    if(receiver.desktop.kind==='pi-roam'){
      progress('register');
      if(proof)assertReceivingProject(proof,store.root);
      else{
        const current=captureReceivingProject(cwd,store.root);
        if(current.dev!==String(workspaceInode?.dev)||current.ino!==String(workspaceInode?.ino))throw new Error('Pi Roam project changed');
      }
      const job=enqueue(inbox(capsuleHome(),roam!.instance),id,cwd,[...rowsFromFile(restored.session)]);
      submitted=true;commit?.();
      const registration=await acknowledgement(job);
      const result={...restored,sessionId:registration.sessionId??job.key,registration,registrationReceipt:job.receipt};
      writeFileSync(join(directory,'recovery.json'),JSON.stringify(result,null,2)+'\n',{mode:0o600});
      return result;
    }
    if(receiver.desktop.kind==='plugin'){
      progress('register');
      // The plugin can register and immediately continue before the submitter
      // receives its acknowledgement. Bind its archive identity first.
      registerRestoredHistory(restored);
      const cross=!!restored.handoff;
      let registration:DshReceipt, registrationReceipt:string|undefined;
      if(options.registerDsh){
        registration=await options.registerDsh({profile:options.dshProfile,workspace:cwd,session:restored.session,sessionId,cross,submittedAt:Date.now()});
        if(registration.status!=='registered')throw new Error(registration.error??'DSH did not register the session');
        submitted=true;commit?.();
      }else{
        const {profile,notice}=dshImportRoute(home,options.dshProfile);
        const job=submitDshImport(home,sessionId,cwd,restored.session,cross,profile);
        submitted=true;commit?.();
        registration=await importReceipt(job,sessionId,cwd,{wait:options.waitForDshReceipt,destination:profile});
        if(notice)registration.notice=notice;
        registrationReceipt=dshReceiptPath(job);
      }
      const result={...restored,...(registration.session?{session:registration.session}:{}),
        ...(registration.provider?{sourceModel:restored.model,model:{provider:registration.provider,model:registration.model}}:{}),
        registration,...(registrationReceipt?{registrationReceipt}:{})};
      writeFileSync(join(directory,'recovery.json'),JSON.stringify(result,null,2)+'\n',{mode:0o600});
      registerRestoredHistory(result);
      return result;
    }
    const relative=receiver.desktop.path({cwd,sessionId,timestamp});
    const destination=piDirectory?join(piDirectory,basename(relative)):join(home,relative);
    if(host==='codex')for(const dependency of restored.codexDependencies??[])
      published.push(publishTranscript(dependency.source,join(home,dependency.relative),home));
    published.push(publishTranscript(restored.session,destination,piDirectory??home));
    restored.session=destination;
    if(host==='codex'){
      if(process.platform==='win32'){
        const launcher=windowsCodex();
        if(launcher)restored.resumeArgv=[launcher.binary,...codexResumeArgs(launcher),sessionId];
      }
      progress('index');
    }
    const result=host==='codex' ? {...restored,codexIndex:await indexCodexSession(home,sessionId,cwd,restored.codexTitle)} : restored;
    writeFileSync(join(directory,'recovery.json'),JSON.stringify(result,null,2)+'\n',{mode:0o600});
    registerRestoredHistory(result);
    commit?.();return result;
  }catch(error){
    if(submitted)throw error; // Desktop owns the import and its bound workspace.
    for(const item of published.reverse()){
      const current=lstatSync(item.path,{bigint:true,throwIfNoEntry:false});
      if(current?.dev===item.dev&&current.ino===item.ino)rmSync(item.path,{force:true});
    }
    const stat=workspaceInode&&lstatSync(cwd,{bigint:true,throwIfNoEntry:false});
    if(stat&&stat.ino===workspaceInode?.ino&&stat.dev===workspaceInode.dev)rmSync(cwd,{recursive:true});
    if(undo)undo();else rmSync(directory,{recursive:true,force:true});
    throw error;
  }
}

export interface CollectionTarget {member:CollectionMember;target:Harness}
export interface CollectionSettings {
  project:string;
  into?:string;
  here:boolean;
  isolated:boolean;
  loadOptions:DesktopOptions;
}

function assertPlannedProjectMode(view:AdmissionView,image:ReturnType<AdmissionView['image']>){
  const defaultMode=0o777&~process.umask();
  const mode=image.gitState?defaultMode:image.platform?.os==='win32'?0o700:view.json<TreeNode>(image.workspace).mode??defaultMode;
  if((mode&0o700)!==0o700)
    throw new Error('The first collection member would create a project without owner read, write and search permissions. Choose a writable project or an isolated restore.');
}

export function planQoderCollection(storeRoot:string,view:AdmissionView,root:string,tree:string,targets:CollectionTarget[],settings:CollectionSettings){
  const {project,into,here,isolated,loadOptions}=settings;
  if(loadOptions.activateResources){
    if(targets.some(({target})=>target!=='qoder'))throw new Error('Resource activation requires Qoder collection targets.');
    if(!targets.length||!view.image(targets[0].member.image).resources)
      throw new Error('No selected collection member has a Qoder resource pack.');
  }
  if(!targets.some(({target})=>target==='qoder'))return;
  assertQoderResumeScope();
  const directory=isolated?into??restoreDestination(root,targets[0].target):undefined;
  const qoderDirectories=new Map<string,string>();
  const recoveryDirectories=new Map<string,string>();
  let workspace:string;
  for(const [index,{member,target}] of targets.entries()){
    const memberInto=directory?(index?join(directory,'members',String(index+1)):directory):index?undefined:into;
    const image=view.image(member.image),receiver=target==='t3code'?t3Provider(image.harness,loadOptions.t3Provider):target;
    const attach=index?undefined:loadOptions.attach;
    if(target==='qoder'){
      const options:LoadOptions=index?{...loadOptions,attach:undefined,qoderHere:undefined,onConflict:undefined,fetchGitBase:undefined,sharedWorkspace:{cwd:workspace!,tree}}:
        {...loadOptions,qoderHere:loadOptions.qoderHere??(!isolated&&here&&!attach&&!loadOptions.sharedWorkspace?project:undefined)};
      const plan=admitQoderRestore(view,storeRoot,image,memberInto??restoreDestination(member.image,target),options);
      if(!index)workspace=plan.workspace;
      qoderDirectories.set(member.image,plan.into);
      continue;
    }
    const recovery=directory?memberInto!:desktopRecoveryDirectory(member.image,memberInto,attach);
    let bound=false,reused=false;
    if(!index){
      if(loadOptions.fetchGitBase)throw new Error('Git base fetch requires a new Qoder workspace and an image with verified Git origins.');
      const occupied=into&&lstatSync(resolve(into),{throwIfNoEntry:false});
      if(!directory)assertDesktopBinding(image.cwd,project,into,here,attach);
      if(directory){
        if(lstatSync(resolve(directory),{throwIfNoEntry:false}))throw new Error('Destination already exists');
        const attached=attach?attachRoot(attach,directory,storeRoot):undefined;
        workspace=loadOptions.sharedWorkspace?.cwd??attached??loadOptions.desktop?.cwd??join(resolve(directory),'workspace');
        bound=!!(attached||loadOptions.desktop?.keepWorkspace);
      }else if(target==='t3code'){
        const binding=attach??into??project,destination=receivingProject(binding,storeRoot);
        workspace=destination.project;
        bound=destination.existing;
        if(!bound)assertPlannedProjectMode(view,image);
        const receipt=bound?reusableT3Directory(storeRoot,member.image,image,binding,loadOptions):undefined;
        if(into&&occupied&&(attach?receipt!==resolve(into):!receipt&&!image.gitState))
          throw new Error('Destination already exists');
        reused=receipt!==undefined;
      }else{
        if(occupied&&attach)throw new Error('Destination already exists');
        const destination=desktopWorkspace(project,into,attach,!!image.gitState);
        workspace=receivingProject(destination.cwd,storeRoot).project;
        bound=!destination.newProject;
      }
    }else if(!directory){
      if(lstatSync(workspace!,{throwIfNoEntry:false})){
        receivingProject(workspace!,storeRoot);
        if(target==='t3code')reused=reusableT3Directory(storeRoot,member.image,image,workspace!,
          {...loadOptions,attach:undefined,onConflict:undefined})!==undefined;
      }else{
        assertReceivingProjectLocation(workspace!,storeRoot,false);
        assertPlannedProjectMode(view,view.image(targets[0].member.image));
      }
    }
    if(reused)continue;
    if(receiver==='codex'||receiver==='claude'){
      const host=receiver==='codex'?'Codex':'Claude';
      isolatedCodexDestination(recovery,host);
      if(attach)isolatedCodexDestination(attach,host);
    }
    if(!directory)recoveryDirectories.set(member.image,recovery);
    if(!index)admitQoderWorkspace(view,image,{workspace:bound?workspace!:undefined,
      project:!bound&&!directory?workspace!:undefined,into:recovery,storeRoot},loadOptions,receiver);
  }
  return {directory,qoderDirectories,recoveryDirectories};
}

// Resolve and admit the entire graph before publishing any native session.
// Only the first selected member may materialize or overlay project files.
export function restoreCollection(store:Store,root:string,targets:CollectionTarget[],settings:CollectionSettings,
  admitted?:ReturnType<typeof planQoderCollection>){
  return withStoreActivity(store.root,async()=>{
    validateDistributionGraph(store,root);
    const collection=store.collection(root);
    if(!collection || !targets.length)throw new Error('Choose at least one collection member');
    const allowed=new Set(collection.members.map(member=>member.image));
    for(const {member,target} of targets){
      if(!allowed.delete(member.image))throw new Error('Invalid collection member');
      getReceiver(target);
    }
    const {into,here,isolated,loadOptions}=settings;
    const paths=admitted??planQoderCollection(store.root,store,root,collection.workspace,targets,settings);
    const directory=paths?.directory??(isolated?into??restoreDestination(root,targets[0].target):undefined);
    const created=!!into && !isolated && !loadOptions.attach && !lstatSync(into,{throwIfNoEntry:false});
    const results=[];
    let sharedWorkspace:LoadOptions['sharedWorkspace'];
    for(const {member,target} of targets){
      const index:number=results.length,start=performance.now();
      const recoveryDirectory=paths?.recoveryDirectories.get(member.image);
      const memberOptions={...loadOptions,...(paths?{filterFreeGit:true}:{}),...(recoveryDirectory?{recoveryDirectory}:{}),
        fetchGitBase:!index&&loadOptions.fetchGitBase};
      const options=sharedWorkspace?{...memberOptions,attach:undefined,qoderHere:undefined,onConflict:undefined,sharedWorkspace}:memberOptions;
      try{
        if(directory && index && target==='qoder')mkdirSync(join(directory,'members'),{recursive:true,mode:0o700});
        const memberInto=paths?.qoderDirectories.get(member.image)??(directory
          ?index?join(directory,'members',String(index+1)):directory:index?undefined:into);
        const restored=directory
          ?load(store,member.image,memberInto!,target,options)
          :await desktopRestore(store,member.image,target,sharedWorkspace?.cwd??settings.project,memberInto,index?true:here,options);
        sharedWorkspace={tree:collection.workspace,cwd:restored.workspace,created};
        resumeTarget(restored);
        results.push({...restored,member,elapsed:performance.now()-start});
      }catch(error){
        throw new Error('Collection member '+(index+1)+' failed ('+index+' restored): '+
          (error instanceof Error?error.message:String(error)),{cause:error});
      }
    }
    return results;
  });
}
