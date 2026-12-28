import {harnessHome} from '../harnesses/catalog.ts';
import {listMain,readMain} from '../harnesses/pi-roam/source.ts';
import {roamTarget} from '../harnesses/pi-roam/target.ts';
import {SessionChangedError} from '../session-io.ts';
import type {Source} from './collect.ts';
import type {SourceResult} from './read.ts';
import {digest,projectLabel,Transcript} from './messages.ts';
import {officeSource} from './office/local.ts';

// Explicit profile scans never participate in default collection or SSH.
export function localHistorySource(choice:Parameters<typeof officeSource>[0]|'pi-roam'):Source{
  return choice==='pi-roam'?roamHistorySource():officeSource(choice);
}

export function roamHistorySource(env=process.env):Source{
  const harness='pi-roam';
  const {instance}=roamTarget(harnessHome(harness,env),env);
  const profile=digest(harness,instance);
  return {name:'local',profiles:new Map([[harness,profile]]),*read():Generator<SourceResult>{
    let mains;
    try{mains=listMain(instance);}
    catch{yield {harness,reason:'unreadable-source'};return;}
    for(const main of mains){
      const id=digest(profile,main.id);
      try{
        // Stage sanitized text only. Discard it if any later record or the
        // closed tool-round check invalidates the selected main conversation.
        const out=new Transcript();
        const current=readMain(main.session,true,undefined,({entry,index,role,content,time})=>{
          out.add(entry+':'+index,role,content,time);
        });
        if(main.id!==current.id)throw new SessionChangedError();
        if(!out.messages.size){yield {harness,id,reason:'no-visible-text'};continue;}
        if(current.transcript?.media || current.transcript?.messages.some(m=>m.capsuleCompactionContext))
          out.gaps.add('visible-only');
        const project=projectLabel(current.workspace);
        yield {harness,id,profile,messages:[...out.messages.values()],gaps:[...out.gaps],...(project?{project}:{})};
      }catch(error){
        yield {harness,id,reason:error instanceof SessionChangedError?'changed':'unreadable-session'};
      }
    }
  }};
}
