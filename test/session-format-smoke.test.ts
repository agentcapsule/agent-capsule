import {expect, test} from 'bun:test';
import {execFileSync,spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {createHash,randomUUID} from 'node:crypto';
import {appendFileSync,chmodSync,existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {validateDistributionGraph} from '../src/distribution.ts';
import {createBundle, unbundle} from '../src/bundle.ts';
import {rewriteClaudeArchive} from '../src/claude-transcript.ts';
import {registeredHarnesses} from '../src/harnesses/catalog.ts';
import {save, load, saveCollection} from '../src/image.ts';
import {rowsFromFile, writeJsonRows} from '../src/session-io.ts';
import {Store} from '../src/store.ts';
import {DatabaseSync} from '../src/sqlite.ts';
import type {FileNode, Image, RecordValue, TreeNode} from '../src/types.ts';
import {sourceNative, finalAnswer, question, resultText, shellName,qoderWriteName,qoderFixtureId,qoderCompactedFixture,toolId} from './regression-corpus/RC-002-codex-ambient-xml-and-file-mentions/fixture.ts';
import {nativeSurface} from './regression-corpus/native-surface.ts';
import {validateNativeStream} from '../src/json-admission.ts';
import {t3Input} from './t3code-fixture.ts';
import {writeAntigravityFixture} from './antigravity-fixture.ts';
import {planQoderPublication,publishQoderSession} from '../src/harnesses/qoder/receive.ts';
import {projectQoderHistory,qoderAdapter,qoderSuccessorRecord} from '../src/harnesses/qoder/adapter.ts';
import {querySessions} from '../src/cli-sessions.ts';
import {resumeCommand,shellWord} from '../src/cli-paths.ts';

// These examples require lossless native JSONL. The Chord example and
// text-only archive have a separate round trip in pi-roam.test.ts.
const qoderPlatform=process.platform==='linux'||process.platform==='darwin'&&process.arch==='arm64';
const logs=registeredHarnesses.filter(host=>host!=='pi-roam');
type LogHost=typeof logs[number];
const pages = {pi:'pi', codex:'codex', claude:'claude-code', dsh:'deepseek-harness', antigravity:'antigravity',qoder:'qodercli',t3code:'t3code'} satisfies Record<LogHost,string>;

// Section 2 shows a native prefix or a user record. Complete that literal
// example with a frozen, host-specific transcript that includes a shell call.
function completeExample(host:LogHost, cwd:string):RecordValue[] {
  const doc = readFileSync(join(import.meta.dir,'../docs/session-formats',pages[host]+'.md'),'utf8');
  const block = /^## 2\.[^\n]*\n([\s\S]*?)(?=^## 3\.)/m.exec(doc)?.[1];
  const lines = /^`{3}jsonl?\r?\n([\s\S]*?)\r?\n`{3}$/m.exec(block??'')?.[1];
  if (!lines) throw new Error('Missing native example in '+pages[host]);
  const example:RecordValue[] = lines.split('\n').map(line=>JSON.parse(line,(_key,v)=>v==='/work/demo'?cwd:v));
  if(host==='t3code')return example;
  const rows = sourceNative(host,cwd);
  switch (host) {
    case 'dsh': return [...example,...rows.slice(3)];
    case 'pi':
      return [...example,...rows.slice(2).map(row=>row.parentId===rows[1].id?{...row,parentId:example[1].id}:row)];
    case 'claude':
      // A content edit changes both the wire-message digest and the request
      // digest. Verify the frozen archive before rebinding either reference.
      return [...rewriteClaudeArchive(rows,row=>{
        if(row.uuid===rows[0].uuid) return example[0];
        row.sessionId=example[0].sessionId;
        if(row.parentUuid===rows[0].uuid) row.parentUuid=example[0].uuid;
        return row;
      })];
    case 'antigravity':
    case 'qoder': return [...example,...rows.slice(1)];
    case 'codex': return [rows[0],...example,...rows.slice(1)];
  }
}

// Independent reader for small test bundles. A coordinated writer/reader
// change must still satisfy the published magic, byte counts, order and hashes.
function readWire(file:string) {
  const bytes=readFileSync(file);
  expect(bytes.subarray(0,8).toString('ascii')).toBe('CAPSULE1');
  let at=8;
  function frame() {
    const size=bytes.readUInt32BE(at); at+=4;
    expect(size).toBeLessThanOrEqual(128*1024);
    const chunk=bytes.subarray(at,at+size); at+=size;
    expect(chunk.length).toBe(size);
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(chunk));
  }
  const header=frame(), objects=new Map<string,Buffer>();
  let previous='';
  for(let n=0;n<header.objects;n++) {
    const {op,id,size}=frame();
    expect(op).toBe('object');
    expect(id>previous).toBe(true); previous=id;
    const payload=bytes.subarray(at,at+size); at+=size;
    expect(payload.length).toBe(size);
    expect(createHash('sha256').update(payload).digest('hex')).toBe(id);
    objects.set(id,payload);
  }
  expect(at).toBe(bytes.length);
  expect(header).toEqual({version:1,image:header.image,base:null,objects:objects.size});
  return {image:header.image as string,objects};
}

for (const host of logs) {
  test(host+' documented example survives native capture, offline distribution and receiver projection',async()=>{
    const root=realpathSync(mkdtempSync(join(tmpdir(),'capsule-format-')));
    try {
      const sender=join(root,'sender');
      const cwd=join(sender,'project'); mkdirSync(cwd,{recursive:true});
      const marker=Buffer.from([0,255,1,2,3]);
      writeFileSync(join(cwd,'sample.bin'),marker);
      const rows=completeExample(host,cwd);
      const indexed=host==='t3code'?t3Input(sender,cwd,[question,finalAnswer]):undefined;
      const session=host==='antigravity' ? writeAntigravityFixture(join(sender,'agy'),cwd,rows).session :
        join(sender,host==='qoder'?qoderFixtureId+'.jsonl':host==='dsh'?'session.v4.jsonl':'session.jsonl');
      if(!indexed&&host!=='antigravity') writeJsonRows(session,rows);
      const source=new Store(join(sender,'store'));
      const {image}=save(source,{harness:host,workspace:cwd,...(indexed??{session}),ref:'source',...(indexed?{workspaceMode:'all' as const}:{}),statCache:false});
      const file=join(root,'sample.capsule');
      await createBundle(source,image,file);
      renameSync(sender,join(root,'unmounted-sender'));
      const wire=readWire(file);
      expect(wire.image).toBe(image);
      const manifest:Image=JSON.parse(wire.objects.get(image)!.toString());
      expect(manifest).toMatchObject({kind:'image',version:1,harness:host,cwd});
      const workspace:TreeNode=JSON.parse(wire.objects.get(manifest.workspace)!.toString());
      expect(workspace.kind).toBe('tree');
      const entry=workspace.entries.find(entry=>entry.name==='sample.bin');
      expect(entry?.kind).toBe('file');
      const node:FileNode=JSON.parse(wire.objects.get(entry!.id!)!.toString());
      expect(node.kind).toBe('file');
      expect(Buffer.concat(node.chunks.map(id=>wire.objects.get(id)!))).toEqual(marker);
      const native=Buffer.concat(manifest.native.map(id=>wire.objects.get(id)!)).toString('utf8');
      expect(native.trimEnd().split('\n').map(s=>JSON.parse(s))).toEqual(rows);
      for (const id of [manifest.workspace,manifest.view.model,manifest.view.header,...manifest.view.messages]) {
        expect(wire.objects.has(id)).toBe(true);
      }
      const receiver=new Store(join(root,'empty-receiver'));
      await unbundle(receiver,file,{ref:'received',expected:null});
      expect(receiver.readRef('received')).toBe(image);
      const target=host==='pi'?'dsh':'pi';
      const restored=load(receiver,'received',join(root,'restored'),target);
      expect(readFileSync(join(restored.workspace,'sample.bin'))).toEqual(marker);
      const chat=nativeSurface(target,rowsFromFile(restored.session));
      expect(chat.conversation).toContainEqual({role:'user',text:question});
      if(host==='t3code'){
        expect(chat.conversation.at(-1)).toEqual({role:'assistant',text:finalAnswer});
        expect(chat.calls).toEqual([]);
        const t3=load(receiver,image,join(root,'native-receiver'),host);
        expect(t3.t3code).toMatchObject({provider:'codex',status:'isolated'});
        expect(nativeSurface('codex',rowsFromFile(t3.session)).conversation).toEqual(chat.conversation);
        return;
      }
      if(host!=='dsh'&&host!=='qoder') expect(chat.conversation).toContainEqual({role:'user',text:'Check the table.'});
      expect(chat.conversation.at(-1)).toEqual({role:'assistant',text:finalAnswer});
      expect(chat.calls).toHaveLength(1);
      expect(chat.calls[0].name).toBe(host==='qoder'?qoderWriteName[target]:shellName[target]);
      expect(chat.results).toHaveLength(1);
      expect(chat.results[0].id).toBe(chat.calls[0].id);
      expect(chat.results[0].text).toContain(resultText);
      if(host==='antigravity') {
        const unsupported=join(root,'native-receiver');
        expect(()=>load(receiver,image,unsupported,host)).toThrow('CAPSULE_RECEIVER_UNVERIFIED');
        expect(existsSync(unsupported)).toBe(false);
      }
    } finally {rmSync(root,{recursive:true,force:true});}
  });
}

const invalidSamples = {
  t3code(rows) {rows[0].version=99;return /Invalid T3 Code/;},
  pi(rows) { rows[0].version=99; return /version|format|header/i; },
  dsh(rows) { rows.at(-1)!.data={turn:-1,reason:{kind:'completed'}}; return /unpaired turn end/i; },
  codex(rows) {
    rows.push({type:'response_item',timestamp:'2000-01-01T00:01:00Z',
      payload:{type:'function_call_output',call_id:'missing-call',output:'orphan'}});
    return /unpaired|orphan/i;
  },
  claude(rows) { rows[0].message={role:'user',content:'Changed after sealing the request'}; return /missing message|digest/i; },
  antigravity(rows) { rows[1].step_index=rows[0].step_index; return /duplicate|step index|gap between indexed steps/i; },
  qoder(rows) { rows.splice(3); return /no complete turn/i; },
} satisfies Record<LogHost,(rows:RecordValue[])=>RegExp>;

for (const host of logs) {
  test(host+' rejects an invalid native history before publishing the image ref',()=>{
    const root=realpathSync(mkdtempSync(join(tmpdir(),'capsule-invalid-')));
    try {
      const workspace=join(root,'project'); mkdirSync(workspace);
      const rows=host==='t3code'?completeExample(host,workspace):sourceNative(host,workspace);
      const reason=invalidSamples[host](rows);
      if(host==='t3code'){
        expect(()=>validateNativeStream([Buffer.from(rows.map(row=>JSON.stringify(row)).join('\n')+'\n')],host)).toThrow(reason);
        return;
      }
      const session=host==='antigravity' ? writeAntigravityFixture(join(root,'agy'),workspace,rows).session :
        join(root,host==='qoder'?qoderFixtureId+'.jsonl':host==='dsh'?'session.v4.jsonl':'session.jsonl');
      if(host!=='antigravity') writeJsonRows(session,rows);
      const store=new Store(join(root,'store'));
      expect(()=>save(store,{harness:host,session,workspace,ref:'invalid',statCache:false})).toThrow(reason);
      expect(store.readRef('invalid')).toBeNull();
    } finally {rmSync(root,{recursive:true,force:true});}
  });
}

test('the review example in the image specification matches the shipped binary',()=>{
  const docs=join(import.meta.dir,'../docs');
  const file=join(docs,'samples/systems-paper-reviewer.capsule');
  const spec=readFileSync(join(docs,'CAPSULE-IMAGE-V1.md'),'utf8');
  const {image,objects}=readWire(file);
  expect(spec).toContain(image);
  expect(spec).toContain(objects.size+' objects');
  const manifest=JSON.parse(objects.get(image)!.toString());
  expect(manifest).toMatchObject({harness:'codex',workspaceMode:'skeleton'});
  expect(manifest.native).toHaveLength(1);
  expect(manifest.view.messages).toHaveLength(8);
});

test('Qoder archive admission ties canonical session records to their view and identity',()=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'capsule-qoder-admission-')));
  try{
    const cwd=join(root,'project');mkdirSync(cwd);
    const session=join(root,qoderFixtureId+'.jsonl');writeJsonRows(session,sourceNative('qoder',cwd));
    const store=new Store(join(root,'store')), result=save(store,{harness:'qoder',session,workspace:cwd});
    expect(validateDistributionGraph(store,result.image).has(result.image)).toBe(true);
    const image=store.image(result.image);
    const changed=store.putJson({...image,view:{...image.view,messages:[image.view.messages[1],...image.view.messages.slice(1)]}});
    expect(()=>validateDistributionGraph(store,changed)).toThrow('portable view does not match the admitted transcript');
    const swapped=store.putJson({...image,cwd:join(root,'unrelated')});
    expect(()=>validateDistributionGraph(store,swapped)).toThrow('portable workspace or session identity mismatch');
    const enrichedRows=[...rowsFromFile(session)];
    enrichedRows[0].profile={mode:'fixture-private'};
    const enriched=store.put(Buffer.from(enrichedRows.map(row=>JSON.stringify(row)+'\n').join('')));
    const unfiltered=store.putJson({...image,native:[enriched]});
    expect(()=>validateDistributionGraph(store,unfiltered)).toThrow('noncanonical conversation row');
  }finally{rmSync(root,{recursive:true,force:true});}
});


