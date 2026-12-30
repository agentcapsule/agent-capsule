import {expect,test} from 'bun:test';
import {readFileSync,renameSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {marker} from '../integrations/pi-roam/history.ts';
import {collectHistory} from '../src/history/collect.ts';
import {supportsPairs} from '../src/history/index.ts';
import {roamHistorySource,type RoamAuthority} from '../src/history/local.ts';
import {digest} from '../src/history/messages.ts';
import {roamHistoryScope} from '../src/history/roam.ts';
import {searchHistory} from '../src/history/search.ts';
import {historyStatus} from '../src/history/status.ts';
import {DatabaseSync} from '../src/sqlite.ts';
import {fixture} from './pi-roam-fixture.ts';

const from=Date.UTC(2026,0),until=Date.UTC(2027,0),year={from,until};
const person='private-person-id';
const input=(timestamp:number,author=person,words='same prompt')=>({
  kind:'pi.harness.input',data:{author:{kind:'person',person:author,name:'private-display-name'},chat:1},
  model:[{role:'user',timestamp,content:['private-sender','private-digest',words].map(text=>({type:'text',text}))}],
});
const answer=(timestamp:number)=>({kind:'pi.assistant',model:[{role:'assistant',timestamp,content:'same answer',stopReason:'stop'}]});
function host({instance}:ReturnType<typeof fixture>){
  const state={instance,owner:person,epoch:'access-generation-one',scope:'private' as ReturnType<RoamAuthority['audience']>};
  const authority:RoamAuthority={current:()=>state,audience:()=>state.scope};
  return {state,authority};
}
function setup(f:ReturnType<typeof fixture>,root=join(f.home,'.capsule'),authority?:RoamAuthority){
  const env={HOME:f.home,CAPSULE_PI_ROAM_HOME:f.pis,CAPSULE_PI_ROAM_INSTANCE:'default'};
  const refresh=()=>collectHistory([],root,roamHistorySource(env,authority));
  const scope=roamHistoryScope(env,root,authority);
  const db=(sql:string)=>{
    const store=new DatabaseSync(join(root,'history','index.sqlite'));
    try{store.exec(sql);}finally{store.close();}
  };
  const reference=()=>{
    const {lines,version}=scope.metadata(year);
    const {id,line,proof}=lines.find(row=>row.role==='user')!;
    return {id,line,proof,version};
  };
  f.worker.append(14,10,input(from));
  f.worker.append(17,10,answer(until-1));
  return {scope,refresh,root,reference,db};
}

test('a blank owner or permission epoch is never a trusted binding',()=>{
  const f=fixture(),{authority,state}=host(f);
  const env={CAPSULE_PI_ROAM_HOME:f.instance};
  state.owner='  ';
  expect(()=>roamHistorySource(env,authority)).toThrow('Invalid Roam authority');
  state.owner=person;
  state.epoch='  ';
  expect(()=>roamHistorySource(env,authority)).toThrow('Invalid Roam authority');
});

test('confine metadata and line reads to one canonical instance, native main and UTC interval',async()=>{
  const a=fixture(),b=fixture(),{authority}=host(a);
  const first=setup(a,undefined,authority),other=setup(b,first.root,host(b).authority);
  expect(()=>roamHistorySource({CAPSULE_PI_ROAM_HOME:b.instance},authority)).toThrow('authority');
  a.worker.append(4,1,input(from-1));
  a.worker.append(20,10,input(until));
  a.worker.append(21,10,answer(until+1));
  a.worker.fork();
  await first.refresh();
  const before=first.scope.metadata(year),ref=first.reference();
  expect(before.lines.map(m=>m.at)).toEqual([from,until-1]);
  expect(first.scope.metadata({until:from}).lines.map(m=>m.at)).toEqual([from-1]);
  expect(first.scope.metadata({from:until}).lines.map(m=>m.at)).toEqual([until,until+1]);
  expect(first.scope.metadata().lines.filter(m=>m.at===null)).toHaveLength(2);
  expect(()=>other.scope.metadata(year)).toThrow('Refresh');
  await other.refresh();
  expect(historyStatus(first.root,new Date(),2026).annual?.clients['pi-roam']?.messages).toBe(4);
  expect(first.scope.metadata(year)).toEqual(before);
  expect(roamHistoryScope({HOME:a.home,CAPSULE_PI_ROAM_HOME:a.instance},first.root,authority).metadata(year)).toEqual(before);
  expect(first.scope.readPersonal(ref,year)).toBe('same prompt');
  expect(()=>first.scope.readPersonal(ref,{until:from})).toThrow('Refresh');
  expect(()=>first.scope.readPersonal(ref)).toThrow('Refresh');
  expect(()=>first.scope.readPersonal(other.reference(),year)).toThrow('Refresh');
  const [branch]=searchHistory([],{branches:ref.id},first.root).items;
  for(const id of [other.reference().id,digest(branch.path),ref.id.slice(0,16)]){
    expect(()=>first.scope.readPersonal({...ref,id},year)).toThrow('Refresh');
  }
  expect(()=>first.scope.readPersonal({...ref,line:1},year)).toThrow('Refresh');
  expect(()=>first.scope.metadata({from,until:from})).toThrow('UTC');
  for(const key of ['sql','profile','path','session','include-internal'])
    expect(()=>first.scope.metadata({...year,[key]:'unsafe'})).toThrow('UTC');
  expect(JSON.stringify(before)).not.toMatch(/private-|same prompt|same answer|project|sqlite|jsonl|sample|sender|access-generation/);
});

test('a deferred search index still commits a fresh, isolated Roam snapshot',async()=>{
  const a=fixture(),b=fixture();
  const first=setup(a,undefined,host(a).authority),other=setup(b,first.root,host(b).authority);
  await first.refresh();
  await other.refresh();
  const stale=first.reference(),peer=other.reference();
  const [session]=searchHistory([],{session:peer.id},first.root).items;
  const path=join(first.root,'history',session.path);
  const db=new DatabaseSync(join(first.root,'history','index.sqlite'));
  try{
    if(!supportsPairs(db))return;
    db.exec('UPDATE state SET fts=0');
  }finally{db.close();}
  renameSync(path,path+'.moved');
  try{
    a.worker.append(14,10,input(from,person,'refreshed prompt'));
    expect((await first.refresh()).indexDeferred).toBeTrue();
    expect(first.scope.readPersonal(first.reference(),year)).toBe('refreshed prompt');
    expect(()=>first.scope.readPersonal(stale,year)).toThrow('Refresh');
    expect(()=>first.scope.readPersonal(peer,year)).toThrow('Refresh');
    expect(searchHistory(['refreshed'],{session:stale.id},first.root).items).toHaveLength(1);
  }finally{renameSync(path+'.moved',path);}
  expect((await first.refresh()).indexDeferred).toBeUndefined();
  expect(other.scope.readPersonal(peer,year)).toBe('same prompt');
  expect(searchHistory(['prompt'],{},first.root).items).toHaveLength(2);
});

test('metadata needs no JSONL, while evidence verifies each selected line and the fresh mapping',async()=>{
  const f=fixture(),{authority}=host(f),{scope,refresh,root,reference,db}=setup(f,undefined,authority);
  await refresh();
  const ref=reference(),before=scope.metadata(year);
  const [main]=searchHistory([],{},root).items;
  const path=join(root,'history',main.path),original=readFileSync(path,'utf8');
  expect(original).not.toMatch(/private-|access-generation/);
  renameSync(path,path+'.moved');
  try{
    expect(scope.metadata(year)).toEqual(before);
    expect(()=>scope.readPersonal(ref,year)).toThrow('Refresh');
  }finally{renameSync(path+'.moved',path);}
  writeFileSync(path,original.replace('same prompt','fake prompt'));
  expect(()=>scope.readPersonal(ref,year)).toThrow('Refresh');
  writeFileSync(path,original);
  expect(()=>scope.readPersonal({...ref,proof:'0'.repeat(64)},year)).toThrow('Refresh');
  db('DELETE FROM office_profiles');
  expect(()=>scope.metadata(year)).toThrow('Refresh');
  expect(()=>scope.readPersonal(ref,year)).toThrow('Refresh');
  await refresh();
  expect(scope.metadata(year).lines).toHaveLength(2);
  db('DELETE FROM roam_lines WHERE line=1');
  expect(()=>scope.metadata(year)).toThrow('Refresh');
  await refresh();
  db('DROP TABLE roam_scans; DROP TABLE roam_lines');
  expect(()=>scope.metadata(year)).toThrow('Refresh');
  expect(searchHistory(['same prompt'],{},root).items).toHaveLength(1);
  await refresh();
  expect(scope.metadata(year).lines).toHaveLength(2);
  expect(()=>scope.readPersonal(ref,year)).toThrow('Refresh');
});

test('offline author, audience and unverified dates fail closed without changing general History',async()=>{
  const f=fixture(),{scope,root,refresh,reference}=setup(f);
  f.worker.append(4,1,{kind:'pi.user',model:[{role:'user',content:'without author',timestamp:from+2}]});
  f.worker.append(5,1,{kind:'pi.user',model:[{role:'user',content:'ambiguous clock',timestamp:'2026-01-02'}]});
  f.worker.append(6,1,{kind:'pi.assistant',model:[{...answer(from).model[0],provider:'capsule'}]});
  await refresh();
  const {lines}=scope.metadata();
  expect(lines.every(m=>m.speaker==='unknown' && m.audience==='unknown')).toBe(true);
  expect(lines.filter(m=>m.date==='unknown')).toHaveLength(2);
  expect(lines.find(m=>m.at===from+2)?.origin).toBe('unknown');
  expect(()=>scope.readPersonal(reference(),year)).toThrow('unavailable');
  expect(searchHistory(['ambiguous clock'],{},root).items).toHaveLength(1);
  expect(()=>roamHistoryScope({CAPSULE_PI_ROAM_HOME:f.instance},root,host(f).authority).metadata()).toThrow('Refresh');
});

test('identity changes, membership revocation and edits invalidate evidence even with identical visible words',async()=>{
  const f=fixture(),{authority,state}=host(f),{scope,refresh,root,reference}=setup(f,undefined,authority);
  await refresh();
  const self=reference();
  expect(scope.readPersonal(self,year)).toBe('same prompt');
  f.worker.append(14,10,input(from,'another-person'));
  await refresh();
  expect(scope.metadata(year).lines[0]).toMatchObject({speaker:'other',audience:'private'});
  expect(()=>scope.readPersonal(self,year)).toThrow('Refresh');
  expect(()=>scope.readPersonal(reference(),year)).toThrow('unavailable');
  state.owner='another-person';
  expect(()=>scope.metadata(year)).toThrow('Refresh');
  await refresh();
  const allowed=reference();
  expect(scope.readPersonal(allowed,year)).toBe('same prompt');
  state.scope='shared';
  state.epoch='changed membership';
  expect(()=>scope.readPersonal(allowed,year)).toThrow('Refresh');
  await refresh();
  expect(scope.metadata(year).lines[0].audience).toBe('shared');
  expect(()=>scope.readPersonal(reference(),year)).toThrow('unavailable');
  state.scope='denied';
  state.epoch='revoked';
  await refresh();
  expect(scope.metadata().lines).toHaveLength(0);
  expect(scope.metadata().scan).toMatchObject({status:'failed',retained:1,skipped:1});
  state.scope='private';
  state.epoch='restored';
  f.worker.append(20,10,{kind:'pi.context-edit',edits:[{target:14,action:'replace',messages:input(from).model}]});
  await refresh();
  const edit=scope.metadata().lines.find(m=>m.line===self.line)!;
  expect(edit).toMatchObject({speaker:'unknown',origin:'unknown',at:null,date:'unknown'});
  expect(()=>scope.readPersonal(allowed,year)).toThrow('Refresh');
  expect(searchHistory(['same prompt'],{},root).items).toHaveLength(1);
});

test('only copied lines in the Durable import commit lose their dates, later native follow-ups survive rescans',async()=>{
  const f=fixture(),{scope,refresh}=setup(f);
  f.worker.append(4,1,{kind:marker,data:{key:'b'.repeat(64)}});
  f.worker.append(5,1,{kind:'pi.user',model:[{role:'user',content:'copy',timestamp:from}]});
  f.worker.append(6,1,answer(from+1));
  f.worker.db.exec('UPDATE "pi.harness.durable:entries" SET commit_seq=4 WHERE id IN (5,6)');
  for(let i=0;i<2;i++){
    await refresh();
    expect(scope.metadata().lines.filter(m=>m.origin==='imported').map(m=>m.at)).toEqual([null,null]);
    expect(scope.metadata(year).lines.map(m=>m.origin)).toEqual(['native','native']);
  }
});

test('one busy family, a failed list and a reset or deletion never admit retained evidence',async()=>{
  const f=fixture(),{authority}=host(f),{scope,refresh,root,reference}=setup(f,undefined,authority);
  f.worker.fork();
  f.addSession('second');
  await refresh();
  const before=reference();
  f.server.db.exec("UPDATE \"pi.sessions.store:pi.sessions.agents\" SET busy=1 WHERE session='sample'");
  await refresh();
  const partial=scope.metadata();
  expect(partial.scan).toMatchObject({status:'partial',retained:1,skipped:1,listingFailed:false});
  expect(partial.lines).toHaveLength(5);
  expect(scope.metadata(year).lines).toHaveLength(0);
  expect(searchHistory(['same prompt'],{},root).items[0].retained).toBe(true);
  expect(()=>scope.readPersonal(before,year)).toThrow('Refresh');
  f.server.db.exec('UPDATE chord_store_schema SET version=99');
  await refresh();
  expect(scope.metadata()).toMatchObject({scan:{status:'failed',listingFailed:true,retained:2,valid:partial.scan.valid},lines:[]});
  f.server.db.exec('UPDATE chord_store_schema SET version=4; UPDATE "pi.sessions.store:pi.sessions.agents" SET busy=0');
  await refresh();
  const restored=reference();
  f.worker.append(40,10,{kind:'pi.reset',head:40});
  await refresh();
  expect(()=>scope.readPersonal(restored,year)).toThrow('Refresh');
  expect(scope.metadata(year).lines).toHaveLength(0);
  f.worker.append(41,10,input(from));
  f.worker.append(42,10,answer(from+1));
  await refresh();
  const renewed=reference();
  f.server.db.exec('DELETE FROM "pi.sessions.store:pi.sessions.agents"');
  await refresh();
  expect(scope.metadata()).toMatchObject({scan:{status:'complete',retained:0},lines:[]});
  expect(()=>scope.readPersonal(renewed,year)).toThrow('Refresh');
});

test('other clients, partial media and permission changes during a read cannot widen the scope',async()=>{
  const f=fixture(),{authority,state}=host(f),{scope,refresh,root,reference}=setup(f,undefined,authority);
  f.worker.append(4,1,{kind:'pi.user',model:[{role:'user',content:[{type:'image',data:'private-media'}]}]});
  await refresh();
  const ref=reference(),before=scope.metadata(year);
  expect(before.scan).toMatchObject({status:'partial',partial:1,retained:0});
  expect(before.lines.every(m=>m.visibleOnly)).toBe(true);
  await collectHistory([],root,{name:'local',*read(){
    yield {harness:'pi',profile:'classic',id:'sample',gaps:[],
      messages:[{id:'classic',role:'user',text:'same prompt',time:from}]};
  }});
  const [other]=searchHistory([],{harness:'pi'},root).items;
  expect(scope.metadata(year)).toEqual(before);
  expect(()=>scope.readPersonal({...ref,id:digest(other.path)},year)).toThrow('Refresh');
  const assistant=before.lines[1];
  expect(()=>scope.readPersonal({...ref,line:assistant.line,proof:assistant.proof},year)).toThrow('unavailable');
  let checks=0;
  authority.current=()=>{
    if(++checks===2)state.epoch='revoked while reading';
    return state;
  };
  expect(()=>scope.readPersonal(ref,year)).toThrow('Refresh');
  expect(checks).toBe(2);
});
