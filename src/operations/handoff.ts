import {restoreDestination} from '../capsule-paths.ts';
import {desktopRestore,type DesktopOptions} from '../desktop-restore.ts';
import {admitQoderRestore,assertQoderDestination,assertQoderResumeScope} from '../harnesses/qoder/receive.ts';
import {load,save,type SaveOptions} from '../image.ts';
import {planReceivingProject} from '../receiving-project.ts';
import {handoffSSH,type SSHOptions} from '../ssh.ts';
import {withStoreActivity} from '../store-activity.ts';
import {Store} from '../store.ts';
import type {Harness} from '../types.ts';
import {publishIncoming,validateDistributionGraph} from '../distribution.ts';
import {inside} from '../paths.ts';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';

export function withStagedQoderCapture<T>(store:Store,source:SaveOptions,restore:(staged:Store,id:string,publish:()=>void)=>T|Promise<T>){
  return withStoreActivity(store.root,async()=>{
    if(inside(resolve(source.workspace),store.root))throw new Error('Image store must be outside captured workspace');
    if(source.resources&&inside(resolve(source.resources),store.root))throw new Error('Store must be outside resources');
    const expected=source.ref?store.readRef(source.ref):undefined;
    if(source.newRef&&expected)throw new Error('Ref changed concurrently');
    const tmp=join(store.root,'tmp');mkdirSync(tmp,{recursive:true,mode:0o700});
    const directory=mkdtempSync(join(tmp,'qoder-capture-'));
    try{
      const staged=new Store(directory);
      const {image}=save(staged,{...source,ref:undefined,statCache:false});
      validateDistributionGraph(staged,image);
      return await restore(staged,image,()=>{
        // A loopback receiver may already have published this exact checkpoint.
        const current=source.ref?store.readRef(source.ref):undefined;
        publishIncoming(store,image,source.ref,current===image?image:expected,undefined,staged);
      });
    }finally{rmSync(directory,{recursive:true,force:true});}
  });
}

// Only the original local checkout may use the metadata-only fast path.
// Another project (even on this machine) must apply Git exclusions to skills.
function handoffCapture(source:SaveOptions,existing:boolean,inPlace:boolean,explicitRef?:string):SaveOptions {
  if(!existing)return {...source,workspaceMode:source.workspaceMode??'full'};
  if(source.workspaceMode && source.workspaceMode!=='none' || source.include?.length || source.includeEphemeral)
    throw new Error('An existing project only receives history. Choose an unused directory to transfer workspace files.');
  return {...source,workspaceMode:'none',statCache:false,localHandoff:inPlace,ref:explicitRef};
}

interface HandoffHooks {
  // Running plugins supply the host's checkpoint instead of rereading a log.
  capture?:(options:SaveOptions)=>string;
  confirm?:(capture:SaveOptions,project?:string,existing?:boolean)=>Promise<void>;
}

interface LocalHandoff extends HandoffHooks {
  target:Harness;
  into?:string;
  here?:string;
  isolated:boolean;
  ref?:string;
  loadOptions?:DesktopOptions;
}

// Only the receiving machine knows whether the project already exists.
// Defer live capture until that decision, and never recapture a saved image.
export function remoteHandoff(store:Store,host:string,source:SaveOptions|string,options:SSHOptions,hooks:HandoffHooks={}){
  if(typeof source==='string')return handoffSSH(store,host,source,options);
  return handoffSSH(store,host,async existing=>{
    const capture=handoffCapture(source,existing,false,options.ref);
    await hooks.confirm?.(capture,options.into,existing);
    return hooks.capture?hooks.capture(capture):save(store,capture).image;
  },options);
}

export function localHandoff(store:Store,source:SaveOptions|string,options:LocalHandoff){
  // Keep an unnamed capture reachable through publication of the new session.
  return withStoreActivity(store.root,async()=>{
    const {target,into,here,isolated,ref,loadOptions={}}=options;
    const snapshot=options.capture??((input:SaveOptions)=>save(store,input).image);
    const qoder=target==='qoder';
    if(isolated||qoder){
      const restoreOptions=qoder && here?{...loadOptions,qoderHere:here}:loadOptions;
      const capture=typeof source==='string'?undefined:qoder&&!source.workspaceMode
        ?{...source,workspaceMode:here?'none' as const:'all' as const}:source;
      if(capture){
        if(qoder){
          assertQoderResumeScope();
          assertQoderDestination(store.root,capture.workspace,into??restoreDestination('0'.repeat(64),target),restoreOptions);
        }
        await options.confirm?.(capture,into);
      }
      const observedGitBase=capture?.observeWorkspace&&capture.workspaceMode==='git'?capture.workspace:undefined;
      const effective={...restoreOptions,...(observedGitBase?{observedGitBase}:{})};
      const open=(id:string,destination=into??restoreDestination(id,target))=>{
        const restored=load(store,id,destination,target,effective);
        return {image:restored.image,restored};
      };
      if(capture&&target==='qoder'&&!options.capture)return withStagedQoderCapture(store,capture,(staged,id,publish)=>{
        const destination=into??restoreDestination(id,target);
        admitQoderRestore(staged,store.root,staged.image(id),destination,effective);
        publish();
        return open(id,destination);
      });
      return open(typeof source==='string'?source:snapshot(capture!));
    }
    const stored=typeof source==='string'?store.resolve(source):undefined;
    const original=typeof source==='string'?store.image(stored!).cwd:source.workspace;
    const destination=planReceivingProject(into??here??original,store.root);
    if(!into && !destination.existing)
      throw new Error('The source project is unavailable. Use --here to receive in the current project, or --into NEW_PROJECT.');
    const inPlace=destination.existing && destination.project===original;
    let id=stored!;
    if(typeof source!=='string'){
      const capture=handoffCapture(source,destination.existing,inPlace,ref);
      if(options.confirm){
        await options.confirm(capture,destination.project,destination.existing);
        destination.verify();
      }
      id=snapshot(capture);
    }
    destination.verify();
    const attach=destination.existing && into!==undefined && (!inPlace || typeof source==='string');
    const result=await desktopRestore(store,id,target,destination.project,destination.existing?undefined:destination.project,true,
      {...loadOptions,liveHandoff:typeof source!=='string',...(attach?{attach:destination.project,onConflict:'skip-workspace' as const}:{})});
    const restored={...result,workspaceScope:('reused' in result&&result.reused)?'unchanged' as const:destination.existing?'history-only' as const:'workspace' as const,
      workspaceMode:store.image(id).workspaceMode??'full'};
    return {image:restored.image,restored};
  });
}