test('Qoder joins narration only to its bound native response',()=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'qoder-narration-')));
  try{
    const workspace=join(root,'project'),session=join(root,qoderFixtureId+'.jsonl'),store=new Store(join(root,'store'));
    mkdirSync(workspace);
    const [user,call,...remaining]=sourceNative('qoder',workspace);
    const narration={...call,uuid:randomUUID(),responseGroupId:'fixture_response',message:{role:'assistant',id:'msg_fixture',
      stop_reason:null,content:[{type:'text',text:'A verified narration fragment.'}]}};
    const terminal={...call,parentUuid:narration.uuid,responseGroupId:narration.responseGroupId,
      message:{...(call.message as RecordValue),id:'msg_fixture'}};
    const options={harness:'qoder' as const,session,workspace,workspaceMode:'none' as const,statCache:false,ref:'narration'};
    writeJsonRows(session,[user,narration,terminal,...remaining]);
    const {image}=save(store,options),value=store.image(image);
    const archived=value.native.flatMap(id=>[...rowsFromFile(store.objectPath(id))]);
    expect(archived[1].message.content).toEqual([{type:'text',text:'A verified narration fragment.'},...((call.message as RecordValue).content as RecordValue[])]);
    expect(archived.map(row=>row.uuid)).toEqual([user.uuid,call.uuid,...remaining.map(row=>row.uuid)]);
    expect(validateDistributionGraph(store,image).has(image)).toBe(true);
    for(const mismatched of [{...terminal,responseGroupId:'unrelated_response'},
      {...terminal,message:{...terminal.message,id:'unrelated_message'}}]){
      writeFileSync(session,[user,narration,mismatched,...remaining].map(row=>JSON.stringify(row)).join('\n')+'\n');
      expect(()=>save(store,options)).toThrow('invalid assistant response fragment');
      expect(store.readRef('narration')).toBe(image);
    }
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('Qoder preserves paired file, shell and MCP operations as inert history',()=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'capsule-qoder-tools-')));
  try{
    const cwd=join(root,'project');mkdirSync(cwd);
    const session=join(root,qoderFixtureId+'.jsonl');
    const rows=sourceNative('qoder',cwd);
    const specs:[string,RecordValue][]=[
      ['Read',{file_path:join(cwd,'old.txt'),offset:1,limit:3}],
      ['Write',{file_path:'new.txt',content:'new fixture'}],
      ['Edit',{file_path:'old.txt',old_string:'before',new_string:'after'}],
      ['Bash',{command:'touch command-sentinel.txt',description:'history only'}],
      ['mcp_list',{keyword:'fixture'}],
      ['mcp_call',{toolName:'mcp__fixture__test',arguments:{value:'synthetic'}}],
    ];
    const calls=specs.map(([name,input],i)=>({type:'tool_use',name,input,id:`call_${i}`}));
    const picture={type:'image',source:{type:'base64',mediaType:'image/png',
      data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/Wb8AAAAASUVORK5CYII='}};
    const results=calls.map(({id},i)=>({type:'tool_result',tool_use_id:id,
      content:i===0?[picture]:i%2?[{type:'text',text:`result ${i}`}]:`result ${i}`,is_error:i===2}));
    (rows[1].message as RecordValue).content=calls;
    (rows[2].message as RecordValue).content=[...results].reverse();
    writeJsonRows(session,rows);
    const original=readFileSync(session);
    const store=new Store(join(root,'store'));
    const options={harness:'qoder' as const,session,workspace:cwd,workspaceMode:'all' as const};
    const {image:id}=save(store,options);
    const image=store.image(id);
    expect(validateDistributionGraph(store,id).has(id)).toBe(true);
    const messages=image.view.messages.map(ref=>store.json<RecordValue>(ref));
    const paired=messages.filter(row=>row.role==='toolResult');
    expect(paired.map(({toolCallId,toolName,isError})=>({toolCallId,toolName,isError}))).toEqual(
      calls.map(({id,name},i)=>({toolCallId:id,toolName:name,isError:i===2})).reverse());
    expect(paired.map(({content})=>content)).toEqual(results.map(({content})=>
      typeof content==='string'?[{type:'text',text:content}]:content).reverse());
    if(qoderPlatform){
      const restored=load(store,id,join(root,'target'),'qoder');
      const native=[...rowsFromFile(restored.session)];
      expect(native[1].message.content).toEqual(calls.map(call=>['Read','Write','Edit'].includes(call.name)
        ? {...call,input:{...call.input,file_path:join(restored.workspace,call.name==='Write'?'new.txt':'old.txt')}}:call));
      expect(native[2].message.content).toEqual([...results].reverse());
      expect(existsSync(join(restored.workspace,'command-sentinel.txt'))).toBe(false);
      expect(existsSync(join(restored.workspace,'new.txt'))).toBe(false);
    }
    expect(readFileSync(session)).toEqual(original);
    expect(existsSync(join(cwd,'command-sentinel.txt'))).toBe(false);
    for(const [mutate,reason] of [
      [(bad:RecordValue[])=>{(bad[2].message as RecordValue).content=[results[0],results[0]];},'invalid or unpaired tool result'],
      [(bad:RecordValue[])=>{(bad[1].message as RecordValue).content=[calls[0],calls[0]];},'unsupported tool or assistant content'],
      [(bad:RecordValue[])=>{(bad[1].message as RecordValue).content=[{...calls[0],input:[]}];},'unsupported tool or assistant content'],
      [(bad:RecordValue[])=>{(bad[2].message as RecordValue).content=[{...results[0],content:[{type:'unknown'}]}];},'unsupported tool result block'],
      [(bad:RecordValue[])=>{(bad[2].message as RecordValue).content=[{...results[0],content:[{type:'image',source:{type:'url',url:'file:///fixture/private'}}]}];},'unsupported tool result block'],
    ] as const){
      const bad=structuredClone(rows);
      mutate(bad);
      writeFileSync(session,bad.map(row=>JSON.stringify(row)+'\n').join(''));
      expect(()=>save(store,options)).toThrow(reason);
    }
  }finally{rmSync(root,{recursive:true,force:true});}
});

