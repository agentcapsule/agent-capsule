import {harnessHome} from '../harnesses/catalog.ts';
import {listMain,locator,readRoamHistory} from '../harnesses/pi-roam/source.ts';
import type {HistoryPath} from '../harnesses/pi-roam/durable.ts';
import {roamTarget} from '../harnesses/pi-roam/target.ts';
import {SessionChangedError} from '../session-io.ts';
import type {Source} from './collect.ts';
import type {SourceResult} from './read.ts';
import {digest,projectLabel,Transcript,type RoamLabels} from './messages.ts';
import {officeSource} from './office/local.ts';

// Explicit profile scans never participate in default collection or SSH.
export function localHistorySource(choice:Parameters<typeof officeSource>[0]|'pi-roam'):Source{
  return choice==='pi-roam'?roamHistorySource():officeSource(choice);
}

// Supplied only by an authenticated, instance-bound host. The opaque epoch
// must change on membership, permission or session visibility changes.
export interface RoamAuthority {
  current():{instance:string;owner:string;epoch:string};
  audience(session:string):RoamLabels['audience']|'denied';
}

function roamProfile(env=process.env){
  const harness='pi-roam';
  const {instance}=roamTarget(harnessHome(harness,env),env);
  return {instance,profile:digest(harness,instance)};
}

export const roamHistoryProfile=(env=process.env)=>roamProfile(env).profile;

export function roamBinding(profile:string,access?:ReturnType<RoamAuthority['current']>){
  if(!access)return 'offline';
  const {instance,owner,epoch}=access;
  if(typeof instance!=='string' || digest('pi-roam',instance)!==profile ||
    typeof owner!=='string' || !owner || typeof epoch!=='string' || !epoch)throw new Error('Invalid Roam authority');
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
      const id=digest(profile,main.id);
      try{
        const audience=authority?.audience(locator(main.session).sessionId)??'unknown';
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
        const current={harness,id,profile,...visible(result.current),...(project?{project}:{})} as const;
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
