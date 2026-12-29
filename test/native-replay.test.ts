import {expect,test} from 'bun:test';
import {join,resolve} from 'node:path';
import {isId,scanQoderTranscript} from '../src/harnesses/qoder/format.ts';
import {getReceiver} from '../src/harnesses/registry.ts';
import type {NativeReplay} from '../src/harnesses/types.ts';
import type {RecordValue} from '../src/types.ts';

const imageId='a'.repeat(64);
function replay(host:'pi'|'dsh'|'claude'|'codex',rows:RecordValue[],leafId?:string){
  const receiver=getReceiver(host);
  if(!receiver.replay)throw new Error('Missing native replay for '+host);
  const cwd=resolve('replay-fixture');
  return [...receiver.replay({rows:()=>structuredClone(rows),header:rows[0],sourceId:'old',sessionId:'new',
    imageId,leafId,paths:{sourceCwd:cwd,cwd}})];
}

test('Pi selects a leaf by identity without discarding siblings or treating the header as an entry',()=>{
  const rows:RecordValue[]=[{type:'session',id:'old'},{id:'left'},{id:'right'}];
  const restored=replay('pi',rows,'left');
  expect(restored.slice(0,3)).toEqual([{type:'session',id:'new'},...rows.slice(1)]);
  expect(restored[3]).toMatchObject({customType:'agenti/selected-leaf',parentId:'left',data:{leafId:'left'}});
  expect(()=>replay('pi',rows,'old')).toThrow('Image leaf does not exist');
  expect(getReceiver('pi-roam').replay).toBeNull();
});

test('DSH rebinds local feedback only after the last inherited marker',()=>{
  const feedback=(seq:number)=>({type:'feedback/message-put',seq,data:{sessionId:'old'}});
  const marker=(seq:number)=>({type:'session/end-seed',seq,data:{inherited:true}});
  const header={id:'old',isSeeded:true};
  const rows:RecordValue[]=[header,marker(1),feedback(2),marker(3),feedback(4)];
  expect(replay('dsh',rows)).toEqual([{...header,id:'new'},...rows.slice(1,4),{...feedback(4),data:{sessionId:'new'}}]);
  expect(()=>replay('dsh',[header,feedback(1)])).toThrow('missing its inherited history marker');
});

test('Codex rebinds the rollout header without replacing unrelated IDs in later records',()=>{
  const event={type:'event_msg',payload:{id:'old'}};
  expect(replay('codex',[{type:'session_meta',payload:{id:'old',session_id:'old'}},event])).toEqual([
    {type:'session_meta',payload:{id:'new',session_id:'new',forked_from_id:'old'}},event,
  ]);
});

test('Claude excludes local permissions and undo history, preserving foreign references',()=>{
  const user={type:'user',session_id:'old'};
  const reply={type:'assistant',session_id:'other'};
  expect(replay('claude',[user,{type:'permission-mode'},{type:'file-history-snapshot'},{type:'file-history-delta'},reply]))
    .toEqual([{...user,session_id:'new',sessionId:'new'},{...reply,sessionId:'new'}]);
});

