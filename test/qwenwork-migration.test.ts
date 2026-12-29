import {afterEach,expect,test} from 'bun:test';
import {spawn,spawnSync} from 'node:child_process';
import {appendFileSync,copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {delimiter,dirname,join} from 'node:path';
import {FrameReader,writeFrame,writeObject,type WriteBytes} from '../src/binary-frames.ts';
import {harnessCatalog,registeredHarnesses} from '../src/harnesses/catalog.ts';
import {localQwenCandidates} from '../src/history/office/archive.ts';
import {DatabaseSync} from '../src/sqlite.ts';
import {rowsFromFile} from '../src/session-io.ts';
import {Store} from '../src/store.ts';
import type {RecordValue} from '../src/types.ts';

const cleanup:string[]=[];
afterEach(()=>{for(const path of cleanup.splice(0))rmSync(path,{recursive:true,force:true});});
const knownTime=1760000000000;
const cli=join(import.meta.dir,'../lib/cli.js');
const node=process.env.CAPSULE_NODE24??Bun.which('node')!;
const expected:[string,string,number][]=[['user','核对文档',knownTime],['assistant','已核对',knownTime+1000],
  ['user','补一个例子',knownTime+2000],['assistant','这是例子',knownTime+3000]];

function fixture(){
  const root=realpathSync(mkdtempSync(join(process.env.AGENT_GO_TEST_TMP??tmpdir(),'qwenwork-move-')));
  cleanup.push(root);
  const home=join(root,'home'),project=join(root,'project'),capsule=join(root,'capsule'),pi=join(root,'pi');
  const folder=join(home,'.qwenworkcn','.harness','account','qwenwork');
  mkdirSync(project);mkdirSync(folder,{recursive:true});
  writeFileSync(join(project,'unchanged.txt'),'target workspace');
  const path=join(folder,'qwenwork.db');
  const db=new DatabaseSync(path);
  db.exec(`CREATE TABLE session_v2(id TEXT, directory TEXT, parent_id TEXT, time_archived INTEGER);
    CREATE TABLE session_message(id TEXT, session_id TEXT, time_created INTEGER, data TEXT, type TEXT, seq INTEGER);
    CREATE TABLE session_part(id TEXT, message_id TEXT, data TEXT, ordinal INTEGER);
    INSERT INTO session_v2 VALUES ('main','/private/source',NULL,NULL),('pending','/private/source',NULL,NULL);
    INSERT INTO session_message VALUES
    ('a','main',${knownTime},'{"role":"user"}','user',1),
    ('b','main',${knownTime+1000},'{"role":"assistant","text":"已核对"}','assistant',2),
    ('c','main',${knownTime+2000},'{"role":"user","text":"补一个例子"}','user',3),
    ('d','main',${knownTime+3000},'{"role":"assistant","text":"这是例子"}','assistant',4),
    ('e','main',${knownTime+4000},'{"role":"user","text":"不应迁移的待答问题"}','user',5),
    ('f','pending',${knownTime+4000},'{"role":"user","text":"不应选择的待答会话"}','user',1);
    INSERT INTO session_part VALUES ('a-text','a','{"type":"text","text":"核对文档"}',1),
    ('a-tool','a','{"type":"tool","text":"SECRET-TOOL"}',2),
    ('a-media','a','{"type":"reasoning","text":"SECRET-REASONING"}',3);`);
  db.close();
  const env={HOME:home,USERPROFILE:home,CAPSULE_HOME:capsule,PI_CODING_AGENT_DIR:pi,CAPSULE_NO_UPDATE_CHECK:'1',PATH:''};
  const runWith=(extra:Record<string,string>,...args:string[])=>spawnSync(node,[cli,...args,'--json'],
    {cwd:project,encoding:'utf8',env:{...env,...extra},timeout:20_000});
  const run=(...args:string[])=>runWith({},...args);
  const cap=(...args:string[])=>{
    const out=run(...args);
    expect(out.status,out.stderr).toBe(0);
    return JSON.parse(out.stdout);
  };
  const recall=()=>cap('recall','--local','--harness','qwenwork');
  const sessions=()=>cap('sessions','--harness','qwenwork').sessions;
  return {root,home,project,capsule,pi,path,env,run,runWith,cap,recall,sessions};
}

function filesFixture(){
  const f=fixture();
  const workspace=join(f.home,'office-project'),uploads=join(f.home,'.qwenworkcn','workspace','synthetic','uploads');
  mkdirSync(join(workspace,'docs'),{recursive:true});
  mkdirSync(uploads,{recursive:true});
  writeFileSync(join(workspace,'docs','progress.md'),'SELECTED-QWEN-WORKSPACE\n');
  writeFileSync(join(workspace,'untouched.txt'),'UNSELECTED-WORKSPACE\n');
  writeFileSync(join(workspace,'KEY'),'PROTECTED-FILE\n');
  const bytes=Buffer.from([0,255,4,9,8,7]);
  writeFileSync(join(uploads,'cached.bin'),bytes);
  const db=new DatabaseSync(f.path);
  db.prepare("UPDATE session_v2 SET directory=? WHERE id='main'").run(workspace);
  const part=db.prepare('INSERT INTO session_part VALUES (?,?,?,?)');
  const file=(id:string,message:string,filename:string,path:string,hidden=false)=>part.run(id,message,
    JSON.stringify({type:'file',filename,mime:'application/octet-stream',source:{type:'file',path},hidden}),10);
  file('attachment','a','exhibit.bin',join(uploads,'cached.bin'));
  file('unsafe','a','outside.bin',join(workspace,'KEY'));
  file('hidden','a','hidden.bin',join(uploads,'cached.bin'),true);
  part.run('tail-text','e','{"type":"text","text":"不应迁移的待答问题"}',1);
  file('tail','e','unanswered.bin',join(uploads,'cached.bin'));
  db.close();
  f.recall();
  return {...f,workspace,uploads,bytes,id:f.sessions()[0].id as string};
}

test('selected QwenWork files survive direct move and a fresh bundle import without writing to either project',()=>{
  const f=filesFixture(),args=['--harness','qwenwork','-I','docs/progress.md','--attachment','exhibit.bin'];
  expect(f.cap('inspect',f.id,'--harness','qwenwork')).toMatchObject({workspace:f.workspace,
    attachments:[{name:'exhibit.bin',selectable:true},{name:'outside.bin',selectable:false}]});
  const moved=f.cap('move',f.id,...args,'--to','pi','--here').restored;
  const capsule=join(f.root,'files.capsule');
  f.cap('save',f.id,...args,'-t','files','-o',capsule);
  const offlineHome=join(f.root,'offline-home');
  mkdirSync(offlineHome);
  const loaded=f.runWith({HOME:offlineHome,USERPROFILE:offlineHome,CAPSULE_HOME:join(f.root,'fresh')},'load',capsule,'--to','pi','--here');
  expect(loaded.status,loaded.stderr).toBe(0);
  const result=JSON.parse(loaded.stdout);
  for(const restored of [moved,result.restored??result]){
    expect(readFileSync(join(restored.artifacts,'workspace','docs','progress.md'),'utf8')).toBe('SELECTED-QWEN-WORKSPACE\n');
    expect(readFileSync(join(restored.artifacts,'attachments','exhibit.bin'))).toEqual(f.bytes);
    expect(existsSync(join(restored.artifacts,'workspace','untouched.txt'))).toBe(false);
    expect(existsSync(join(restored.artifacts,'attachments','unanswered.bin'))).toBe(false);
    expect(piText(restored.session)).toEqual(expected);
    const context=[...rowsFromFile(restored.session)].find(row=>row.type==='custom_message');
    expect(context?.display).toBe(false);
    expect(JSON.stringify(context)).toContain(join(restored.artifacts,'workspace','docs','progress.md').replaceAll('\\','\\\\'));
  }
  expect(existsSync(join(f.project,'docs'))).toBe(false);
  expect(readFileSync(join(f.project,'unchanged.txt'),'utf8')).toBe('target workspace');
  const store=new Store(join(f.capsule,'store'));
  for(const flag of [['--share'],['--turns','1'],['-w','none']]){
    const {image}=f.cap('save','--from','files',...flag);
    expect(store.image(image).harnessVersion).toBe('qwenwork-text-v1');
    expect(store.image(image).artifacts).toBeUndefined();
    store.validateReachable(image);
  }
});

test('a managed QwenWork clipboard attachment uses its cache basename, not an absolute filename',()=>{
  const f=filesFixture(),workspace=join(f.home,'.qwenworkcn','workspace','2026-12-28','session-bucket');
  const upload=join(workspace,'uploads','engine-image-demo.png');
  mkdirSync(dirname(upload),{recursive:true});
  writeFileSync(upload,'SYNTHETIC-CACHE');
  const db=new DatabaseSync(f.path);
  db.prepare("UPDATE session_v2 SET directory=? WHERE id='main'").run(workspace);
  db.prepare("UPDATE session_part SET data=? WHERE id='attachment'").run(JSON.stringify({type:'file',mime:'image/png',
    filename:upload,source:{type:'file',path:upload}}));
  db.close();
  const info=f.cap('inspect',f.id,'--harness','qwenwork');
  expect(info.attachments).toContainEqual({name:'engine-image-demo.png',selectable:true});
  expect(JSON.stringify(info.attachments)).not.toContain(upload);
  const {restored}=f.cap('move',f.id,'--harness','qwenwork','--attachment','engine-image-demo.png','--to','pi','--here');
  expect(readFileSync(join(restored.artifacts,'attachments','engine-image-demo.png'),'utf8')).toBe('SYNTHETIC-CACHE');
  const store=new Store(join(f.capsule,'store'));
  const image=store.image(restored.image);
  const forged=store.putJson({...image,harnessVersion:'qwenwork-text-v1'});
  expect(()=>store.validateReachable(forged)).toThrow('Invalid QwenWork text archive');
});

test('QwenWork file selection stays with the indexed account when native session IDs overlap',()=>{
  const f=filesFixture();
  const other=join(f.home,'.qwenworkcn','.harness','other-account','qwenwork','qwenwork.db');
  mkdirSync(dirname(other),{recursive:true});
  copyFileSync(f.path,other);
  const db=new DatabaseSync(other);
  db.prepare("UPDATE session_part SET data=? WHERE id='a-text'").run(JSON.stringify({type:'text',text:'Other account question'}));
  db.prepare("UPDATE session_part SET data=? WHERE id='attachment'").run(JSON.stringify({type:'file',filename:'other.bin',
    source:{type:'file',path:join(f.uploads,'cached.bin')}}));
  db.close();
  f.recall();
  const row=f.sessions().find((row:{firstMessage?:string})=>row.firstMessage==='Other account question');
  expect(row?.id).toBeDefined();
  expect(row.id).not.toBe(f.id);
  for(const [id,own,foreign] of [[f.id,'exhibit.bin','other.bin'],[row.id,'other.bin','exhibit.bin']]){
    const {attachments}=f.cap('inspect',id,'--harness','qwenwork');
    expect(attachments).toContainEqual({name:own,selectable:true});
    expect(attachments).not.toContainEqual({name:foreign,selectable:true});
    expect(f.run('save',id,'--harness','qwenwork','--attachment',foreign,'-t','wrong-account').status).toBe(1);
  }
});

test('unsafe, unselected, missing and stale QwenWork files fail without publishing a ref',()=>{
  const f=filesFixture();
  const run=(...args:string[])=>f.run('save',f.id,'--harness','qwenwork','-t','blocked',...args);
  for(const args of [['-I','../KEY'],['-I','KEY'],['-I','docs'],['-I','missing'],['-I','docs/progress.md','--share'],
    ['--attachment','outside.bin'],['--attachment','hidden.bin'],['--attachment','unanswered.bin'],
    ['--attachment','exhibit.bin','--attachment','exhibit.bin']])expect(run(...args).status,args.join(' ')).toBe(1);
  if(process.platform!=='win32'){
    symlinkSync(join(f.workspace,'KEY'),join(f.workspace,'redirect.txt'));
    expect(run('-I','redirect.txt').status).toBe(1);
    rmSync(join(f.uploads,'cached.bin'));
    symlinkSync(join(f.workspace,'KEY'),join(f.uploads,'cached.bin'));
    expect(run('--attachment','exhibit.bin').status).toBe(1);
  }
  const db=new DatabaseSync(f.path);
  db.exec(`UPDATE session_message SET data='{"role":"assistant","text":"Changed after Recall"}' WHERE id='d'`);
  db.close();
  expect(run('-I','docs/progress.md').stderr).toContain('no longer matches');
  expect(existsSync(join(f.capsule,'store','refs','blocked'))).toBe(false);
});

function piText(path:string){
  return [...rowsFromFile(path)].filter(row=>row.type==='message').map(row=>{
    const message=row.message as RecordValue;
    return [message.role,(message.content as RecordValue[])[0].text,message.timestamp];
  });
}

test('QwenWork requires explicit session discovery and moves visible text to the native Pi session store',()=>{
  const f=fixture();
  const original=readFileSync(f.path);
  expect(f.run('sessions','--harness','qwenwork').stderr).toContain('cap recall --local');
  f.recall();
  expect(f.cap('sessions','--all').sessions).toEqual([]);
  const rows=f.sessions();
  const [ready]=rows.filter((row:{status:string})=>row.status==='ready');
  expect(rows.map((row:{status:string})=>row.status)).toEqual(['ready','skipped']);
  expect(f.run('move','--harness','qwenwork','--to','pi','--here').stderr).toContain('Choose a QwenWork ID');
  expect(f.run('move',ready.id,'--harness','qwenwork','--to','pi').stderr).toContain('--here or --into');
  const moved=f.cap('move',String(ready.index),'--harness','qwenwork','--to','pi','--here');
  expect(moved.restored).toMatchObject({harness:'pi',workspace:f.project,workspaceScope:'history-only'});
  expect(moved.restored.session.startsWith(f.pi)).toBe(true);
  expect(moved.resume).toContain('pi --session');
  expect(piText(moved.restored.session)).toEqual(expected);
  expect(readFileSync(join(f.project,'unchanged.txt'),'utf8')).toBe('target workspace');
  expect(readFileSync(f.path)).toEqual(original);
});

test('a QwenWork capsule round trips without the source index or workspace and rejects non-text views',()=>{
  const f=fixture();
  f.recall();
  const [row]=f.sessions(),bundle=join(f.root,'text.capsule');
  expect(f.run('save',row.id,'--harness','qwenwork','-w','all').stderr).toContain('text-only');
  expect(f.run('save',row.id,'--harness','qwenwork','-c','full').stderr).toContain('only -c text');
  const saved=f.cap('save',row.id,'--harness','qwenwork','-t','qwen-notes','-o',bundle);
  expect(saved.openCommand).toContain('--to pi --here');
  const store=new Store(join(f.capsule,'store'));
  const image=store.image(saved.image);
  expect(image).toMatchObject({harness:'qwenwork',workspaceMode:'none',content:{chat:'text',skills:'none'}});
  for(const key of ['artifacts','resources','git','policy','parent'])expect(image).not.toHaveProperty(key);
  expect(image.view.messages).toHaveLength(4);
  const fake=store.putJson({...image,view:{...image.view,messages:[store.putJson({role:'system',content:'unrelated'}),...image.view.messages.slice(1)]}});
  expect(()=>store.publish('fake',fake,null)).toThrow('Invalid QwenWork text archive');
  const bytes=readFileSync(bundle);
  for(const marker of ['SECRET-TOOL','SECRET-REASONING','不应迁移的待答问题','/private/source','target workspace'])
    expect(bytes.includes(Buffer.from(marker))).toBe(false);
  rmSync(join(f.capsule,'history'),{recursive:true});
  const excerpt=f.cap('save','--from','qwen-notes','--turns','2','-t','qwen-excerpt');
  const excerptLoad=f.cap('load',excerpt.ref,'--to','pi','--here');
  expect(piText(excerptLoad.session)).toEqual(expected.slice(2));
  const received=f.cap('load',bundle,'--store',join(f.root,'receiver-store'),'--to','pi','--here');
  expect(piText(received.session)).toEqual(expected);
});

test.each(registeredHarnesses.filter(target=>target!=='pi'))('QwenWork rejects %s without publishing a destination',target=>{
  const f=fixture(),destination=join(f.root,'unsupported');
  f.recall();
  const [row]=f.sessions();
  const args=['--to',target,'--into',destination];
  const check=(...args:string[])=>{
    const result=f.run(...args);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(harnessCatalog[target].canReceive?'restore only to Pi':'CAPSULE_RECEIVER_UNVERIFIED');
    expect(existsSync(destination)).toBe(false);
    expect(existsSync(join(f.capsule,'restores'))).toBe(false);
    expect(existsSync(f.pi)).toBe(false);
  };
  check('move',row.id,'--harness','qwenwork','--ref','refused',...args);
  expect(existsSync(join(f.capsule,'store','refs','refused'))).toBe(false);
  f.cap('save',row.id,'--harness','qwenwork','-t','source');
  check('load','source',...args);
});

test('a numbered QwenWork selection refuses a newer indexed revision',()=>{
  const f=fixture();
  f.recall();f.sessions();
  const db=new DatabaseSync(f.path);
  db.exec(`UPDATE session_message SET data='{"role":"assistant","text":"修订后的例子"}' WHERE id='d'`);
  db.close();
  f.recall();
  expect(f.run('save','1','--harness','qwenwork','-t','stale').stderr).toMatch(/session changed/i);
});

test('QwenWork preserves literal host-like text across direct move and capsule load',()=>{
  const f=fixture();
  const literal='# Files mentioned by the user:\n## example.txt: /tmp/example.txt';
  const portable='The literal docs path is /agent-go/workspace/example.txt';
  const db=new DatabaseSync(f.path);
  db.prepare('UPDATE session_part SET data=? WHERE id=?').run(JSON.stringify({type:'text',text:literal}),'a-text');
  db.prepare('UPDATE session_message SET data=? WHERE id=?').run(JSON.stringify({role:'assistant',text:portable}),'b');
  db.close();
  f.recall();
  const [row]=f.sessions();
  const bundle=join(f.root,'literal.capsule');
  const {restored}=f.cap('move',row.id,'--harness','qwenwork','--to','pi','--here');
  f.cap('save',row.id,'--harness','qwenwork','-t','literal','-o',bundle);
  const loaded=f.cap('load',bundle,'--store',join(f.root,'archive-store'),'--to','pi','--here');
  for(const path of [restored.session,loaded.session])expect(piText(path)).toEqual([
    ['user',literal,knownTime],['assistant',portable,knownTime+1000],...expected.slice(2),
  ]);
});

test('QwenWork isolates a damaged cached transcript from listing and saving healthy IDs',()=>{
  const f=fixture();
  const db=new DatabaseSync(f.path);
  db.exec(`INSERT INTO session_message VALUES ('g','pending',${knownTime+5000},'{"role":"assistant","text":"独立回答"}','assistant',2)`);
  db.close();
  f.recall();
  const [bad,good]=f.sessions();
  expect([bad.status,good.status]).toEqual(['ready','ready']);
  const index=new DatabaseSync(join(f.capsule,'history','index.sqlite'));
  const damaged=String(index.prepare('SELECT path FROM sessions WHERE id=?').get(bad.id)!.path);
  index.close();
  appendFileSync(join(f.capsule,'history',damaged),'\n');
  // The index enumeration itself must not open a transcript.
  expect([...localQwenCandidates(f.capsule)].map(row=>row.id).sort()).toEqual([bad.id,good.id].sort());
  expect(f.cap('sessions','--harness','qwenwork','--limit','1').sessions).toMatchObject([{id:good.id,status:'ready'}]);
  expect(f.sessions()).toMatchObject([{id:good.id,status:'ready'},{id:bad.id,status:'skipped',skipped:expect.stringContaining('unavailable')}]);
  expect(f.cap('save',good.id,'--harness','qwenwork','-t','healthy').name).toBe('healthy');
  expect(f.cap('save',good.id.slice(0,16),'--harness','qwenwork','-t','prefix').name).toBe('prefix');
  expect(f.cap('save','1','--harness','qwenwork','-t','numbered').name).toBe('numbered');
  expect(f.run('save',bad.id,'--harness','qwenwork','-t','damaged').stderr).toContain('Session skipped');
  expect(existsSync(join(f.capsule,'store','refs','damaged'))).toBe(false);
});

test.skipIf(process.platform==='win32')('an unsupported QwenWork SSH destination is rejected before launching SSH',()=>{
  const f=fixture();
  f.recall();
  const [row]=f.sessions();
  f.cap('save',row.id,'--harness','qwenwork','-t','named');
  const shim=join(f.root,'ssh'),marker=join(f.project,'ssh-spawned');
  writeFileSync(shim,'#!/bin/sh\nprintf launched > ssh-spawned\nexit 97\n',{mode:0o700});
  const env={PATH:f.root,CAPSULE_SSH_REMOTE_BIN:shim};
  const destination=['--to','dsh','--host','peer','--into',f.project,'--ref','refused'];
  for(const args of [['move',row.id,'--harness','qwenwork',...destination],['move','--image','named',...destination],
    ['migrate','named','--to','ssh://peer','--target','dsh','--into',f.project,'--ref','refused']]){
    const failure=f.runWith(env,...args);
    expect(failure.status).toBe(1);
    expect(failure.stderr).toContain('restore only to Pi');
  }
  expect(existsSync(marker)).toBe(false);
});

test('SSH receipt rejects an incompatible QwenWork root before accepting transcript objects or publishing',async()=>{
  const f=fixture();
  f.recall();
  const [row]=f.sessions();
  const {image}=f.cap('save',row.id,'--harness','qwenwork','-t','named');
  const source=new Store(join(f.capsule,'store'));
  const peer=join(f.root,'peer');
  const child=spawn(node,[cli,'transport-stdio'],{cwd:f.project,env:f.env,stdio:['pipe','pipe','ignore']});
  const finished=new Promise<number|null>((resolve,reject)=>{child.once('exit',resolve);child.once('error',reject);});
  child.stdin.on('error',()=>{});
  const write:WriteBytes=bytes=>new Promise<void>((resolve,reject)=>child.stdin.write(bytes,error=>error?reject(error):resolve()));
  const reader=new FrameReader(child.stdout);
  const deadline=setTimeout(()=>child.kill(),8000);
  try{
    await writeFrame(write,{op:'hello',protocol:'capsule/ssh/1',direction:'handoff',store:peer,source:'image',
      options:{target:'dsh',ref:'refused',into:f.project,native:true}});
    await reader.frame('destination');
    await writeFrame(write,{op:'image',image,count:source.reachable(image).size,delta:1,protocol:'capsule/ssh/1'});
    await writeFrame(write,{op:'offer',ids:[image]});
    expect((await reader.frame('need')).ids).toEqual([image]);
    await writeObject(write,source,image);
    await expect(reader.frame('received')).rejects.toThrow('restore only to Pi');
    child.stdin.end();
    expect(await finished).toBe(1);
    expect(existsSync(join(peer,'refs','refused'))).toBe(false);
    expect(existsSync(join(peer,'objects'))).toBe(false);
  }finally{clearTimeout(deadline);child.kill();}
},12_000);

// Optional native continuation: use an installed Pi and a loopback mock.
// The only data submitted to the provider are the invented turns above.
const piBinary=process.env.CAPSULE_QWEN_PI_BINARY;
for(const withFiles of [false,true])test.skipIf(!piBinary)(`installed Pi receives the QwenWork ${withFiles?'file context and chat':'text'} on continuation`,async()=>{
  const f=withFiles?filesFixture():fixture();
  f.recall();
  const [session]=f.sessions();
  const selection=withFiles?['-I','docs/progress.md','--attachment','exhibit.bin']:[];
  const {restored}=f.cap('move',session.id,'--harness','qwenwork',...selection,'--to','pi','--here');
  const requests:{messages:{role:string;content:string|{type:string;text:string}[]}[]}[]=[];
  const final='本地模拟响应';
  const server=Bun.serve({hostname:'127.0.0.1',port:0,async fetch(request){
    if(new URL(request.url).pathname!=='/v1/chat/completions' || request.method!=='POST')return new Response(null,{status:404});
    requests.push(await request.json());
    const base={id:'fixture',object:'chat.completion.chunk',created:1,model:'fixture'};
    const chunks=[{...base,choices:[{index:0,delta:{role:'assistant',content:final}}]},
      {...base,choices:[{index:0,delta:{},finish_reason:'stop'}]}];
    return new Response(chunks.map(chunk=>'data: '+JSON.stringify(chunk)+'\n\n').join('')+'data: [DONE]\n\n',
      {headers:{'content-type':'text/event-stream'}});
  }});
  try{
    const profile=join(f.root,'pi-proof');
    mkdirSync(profile);
    writeFileSync(join(profile,'models.json'),JSON.stringify({providers:{fixture:{baseUrl:server.url.href+'v1',
      api:'openai-completions',apiKey:'fixture-token',models:[{id:'fixture'}]}}}));
    const followup='请续写';
    const node=Bun.which('node')!;
    const proc=Bun.spawn([piBinary!,'--offline','--print','--session',restored.session,'--provider','fixture','--model','fixture',
      '--no-tools','--no-extensions','--no-mcp','--no-skills','--no-context-files',followup],{cwd:f.project,
      env:{HOME:f.root,USERPROFILE:f.root,PATH:dirname(node)+delimiter+(process.env.PATH??''),PI_CODING_AGENT_DIR:profile,PI_OFFLINE:'1'},
      stdout:'pipe',stderr:'pipe'});
    const deadline=setTimeout(()=>proc.kill(),15_000);
    try{
      const [status,output,error]=await Promise.all([proc.exited,new Response(proc.stdout).text(),new Response(proc.stderr).text()]);
      expect(status,error).toBe(0);
      expect(output).toContain(final);
      expect(requests).toHaveLength(1);
      const messages=requests[0].messages.filter(m=>['user','assistant'].includes(m.role)).map(({role,content})=>
        [role,typeof content==='string'?content:content.filter(block=>block.type==='text').map(block=>block.text).join('')]);
      const marker='[Capsule imported files]';
      const text=messages.filter(([,content])=>content.includes(marker)).map(([,content])=>content).join('\n');
      if(withFiles)expect(JSON.parse(text.slice(text.indexOf('Paths (JSON): ')+'Paths (JSON): '.length))).toEqual([
        join(restored.artifacts,'attachments','exhibit.bin'),join(restored.artifacts,'workspace','docs','progress.md'),
      ]);
      else expect(text).toBe('');
      expect(messages.filter(([,content])=>!content.includes(marker)))
        .toEqual([...expected.map(([role,text])=>[role,text]),['user',followup]]);
    }finally{clearTimeout(deadline);}
  }finally{server.stop(true);}
},20_000);