for(const preserve of [true,false])test(`Qoder validates a compact boundary ${preserve?'with retained ancestry':'with an explicit commit'}`,()=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'capsule-qoder-compact-')));
  try{
    const cwd=join(root,'project');mkdirSync(cwd);
    const session=join(root,qoderFixtureId+'.jsonl');
    const fixture=qoderCompactedFixture(cwd,preserve);
    writeJsonRows(session,fixture.after);
    const store=new Store(join(root,'store'));
    const options={harness:'qoder' as const,session,workspace:cwd,workspaceMode:'all' as const,ref:'compact'};
    const {image:id}=save(store,options);
    const image=store.image(id);
    expect(image.view.summaryRows).toEqual([6]);
    expect(store.json(image.view.messages[6])).toMatchObject({role:'user',content:[{text:'compact fixture internal summary'}]});
    expect(validateDistributionGraph(store,id).has(id)).toBe(true);
    const undifferentiated=store.putJson({...image,view:{...image.view,summaryRows:[]}});
    expect(()=>validateDistributionGraph(store,undifferentiated)).toThrow('portable view does not match');
    if(qoderPlatform){
      const recovered=load(store,id,join(root,'target'),'qoder');
      const rows=[...rowsFromFile(recovered.session)];
      const boundary=rows.find(row=>row.subtype==='compact_boundary');
      const summary=rows.find(row=>row.type==='user'&&row.isCompactSummary);
      const commit=rows.at(-1);
      expect(summary.parentUuid).toBe(boundary.uuid);
      expect(boundary.logicalParentUuid).toBe(rows[5].uuid);
      expect(commit.leafUuid).toBe(preserve?rows[5].uuid:summary.uuid);
      expect(preserve?boundary.compactMetadata.preservedSegment:commit.compactBoundaryUuid).toEqual(preserve?{
        headUuid:rows[5].uuid,tailUuid:rows[5].uuid,anchorUuid:summary.uuid,messageUuids:[rows[5].uuid],
      }:boundary.uuid);
      expect(rows.some(row=>row.type==='attachment')).toBe(false);
      expect(JSON.stringify(rows)).not.toContain('ignored thinking');
    }
    const reject=(rows:RecordValue[],reason:string)=>{
      writeFileSync(session,rows.map(row=>JSON.stringify(row)+'\n').join(''));
      expect(()=>save(store,options)).toThrow(reason);
      expect(store.readRef('compact')).toBe(id);
    };
    reject(fixture.after.slice(0,-1),'compaction summary or active leaf was not committed');
    reject(fixture.after.map(row=>row.uuid===fixture.boundary.uuid?{...row,logicalParentUuid:fixture.before[0].uuid}:row),
      'invalid compaction boundary');
    reject(fixture.after.map(row=>row.uuid===fixture.summary.uuid?{...row,humanInput:{text:'not an original prompt'}}:row),
      'invalid or uncommitted compaction summary');
    if(preserve)reject(fixture.after.map(row=>row.uuid===fixture.boundary.uuid?{...row,compactMetadata:{...fixture.boundary.compactMetadata,
      preservedSegment:{...fixture.boundary.compactMetadata.preservedSegment,messageUuids:[fixture.before[0].uuid]}}}:row),'compaction segment UUIDs');
    if(!preserve){
      const input={...fixture.before[0],uuid:randomUUID(),parentUuid:fixture.before.at(-1)!.uuid,requestSetId:randomUUID()};
      const suffix=fixture.after.slice(fixture.before.length);
      reject([...fixture.before,input,{...fixture.boundary,logicalParentUuid:input.uuid},...suffix.slice(1)],
        'no completed turn after committed compaction');
      writeFileSync(session,[...fixture.after,{...input,parentUuid:fixture.commit.leafUuid}].map(row=>JSON.stringify(row)+'\n').join(''));
      const afterIdle=store.image(save(store,{...options,ref:'idle-compact',workspaceMode:'none',
        content:{chat:'full',skills:'none',paths:'keep'}}).image);
      expect(afterIdle.workspaceMode).toBe('none');
      expect(afterIdle.view.summaryRows).toEqual([6]);
    }
    if(preserve)reject(fixture.after.map(row=>row.uuid===fixture.boundary.uuid?{...row,compactMetadata:{...fixture.boundary.compactMetadata,
      preservedSegment:{...fixture.boundary.compactMetadata.preservedSegment,headUuid:fixture.before[2].uuid,
        messageUuids:fixture.before.slice(2).map(row=>row.uuid)}}}:row),'compaction segment splits a tool-call group');
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('Qoder transfers authored XML and preserves the outcome of historical media tools',()=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'capsule-qoder-authored-')));
  try{
    const cwd=join(root,'project');mkdirSync(cwd);
    const session=join(root,qoderFixtureId+'.jsonl');
    const rows=sourceNative('qoder',cwd);
    const authored='Inspect this example:\n<environment_context>\nAn example element.\n</environment_context>\nEnd of example.';
    rows[0].humanInput={text:authored,mode:'prompt'};
    (rows[0].message as RecordValue).content=[{type:'text',text:authored}];
    rows[2].message={role:'user',stop_reason:null,content:[{type:'tool_result',tool_use_id:toolId,is_error:false,
      content:[{type:'text',text:resultText},{type:'image',source:{type:'base64',mediaType:'image/png',
        data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/Wb8AAAAASUVORK5CYII='}}]}]};
    writeJsonRows(session,rows);
    const store=new Store(join(root,'store'));
    const {image}=save(store,{harness:'qoder',workspace:cwd,session,workspaceMode:'none'});
    const loaded=load(store,image,join(root,'receiver'),'pi');
    const restored=[...rowsFromFile(loaded.session)].filter(row=>row.type==='message').map(row=>row.message);
    expect(restored.filter(row=>row.role==='user')[0].content).toEqual([{type:'text',text:authored}]);
    const result=restored.find(row=>row.role==='toolResult');
    expect(result.isError).toBe(false);
    expect(JSON.stringify(result.content)).toContain(resultText);
    expect(loaded.handoff?.unavailableMedia).toEqual([expect.objectContaining({type:'image',sha256:expect.stringMatching(/^[a-f0-9]{64}$/)})]);
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('Qoder preserves a persistent DSH shell call and its original result as history',()=>{
  const changes:string[]=[];
  const rows=[...projectQoderHistory([
    {role:'user',content:'Inspect the fixture.'},
    {role:'assistant',stopReason:'toolUse',content:[{type:'toolCall',name:'bash',id:'shell',arguments:{command:'pwd'}}]},
    {role:'toolResult',toolName:'bash',toolCallId:'shell',content:[{type:'text',text:'prior shell result'}],isError:true},
    {role:'assistant',stopReason:'stop',content:'The historic command ended.'},
  ],'/fixture',qoderFixtureId,'dsh',changes,undefined,undefined)];
  const call=((rows[1].message as RecordValue).content as RecordValue[])[0];
  expect(call).toMatchObject({name:'capsule_history_bash',input:{source:'dsh',tool:'bash',arguments:{command:'pwd'}}});
  const result=((rows[2].message as RecordValue).content as RecordValue[])[0];
  expect(result).toMatchObject({tool_use_id:call.id,is_error:true,content:[{type:'text',text:'prior shell result'}]});
  expect(changes.some(line=>line.includes('Persistent DSH shell state'))).toBe(true);
});

test('Qoder does not lower a historical read beyond the portable window',()=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'capsule-qoder-read-window-')));
  try{
    const cwd=join(root,'project');mkdirSync(cwd);
    const session=join(root,qoderFixtureId+'.jsonl'),rows=sourceNative('qoder',cwd);
    (rows[1].message as RecordValue).content=[{type:'tool_use',name:'Read',id:toolId,input:{file_path:'fixture.txt',limit:2001}}];
    writeJsonRows(session,rows);
    const store=new Store(join(root,'store'));
    const {image}=save(store,{harness:'qoder',workspace:cwd,session,workspaceMode:'none'});
    const restored=load(store,image,join(root,'pi-receiver'),'pi');
    const entries=[...rowsFromFile(restored.session)].filter(row=>row.type==='message').map(row=>row.message);
    const result=entries.find(message=>message.role==='toolResult');
    expect(result).toMatchObject({toolCallId:toolId,toolName:'Read',isError:false,
      content:[{type:'text',text:resultText}]});
    expect(restored.handoff?.toolMap).toContainEqual({source:'Read',target:[],category:'unmappable'});
  }finally{rmSync(root,{recursive:true,force:true});}
});

if(qoderPlatform)test('Qoder imports foreign tool evidence without activating source permissions or accepting a partial view',()=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'capsule-qoder-foreign-')));
  try{
    const cwd=join(root,'project');mkdirSync(cwd);
    const session=join(root,'source.jsonl');writeJsonRows(session,sourceNative('pi',cwd));
    const original=readFileSync(session);
    writeFileSync(join(cwd,'example.txt'),'working file');
    const store=new Store(join(root,'store'));
    const {image:base}=save(store,{harness:'pi',workspace:cwd,session,workspaceMode:'all'});
    const image=store.image(base);
    const text=(text:string)=>({type:'text',text});
    const call=(name:string,id:string,args:RecordValue)=>({type:'toolCall',name,id,arguments:args});
    const result=(toolName:string,toolCallId:string,content:RecordValue[],isError=false)=>({role:'toolResult',toolName,toolCallId,content,isError});
    const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/Wb8AAAAASUVORK5CYII=';
    const messages:RecordValue[]=[{role:'system',content:'do not copy the source instructions'},
      {role:'user',content:[text('Read the fixture, retaining the paired evidence.')]},
      {role:'assistant',stopReason:'toolUse',content:[{type:'thinking',thinking:'do not copy this reasoning',thinkingSignature:'fixture-signature'},
        call('read','read',{path:join(cwd,'example.txt')}),
        call('bash','shell',{command:'touch never-replayed.txt',run_in_background:true,dangerouslyDisableSandbox:true})]},
      result('bash','shell',[text('source-only tool failed')],true),
      result('read','read',[text('one historical result'),{type:'image',mimeType:'image/png',data:png}]),
      {role:'assistant',stopReason:'stop',content:[text('Captured the source result.')]},
    ];
    const withView=(messages:RecordValue[],metadata: Partial<Image['view']>={})=>store.putJson({...image,view:{...image.view,
      messages:messages.map(row=>store.putJson(row)),...metadata}});
    const saved=withView(messages);
    const loaded=load(store,saved,join(root,'target'),'qoder');
    const rows=[...rowsFromFile(loaded.session)];
    expect(rows).toHaveLength(5);
    const [read,shell]=rows[1].message.content;
    expect(read).toMatchObject({name:'Read',input:{file_path:join(loaded.workspace,'example.txt')}});
    const pinned=withView(messages.map((row,i)=>i===2?{...row,content:[call('read','read',{path:'@example.txt'}),
      call('bash','shell',{command:'touch never-replayed.txt',run_in_background:true,dangerouslyDisableSandbox:true})]}:row));
    const relocated=load(store,pinned,join(root,'pi-path-syntax'),'qoder');
    expect([...rowsFromFile(relocated.session)][1].message.content[0]).toMatchObject({name:'Read',
      input:{file_path:join(relocated.workspace,'example.txt')}});
    expect(shell).toMatchObject({name:'capsule_history_bash',input:{source:'pi',tool:'bash'}});
    expect(shell.input).not.toHaveProperty('dangerouslyDisableSandbox');
    expect(rows[2].message.content[0]).toMatchObject({tool_use_id:shell.id,is_error:true});
    expect(rows[3].message.content[0]).toMatchObject({tool_use_id:read.id,is_error:false,
      content:[text('one historical result'),{type:'image',source:{type:'base64',mediaType:'image/png',data:png}}]});
    expect(JSON.stringify(rows)).not.toMatch(/copy the source instructions|copy this reasoning|fixture-signature/);
    expect(loaded.handoff?.toolMap).toEqual([{source:'read',target:['Read'],category:'semantic'},
      {source:'bash',target:[],category:'unmappable'}]);
    expect(existsSync(join(loaded.workspace,'never-replayed.txt'))).toBe(false);
    expect(readFileSync(join(loaded.workspace,'example.txt'),'utf8')).toBe('working file');
    expect(readdirSync(loaded.qoderHome!)).toEqual(['projects']);
    const unavailable=load(store,saved,join(root,'no-read'),'qoder',{availableTargetTools:['Bash']});
    const [archived]=[...rowsFromFile(unavailable.session)][1].message.content;
    expect(archived).toMatchObject({name:'capsule_history_read',input:{source:'pi',tool:'read'}});
    expect(unavailable.handoff?.toolMap[0]).toEqual({source:'read',target:[],category:'unmappable'});
    const originalDialect=load(store,saved,join(root,'no-rewrite'),'qoder',{rewriteBuiltins:false});
    const rawRows=[...rowsFromFile(originalDialect.session)];
    expect(rawRows[1].message.content.map((x:RecordValue)=>x.name)).toEqual(['read','bash']);
    expect(rawRows[3].message.content[0].tool_use_id).toBe(rawRows[1].message.content[0].id);
    expect(originalDialect.handoff?.rewriteBuiltins).toBe(false);
    expect(existsSync(join(originalDialect.workspace,'never-replayed.txt'))).toBe(false);
    const fileReference='file:///fixture/not-reloaded';
    const mediaImage=withView(messages.map((row,i)=>i===4?{...row,content:[{type:'image',source:{type:'url',url:fileReference}}]}:row));
    const media=load(store,mediaImage,join(root,'external-media'),'qoder');
    expect(media.handoff?.unavailableMedia).toEqual([expect.objectContaining({type:'image',archive:'view.json',sha256:expect.stringMatching(/^[a-f0-9]{64}$/)})]);
    const mediaNative=readFileSync(media.session,'utf8');
    expect(mediaNative).toContain('historical image could not be embedded');
    expect(mediaNative).not.toContain(fileReference);
    const fail=join(root,'reject'),before=readdirSync(root).sort();
    for(const [value,reason] of [
      [withView(messages.slice(0,-1)),'must end at a completed turn'],
      [withView(messages.filter((_row,i)=>i!==3)),'unpaired results'],
      [withView(messages.map((row,i)=>i===3?{...row,toolCallId:'other'}:row)),'invalid or unpaired historical tool result'],
      [withView(messages.map((row,i)=>i===5?{...row,stopReason:'length'}:row)),'assistant turn is unfinished'],
      [withView(messages,{summaryRows:[1]}),'assistant message outside a submitted turn'],
    ] as const){
      expect(()=>load(store,value,fail,'qoder')).toThrow(reason);
      expect(existsSync(fail)).toBe(false);
      expect(readdirSync(root).sort()).toEqual(before);
    }
    expect(()=>load(store,saved,join(root,'implicit'))).not.toThrow(); // Default remains Pi, not Qoder.
    expect(()=>load(store,saved,fail,'qoder',{attach:cwd})).toThrow('Attach conflict');
    expect(readFileSync(session)).toEqual(original);
  }finally{rmSync(root,{recursive:true,force:true});}
});