function qoderFixture(firstPath='note.txt'){
  const root=resolve('qoder-replay-fixture'),nativeCwd=join(root,'native'),sourceCwd=join(root,'archive'),cwd=join(root,'restored');
  const resources={source:join(root,'resources'),target:join(root,'loaded-resources')};
  const id=(n:number)=>'00000000-0000-4000-8000-00000000000'+n;
  const sourceId=id(1),sessionId=id(2),timestamp='2000-01-01T00:01:00Z';
  const base={sessionId:sourceId,cwd:nativeCwd,version:'1.2.5',entrypoint:'cli',isSidechain:false,timestamp};
  const tool=(id:string,file_path:string)=>({type:'tool_use',id,name:'Read',input:{file_path}});
  const calls=[tool('call_note',firstPath),tool('call_draft',join(sourceCwd,'draft.txt')),tool('call_rule',join(resources.source,'rule.txt'))];
  const text=join(nativeCwd,'literal.txt');
  const rows:RecordValue[]=[
    {...base,type:'user',uuid:id(3),parentUuid:null,requestSetId:id(7),humanInput:{text,mode:'prompt'},origin:{kind:'human'},
      message:{role:'user',content:[{type:'text',text}],stop_reason:null}},
    {...base,type:'assistant',uuid:id(4),parentUuid:id(3),message:{role:'assistant',content:calls,stop_reason:'tool_use'}},
    {...base,type:'user',uuid:id(5),parentUuid:id(4),message:{role:'user',stop_reason:null,
      content:calls.map(({id})=>({type:'tool_result',tool_use_id:id,content:text,is_error:false}))}},
    {...base,type:'assistant',uuid:id(6),parentUuid:id(5),message:{role:'assistant',stop_reason:'end_turn',
      content:[{type:'text',text:'Read completed.'}]}},
    {...base,type:'system',subtype:'compact_boundary',uuid:id(8),parentUuid:null,logicalParentUuid:id(6),
      isCompactSummary:true,requiresActiveLeafCommit:true,level:'info',content:'Conversation compacted',
      compactMetadata:{trigger:'manual',preservedSegment:{headUuid:id(6),anchorUuid:id(9),tailUuid:id(6),messageUuids:[id(6)]}}},
    {...base,type:'user',uuid:id(9),parentUuid:id(8),isCompactSummary:true,isCompactionPrefix:true,
      message:{role:'user',content:[{type:'text',text:'Fixture summary'}]}},
    {type:'active-leaf',sessionId:sourceId,leafUuid:id(6),compactBoundaryUuid:id(8),explicit:false,timestamp:Date.parse(timestamp)},
  ];
  const input={rows:()=>rows,header:rows[0],sourceId,sessionId,imageId,paths:{sourceCwd,cwd,resources}} satisfies NativeReplay;
  return {input,rows,text,leafId:id(5)};
}

const replayQoder=(input:NativeReplay)=>[...getReceiver('qoder').replay!(input)];

test('Qoder native replay rebinds record ancestry and tool paths without rewriting historical text',()=>{
  const {input,rows,text}=qoderFixture(),before=structuredClone(rows);
  expect(scanQoderTranscript(rows,{archive:true})).toMatchObject({id:input.sourceId,hasCompaction:true});
  const replayed=replayQoder(input);
  const [question,call,result,answer,boundary,summary,active]=replayed;
  expect(scanQoderTranscript(replayed,{archive:true})).toMatchObject({id:input.sessionId,cwd:input.paths.cwd,hasCompaction:true});
  const ids=replayed.slice(0,-1).map(row=>row.uuid);
  expect(new Set(ids).size).toBe(6);
  expect(ids.every(id=>isId(id)&&!rows.some(row=>row.uuid===id))).toBe(true);
  expect(question).toMatchObject({parentUuid:null,message:{content:[{type:'text',text}]}});
  expect(isId(question.requestSetId)).toBe(true);
  expect(question.requestSetId).not.toBe(rows[0].requestSetId);
  expect([call.parentUuid,result.parentUuid,answer.parentUuid]).toEqual(ids.slice(0,3));
  expect(boundary).toMatchObject({parentUuid:null,logicalParentUuid:answer.uuid,compactMetadata:{preservedSegment:{
    headUuid:answer.uuid,anchorUuid:summary.uuid,tailUuid:answer.uuid,messageUuids:[answer.uuid]}}});
  expect(summary.parentUuid).toBe(boundary.uuid);
  expect(active).toMatchObject({leafUuid:answer.uuid,compactBoundaryUuid:boundary.uuid});
  expect(call).toMatchObject({message:{content:[{input:{file_path:join(input.paths.cwd,'note.txt')}},
    {input:{file_path:join(input.paths.cwd,'draft.txt')}},{input:{file_path:join(input.paths.resources.target,'rule.txt')}}]}});
  expect(result.message).toEqual(rows[2].message);
  expect(rows).toEqual(before);
});

test('Qoder native replay rejects explicit branch selection and mismatched source identity',()=>{
  const {input,leafId}=qoderFixture();
  expect(()=>replayQoder({...input,leafId})).toThrow('selecting a branch is not supported');
  expect(()=>replayQoder({...input,sourceId:input.sessionId})).toThrow('archived session identity mismatch');
  expect(()=>getReceiver('qoder').useId('not-a-uuid')).toThrow('invalid target session identity');
});

test('Qoder native replay refuses a historical file path outside the captured roots',()=>{
  const {input}=qoderFixture(join('..','uncaptured','note.txt'));
  expect(()=>replayQoder(input)).toThrow('refers outside the captured workspace');
});
