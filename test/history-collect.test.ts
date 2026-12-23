import {afterEach,beforeEach,expect,test} from 'bun:test';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,statSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {collectHistory,SourceError,type Source} from '../src/history/collect.ts';
import {readHistory} from '../src/history/read.ts';
import {planTree,snapshotTree} from '../src/tree.ts';
import {Store} from '../src/store.ts';

let root:string,home:string,folder:string,local:Source;
beforeEach(()=>{
  root=mkdtempSync(join(process.env.AGENT_GO_TEST_TMP??tmpdir(),'collect-fixture-'));
  home=join(root,'project','custom');folder=join(home,'history');
  mkdirSync(home,{recursive:true});
  local={name:'local',read:()=>readHistory({HOME:home},home)};
});
afterEach(()=>rmSync(root,{recursive:true,force:true}));
function session(message='hello',tail=''){
  const dir=join(home,'.pi','agent','sessions','--project--');
  mkdirSync(dir,{recursive:true});
  writeFileSync(join(dir,'p.jsonl'),[{type:'session',version:3,id:'same'},
    {type:'message',id:'a',message:{role:'user',content:message}}].map(row=>JSON.stringify(row)+'\n').join('')+tail);
}
const manifest=()=>JSON.parse(readFileSync(join(folder,'manifest.json'),'utf8'));
test('the manifest only counts current sessions and never includes text or paths from the source',async()=>{
  session('PRIVATE');
  const remote={...local,name:'ssh:demo'};
  const receipt=await collectHistory([remote],home,local);
  expect(receipt).toMatchObject({directory:folder,status:'complete',complete:2,partial:0});
  expect(receipt.sources.map(r=>r.clients.pi)).toEqual(Array(2).fill({sessions:1,messages:1,skipped:0}));
  expect(JSON.stringify(receipt)).not.toContain('PRIVATE');
  expect(JSON.stringify(manifest())).not.toContain('PRIVATE');
  expect(JSON.stringify(manifest())).not.toContain(home);
  const [a,b]=manifest().sessions;
  expect(a.path).not.toBe(b.path);
  const path=join(folder,a.path),previous=join(folder,b.path);
  expect(statSync(folder).mode&0o777).toBe(0o700);
  expect(statSync(path).mode&0o777).toBe(0o600);
  const original=statSync(path,{bigint:true});
  await collectHistory([remote],home,local);
  expect(statSync(path,{bigint:true}).mtimeNs).toBe(original.mtimeNs);
  const lastComplete=manifest().finished;
  session('updated','{');
  const interrupted=await collectHistory([{name:remote.name,read:()=>{throw new SourceError('interrupted');}}],home,local);
  expect(interrupted).toMatchObject({status:'partial',complete:0,partial:1});
  expect(interrupted.sources[0].issues).toEqual({'incomplete-log':1});
  expect(interrupted.sources[1]).toMatchObject({lastComplete,issues:{interrupted:1}});
  expect(manifest().sessions).toHaveLength(1);
  expect(manifest().sessions[0].gaps).toEqual(['incomplete-log']);
  expect(JSON.parse(readFileSync(previous,'utf8')).text).toBe('PRIVATE');
  expect(JSON.parse(readFileSync(path,'utf8')).text).toBe('updated');
  session('repaired');
  await collectHistory([],home,local);
  expect(manifest().sessions[0].path).toBe(a.path);
  expect(manifest().complete).toBe(1);
  expect(existsSync(join(home,'store'))).toBeFalse();
});

test('history under custom Capsule home stays private even across workspace and resource snapshots',async()=>{
  session();
  await collectHistory([],home,local);
  const project=join(root,'project');
  const store=new Store(join(root,'store'));
  for(const scope of ['workspace','resources'] as const){
    const report={count:0,excluded:[] as string[]};
    expect(planTree(project,100,scope).excluded).toContainEqual({path:'custom/history',reason:'private-history'});
    snapshotTree(store,project,report,scope,()=>true);
    expect(report.excluded).toContain('custom/history');
    expect(()=>snapshotTree(store,join(folder,'sessions'),report,scope)).toThrow('private Capsule history');
  }
});

test('rejects redirected directories and concurrent collection, releasing the lock after failure',async()=>{
  const other=join(root,'other');mkdirSync(other);
  symlinkSync(other,folder,'dir');
  await expect(collectHistory([],home,local)).rejects.toThrow('Unsafe history directory');
  expect(existsSync(join(other,'manifest.json'))).toBeFalse();
  rmSync(folder);
  const running=collectHistory([],home,{name:'local',async *read(){
    await expect(collectHistory([],home,local)).rejects.toThrow('lock history');
    throw new SourceError('unreachable');
  }});
  expect((await running).status).toBe('failed');
  expect((await collectHistory([],home,local)).status).toBe('complete');
});
