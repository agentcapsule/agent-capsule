import {afterEach,beforeEach,expect,test} from 'bun:test';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {gzipSync,gunzipSync} from 'node:zlib';
import {exportHistory,importHistory,importSessions} from '../src/history/transfer.ts';
import {collectHistory} from '../src/history/collect.ts';
import {readHistory} from '../src/history/read.ts';
import {searchHistory} from '../src/history/search.ts';
import {planTree} from '../src/tree.ts';

let root:string,source:string,home:string,file:string;
beforeEach(()=>{
  root=mkdtempSync(join(process.env.AGENT_GO_TEST_TMP??tmpdir(),'offline-'));
  source=join(root,'first');home=join(root,'second');file=join(root,'local.history.capsule');
  log(source,'original');
});
afterEach(()=>rmSync(root,{recursive:true,force:true}));
function log(dir:string,text:string,id='stable'){
  const path=join(dir,'.pi','agent','sessions','--demo--');
  mkdirSync(path,{recursive:true});
  writeFileSync(join(path,id+'.jsonl'),[
    {type:'session',version:3,id,cwd:join(dir,'demo')},
    {type:'message',id:'one',message:{role:'user',content:text}},
    {type:'message',id:'tool',message:{role:'toolResult',content:'DO_NOT_SEND'}},
    {type:'message',id:'two',message:{role:'assistant',content:'reply'}},
  ].map(m=>JSON.stringify(m)+'\n').join(''));
}
const pack=(dest=file,origin=source)=>exportHistory(dest,root,origin,{HOME:origin});
const find=(q:string,opts={})=>searchHistory(q?[q]:[],opts,home).items;
test('portable history is local only, private, searchable, and survives a local rescan',async()=>{
  const result=await pack();
  expect(result).toMatchObject({sessions:1,messages:2,encrypted:false});
  expect(statSync(file).mode&0o777).toBe(0o600);
  const data=gunzipSync(readFileSync(file)).toString();
  expect(data).not.toContain('DO_NOT_SEND');
  expect(data).not.toContain(source);
  await expect(pack()).rejects.toThrow();
  expect(planTree(root,10,'workspace').excluded).toContainEqual({path:'local.history.capsule',reason:'private-history'});
  const first=await importHistory(file,false,home);
  expect(first).toMatchObject({imported:1,duplicates:0,conflicts:0,messages:2});
  expect(JSON.stringify(first)).not.toContain('original');
  expect(find('original',{source:first.sources[0]})).toHaveLength(1);
  expect(find('',{session:find('original')[0].id}).map(x=>x.text)).toEqual(['original','reply']);
  expect(await importHistory(file,false,home)).toMatchObject({duplicates:1,imported:0});
  log(home,'second chat');
  await collectHistory([],home,{name:'local',read:()=>readHistory({HOME:home},home)});
  expect(find('original')[0].retained).toBeUndefined();
  expect(find('')).toHaveLength(2);
  const next=join(root,'next.history.capsule');
  expect(await pack(next,home)).toMatchObject({sessions:1});
  expect(gunzipSync(readFileSync(next)).toString()).not.toContain('original');
  expect(existsSync(join(home,'store'))).toBeFalse();
});
test('stable device identity preserves conflicts, opt-in copies and repeat imports are idempotent',async()=>{
  await pack();await importHistory(file,false,home);
  const old=find('original')[0];
  const next=join(root,'next.history.capsule');
  log(source,'edited');
  await pack(next);
  expect(await importHistory(next,false,home)).toMatchObject({conflicts:1,conflictIds:[old.id],imported:0});
  expect(find('edited')).toHaveLength(0);
  expect(await importHistory(next,true,home)).toMatchObject({conflicts:1,keptBoth:1,imported:1});
  expect(await importHistory(next,true,home)).toMatchObject({duplicates:1,imported:0});
  expect(find('original')[0].id).toBe(old.id);
  expect(find('edited')).toHaveLength(1);
  const third=join(root,'third.history.capsule');
  const device=join(root,'another');
  log(device,'elsewhere');await pack(third,device);
  expect(await importHistory(third,false,home)).toMatchObject({imported:1,conflicts:0});
  expect(find('')).toHaveLength(3);
});
test('broken gzip tails, injected clients and trailing frames publish no sessions',async()=>{
  log(source,'bad'.repeat(13000),'more');
  await pack();
  const original=readFileSync(file),data=gunzipSync(original);
  const injected=Buffer.from(data);
  injected.write('..',injected.indexOf('"harness":"pi"')+11);
  for(const bytes of [original.subarray(0,-4),gzipSync(injected),gzipSync(Buffer.concat([data,Buffer.from('x')]))]){
    writeFileSync(file,bytes);
    await expect(importHistory(file,false,home)).rejects.toThrow();
    expect(readdirSync(join(home,'history','sessions'),{recursive:true}).filter(n=>String(n).endsWith('.jsonl'))).toHaveLength(0);
  }
  writeFileSync(file,original);
  expect(await importHistory(file,false,home)).toMatchObject({imported:2});
});
test('late storage errors roll back additions and preserve previous sessions',async()=>{
  await pack();await importHistory(file,false,home);
  log(source,'later','new');
  await expect(importSessions(home,false,async add=>{
    for(const result of readHistory({HOME:source},source))add('import:later',result);
    throw Object.assign(new Error('disk full'),{code:'ENOSPC'});
  })).rejects.toThrow('disk full');
  expect(find('original')).toHaveLength(1);
  expect(find('later')).toHaveLength(0);
  expect(readdirSync(join(home,'history','sessions'),{recursive:true}).filter(n=>String(n).endsWith('.jsonl'))).toHaveLength(1);
});
test('packaged CLI offline operations need neither SSH nor a previous collection',()=>{
  const run=(dir:string,...args:string[])=>spawnSync(process.env.CAPSULE_NODE24??Bun.which('node')!,
    [join(import.meta.dir,'../lib/cli.js'),'recall',...args,'--json'],{cwd:root,env:{HOME:dir,PATH:root},encoding:'utf8'});
  const out=run(source,'export','-o',file);
  expect(out.status,out.stderr).toBe(0);
  expect(JSON.parse(out.stdout).file).toBe(file);
  const into=run(home,'import',file);
  expect(into.status,into.stderr).toBe(0);
  expect(JSON.parse(into.stdout).imported).toBe(1);
  expect(searchHistory(['original'],{},join(home,'.capsule')).items).toHaveLength(1);
  expect(run(home,'import',file,'--on-conflict','overwrite').status).not.toBe(0);
  expect(run(home,'export','--host','laptop').status).not.toBe(0);
});
