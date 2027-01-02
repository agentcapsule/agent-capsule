import {expect,test} from 'bun:test';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {chmodSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {codexRecord} from '../src/codex-rollout.ts';
import {indexCodexSession} from '../src/codex-index.ts';
import {customReceiverConfig} from './regression-corpus/RC-005-codex-custom-provider-and-paginated-history/fixture.ts';
import type {RecordValue} from '../src/types.ts';

const cli=resolve(import.meta.dir,'../src/cli.ts');
const reader=resolve(import.meta.dir,'codex-segmented-history-probe.py');
const fresh=()=>mkdtempSync(join(process.env.AGENT_GO_TEST_TMP??tmpdir(),'capsule-codex-segmented-'));

test.skipIf(process.platform==='win32')('indexing archived ancestors materializes them in oldest-first order before the leaf',async()=>{
  const root=fresh(),previous=process.env.CAPSULE_CODEX_BIN;
  try{
    const home=join(root,'home'),log=join(root,'calls.jsonl'),script=join(root,'fake-codex');
    const sessions=join(home,'sessions','2026','12','29'),archived=join(home,'archived_sessions');
    mkdirSync(sessions,{recursive:true});mkdirSync(archived,{recursive:true});
    const grandparentId=randomUUID(),grandparentPhysical=randomUUID(),parentId=randomUUID(),parentPhysical=randomUUID(),leafId=randomUUID();
    writeFileSync(join(archived,`rollout-2000-01-01T00-00-00-${grandparentId}_${grandparentPhysical}.jsonl`),
      JSON.stringify(codexRecord('session_meta',{id:grandparentId}))+'\n');
    writeFileSync(join(archived,`rollout-2000-01-01T00-00-01-${parentId}_${parentPhysical}.jsonl`),
      JSON.stringify(codexRecord('session_meta',{id:parentId,history_base:{thread_id:grandparentPhysical,end_ordinal_exclusive:1,end_byte_offset:1}}))+'\n');
    writeFileSync(join(sessions,`rollout-2026-12-29T00-00-00-${leafId}.jsonl`),
      JSON.stringify(codexRecord('session_meta',{id:leafId,history_base:{thread_id:parentPhysical,end_ordinal_exclusive:1,end_byte_offset:1}}))+'\n');
    writeFileSync(script,`#!${process.execPath}
const fs=require('node:fs'),readline=require('node:readline');
const archived=new Set(${JSON.stringify([grandparentId,parentId])}),unarchived=new Set();
readline.createInterface({input:process.stdin}).on('line',line=>{
  const request=JSON.parse(line);
  if(!request.method||request.method==='initialized')return;
  fs.appendFileSync(process.env.FAKE_CODEX_LOG,JSON.stringify(request)+'\\n');
  if(request.method==='thread/unarchive'){unarchived.add(request.params.threadId);process.stdout.write(JSON.stringify({id:request.id,result:{}})+'\\n');return;}
  if(request.method==='thread/archive'){unarchived.delete(request.params.threadId);process.stdout.write(JSON.stringify({id:request.id,result:{}})+'\\n');return;}
  if(request.method==='thread/resume'&&archived.has(request.params.threadId)&&process.env.FAKE_CODEX_REJECT_RESUME==='1'&&!unarchived.has(request.params.threadId)){
    process.stdout.write(JSON.stringify({id:request.id,error:{code:-32600,message:'thread is archived'}})+'\\n');return;
  }
  const result=request.method==='thread/list'?{data:[{id:request.params.includedThreadIds?.[0]??'leaf'}],nextCursor:null}
    :request.method==='thread/read'?{thread:{id:request.params.threadId}}:{};
  process.stdout.write(JSON.stringify({id:request.id,result})+'\\n');
});
`);
    chmodSync(script,0o755);
    process.env.CAPSULE_CODEX_BIN=script;process.env.FAKE_CODEX_LOG=log;
    process.env.FAKE_CODEX_REJECT_RESUME='1';
    expect(await indexCodexSession(home,leafId,root)).toEqual({status:'indexed',method:'app-server'});
    const calls=readFileSync(log,'utf8').trim().split('\n').map(line=>JSON.parse(line));
    expect(calls.map(call=>call.method)).toEqual([
      'initialize',
      'thread/resume','thread/unarchive','thread/resume','thread/archive',
      'thread/resume','thread/unarchive','thread/resume','thread/archive',
      'thread/read','thread/list','thread/list',
    ]);
    expect(calls.slice(1,9).map(call=>call.params)).toEqual([
      {threadId:grandparentId,excludeTurns:true},
      {threadId:grandparentId},
      {threadId:grandparentId,excludeTurns:true},
      {threadId:grandparentId},
      {threadId:parentId,excludeTurns:true},
      {threadId:parentId},
      {threadId:parentId,excludeTurns:true},
      {threadId:parentId},
    ]);
    writeFileSync(log,'');
    process.env.FAKE_CODEX_REJECT_RESUME='0';
    expect(await indexCodexSession(home,leafId,root)).toEqual({status:'indexed',method:'app-server'});
    const direct=readFileSync(log,'utf8').trim().split('\n').map(line=>JSON.parse(line));
    expect(direct.map(call=>call.method)).toEqual(['initialize','thread/resume','thread/resume','thread/read','thread/list','thread/list']);
    expect(direct.slice(1,3).map(call=>call.params)).toEqual([
      {threadId:grandparentId,excludeTurns:true},
      {threadId:parentId,excludeTurns:true},
    ]);
  }finally{
    if(previous===undefined)delete process.env.CAPSULE_CODEX_BIN;else process.env.CAPSULE_CODEX_BIN=previous;
    delete process.env.FAKE_CODEX_LOG;delete process.env.FAKE_CODEX_REJECT_RESUME;
    rmSync(root,{recursive:true,force:true});
  }
});

test.skipIf(!process.env.CAPSULE_CODEX_BIN)('restoring a segmented Codex session exposes every native history page',()=>{
  const binary=process.env.CAPSULE_CODEX_BIN!;
  const version=/codex-cli\s+(\d+)\.(\d+)/.exec(spawnSync(binary,['--version'],{encoding:'utf8'}).stdout??'');
  if(version&&Number(version[1])===0&&Number(version[2])<166){
    console.info('Skipping segmented native history gate: Codex '+version[0]+' predates segmented rollout support.');
    return;
  }
  const root=fresh();
  try{
    const project=join(root,'project'),home=join(root,'home'),codex=join(home,'.codex');
    const source=join(codex,'sessions','2000','01','01');
    mkdirSync(project,{recursive:true});mkdirSync(source,{recursive:true});
    writeFileSync(join(codex,'config.toml'),customReceiverConfig);
    const env={...process.env,HOME:home,CODEX_HOME:codex,CAPSULE_HOME:join(home,'.capsule')};
    const segmentIds=[randomUUID(),randomUUID(),randomUUID()];
    const wire=(rows:RecordValue[])=>rows.map(row=>JSON.stringify(row)+'\n').join('');
    const meta=(id:string,extra:RecordValue={})=>({id,cwd:project,timestamp:new Date(0).toISOString(),cli_version:'0.166.0-alpha.6',
      originator:'Codex Desktop',source:'vscode',model_provider:'vault-provider',history_mode:'paginated',...extra});
    const turns=(start:number,end:number,threadId:string)=>{
      const rows:RecordValue[]=[];
      for(let number=start;number<=end;number++){
        const turn=randomUUID(),question=`Question T${number}`,answer=`Answer T${number}`;
        const event=(payload:RecordValue)=>codexRecord('event_msg',payload);
        rows.push(event({type:'task_started',turn_id:turn}));
        for(const [role,text] of [['user',question],['assistant',answer]] as const){
          const human=role==='user';
          rows.push(codexRecord('response_item',{type:'message',role,content:[{type:human?'input_text':'output_text',text}]}));
          rows.push(event({type:'item_completed',thread_id:threadId,turn_id:turn,item:{
            type:human?'UserMessage':'AgentMessage',id:randomUUID(),
            content:[human?{type:'text',text,text_elements:[]}:{type:'Text',text}],
          }}));
        }
        rows.push(event({type:'task_complete',turn_id:turn,last_agent_message:answer}));
      }
      return rows;
    };
    let previousId='',previousBytes=0,previousOrdinal=0,childPath='';
    const ranges=[[1,2],[3,4],[5,7]] as const;
    for(const [index,id] of segmentIds.entries()){
      const base:RecordValue=index?{history_base:{thread_id:previousId,end_byte_offset:previousBytes,end_ordinal_exclusive:previousOrdinal}}:{};
      const rows:RecordValue[]=[{...codexRecord('session_meta',meta(id,base)),ordinal:previousOrdinal}];
      for(const row of turns(ranges[index][0],ranges[index][1],id))
        rows.push({...row,ordinal:previousOrdinal+rows.length});
      const path=join(source,`rollout-2000-01-01T00-00-0${index}-${id}.jsonl`);
      const contents=wire(rows);writeFileSync(path,contents);
      previousId=id;previousBytes=Buffer.byteLength(contents);previousOrdinal+=rows.length;childPath=path;
    }
    const run=(args:string[])=>{
      const result=spawnSync(process.execPath,[cli,...args,'--json'],{cwd:project,env,encoding:'utf8',timeout:30000});
      expect(result.status,result.stderr||result.error?.message).toBe(0);
      return JSON.parse(result.stdout);
    };
    const saved=run(['save','--harness','codex','--session',childPath,'-t','segmented-native','-w','none']);
    const restored=run(['load',saved.image,'--to','codex','--here']);
    expect(restored.codexDependencies).toHaveLength(2);
    expect(restored.codexIndex).toMatchObject({status:'indexed',method:'app-server'});
    const expected=Object.fromEntries([1,2,3,4,5,6,7].map(number=>[`Question T${number}`,`Answer T${number}`]));
    const native=spawnSync('python3',[reader,binary,restored.sessionId,project,JSON.stringify(expected)],
      {env,encoding:'utf8',timeout:30000});
    expect(native.status,native.stderr||native.error?.message).toBe(0);
    expect(JSON.parse(native.stdout)).toEqual({sidebar:true,turns:7,pages:7,nativeHistory:'turn-pages',resumed:true});
  }finally{rmSync(root,{recursive:true,force:true});}
},45000);