import {expect,test} from 'bun:test';
import {existsSync,readFileSync,symlinkSync} from 'node:fs';
import {join} from 'node:path';
import {snapshot,workerTables} from '../src/harnesses/pi-roam/chord.ts';
import {instances,listMain,readMain,readRoamHistory} from '../src/harnesses/pi-roam/source.ts';
import {fixture} from './pi-roam-fixture.ts';

test('Chord snapshots see committed WAL content, isolate worker ancestry and leave closed stores untouched',()=>{
  const {server,worker,addSession,project,instance,pis}=fixture();
  const other=addSession('else',false);
  expect([...instances(pis)]).toEqual([instance]);
  expect([...instances(instance)]).toEqual([instance]);
  expect(listMain(instance)).toHaveLength(2);
  expect(existsSync(worker.path+'-wal')).toBe(true);
  const read=()=>readMain(worker.path,true);
  const first=read();
  expect(first.workspace).toBe(project);
  expect(readMain(other.path,true).workspace).toBeUndefined();
  expect(JSON.stringify(first.transcript)).not.toContain('excluded-');
  expect(JSON.stringify(first.transcript)).toContain('inherited');
  expect(first.transcript?.messages).toHaveLength(5);
  snapshot(worker.path,workerTables,({db})=>{
    expect(db.prepare('PRAGMA query_only').get()?.query_only).toBe(1);
    expect(db.prepare('PRAGMA trusted_schema').get()?.trusted_schema).toBe(0);
    expect(()=>db.exec('UPDATE chord_meta SET next_id=999')).toThrow();
  });
  worker.close();server.close();
  const files=[worker.path,server.path];
  const before=files.map(path=>readFileSync(path));
  expect(read().transcript).toEqual(first.transcript);
  for(const [i,path] of files.entries()){
    expect(readFileSync(path)).toEqual(before[i]);
    expect(existsSync(path+'-wal')||existsSync(path+'-shm')).toBe(false);
  }
});

test('workers cannot redirect history-only capture to a symlinked project or another worker',()=>{
  const {project,root,instance,addSession,worker}=fixture();
  const alias=join(root,'alias');
  symlinkSync(project,alias);
  expect(readMain(addSession('link',true,alias).path,true).workspace).toBeUndefined();
  symlinkSync(join(instance,'workers','sample'),join(instance,'workers','redirect'));
  expect(()=>snapshot(worker.path.replace('sample','redirect'),workerTables,()=>{})).toThrow('database path');
});

test('rejects non-idle server flags and mismatched location reports',()=>{
  const {server,worker}=fixture();
  const read=()=>readMain(worker.path,true);
  for(const set of ['busy=1','pending=1','active=1','wakeAt=2','main=2',`run='{"kind":"busy"}'`,'"$v"=2','"run$v"=2']){
    server.db.exec('BEGIN; UPDATE "pi.sessions.store:pi.sessions.agents" SET '+set);
    // Uncommitted server state is invisible.
    expect(read().workspace).toBeDefined();
    server.db.exec('ROLLBACK; UPDATE "pi.sessions.store:pi.sessions.agents" SET '+set);
    expect(read).toThrow();
    server.db.exec('UPDATE "pi.sessions.store:pi.sessions.agents" SET busy=0,pending=0,active=0,wakeAt=0,main=10,run=json_object(\'kind\',\'idle\'),"$v"=1,"run$v"=1');
  }
  server.put('pi.sessions.settings',{agentThing:'thing-sample',session:'sample',conversation:'10',machine:'elsewhere',
    location:{kind:'set',value:{machine:'elsewhere',folder:'remote'}}});
  expect(read).toThrow('stale');
});

test('settled Roam failures before a completed turn do not block repeated compaction or History',()=>{
  const {worker}=fixture();
  function submission(id:number,fields:Record<string,unknown>){
    worker.put('record_ids',{id,record_type:'submission'});
    worker.put('submissions',{id,conversation_id:10,status:fields.status,record:{id,conversationId:10,...fields}});
  }
  const capture=()=>readMain(worker.path,true).transcript!;
  const history=()=>readRoamHistory(worker.path).current;
  worker.append(20,10,{kind:'pi.user',model:[{role:'user',content:'interrupted request'}]});
  submission(21,{type:'input',entry:20,status:'unanswered',reason:'model_error'});
  worker.append(22,10,{kind:'pi.assistant',model:[{role:'assistant',stopReason:'error',content:'private failure'}]});
  expect(capture).toThrow();
  expect(history).toThrow();
  worker.append(23,10,{kind:'pi.user',model:[{role:'user',content:'try again'}]});
  worker.append(25,10,worker.answer('recovered'));
  submission(24,{type:'input',entry:23,answer:25,status:'done'});
  expect(JSON.stringify(capture())).toContain('recovered');
  worker.append(26,10,{kind:'pi.compaction',head:23,model:[{role:'user',content:'new summary'}]});
  submission(27,{type:'write',status:'done',entry:26});
  submission(28,{type:'write',status:'unanswered',reason:'stale'});
  const text=JSON.stringify(capture());
  expect(text).toContain('new summary');
  expect(text).not.toMatch(/interrupted request|private failure|kept summary/);
  const lines=history().lines.map(line=>line.content[0].text);
  expect(lines.slice(-3)).toEqual(['interrupted request','try again','recovered']);
  expect(lines.join(' ')).not.toMatch(/kept summary|new summary|private failure/);
  submission(29,{type:'continue',status:'unanswered',reason:'aborted'});
  expect(capture).toThrow('unanswered');
  submission(29,{type:'write',status:'unanswered',reason:'stale',entry:26});
  expect(history).toThrow('inconsistent');
  submission(29,{type:'input',status:'placed',entry:23});
  expect(capture).toThrow('submission');
  for(const entry of [999,17]){
    submission(29,{type:'input',status:'unanswered',entry,reason:'model_error'});
    expect(capture).toThrow('inconsistent');
  }
  submission(29,{type:'write',status:'unanswered',reason:'stale'});
  worker.db.exec('UPDATE chord_revisions SET content=json_object(\'compactions\',json_array(1)) WHERE document_id=11');
  expect(history).toThrow('compaction is still active');
});

for(const change of [
    'UPDATE "pi.harness.durable:tasks" SET status=\'sleeping\'',
    'UPDATE "pi.harness.durable:submissions" SET record=json_set(record,\'$.status\',\'queued\'), status=\'queued\'',
    'UPDATE chord_revisions SET content=json_object(\'run\',1) WHERE document_id=11',
    'UPDATE chord_revisions SET kind=\'delta\'',
    'UPDATE "pi.harness.durable:entries" SET "record$v"=2',
    'DELETE FROM "pi.harness.durable:entry_heads"',
    'DELETE FROM "pi.harness.durable:entries" WHERE id=6',
    'DELETE FROM "pi.harness.durable:record_ids" WHERE id=11',
    'DELETE FROM "pi.harness.durable:record_ids" WHERE id=18',
    'UPDATE "pi.harness.durable:submissions" SET record=json_set(record,\'$.answer\',14)',
    'UPDATE chord_documents SET version=5 WHERE id=11',
    'UPDATE chord_store_schema SET version=5',
    'UPDATE chord_tables SET definition=json_set(definition,\'$.columns.id.type\',\'str\')',
    'ALTER TABLE "pi.harness.durable:tasks" DROP COLUMN "record$v"',
])test('rejects Chord drift or unclosed history after '+change,()=>{
  const {worker}=fixture();
  worker.db.exec(change);
  expect(()=>readMain(worker.path,true)).toThrow();
});