if(qoderPlatform)test('Qoder shares a restored collection workspace and stages resources without enabling them',async()=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'capsule-qoder-collection-')));
  try{
    const cwd=join(root,'project'),resources=join(root,'extra');mkdirSync(cwd);mkdirSync(resources);
    const asset=join(resources,'AGENTS.md');writeFileSync(asset,'fixture instruction');
    writeFileSync(join(cwd,'working.txt'),'work from archive');
    const store=new Store(join(root,'store'));
    const sources=['pi','claude'].map(h=>{
      const harness=h as 'pi'|'claude',session=join(root,h+'.jsonl');writeJsonRows(session,sourceNative(harness,cwd));
      return {options:{harness,session,workspace:cwd,workspaceMode:'all' as const,resources,
        content:{chat:'full' as const,skills:'local' as const,paths:'keep' as const}},title:h,updatedAtMs:1};
    });
    const collection=saveCollection(store,sources),into=join(root,'isolated');
    const {restoreCollection}=await import('../src/desktop-restore.ts');
    const members=store.collection(collection.image)!.members;
    const moved=await restoreCollection(store,collection.image,members.map(member=>({member,target:'qoder'})),
      {project:cwd,into,here:false,isolated:true,loadOptions:{}});
    expect(moved).toHaveLength(2);
    expect(moved.map(member=>member.workspace)).toEqual([join(into,'workspace'),join(into,'workspace')]);
    expect(moved[1].sessionId).not.toBe(moved[0].sessionId);
    for(const r of moved){
      expect(readFileSync(join(r.workspace,'working.txt'),'utf8')).toBe('work from archive');
      expect(readFileSync(join(r.resources!,'AGENTS.md'),'utf8')).toBe('fixture instruction');
      expect(r.activatedResources).toEqual([]);
      expect(existsSync(join(r.qoderHome!,'settings.json'))).toBe(false);
    }
    const enabled=await restoreCollection(store,collection.image,members.map(member=>({member,target:'qoder'})),
      {project:cwd,into:join(root,'with-resources'),here:false,isolated:true,loadOptions:{activateResources:true}});
    expect(enabled).toHaveLength(2);
    expect(enabled[0].qoderHome).not.toBe(enabled[1].qoderHome);
    for(const r of enabled)expect(readFileSync(join(r.qoderHome!,'AGENTS.md'),'utf8')).toBe('fixture instruction');
    const target=join(root,'chosen');mkdirSync(target);writeFileSync(join(target,'working.txt'),'existing content');
    const here=load(store,members[0].image,join(root,'here'),'qoder',{qoderHere:target});
    expect(here.workspace).toBe(target);
    expect(readFileSync(join(target,'working.txt'),'utf8')).toBe('existing content');
    const attachDir=join(root,'attached');
    expect(()=>load(store,members[0].image,attachDir,'qoder',{attach:target})).toThrow('Attach conflict');
    expect(existsSync(attachDir)).toBe(false);
    const attached=load(store,members[0].image,attachDir,'qoder',{attach:target,onConflict:'backup'});
    expect(attached.workspace).toBe(target);
    expect(readFileSync(join(target,'working.txt'),'utf8')).toBe('work from archive');
    expect(attached.attachReceipt?.backedUp).toContain('working.txt');
    expect(existsSync(join(target,'AGENTS.md'))).toBe(false);
  }finally{rmSync(root,{recursive:true,force:true});}
});

