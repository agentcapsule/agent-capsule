// Run with Windows Node against a built checkout or unpacked npm package.
// No real profiles, models, remote hosts, or client executables are used.
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const {mkdirSync,mkdtempSync,writeFileSync,readFileSync,existsSync,realpathSync,rmSync}=require('node:fs');
const {join,resolve,dirname}=require('node:path');
const {tmpdir}=require('node:os');
const {randomUUID}=require('node:crypto');
assert.equal(process.platform,'win32');
const cli=resolve(process.argv[2]||'.','lib/bin.cjs');
// PowerShell and Node may expand the runner's 8.3 TEMP alias differently.
const root=realpathSync.native(mkdtempSync(join(tmpdir(),'cap-local-')));
const home=join(root,"用户 O'Brien"),project=join(root,"项目 A's [source]");
const dest=join(root,'新目录'),archive=join(root,"项目 A's.capsule");
const env={USERPROFILE:home,SystemRoot:process.env.SystemRoot,COMSPEC:process.env.ComSpec,
  TEMP:root,TMP:root,PATH:dirname(process.execPath),PATHEXT:'.COM;.EXE;.BAT;.CMD',CAPSULE_NO_UPDATE_CHECK:'1'};
function run(args,cwd=project,fail=false){
  const child=spawnSync(process.execPath,[cli,...args,'--json'],{cwd,env,encoding:'utf8',timeout:30000});
  assert.equal(child.status,fail?1:0,args.join(' ')+'\n'+(child.error??'')+child.stderr+child.stdout);
  return JSON.parse(child.stdout||child.stderr);
}
try{
  mkdirSync(join(project,'dir'),{recursive:true});
  writeFileSync(join(project,'dir','中文.md'),'内容\r\n');
  writeFileSync(join(project,'AGENTS.md'),'Synthetic project.\r\n');
  const id=randomUUID(),timestamp='2026-11-26T10:02:00.000Z';
  const session=join(home,'.codex','sessions','2026','11','26','rollout-2026-11-26T10-02-00-'+id+'.jsonl');
  mkdirSync(dirname(session),{recursive:true});
  const rows=[
    {type:'session_meta',payload:{id,timestamp,cwd:project,originator:'codex_exec',cli_version:'0.135.0',source:'exec'}},
    {type:'event_msg',payload:{type:'task_started'}},
    {type:'response_item',payload:{type:'message',role:'user',content:[{type:'input_text',text:'继续项目'}]}},
    {type:'event_msg',payload:{type:'user_message',message:'继续项目',local_images:[]}},
    {type:'response_item',payload:{type:'message',role:'assistant',content:[{type:'output_text',text:'准备完成'}]}},
    {type:'event_msg',payload:{type:'task_complete',last_agent_message:'准备完成'}},
  ];
  const original=rows.map(row=>JSON.stringify({timestamp,...row})+'\r\n').join('');
  writeFileSync(session,original);
  assert.equal(run(['doctor']).platform.os,'win32');
  const listed=run(['sessions','--remember']);
  if(!listed.sessions.length){
    const fs=require('node:fs'), fd=fs.openSync(session,'r');
    try{
      const fields=stat=>['dev','ino','size','mtimeNs','ctimeNs'].map(key=>String(stat[key]));
      console.error('Synthetic session path/handle metadata',fields(fs.statSync(session,{bigint:true})),fields(fs.fstatSync(fd,{bigint:true})));
      console.error('All synthetic sessions',run(['sessions','--all']));
    }finally{fs.closeSync(fd);}
  }
  assert.equal(listed.sessions[0]?.id,id,JSON.stringify(listed));
  // A read-only query must not silently change an explicitly remembered list.
  assert.equal(run(['sessions','--grep','no-such-session']).sessions.length,0);
  const receipt=run(['save','1','-t','demo','-w','used','-I','dir\\中文.md','-o',archive]);
  assert.ok(existsSync(archive));
  assert.match(receipt.openCommand,/cap\.cmd load .*A''s\.capsule' --to codex/);
  assert.ok(run(['images']).images.length);
  const exported=join(root,'export.capsule');
  run(['export','demo','-o',exported]);
  assert.equal(run(['import',exported,'-t','copy']).image,receipt.image);
  assert.ok(run(['fork','demo','-t','branch']).image);
  run(['diff','demo','branch']);
  const only=run(['save','1','-w','none','-s','none','-t','history-only']);
  const isolated=run(['load',only.image,'--to','codex','--isolated-state','--into',join(root,'isolated')]);
  assert.ok(existsSync(isolated.session));
  assert.ok(!existsSync(join(isolated.workspace,'dir','中文.md')));
  // Exercise 1.4 collection selection, archive delivery and per-member receipts.
  const second=randomUUID(),collection=join(root,'two sessions.capsule');
  writeFileSync(session.replace(id,second),original.replaceAll(id,second).replaceAll('继续项目','第二条会话'));
  assert.equal(run(['sessions','--remember']).sessions.length,2);
  const pair=run(['save','1,2','-t','pair','-w','none','-s','none','-o',collection]);
  const received=run(['load',collection,'--to','claude','--isolated-state','--into',join(root,'pair')]);
  assert.equal(received.image,pair.image);
  assert.equal(received.sessionCount,2);
  assert.equal(new Set(received.restored.map(row=>row.sessionId)).size,2);
  for(const row of received.restored){
    assert.match(row.resume,/CLAUDE_CONFIG_DIR/);
    assert.ok(row.resume.includes(row.sessionId));
  }
  const logs=received.restored.map(row=>readFileSync(row.session,'utf8'));
  for(const message of ['继续项目','第二条会话'])assert.equal(logs.filter(log=>log.includes(message)).length,1);
  // Receive with an empty store and empty native profiles.
  const receiver=join(root,"目标 O'Brien");
  mkdirSync(receiver);
  env.USERPROFILE=receiver;
  assert.ok(JSON.stringify(run(['inspect',archive])).includes(receipt.image));
  const first=run(['load',archive,'--to','claude','--into',dest]);
  const claude=first.restored??first;
  assert.equal(readFileSync(join(dest,'dir','中文.md'),'utf8'),'内容\r\n');
  assert.ok(readFileSync(claude.session,'utf8').includes('继续项目'));
  assert.match(claude.resume,/Push-Location -LiteralPath/);
  assert.match(claude.resume,/CLAUDE_CONFIG_DIR/);
  assert.equal(run(['sessions','--remember','--harness','claude','--dir',dest],dest).sessions[0].id,claude.sessionId);
  const moved=run(['move','1','--to','codex'],dest);
  assert.equal(moved.restored.codexIndex.status,'unavailable');
  assert.ok(readFileSync(moved.restored.session,'utf8').includes('继续项目'));
  assert.match(moved.resume,/CODEX_HOME/);
  assert.equal(run(['sessions','--harness','codex','--dir',dest],dest).sessions[0].id,moved.restored.sessionId);
  // Exercise the PowerShell receipt and npm-style shims without a real client.
  const bin=join(home,'mock tools & tests');
  mkdirSync(bin);
  env.PATH=bin+';'+env.PATH;
  for(const client of ['claude','codex']){
    const variable=client==='codex'?'CODEX_HOME':'CLAUDE_CONFIG_DIR';
    writeFileSync(join(bin,client+'.cmd'),'@echo off\r\nif "%1"=="app-server" (\r\n  echo launched>"%~dp0attempt"\r\n  exit /b 3\r\n)\r\nnode "%~dp0probe.cjs" '+variable+' %*\r\n');
  }
  writeFileSync(join(bin,'probe.cjs'),"console.log(JSON.stringify([process.cwd(),process.env[process.argv[2]],...process.argv.slice(3)]));");
  const shells=[join(env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')];
  if(process.env.CAPSULE_TEST_PWSH)shells.push(process.env.CAPSULE_TEST_PWSH);
  for(const pwsh of shells)for(const [command,expected] of [[claude.resume,[dest,claude.claudeHome,'--resume',claude.sessionId]],
    [moved.resume,[dest,moved.restored.codexHome,'resume',moved.restored.sessionId]]]){
    const script="[Console]::OutputEncoding=[Text.UTF8Encoding]::new(); $ErrorActionPreference='Stop'; $before=$pwd.Path; "+command+
      "; if ($env:CODEX_HOME -or $env:CLAUDE_CONFIG_DIR -or $pwd.Path -ne $before) { exit 9 }";
    const child=spawnSync(pwsh,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
      {env,cwd:receiver,encoding:'utf8',timeout:60000});
    assert.equal(child.status,0,String(child.error??'')+child.stderr+child.stdout);
    assert.deepEqual(JSON.parse(child.stdout),expected);
  }
  env.USERPROFILE=home;
  const pending=run(['load','demo','--to','codex','--here']);
  assert.equal(pending.codexIndex.status,'pending');
  assert.ok(existsSync(join(bin,'attempt')));
  assert.ok(existsSync(pending.session));
  run(['load',archive,'--to','claude','--into',dest],project,true);
  assert.equal(readFileSync(join(dest,'dir','中文.md'),'utf8'),'内容\r\n');
  assert.equal(readFileSync(session,'utf8'),original);
  for(const args of [['setup','--pi-roam'],['load',archive,'--to','dsh'],['move','1','--to','codex','--host','remote'],['rebuild','--sandbox']])
    assert.match(run(args,project,true).error,/WSL2/);
  console.log('Windows local migration passed: Codex -> archive -> Claude -> Codex, Unicode, conflicts and gates.');
}finally{rmSync(root,{recursive:true,force:true,maxRetries:3});}
