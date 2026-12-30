import {harnessHome} from '../harnesses/catalog.ts';
import {sessionTitle} from '../desktop-text.ts';
import {listMain,locator,readRoamHistory} from '../harnesses/pi-roam/source.ts';
import type {HistoryPath} from '../harnesses/pi-roam/durable.ts';
import {roamTarget} from '../harnesses/pi-roam/target.ts';
import {SessionChangedError} from '../session-io.ts';
import {collectHistory,type Source} from './collect.ts';
import type {collectionSelection} from './harness-scope.ts';
import type {SourceResult} from './read.ts';
import {digest,historyTitle,projectLabel,Transcript,type RoamLabels} from './messages.ts';

// Explicit profile scans never participate in default collection or SSH.
export function collectLocalRoam(selection:ReturnType<typeof collectionSelection>,workspace=process.cwd()){
  if(!selection.roam)throw new Error('Select Pi Roam explicitly for a local scan.');
  return collectHistory([],undefined,roamHistorySource(),workspace,selection.native,undefined,selection.office);
}

// Supplied only by an authenticated, instance-bound host. The opaque epoch
// must change on membership, permission or session visibility changes.
export interface RoamAuthority {
  current():{instance:string;owner:string;epoch:string};
  audience(session:string):RoamLabels['audience']|'denied';
}

export function roamProfile(env=process.env){
  const harness='pi-roam';
  const {instance}=roamTarget(harnessHome(harness,env),env);
  return {instance,profile:digest(harness,instance)};
}

export const roamHistoryProfile=(env=process.env)=>roamProfile(env).profile;

export function roamBinding(profile:string,access?:ReturnType<RoamAuthority['current']>){
  if(!access)return 'offline';
  const {instance,owner,epoch}=access;
  if(typeof instance!=='string' || digest('pi-roam',instance)!==profile ||
    typeof owner!=='string' || !owner.trim() || typeof epoch!=='string' || !epoch.trim())throw new Error('Invalid Roam authority');
  return digest('roam-access',profile,owner,epoch);
}

export function roamHistorySource(env=process.env,authority?:RoamAuthority):Source{
  const harness='pi-roam';
  const {instance,profile}=roamProfile(env);
  const access=authority?.current(),binding=roamBinding(profile,access);
  const owner=access?.owner;
  return {name:'local',profiles:new Map([[harness,profile]]),
    roam:{binding,current:()=>roamBinding(profile,authority?.current())},*read():Generator<SourceResult>{
    let mains;
    try{mains=listMain(instance,true);}
    catch{yield {harness,reason:'unreadable-source'};return;}
    for(const main of mains){
      // A worker owns one History family even when setMain changes the
      // conversation. Still pin the exact selection while reading below.
      const {sessionId}=locator(main.session);
      const id=digest(profile,sessionId);
      try{
        const audience=authority?.audience(sessionId)??'unknown';
        if(audience!=='private' && audience!=='shared' && audience!=='unknown'){
          yield {harness,id,reason:'permission-denied'};
          continue;
        }
        const result=readRoamHistory(main.session,owner);
        if(main.id!==result.id)throw new SessionChangedError();
        const project=projectLabel(result.workspace);
        const visible=(path:HistoryPath,side=false)=>{
          const out=new Transcript();
          for(const {entry,index,role,content,time,speaker,origin,date} of path.lines){
            const key=entry+':'+index;
            out.add(key,role,content,time,side);
            const message=out.messages.get(key);
            if(message && !side)message.roam={speaker,origin,date,audience};
          }
          if(path.partial)out.gaps.add('visible-only');
          if(!side && result.partial)out.gaps.add('unsupported');
          return {messages:[...out.messages.values()],gaps:[...out.gaps]};
        };
        const primary=visible(result.current);
        // Earlier Capsule imports have a recovery label. Fall back to the
        // first visible main prompt after resets and edits, never a summary.
        const title=main.title??historyTitle(sessionTitle(primary.messages.find(row=>row.role==='user')?.text));
        const current={harness,id,profile,...primary,...(project?{project}:{}),...(title?{title}:{})} as const;
        let published=current.messages.length>0;
        if(published)yield current;
        for(const {key,path} of result.branches){
          const side=visible(path,true);
          if(!side.messages.length)continue;
          // Keep a zero-message parent only while a searchable fork needs
          // its stable ID. Never borrow an inherited prompt from the fork.
          if(!published){yield current;published=true;}
          yield {harness,id:digest('roam-branch',id,String(key)),profile,linkedParent:id,...side};
        }
      }catch(error){
        yield {harness,id,reason:error instanceof SessionChangedError?'changed':'unreadable-session'};
      }
    }
  }};
}