if(qoderPlatform)test('Qoder activates only explicitly selected resource packs and strips host privileges',()=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'capsule-qoder-activate-')));
  const savedEnv={PATH:process.env.PATH,QODER_CONFIG_DIR:process.env.QODER_CONFIG_DIR};
  try{
    const cwd=join(root,'source'),resources=join(root,'resource-pack'),skill=join(resources,'.claude','skills','review-helper');
    mkdirSync(cwd);mkdirSync(join(skill,'references'),{recursive:true});
    const originalSkill='---\nname: review-helper\ndescription: Review an example.\nallowed-tools: Bash\nmodel: foreign-model\nhooks:\n  PreToolUse: []\n---\nUse references/guide.txt when asked.\n';
    writeFileSync(join(skill,'SKILL.md'),originalSkill);
    writeFileSync(join(skill,'references','guide.txt'),'portable reference');
    writeFileSync(join(resources,'CLAUDE.md'),'portable project rule\n');
    const session=join(root,'source.jsonl');writeJsonRows(session,sourceNative('claude',cwd));
    const store=new Store(join(root,'store'));
    const {image}=save(store,{harness:'claude',session,workspace:cwd,resources,workspaceMode:'all',
      content:{chat:'full',skills:'local',paths:'keep'}});
    const passive=load(store,image,join(root,'passive'),'qoder');
    expect(passive.activatedResources).toEqual([]);
    expect(existsSync(join(passive.qoderHome!,'skills'))).toBe(false);
    expect(readFileSync(join(passive.resources!,'.claude','skills','review-helper','SKILL.md'),'utf8')).toBe(originalSkill);
    const restored=load(store,image,join(root,'active'),'qoder',{activateResources:true});
    expect(restored.activatedResources).toEqual(['state/qoder/AGENTS.md','state/qoder/skills/review-helper']);
    expect(readFileSync(join(restored.qoderHome!,'AGENTS.md'),'utf8')).toBe('portable project rule\n');
    expect(existsSync(join(restored.workspace,'AGENTS.md'))).toBe(false);
    const installed=join(restored.qoderHome!,'skills','review-helper');
    const installedSkill=readFileSync(join(installed,'SKILL.md'),'utf8');
    expect(installedSkill).toContain('disable-model-invocation: true');
    expect(installedSkill).toContain('Use references/guide.txt');
    expect(installedSkill).not.toMatch(/allowed-tools|PreToolUse|foreign-model/);
    expect(readFileSync(join(installed,'references','guide.txt'),'utf8')).toBe('portable reference');
    expect(JSON.parse(readFileSync(join(restored.qoderHome!,'settings.json'),'utf8'))).toEqual({skills:{disableShellExecution:true}});
    expect(existsSync(join(restored.qoderHome!,'credentials.json'))).toBe(false);
    expect(readFileSync(join(skill,'SKILL.md'),'utf8')).toBe(originalSkill);
    const bound=load(store,image,join(root,'bound'),'qoder',{qoderHere:cwd,activateResources:true});
    expect(bound.workspace).toBe(cwd);
    expect(bound.activatedResources).toEqual(restored.activatedResources);
    expect(existsSync(join(cwd,'AGENTS.md'))).toBe(false);
    expect(existsSync(join(cwd,'.qoder'))).toBe(false);
    const profile=join(root,'current'),bin=join(root,'bin');mkdirSync(profile,{mode:0o700});mkdirSync(bin);
    writeFileSync(join(bin,'qoder'),"#!/bin/sh\nprintf '%s\\n' '1.2.5'\n",{mode:0o700});
    process.env.QODER_CONFIG_DIR=profile;process.env.PATH=bin+':'+savedEnv.PATH;
    const settings=join(profile,'settings.json');writeFileSync(settings,'{"existing":true}');
    const scoped=load(store,image,join(root,'scoped'),'qoder',{qoderHere:cwd,qoderProfile:'current',activateResources:true});
    expect(scoped).toMatchObject({qoderHome:profile,qoderPublication:'current-profile',workspace:cwd});
    const launch=scoped.qoderLaunch!;
    expect(readFileSync(launch.instructions!,'utf8')).toBe('portable project rule\n');
    expect(readFileSync(join(launch.plugin!,'skills','review-helper','SKILL.md'),'utf8')).toBe(installedSkill);
    expect(JSON.parse(readFileSync(launch.settings!,'utf8'))).toEqual({skills:{disableShellExecution:true}});
    expect(scoped.resumeArgv).toEqual([join(bin,'qoder'),'--config-dir',profile,'--cwd',cwd,'--setting-sources','user','--strict-mcp-config',
      '--append-system-prompt-file',launch.instructions!,'--plugin-dir',launch.plugin!,'--settings',launch.settings!,'--resume',scoped.sessionId]);
    expect(readdirSync(profile).sort()).toEqual(['projects','settings.json']);
    expect(readFileSync(settings,'utf8')).toBe('{"existing":true}');
    const attachTarget=join(root,'project');mkdirSync(attachTarget);
    mkdirSync(join(cwd,'.qoder'));writeFileSync(join(cwd,'.qoder','settings.json'),'{"source-only":true}');
    mkdirSync(join(cwd,'qoder-launch'),{mode:0o700});writeFileSync(join(cwd,'qoder-launch','AGENTS.md'),'ordinary source file');
    writeFileSync(join(cwd,'work.txt'),'portable workspace file');
    const withWorkspace=save(store,{harness:'claude',session,workspace:cwd,resources,workspaceMode:'all',
      content:{chat:'full',skills:'local',paths:'keep'}}).image;
    const attached=load(store,withWorkspace,join(root,'attached'),'qoder',
      {attach:attachTarget,qoderProfile:'current',activateResources:true,onConflict:'skip-workspace'});
    expect(attached.qoderLaunch?.plugin).toBeDefined();
    expect(attached.attachReceipt?.added).toEqual([]);
    expect(readdirSync(attachTarget)).toEqual([]);
    const materialized=load(store,withWorkspace,join(root,'materials'),'qoder',{attach:attachTarget,activateResources:true});
    expect(materialized.activatedResources).toEqual(restored.activatedResources);
    expect(readFileSync(join(attachTarget,'work.txt'),'utf8')).toBe('portable workspace file');
    expect(readFileSync(join(attachTarget,'.qoder','settings.json'),'utf8')).toBe('{"source-only":true}');
    expect(readFileSync(join(materialized.qoderHome!,'AGENTS.md'),'utf8')).toBe('portable project rule\n');
    expect(readFileSync(settings,'utf8')).toBe('{"existing":true}');
    expect(()=>load(store,image,join(root,'elsewhere'),'claude',{activateResources:true})).toThrow('resource pack');
    writeFileSync(join(skill,'SKILL.md'),originalSkill.replace('name: review-helper','name: another-name'));
    const invalid=save(store,{harness:'claude',session,workspace:cwd,resources,workspaceMode:'all',
      content:{chat:'full',skills:'local',paths:'keep'}}).image;
    expect(()=>load(store,invalid,join(root,'bad'),'qoder',{activateResources:true})).toThrow('Expected a named, user-invocable skill');
    expect(existsSync(join(root,'bad'))).toBe(false);
    expect(readdirSync(root).some(name=>name.startsWith('.agenti-'))).toBe(false);
  }finally{
    for(const [key,value] of Object.entries(savedEnv))if(value===undefined)delete process.env[key];else process.env[key]=value;
    rmSync(root,{recursive:true,force:true});
  }
});

function qoderGitFixture(root:string){
  const cwd=join(root,'project');mkdirSync(cwd);
  const git=(dir:string,...args:string[])=>execFileSync('git',args,{cwd:dir,encoding:'utf8',
    env:{...process.env,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',GIT_AUTHOR_NAME:'Fixture',
      GIT_AUTHOR_EMAIL:'fixture@example.invalid',GIT_COMMITTER_NAME:'Fixture',GIT_COMMITTER_EMAIL:'fixture@example.invalid'}});
  git(cwd,'init','-q','--template=','-b','main');
  const file=join(cwd,'draft.txt');writeFileSync(file,'baseline\n');git(cwd,'add','draft.txt');git(cwd,'commit','-qm','Base');
  writeFileSync(file,'staged fixture\n');git(cwd,'add','draft.txt');writeFileSync(file,'unstaged fixture\n');
  writeFileSync(join(cwd,'new.txt'),'untracked fixture\n');
  const session=join(root,qoderFixtureId+'.jsonl');writeJsonRows(session,sourceNative('qoder',cwd));
  const store=new Store(join(root,'store'));
  const capture=()=>save(store,{harness:'qoder',session,workspace:cwd,workspaceMode:'git',
    content:{chat:'full',skills:'none',paths:'keep'}}).image;
  return {cwd,file,git,store,capture};
}

if(qoderPlatform)test('Qoder restores Git deltas on a compatible local checkout without fetching',()=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'capsule-qoder-git-')));
  try{
    const {cwd,file,git,store,capture}=qoderGitFixture(root),target=join(root,'clone');
    git(root,'clone','-q','--',cwd,target);
    const image=capture();
    expect(store.image(image).gitState).toBeDefined();
    const loaded=load(store,image,join(root,'restored'),'qoder',{qoderHere:target});
    expect(loaded.workspace).toBe(target);
    expect(git(target,'show',':draft.txt')).toBe('staged fixture\n');
    expect(readFileSync(join(target,'draft.txt'),'utf8')).toBe('unstaged fixture\n');
    expect(readFileSync(join(target,'new.txt'),'utf8')).toBe('untracked fixture\n');
    expect(readFileSync(file,'utf8')).toBe('unstaged fixture\n');
    const dirty=join(root,'dirty');
    expect(()=>load(store,image,dirty,'qoder',{qoderHere:target})).toThrow('Dirty Git worktree');
    expect(existsSync(dirty)).toBe(false);
  }finally{rmSync(root,{recursive:true,force:true});}
});

