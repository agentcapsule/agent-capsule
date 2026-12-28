import {expect,test} from 'bun:test';
import {spawnSync} from 'node:child_process';
import {existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fixture} from './pi-roam-fixture.ts';
import {marker} from '../integrations/pi-roam/history.ts';
import {readMain} from '../src/harnesses/pi-roam/source.ts';
import {collectHistory} from '../src/history/collect.ts';
import {collectionSelection,harnessScope} from '../src/history/harness-scope.ts';
import {roamHistorySource} from '../src/history/local.ts';
import {searchHistory} from '../src/history/search.ts';

test('Pi Roam is a local opt-in and cannot expand automatic, archive or remote reads',()=>{
  const {root,home,pis,project,worker,server}=fixture();
  const state=join(home,'.capsule');
  const env={HOME:home,USERPROFILE:home,CAPSULE_HOME:state,CAPSULE_PI_ROAM_HOME:pis,
    CAPSULE_NO_UPDATE_CHECK:'1',PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,TEMP:root,TMP:root,TMPDIR:root};
  const run=(...args:string[])=>{
    const child=spawnSync('node',[join(import.meta.dir,'../lib/cli.js'),...args,'--json'],
      {cwd:project,env,encoding:'utf8',timeout:15000});
    expect(child.status,child.stderr).toBe(0);
    return JSON.parse(child.stdout);
  };
  expect(harnessScope('all').native).not.toContain('pi-roam');
  expect(()=>harnessScope('pi-roam')).toThrow();
  for(const extra of [{},{local:true,host:'peer'},{local:true,profile:'0'.repeat(12)}])
    expect(()=>collectionSelection({harness:'pi-roam',...extra})).toThrow('--local --harness pi-roam');
  const before=readMain(worker.path,true);
  const seq=()=>[server,worker].map(x=>x.db.prepare('SELECT last_seq,next_id FROM chord_meta').get());
  const original=seq();
  expect(run('recall','--local').sources[0].clients['pi-roam']).toBeUndefined();
  const receipt=run('recall','--local','--harness','pi-roam');
  expect(receipt.sources[0].clients['pi-roam']).toMatchObject({sessions:1,messages:4,partial:1});
  const [hit]=run('history','question sample','--harness','pi-roam').items;
  expect(hit).toMatchObject({time:null,gaps:['visible-only']});
  expect(run('history','--session',hit.id).items.map((m:{text:string})=>m.text))
    .toEqual(['inherited','parent answer','question sample','final answer']);
  expect(readFileSync(join(state,'history',hit.path),'utf8')).not.toMatch(/kept summary|excluded-|toolCall|toolResult|providerCache/);
  expect(existsSync(join(state,'pi-roam-inbox'))).toBe(false);
  expect(existsSync(join(state,'store'))).toBe(false);
  expect(seq()).toEqual(original);
  expect(readMain(worker.path,true)).toEqual(before);
},30000);

test('Roam keeps originating times separate from import time and rejects incomplete rounds without partial text',()=>{
  const {home,pis,worker}=fixture();
  const source=roamHistorySource({HOME:home,CAPSULE_PI_ROAM_HOME:pis});
  const time=Date.UTC(2026,1,1);
  worker.append(5,1,{kind:marker,data:{key:'b'.repeat(64)}});
  worker.append(6,1,{kind:'pi.user',model:[{role:'user',content:'imported',timestamp:time}]});
  worker.db.exec('UPDATE "pi.harness.durable:entries" SET commit_seq=5 WHERE id=6');
  worker.append(17,10,{kind:'pi.assistant',model:[{role:'assistant',content:'local answer',timestamp:time+1000,stopReason:'stop'}]});
  const read=()=>Array.from(source.read() as Iterable<unknown>);
  expect(read()).toMatchObject([{messages:[{text:'imported',time:null},{text:'question sample',time:null},
    {text:'local answer',time:time+1000}]}]);
  worker.db.exec('DELETE FROM "pi.harness.durable:entries" WHERE id=16');
  expect(read()).toMatchObject([{reason:'unreadable-session'}]);
  expect(JSON.stringify(read())).not.toContain('imported');
});

test('a Roam reset, replacement and omission cannot reintroduce discarded history or summaries',async()=>{
  const {home,pis,worker}=fixture();
  const state=join(home,'.capsule');
  const refresh=()=>collectHistory([],state,roamHistorySource({HOME:home,CAPSULE_PI_ROAM_HOME:pis}));
  await refresh();
  const [before]=searchHistory(['question sample'],{},state).items;
  worker.append(20,10,{kind:'pi.reset',head:20,model:[{role:'user',content:'context only'}]});
  worker.append(21,10,{kind:'pi.user',model:[{role:'user',content:'before edit'}]});
  worker.append(22,10,worker.answer('hidden reply'));
  worker.append(23,10,{kind:'pi.context-edit',edits:[
    {target:21,action:'replace',messages:[{role:'user',content:'revised prompt'},{role:'user',content:'second part'}]},
    {target:22,action:'omit'},
  ]});
  worker.append(24,10,worker.answer('new reply'));
  await refresh();
  const after=searchHistory([],{session:before.id},state);
  expect(after.items.map(m=>m.text)).toEqual(['revised prompt','second part','new reply']);
  expect(searchHistory(['question sample'],{'include-internal':true},state).items).toHaveLength(0);
  expect(readFileSync(join(state,'history',before.path),'utf8')).not.toMatch(/context only|hidden reply|before edit|question sample/);
});

test('scoped refresh keeps another Roam instance and retains the last valid text while a main is busy',async()=>{
  const first=fixture(),other=fixture(),state=join(first.home,'.capsule');
  const refresh=(f:ReturnType<typeof fixture>)=>collectHistory([],state,
    roamHistorySource({HOME:f.home,CAPSULE_PI_ROAM_HOME:f.pis}));
  await refresh(first);
  const id=searchHistory(['final answer'],{},state).items[0].id;
  other.worker.append(17,10,other.worker.answer('another instance'));
  await refresh(other);
  expect(searchHistory(['final answer'],{},state).items).toMatchObject([{id,retained:true}]);
  first.server.db.exec('UPDATE "pi.sessions.store:pi.sessions.agents" SET busy=1');
  expect((await refresh(first)).status).toBe('failed');
  expect(searchHistory(['final answer'],{},state).items).toMatchObject([{id,retained:true}]);
  first.server.db.exec('DELETE FROM "pi.sessions.store:pi.sessions.agents"');
  await refresh(first);
  expect(searchHistory(['final answer'],{},state).items).toHaveLength(0);
  expect(searchHistory(['another instance'],{},state).items).toHaveLength(1);
});
