import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {writeJsonRows} from '../../../src/session-io.ts';
import {fixture as roamFixture} from '../../pi-roam-fixture.ts';
import {writeAntigravityFixture} from '../../antigravity-fixture.ts';
import type {Harness,NativeReceiverHarness} from '../../../src/harnesses/catalog.ts';
import type {RecordValue} from '../../../src/types.ts';

export const shellName:Record<Exclude<NativeReceiverHarness,'pi-roam'>,string> = {codex:'exec_command', dsh:'bash', pi:'bash', claude:'Bash', qoder:'Bash'};
export const question = '启动控制台。';
export const answer = '已启动并打开原版控制台，本地页面正常。未启动测试任务。';
export const followup = '请保留示例占位符 <API_TOKEN>。';
export const finalAnswer = '示例占位符已保留。';
export const ambient = '<environment_context><workspace_roots>one,two</workspace_roots><subagents>ready</subagents></environment_context>';
export const resultText = 'console ready';
export const toolId = 'call_console';

export const qoderFixtureId='00000000-0000-4000-8000-000000000006';

function qoderRows(cwd:string):RecordValue[]{
  const node=(n:number)=>'00000000-0000-4000-8001-'+String(n).padStart(12,'0');
  const row=(n:number,type:'user'|'assistant',content:RecordValue[],stop:string|null=null):RecordValue=>({
    type,cwd,version:'1.2.5',entrypoint:'cli',isSidechain:false,sessionId:qoderFixtureId,
    uuid:node(n),parentUuid:n===1?null:node(n-1),timestamp:'2000-01-01T00:01:00Z',
    message:{role:type,content,stop_reason:stop},
  });
  const human=(n:number,text:string)=>({...row(n,'user',[{type:'text',text}]),humanInput:{text,mode:'prompt'},origin:{kind:'human'},requestSetId:node(n+100)});
  return [human(1,question),row(2,'assistant',[{type:'tool_use',id:toolId,name:'Write',input:{file_path:'console.txt',content:'ready'}}],'tool_use'),
    row(3,'user',[{type:'tool_result',tool_use_id:toolId,content:resultText,is_error:false}]),
    row(4,'assistant',[{type:'text',text:answer}],'end_turn'),human(5,followup),row(6,'assistant',[{type:'text',text:finalAnswer}],'end_turn')];
}

export function qoderCompactedFixture(cwd:string,preserve:boolean) {
  const rows=qoderRows(cwd);
  const makeId=(n:number)=>`00000000-0000-4000-8002-${String(n).padStart(12,'0')}`;
  const final=rows.at(-1)!;
  const context={cwd,version:'1.2.5',entrypoint:'cli',isSidechain:false,sessionId:qoderFixtureId,timestamp:final.timestamp};
  const thinking={...context,type:'assistant',uuid:makeId(1),parentUuid:final.parentUuid,
    message:{role:'assistant',content:[{type:'thinking',thinking:'ignored thinking'}],stop_reason:null}};
  rows.splice(rows.length-1,0,thinking);
  final.parentUuid=thinking.uuid;
  const boundary={...context,type:'system',subtype:'compact_boundary',uuid:makeId(2),parentUuid:null,
    isCompactSummary:true,logicalParentUuid:final.uuid,content:'Conversation compacted',level:'info',
    ...(preserve?{}:{requiresActiveLeafCommit:true}),compactMetadata:{trigger:preserve?'manual':'auto',preTokens:100,
      ...(preserve?{preservedSegment:{headUuid:thinking.uuid,tailUuid:final.uuid,anchorUuid:makeId(4),
        messageUuids:[thinking.uuid,final.uuid]}}:{})}} satisfies RecordValue;
  const summary={...context,type:'user',uuid:makeId(3),parentUuid:boundary.uuid,isCompactSummary:true,isCompactionPrefix:true,
    message:{role:'user',content:[{type:'text',text:'compact fixture internal summary'}]}} satisfies RecordValue;
  const attachment={...context,type:'attachment',uuid:makeId(4),parentUuid:summary.uuid,isCompactionPrefix:true,
    attachment:{type:'environment',snapshot:'must not leave the source'}};
  const commit={type:'active-leaf',sessionId:qoderFixtureId,leafUuid:preserve?final.uuid:attachment.uuid,
    explicit:false,timestamp:Date.parse(String(context.timestamp)),...(preserve?{}:{compactBoundaryUuid:boundary.uuid})};
  return {before:rows,after:[...rows,boundary,summary,attachment,commit] as RecordValue[],boundary,summary,commit};
}

export const qoderWriteName:Record<Exclude<NativeReceiverHarness,'pi-roam'>,string>={pi:'write',dsh:'write',codex:'exec_command',claude:'Write',qoder:'Write'};

export function sourceNative(host: Harness, cwd: string): RecordValue[] {
  if(host==='qoder')return qoderRows(cwd);
  // Raw native rows are frozen independently of the production reader/writer.
  const template=readFileSync(join(import.meta.dir,'native',host+'.jsonl'),'utf8');
  return template.trimEnd().split('\n').map(line=>JSON.parse(line,(_key,value)=>
    value==='/fixture/workspace' ? cwd : value) as RecordValue);
}

export function writeNativeFixture(host:Harness,root:string,cwd:string):string {
  if(host==='pi-roam'){
    const {worker,server}=roamFixture(cwd);
    worker.db.exec('DELETE FROM "pi.harness.durable:entries" WHERE conversation_id=10; DELETE FROM "pi.harness.durable:entry_heads" WHERE conversation_id=10');
    worker.append(13,10,{kind:'pi.reset',head:13});
    worker.append(14,10,{kind:'pi.user',model:[{role:'user',content:question}]});
    worker.append(15,10,worker.answer(answer));
    worker.append(16,10,{kind:'pi.user',model:[{role:'user',content:followup}]});
    worker.append(17,10,worker.answer(finalAnswer));
    worker.close();server.close();
    return worker.path;
  }
  const rows=sourceNative(host,cwd);
  if(host==='antigravity')return writeAntigravityFixture(join(root,host),cwd,rows).session;
  const path=join(root,host==='qoder'?qoderFixtureId+'.jsonl':host==='dsh'?'session.v4.jsonl':'session.jsonl');
  writeJsonRows(path,rows);
  return path;
}