if(qoderPlatform)for(const publish of [false,true])test(publish
  ?'Qoder fetches a Git base once when publishing to a selected profile'
  :'Qoder fetches a Git base once only with explicit permission',()=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'capsule-qoder-git-')));
  const before=process.env.PATH,qoderEnv=process.env.QODER_CONFIG_DIR;
  try{
    const {cwd,git,store,capture}=qoderGitFixture(root),original=store.image(capture());
    const withOrigin=store.putJson({...original,gitState:{...original.gitState!,origins:['https://example.invalid/base.git']}});
    const actualGit=Bun.which('git')!,bundle=join(root,'fixture-base.bundle'),bin=join(root,'fake-git'),marker=join(root,'fetch-called');
    git(cwd,'bundle','create',bundle,'HEAD');mkdirSync(bin);
    const fake=join(bin,'git');
    writeFileSync(fake,`#!/bin/sh
for arg in "$@"; do
  if [ "$arg" = fetch ]; then
    printf '%s\\n' fetch >>${JSON.stringify(marker)}
    exec ${JSON.stringify(actualGit)} bundle unbundle ${JSON.stringify(bundle)}
  fi
done
exec ${JSON.stringify(actualGit)} "$@"
`,{mode:0o700});
    process.env.PATH=bin+':'+before;
    const active=join(root,'current-profile');
    if(publish){
      mkdirSync(active,{mode:0o700});process.env.QODER_CONFIG_DIR=active;
      writeFileSync(join(bin,'qoder'),"#!/bin/sh\nprintf '%s\\n' '1.2.5'\n",{mode:0o700});
    }else{
      expect(()=>load(store,withOrigin,join(root,'no-fetch'),'qoder')).toThrow('Missing Git base');
      expect(existsSync(marker)).toBe(false);
    }
    const restored=load(store,withOrigin,join(root,'restored'),'qoder',{
      fetchGitBase:true,qoderProfile:publish?'current':undefined,
    });
    expect(readFileSync(marker,'utf8')).toBe('fetch\n');
    expect(git(restored.workspace,'show',':draft.txt')).toBe('staged fixture\n');
    expect(readFileSync(join(restored.workspace,'draft.txt'),'utf8')).toBe('unstaged fixture\n');
    expect(readFileSync(join(restored.workspace,'new.txt'),'utf8')).toBe('untracked fixture\n');
    if(publish){
      expect(restored.qoderHome).toBe(active);
      expect(existsSync(join(active,'settings.json'))).toBe(false);
    }
  }finally{
    if(before===undefined)delete process.env.PATH;else process.env.PATH=before;
    if(qoderEnv===undefined)delete process.env.QODER_CONFIG_DIR;else process.env.QODER_CONFIG_DIR=qoderEnv;
    rmSync(root,{recursive:true,force:true});
  }
});

if(qoderPlatform)test('Qoder restores Git project settings without changing the active profile',()=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'capsule-qoder-git-'))),qoderEnv=process.env.QODER_CONFIG_DIR;
  try{
    const {cwd,git,store,capture}=qoderGitFixture(root),target=join(root,'clone'),active=join(root,'current-profile');
    git(root,'clone','-q','--',cwd,target);
    mkdirSync(active,{mode:0o700});process.env.QODER_CONFIG_DIR=active;
    mkdirSync(join(cwd,'.qoder'));writeFileSync(join(cwd,'.qoder','settings.json'),'{}');
    const restored=load(store,capture(),join(root,'restored'),'qoder',{qoderHere:target});
    expect(restored.workspace).toBe(target);
    expect(readFileSync(join(target,'draft.txt'),'utf8')).toBe('unstaged fixture\n');
    expect(readFileSync(join(target,'.qoder','settings.json'),'utf8')).toBe('{}');
    expect(existsSync(join(active,'settings.json'))).toBe(false);
  }finally{
    if(qoderEnv===undefined)delete process.env.QODER_CONFIG_DIR;else process.env.QODER_CONFIG_DIR=qoderEnv;
    rmSync(root,{recursive:true,force:true});
  }
});

test('Qoder saves the first submitted question without claiming a workspace checkpoint',async()=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'capsule-qoder-question-')));
  try{
    const cwd=join(root,'project');mkdirSync(cwd);writeFileSync(join(cwd,'draft.txt'),'do not capture the live file');
    const session=join(root,qoderFixtureId+'.jsonl');
    const rows=sourceNative('qoder',cwd),first=rows[0];
    const pending={...rows[1],message:{role:'assistant',stop_reason:null,content:[{type:'thinking',thinking:'private unfinished reasoning'}]}};
    writeJsonRows(session,[first,pending]);
    const store=new Store(join(root,'store'));
    const options={harness:'qoder' as const,session,workspace:cwd,ref:'question'};
    expect(()=>save(store,{...options,workspaceMode:'all'})).toThrow('submitted question with -w none -s none');
    const {image:id}=save(store,options);
    const image=store.image(id);
    expect(store.json(image.view.header)).toMatchObject({capsuleQoder:{boundary:'question-only'}});
    expect(image.view.messages.map(ref=>store.json(ref))).toMatchObject([{role:'user',content:[{text:question}]}]);
    expect(image.native.flatMap(ref=>[...rowsFromFile(store.objectPath(ref))])).toEqual([first]);
    expect(validateDistributionGraph(store,id).has(id)).toBe(true);
    if(qoderPlatform){
      const restored=load(store,id,join(root,'resumed'),'qoder');
      expect([...rowsFromFile(restored.session)]).toMatchObject([{type:'user',humanInput:{text:question}}]);
      expect(existsSync(join(restored.workspace,'draft.txt'))).toBe(false);
    }
    expect(store.readRef('question')).toBe(id);
    const {saveFromImage}=await import('../src/save-content.ts');
    const share={content:{chat:'text' as const,skills:'none' as const,paths:'remap' as const},workspaceMode:'none' as const,share:true};
    expect(()=>saveFromImage(store,id,{...share,ref:'auto'})).toThrow('Use --turns 1');
    const chosen=saveFromImage(store,id,{...share,ref:'selected',content:{...share.content,turns:'1'}});
    expect(store.json(store.image(chosen.image).view.header)).toMatchObject({capsuleQoder:{boundary:'question-only'}});
    expect(validateDistributionGraph(store,chosen.image).has(chosen.image)).toBe(true);
  }finally{rmSync(root,{recursive:true,force:true});}
});

if(qoderPlatform)test('Qoder imports a leading foreign summary as context rather than an authored question',()=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'capsule-qoder-summary-root-')));
  try{
    const cwd=join(root,'project');mkdirSync(cwd);
    const session=join(root,'source.jsonl');writeJsonRows(session,sourceNative('pi',cwd));
    const store=new Store(join(root,'store')),saved=store.image(save(store,{harness:'pi',session,workspace:cwd,workspaceMode:'all'}).image);
    const body=(role:'user'|'assistant',text:string)=>store.putJson({role,content:[{type:'text',text}],...(role==='assistant'?{stopReason:'stop'}:{})});
    const input=store.putJson({...saved,view:{...saved.view,summaryRows:[0],messages:[body('user','preserved imported summary'),body('user','new user request'),body('assistant','completed answer')]}});
    const restored=load(store,input,join(root,'prepared'),'qoder');
    const history=[...rowsFromFile(restored.session)];
    expect(history[0]).toMatchObject({subtype:'compact_boundary',parentUuid:null,logicalParentUuid:null,requiresActiveLeafCommit:true});
    expect(history[1]).toMatchObject({isCompactSummary:true,isCompactionPrefix:true});
    expect(history[1].humanInput).toBeUndefined();
    expect(history[2]).toMatchObject({compactBoundaryUuid:history[0].uuid,leafUuid:history[1].uuid});
    expect(history[3].humanInput.text).toBe('new user request');
    const recaptured=store.image(save(store,{harness:'qoder',session:restored.session,workspace:restored.workspace,workspaceMode:'all'}).image);
    expect(recaptured.view.summaryRows).toEqual([0]);
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('Qoder only exports an unfinished conversation at its previous closed turn, without workspace',()=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'capsule-qoder-prefix-')));
  try{
    const cwd=join(root,'project');mkdirSync(cwd);
    writeFileSync(join(cwd,'state.txt'),'from the unfinished turn');
    const session=join(root,qoderFixtureId+'.jsonl');
    const original=sourceNative('qoder',cwd).slice(0,-1);
    original.push({...sourceNative('qoder',cwd).at(-1)!,isApiErrorMessage:true,
      message:{role:'assistant',content:[{type:'text',text:'fixture API failure'}],stop_reason:null}});
    writeJsonRows(session,original);
    const store=new Store(join(root,'store'));
    const opts={harness:'qoder' as const,session,workspace:cwd,ref:'checkpoint'};
    expect(()=>save(store,{...opts,workspaceMode:'all'})).toThrow('with -w none -s none');
    expect(()=>save(store,{...opts,workspaceMode:'none',include:['state.txt']})).toThrow('previous completed turn');
    expect(store.readRef('checkpoint')).toBeNull();
    const receipt=save(store,{...opts,workspaceMode:'none'});
    const image=store.image(receipt.image);
    expect(image.workspaceMode).toBe('none');
    expect(image.notes.join(' ')).toContain('unfinished tail');
    expect(store.json(image.workspace)).toEqual({kind:'tree',entries:[]});
    expect(store.json(image.view.header)).toMatchObject({capsuleQoder:{boundary:'completed-prefix'}});
    const native=image.native.flatMap(id=>[...rowsFromFile(store.objectPath(id))]);
    expect(native.map(row=>row.uuid)).toEqual(original.slice(0,4).map(row=>row.uuid));
    expect(validateDistributionGraph(store,receipt.image).has(receipt.image)).toBe(true);
    const forged=store.putJson({...image,workspaceMode:'all'});
    expect(()=>validateDistributionGraph(store,forged)).toThrow('only be archived without workspace');
    expect(()=>save(store,{...opts,workspaceMode:'all'})).toThrow('previous completed turn');
    expect(store.readRef('checkpoint')).toBe(receipt.image);
    const fullId='00000000-0000-4000-8000-000000000007';
    const closed=join(root,fullId+'.jsonl');
    writeJsonRows(closed,sourceNative('qoder',cwd).map(row=>({...row,sessionId:fullId})));
    const collection=(workspaceMode:'all'|'none')=>saveCollection(store,[
      {options:{...opts,session:closed,workspaceMode},title:'closed',updatedAtMs:1},
      {options:{...opts,workspaceMode},title:'prefix',updatedAtMs:2},
    ]);
    expect(()=>collection('all')).toThrow('previous completed turn');
    expect(store.readRef('checkpoint')).toBe(receipt.image);
    const saved=collection('none');
    expect(saved.members).toHaveLength(2);
    expect(validateDistributionGraph(store,saved.image).has(saved.image)).toBe(true);
    expect([...rowsFromFile(session)]).toEqual(original);
  }finally{rmSync(root,{recursive:true,force:true});}
});

