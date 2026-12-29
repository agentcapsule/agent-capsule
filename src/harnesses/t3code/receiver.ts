import {createHash} from 'node:crypto';
import {lstatSync,mkdirSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {capsuleHome} from '../../capsule-paths.ts';
import type {LoadOptions} from '../../image.ts';
import {json,read,writeAtomic} from '../../integration-files.ts';
import {inside} from '../../paths.ts';
import {assertReceivingProject,captureReceivingProject,physicalPath,receivingProject,type ReceivingProjectProof} from '../../receiving-project.ts';
import {assertStamp,stamp,type SourceStamp} from '../../session-io.ts';
import {DatabaseSync} from '../../sqlite.ts';
import type {Store} from '../../store.ts';
import {getHarnessAdapter} from '../registry.ts';
import {harnessHome,type Harness} from '../catalog.ts';
import type {Image} from '../../types.ts';
import {claimT3} from './claim.ts';
import {t3Delivery,t3Provider,type T3Receipt} from './target.ts';

interface Published {
  image:string;directory:string;workspace:string;session:string;sessionId:string;harness:Harness;
  t3code?:T3Receipt;
}
interface Entry<R> {
  version:1;
  key:string;
  conversion:string;
  project:ReceivingProjectProof;
  transcript:SourceStamp;
  recovery:R;
}

function digest(value:unknown){
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function assertRecoveryFile(recovery:Published){
  const receipt=join(recovery.directory,'recovery.json');
  if(read(receipt)!==json(recovery))throw new Error('T3 Code recovery changed. Review it before retrying.');
  return receipt;
}

type T3Options=LoadOptions & {liveHandoff?:boolean};

function publicationPlan(storeRoot:string,id:string,image:Image,destination:string,options:T3Options){
  const provider=t3Provider(image.harness,options.t3Provider);
  const home=physicalPath(harnessHome(provider));
  const workspace=receivingProject(destination,storeRoot).project;
  const identity=options.liveHandoff?['live',image.harness,image.cwd,image.native,image.view,image.artifacts,image.leafId]:id;
  const key=digest([identity,provider,home,physicalPath(harnessHome('t3code')),workspace]);
  const conversion=digest([options.rewriteBuiltins!==false,options.availableTargetTools?.slice().sort(),
    options.attach?options.onConflict??'fail':'skip-workspace']);
  const root=join(capsuleHome(),'t3code-receipts'),file=join(root,key+'.json');
  function readPrevious<R extends Published>():Entry<R>|undefined{
    const previous=read(file);
    if(previous===undefined)return;
    const entry:Entry<R>=JSON.parse(previous);
    if(entry?.version!==1||entry.key!==key||!entry.recovery)
      throw new Error('Interrupted T3 Code publication. Review the native session before retrying.');
    if(entry.conversion!==conversion)
      throw new Error('T3 Code already received this history with different conversion or workspace options.');
    return entry;
  }
  function verify(entry:Entry<Published>){
    const r=entry.recovery;
    assertReceivingProject(entry.project,storeRoot);
    if(entry.project.project!==workspace||r.workspace!==workspace||r.harness!==provider||r.t3code?.provider!==provider||
      (!options.liveHandoff&&r.image!==id)||!inside(home,physicalPath(r.session))||
      !lstatSync(r.session,{throwIfNoEntry:false})?.isFile()||getHarnessAdapter(provider).caller!.fileId(r.session)!==r.sessionId)
      throw new Error('T3 Code delivery no longer matches the project or native session.');
    try{assertStamp(r.session,entry.transcript);}
    catch{throw new Error('The T3 Code native session has changed. Review it before importing.');}
  }
  return {key,conversion,root,file,workspace,provider,readPrevious,verify};
}

export function reusableT3Directory(storeRoot:string,id:string,image:Image,destination:string,options:T3Options):string|undefined {
  const plan=publicationPlan(storeRoot,id,image,destination,options),entry=plan.readPrevious();
  if(!entry)return;
  plan.verify(entry);
  if(entry.recovery.t3code?.status==='manual')assertRecoveryFile(entry.recovery);
  return entry.recovery.directory;
}

// The publication and the RPC have different commit points. Keep the native
// receipt even if T3 is offline, and journal uncertainty before sending import.
export async function receiveT3<R extends Published>(store:Store,id:string,destination:string,
  options:T3Options,publish:()=>Promise<R>):Promise<R & {reused?:boolean}>{
  const plan=publicationPlan(store.root,id,store.image(id),destination,options);
  const {key,conversion,root,file,workspace,provider}=plan;
  mkdirSync(root,{recursive:true,mode:0o700});
  // A private Capsule lock (released by the OS on crash), never a T3 database.
  const lock=new DatabaseSync(join(root,key+'.sqlite'));
  try{
    try{lock.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE');}
    catch{throw new Error('This T3 Code delivery is already running. Retry when it finishes.');}
    const previous=plan.readPrevious<R>();
    let entry:Entry<R>;
    if(previous)entry=previous;
    else{
      writeAtomic(file,json({version:1,key,phase:'publishing'}));
      let recovery:R;
      try{recovery=await publish();}
      catch(error){rmSync(file,{force:true});throw error;}
      entry={version:1,key,conversion,recovery,project:captureReceivingProject(workspace,store.root),transcript:stamp(recovery.session)};
      writeAtomic(file,json(entry));
    }
    const r=entry.recovery;
    const verify=()=>plan.verify(entry);
    verify();
    const persist=(state:T3Receipt)=>{
      const receipt=assertRecoveryFile(r);
      r.t3code=state;
      writeAtomic(file,json(entry));
      writeAtomic(receipt,json(r));
    };
    if(r.t3code?.status==='manual'){
      const result=await claimT3(t3Delivery(provider,true).t3code!,{
        workspace,projectId:options.t3ImportProject,mtime:Number(BigInt(entry.transcript.mtimeNs)/1000000n),
        beforeImport:state=>{verify();persist(state);},
      });
      persist(result);
    }else if(options.t3ImportProject&&r.t3code?.projectId!==options.t3ImportProject){
      throw new Error('A T3 Code import was already attempted for another project.');
    }
    return {...r,...(previous!==undefined?{reused:true}:{})};
  }finally{lock.close();}
}