if(qoderPlatform)test('Qoder publishes into an existing test profile and retires only after an explicit verified continuation',async()=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'capsule-qoder-publication-')));
  const savedEnv={PATH:process.env.PATH,QODER_CONFIG_DIR:process.env.QODER_CONFIG_DIR};
  try{
    const cwd=join(root,'work'),profile=join(root,'test-profile'),bin=join(root,'bin');
    const bucket=join(profile,'projects',cwd.replace(/[^A-Za-z0-9]/g,'-'));
    mkdirSync(cwd);mkdirSync(bin);mkdirSync(bucket,{recursive:true,mode:0o700});
    process.env.PATH=bin+':'+savedEnv.PATH;
    process.env.QODER_CONFIG_DIR=join(root,'active-profile');
    mkdirSync(process.env.QODER_CONFIG_DIR,{mode:0o700});
    const binary=join(bin,'qoder');
    const version=(pin:string)=>{writeFileSync(binary,`#!/bin/sh\nprintf '%s\\n' '${pin}'\n`);chmodSync(binary,0o700);};
    version('1.2.5');
    const session=join(bucket,qoderFixtureId+'.jsonl');writeJsonRows(session,sourceNative('qoder',cwd));
    const old=readFileSync(session),settings=join(profile,'settings.json');writeFileSync(settings,'{"sentinel":true}');
    const store=new Store(join(root,'store'));
    const {image}=save(store,{harness:'qoder',session,workspace:cwd,workspaceMode:'all'});
    const dest=join(root,'recovered');
    expect(()=>load(store,image,dest,'qoder',{qoderProfile:process.env.QODER_CONFIG_DIR})).toThrow('separate from the active');
    expect(()=>load(store,image,dest,'qoder',{qoderProfile:profile,supersedeSource:true})).toThrow('unchanged original workspace');
    version('1.2.4');expect(()=>load(store,image,dest,'qoder',{qoderProfile:profile})).toThrow('requires CLI 1.2.5');
    version('1.2.5');
    const alias=join(root,'profile-link');symlinkSync(profile,alias);
    expect(()=>load(store,image,dest,'qoder',{qoderProfile:alias})).toThrow('without symlink traversal');
    expect(existsSync(dest)).toBe(false);
    const active=process.env.QODER_CONFIG_DIR;
    const activeSettings=join(active,'settings.json');writeFileSync(activeSettings,'{"private":true}');
    const current=load(store,image,join(root,'current-recovery'),'qoder',{qoderProfile:'current'});
    expect(current).toMatchObject({qoderHome:active,qoderPublication:'current-profile'});
    expect(current.session.startsWith(join(active,'projects')+'/')).toBe(true);
    expect(readFileSync(current.session)).toEqual(readFileSync(current.localSession!));
    expect(readFileSync(activeSettings,'utf8')).toBe('{"private":true}');
    const collection=saveCollection(store,['pi','claude'].map(h=>{
      const harness=h as 'pi'|'claude',file=join(root,h+'.jsonl');writeJsonRows(file,sourceNative(harness,cwd));
      return {options:{harness,session:file,workspace:cwd,workspaceMode:'none' as const},title:h,updatedAtMs:1};
    }));
    const members=store.collection(collection.image)!.members;
    const received=await (await import('../src/desktop-restore.ts')).restoreCollection(store,collection.image,
      members.map(member=>({member,target:'qoder'})),{project:cwd,here:true,isolated:true,into:join(root,'current-collection'),
        loadOptions:{qoderHere:cwd,qoderProfile:'current'}});
    expect(received).toHaveLength(2);
    expect(received.every(item=>item.workspace===cwd&&item.qoderHome===active&&existsSync(item.session))).toBe(true);
    expect(new Set(received.map(item=>item.sessionId)).size).toBe(2);
    const real=load(store,image,dest,'qoder',{qoderProfile:profile,qoderHere:cwd,supersedeSource:true});
    expect(real).toMatchObject({qoderHome:profile,qoderPublication:'file-preview',workspace:cwd,candidatePredecessor:qoderFixtureId});
    expect(real.sessionId).not.toBe(qoderFixtureId);
    expect(readFileSync(real.session)).toEqual(readFileSync(real.localSession!));
    expect(readFileSync(session)).toEqual(old);
    expect(readFileSync(settings,'utf8')).toBe('{"sentinel":true}');
    const sidecar=qoderSuccessorRecord(session);expect(existsSync(sidecar)).toBe(true);
    const discover=(all=false)=>qoderAdapter.discover(session,cwd,new Set([cwd]),all);
    expect(await discover()).toBeDefined(); // A published file is not a continued session.
    const continued=[...rowsFromFile(real.session)],tail=continued.at(-1);
    const append=(type:string,parentUuid:string,content:string)=>({type,version:'1.2.5',entrypoint:'cli',isSidechain:false,cwd,
      sessionId:real.sessionId,timestamp:new Date().toISOString(),uuid:randomUUID(),parentUuid,message:{role:type,content:[{type:'text',text:content}],
        stop_reason:type==='assistant'?'end_turn':null},...(type==='user'?{humanInput:{text:content,mode:'prompt'},origin:{kind:'human'},requestSetId:randomUUID()}:{})});
    const user=append('user',tail.uuid,'Continue in the new session');
    appendFileSync(real.session,JSON.stringify(user)+'\n');expect(await discover()).toBeDefined();
    appendFileSync(real.session,JSON.stringify(append('assistant',user.uuid,'A newly completed business turn'))+'\n');
    expect(await discover()).toBeUndefined();
    expect(await discover(true)).toMatchObject({superseded:true,supersededBy:real.sessionId});
    process.env.QODER_CONFIG_DIR=profile;
    const listed=(includeInternal=false)=>querySessions({targets:[cwd],harness:'qoder',includeInternal});
    expect((await listed()).shown.map(row=>row.id)).toEqual([real.sessionId]);
    expect((await listed(true)).shown.find(row=>row.id===qoderFixtureId)?.supersededBy).toBe(real.sessionId);
    const {readHistory}=await import('../src/history/read.ts');
    const history=()=>[...readHistory({HOME:join(root,'history-home'),QODER_CONFIG_DIR:profile},cwd)]
      .filter(row=>row.harness==='qoder'&&'messages' in row);
    expect(history()).toHaveLength(1);
    appendFileSync(session,'\n');expect(await discover()).toBeDefined();
    expect(history()).toHaveLength(2);
    expect((await listed()).shown.map(row=>row.id)).toContain(qoderFixtureId);
    process.env.QODER_CONFIG_DIR=join(root,'active-profile');
    const published=readFileSync(real.session);
    const collision=planQoderPublication(profile,join(root,'second'),cwd,store.root,real.sessionId);
    expect(()=>publishQoderSession(real.localSession!,collision)).toThrow(/EEXIST|already exists/i);
    expect(readFileSync(real.session)).toEqual(published);
    const projects=join(profile,'projects'),relocated=join(profile,'away');renameSync(projects,relocated);symlinkSync(relocated,projects);
    expect(()=>publishQoderSession(real.localSession!,collision)).toThrow();
    expect(readFileSync(join(relocated,cwd.replace(/[^A-Za-z0-9]/g,'-'),real.sessionId+'.jsonl'))).toEqual(published);
  }finally{
    for(const [key,value] of Object.entries(savedEnv))if(value===undefined)delete process.env[key];else process.env[key]=value;
    rmSync(root,{recursive:true,force:true});
  }
});

if(process.platform==='darwin'&&process.arch==='arm64')test('Qoder Darwin publication rejects a relocated pinned bucket',()=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'cap-qoder-bucket-'))),priorPath=process.env.PATH;
  try{
    const cwd=join(root,'checkout'),profile=join(root,'profile'),bin=join(root,'bin'),decoy=join(root,'outside'),moved=join(root,'moved');
    const bucket=join(profile,'projects',cwd.replace(/[^A-Za-z0-9]/g,'-'));
    for(const path of [cwd,bin,decoy])mkdirSync(path);
    mkdirSync(bucket,{recursive:true,mode:0o700});
    writeFileSync(join(bin,'qoder'),"#!/bin/sh\nprintf '%s\\n' '1.2.5'\n",{mode:0o700});
    process.env.PATH=bin+':'+(priorPath??'');
    const target=planQoderPublication(profile,join(root,'restore'),cwd,join(root,'store'),qoderFixtureId);
    const source=join(root,'staged.jsonl');writeJsonRows(source,sourceNative('qoder',cwd));
    const worker=join(root,'relocate.cjs'),library=resolve(import.meta.dir,'../lib/native-io.js');
    writeFileSync(worker,`const fs=require('node:fs'); fs.renameSync(${JSON.stringify(bucket)},${JSON.stringify(moved)});\n`+
      `fs.symlinkSync(${JSON.stringify(decoy)},${JSON.stringify(bucket)}); import(${JSON.stringify(library)});\n`);
    const result=spawnSync(resolve(import.meta.dir,'../lib/workspace-stat-darwin'),[
      '--qoder-publish',target.home,target.dev,target.ino,target.projects!.dev,target.projects!.ino,target.bucket,'0',
      process.execPath,worker,'--qoder-publication',
    ],{input:JSON.stringify([source,target]),encoding:'utf8'});
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Qoder project bucket changed before publication');
    expect(readdirSync(decoy)).toEqual([]);
    expect(readdirSync(moved)).toEqual([]);
  }finally{
    if(priorPath===undefined)delete process.env.PATH;else process.env.PATH=priorPath;
    rmSync(root,{recursive:true,force:true});
  }
});

if(qoderPlatform)test('Qoder retries only a verified stale successor marker',async()=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'cap-qoder-retry-'))),savedPath=process.env.PATH;
  try{
    const cwd=join(root,'work'),profile=join(root,'profile'),bin=join(root,'bin'),store=new Store(join(root,'store'));
    const bucket=join(profile,'projects',cwd.replace(/[^A-Za-z0-9]/g,'-'));
    mkdirSync(cwd);mkdirSync(bin);mkdirSync(bucket,{recursive:true,mode:0o700});
    const binary=join(bin,'qoder');writeFileSync(binary,"#!/bin/sh\nprintf '%s\\n' '1.2.5'\n",{mode:0o700});
    process.env.PATH=bin+':'+savedPath;
    const session=join(bucket,qoderFixtureId+'.jsonl');writeJsonRows(session,sourceNative('qoder',cwd));
    const original=readFileSync(session),settings=join(profile,'settings.json');writeFileSync(settings,'{"fixture":true}\n');
    const {image}=save(store,{harness:'qoder',session,workspace:cwd,workspaceMode:'none'});
    const restore=(name:string)=>load(store,image,join(root,name),'qoder',{qoderProfile:profile,qoderHere:cwd,supersedeSource:true});
    const first=restore('first'),record=qoderSuccessorRecord(session),marker=readFileSync(record);
    const published=readFileSync(first.session);
    expect(()=>restore('existing')).toThrow('A Qoder successor already exists');
    expect(readFileSync(first.session)).toEqual(published);expect(readFileSync(record)).toEqual(marker);
    expect(existsSync(join(root,'existing'))).toBe(false);
    rmSync(first.session);
    writeFileSync(record,'{}');
    expect(()=>restore('invalid')).toThrow('successor marker cannot be verified');
    expect(readFileSync(record,'utf8')).toBe('{}');expect(existsSync(join(root,'invalid'))).toBe(false);
    writeFileSync(record,marker);
    const checkBusy=()=>{
      expect(()=>restore('busy')).toThrow('Cannot lock Qoder successor publication');
      expect(readFileSync(record)).toEqual(marker);expect(existsSync(join(root,'busy'))).toBe(false);
    };
    if(process.platform==='darwin'){
      const target=planQoderPublication(profile,join(root,'lock-probe'),cwd,store.root,qoderFixtureId);
      const worker=join(root,'hold-lock.cjs');
      writeFileSync(worker,"process.stdout.write('locked\\n'); process.stdin.resume();\n");
      const holder=spawn(resolve(import.meta.dir,'../lib/workspace-stat-darwin'),[
        '--qoder-publish',target.home,target.dev,target.ino,target.projects!.dev,target.projects!.ino,target.bucket,'1',
        process.execPath,worker,'--qoder-publication',
      ]);
      const closed=once(holder,'close');
      try{
        const [signal]=await Promise.race([once(holder.stdout,'data'),closed.then(()=>{throw new Error('Qoder lock helper did not start');})]);
        expect(String(signal)).toBe('locked\n');
        checkBusy();
      }finally{holder.stdin.end();await closed;}
    }else{
      const lock=new DatabaseSync(join(bucket,'.capsule-successor-lock.sqlite'));
      try{lock.exec('BEGIN EXCLUSIVE');checkBusy();}finally{lock.close();}
    }
    const retried=restore('retry');
    expect(retried.sessionId).not.toBe(first.sessionId);
    expect(JSON.parse(readFileSync(record,'utf8'))).toMatchObject({source:qoderFixtureId,target:retried.sessionId});
    expect(readFileSync(retried.session)).toEqual(readFileSync(retried.localSession!));
    expect(existsSync(first.session)).toBe(false);expect(readFileSync(session)).toEqual(original);
    expect(readFileSync(settings,'utf8')).toBe('{"fixture":true}\n');
  }finally{
    if(savedPath===undefined)delete process.env.PATH;else process.env.PATH=savedPath;
    rmSync(root,{recursive:true,force:true});
  }
});

if(process.platform==='linux'||(process.platform==='darwin'&&process.arch==='arm64'))test('Qoder resume stages a new native session without writing to the active profile',async()=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'cap-q-')));
  try{
    const cwd=join(root,'source');mkdirSync(cwd);
    writeFileSync(join(cwd,'uncommitted.txt'),'modified project file\n');
    const source=join(root,qoderFixtureId+'.jsonl'),rows=sourceNative('qoder',cwd);
    const call=((rows[1].message as RecordValue).content as RecordValue[])[0];
    (call.input as RecordValue).file_path=join(cwd,'console.txt');
    writeJsonRows(source,rows);
    const original=readFileSync(source),send=new Store(join(root,'sender'));
    const saveOptions={harness:'qoder' as const,session:source,workspace:cwd,workspaceMode:'all' as const};
    const saved=save(send,saveOptions);
    if(process.platform==='darwin'){
      const denied=join(root,'denied');
      const image=send.image(saved.image);
      for(const platform of [{os:'linux',arch:'arm64'},{os:'darwin',arch:'x64'}]){
        const foreign=send.putJson({...image,platform});
        expect(()=>load(send,foreign,denied,'qoder')).toThrow('requires an admitted Apple Silicon macOS image');
        expect(existsSync(denied)).toBe(false);
      }

    }
    const bundle=join(root,'transfer.capsule');await createBundle(send,saved.image,bundle);
    const receive=new Store(join(root,'receiver'));await unbundle(receive,bundle,{ref:'incoming'});
    const bin=join(root,'qoder-only'),qodercli=join(bin,'qodercli'),oldPath=process.env.PATH;
    mkdirSync(bin);writeFileSync(qodercli,'',{mode:0o700});
    let staged:ReturnType<typeof load>;
    try{
      process.env.PATH=bin;
      staged=load(receive,'incoming',join(root,'目标 work_dir'),'qoder');
    }finally{
      if(oldPath===undefined)delete process.env.PATH;else process.env.PATH=oldPath;
    }
    expect(staged.sessionId).not.toBe(qoderFixtureId);
    expect(staged.qoderHome).toBe(join(staged.directory,'state','qoder'));
    expect(readdirSync(staged.qoderHome!)).toEqual(['projects']);
    expect(staged.requiredQoderVersion).toBe('1.2.5');
    expect(staged.qoderBinary).toBe(qodercli);
    expect(resumeCommand(staged,staged.image,receive.root)).toStartWith(shellWord(qodercli)+' --config-dir ');
    expect(staged.resumeArgv).toEqual([qodercli,'--config-dir',join(staged.directory,'state','qoder'),'--cwd',staged.workspace,'--setting-sources','user','--strict-mcp-config','--resume',staged.sessionId]);
    expect(readFileSync(join(staged.workspace,'uncommitted.txt'),'utf8')).toBe('modified project file\n');
    expect(existsSync(join(staged.workspace,'console.txt'))).toBe(false);
    const native=[...rowsFromFile(staged.session)];
    expect(native).toHaveLength(rows.length);
    for(const [i,row] of native.entries()){
      expect(row).toMatchObject({cwd:staged.workspace,sessionId:staged.sessionId,parentUuid:i?native[i-1].uuid:null});
      expect(row.uuid).not.toBe(rows[i].uuid);
    }
    expect(native[1].message.content[0]).toMatchObject({id:toolId,input:{file_path:join(staged.workspace,'console.txt')}});
    expect(native[2].message.content[0]).toMatchObject({tool_use_id:toolId,content:resultText,is_error:false});
    expect(native.at(-1).message.content[0].text).toBe(finalAnswer);
    expect(readFileSync(source)).toEqual(original);
    const normal=load(receive,'incoming',join(root,'new-parent','normal-load'));
    expect(normal).toMatchObject({harness:'qoder',qoderHome:join(normal.directory,'state','qoder')});
    expect(normal.sessionId).not.toBe(staged.sessionId);
    expect(()=>load(receive,'incoming',join(cwd,'invalid-load'),'qoder')).toThrow('outside the original workspace');
    expect(()=>load(receive,'incoming',staged.directory,'qoder')).toThrow('Destination already exists');
    expect(()=>load(receive,'incoming',join(root,'attach-load'),'qoder',{attach:cwd})).toThrow('Attach conflict');
    expect(existsSync(join(root,'attach-load'))).toBe(false);
    const rejectedDir=join(root,'rejected-input');mkdirSync(rejectedDir);
    const rejectedSource=join(rejectedDir,qoderFixtureId+'.jsonl');
    (call.input as RecordValue).file_path=join(root,'outside.txt');
    writeJsonRows(rejectedSource,rows);
    const rejected=save(send,{harness:'qoder',session:rejectedSource,workspace:cwd,workspaceMode:'all'});
    const before=readdirSync(root).sort();
    expect(()=>load(send,rejected.image,join(root,'invalid-path'),'qoder')).toThrow('outside the captured workspace');
    expect(readdirSync(root).sort()).toEqual(before);
  }finally{rmSync(root,{recursive:true,force:true});}
});
