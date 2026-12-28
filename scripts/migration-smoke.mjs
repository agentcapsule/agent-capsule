// Transport fixtures contain only frozen example sessions and a synthetic workspace.
// Use two processes so an archive must work without the original store or project.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const [mode,path,codex,python]=process.argv.slice(2);
assert.ok(path && ['send','receive'].includes(mode));
const archive=resolve(path), repo=fileURLToPath(new URL('..',import.meta.url));
const root=realpathSync(mkdtempSync(join(tmpdir(),"Capsule's 项目 ")));
const env={
  CAPSULE_NO_UPDATE_CHECK:'1',HOME:root,USERPROFILE:root,TEMP:root,TMP:root,TMPDIR:root,
  PATH:dirname(process.execPath),SystemRoot:process.env.SystemRoot,ComSpec:process.env.ComSpec,PATHEXT:process.env.PATHEXT,
  CAPSULE_HOME:join(root,'state'),CODEX_HOME:join(root,'codex'),CLAUDE_CONFIG_DIR:join(root,'claude'),
  CAPSULE_PI_ROAM_HOME:join(root,'roam'),T3CODE_HOME:join(root,'t3'),
  DSH_HOME:join(root,'dsh'),PI_CODING_AGENT_DIR:join(root,'pi'),
};
const hosts=['pi','dsh','codex','claude'];
const header='Check the table.\n';
function cli(...args){
  const result=spawnSync(process.execPath,[join(repo,'lib/bin.cjs'),...args,'--json'],{cwd:root,env,encoding:'utf8',timeout:45000});
  if(args[0]==='doctor' && result.status!==0){
    // The store result follows the profile paths, beyond the normal output
    // preview. Report the failure category without printing those paths.
    let store;
    try{store=JSON.parse(result.stdout).store;}catch{}
    if(store?.valid===false){
      const finalized=store.errors.some(error=>error.includes('statement has been finalized'));
      assert.fail('Store verification failed (seal: '+store.seal.status+', errors: '+store.errors.length+
        (finalized?', SQLite statement finalized':'')+')');
    }
    assert.fail('Doctor failed without a store report');
  }
  assert.equal(result.status,0,args[0]+' '+(result.error??result.stderr??'')+' '+(result.stdout??'').slice(0,600));
  return JSON.parse(result.stdout);
}
function write(path,data){
  mkdirSync(dirname(path),{recursive:true});
  writeFileSync(path,data,{flag:'wx'});
}
// Exercise the Windows batch shim and stdio transport without a local account.
function indexShim(){
  const bin=join(root,'mock bin');
  write(join(bin,'codex.cmd'),'@echo off\r\nnode.exe "%~dp0index.cjs" %*\r\n');
  write(join(bin,'index.cjs'),`
    if(process.argv[2]==='--version'){console.log('0.135.0');process.exit(0);}
    if(process.argv[2]!=='app-server')process.exit(1);
    let id,name;
    require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
      const request=JSON.parse(line),{method,params}=request;
      if(method==='initialized')return;
      let result={};
      if(method==='thread/read'){id=params.threadId;result={thread:{name}};}
      if(method==='thread/name/set')name=params.name;
      if(method==='thread/list' && params.includedThreadIds?.[0]===id)result={data:[{id}]};
      console.log(JSON.stringify({id:request.id,result}));
    });
  `);
  env.PATH=bin+';'+env.PATH;
}
function discover(host,workspace){
  const {sessions}=cli('sessions','--harness',host,'--dir',workspace);
  assert.equal(sessions.length,1,host+' '+JSON.stringify(sessions));
  assert.equal(sessions[0].status,'ready',sessions[0].skipped);
  return sessions[0];
}
const skill=join('.agents','skills','demo','SKILL.md');
const note=dir=>'Read '+join(dir,'子目录','file.txt').replaceAll('\\','/')+'\n';
function checkIntegrations(){
  const t3=cli('load','pi','--to','t3code','--t3-provider','claude','--into',join(root,'via-provider'));
  assert.equal(t3.harness,'claude');
  assert.equal(t3.t3code.status,'manual');
  assert.ok(existsSync(t3.session));
  const setup=cli('setup','--pi-roam','--pi');
  assert.equal(setup.pi.status,'installed');
  assert.equal(setup.piRoam.status,'installed',setup.piRoam.reason);
  assert.equal(cli('setup','--pi-roam','--pi').piRoam.status,'already-installed');
  const roam=cli('load','pi','--to','pi-roam','--into',join(root,'via-plugin'));
  assert.equal(roam.registration.status,'queued');
  assert.equal(roam.registration.instance,env.CAPSULE_PI_ROAM_HOME);
  // Run the installed command palette action with the isolated profile.
  // Node 22.13 needs an explicit opt-in to load the plugin's TypeScript.
  const flags=process.features.types?[]:['--experimental-strip-types'];
  const result=spawnSync(process.execPath,[...flags,'--input-type=module','-e',
    'import {runAction} from "./actions.ts";console.log(await runAction(process.env.CAPSULE_PI_ROAM_HOME,"inspect","pi"));'],
    {cwd:setup.piRoam.directory,env,encoding:'utf8',timeout:15000});
  assert.equal(result.status,0,String(result.error??result.stderr));
  assert.equal(JSON.parse(result.stdout).id,cli('inspect','pi').id);
  assert.equal(cli('doctor').integrations.piRoamPlugin,true);
  console.log('checked T3 provider delivery and Pi Roam plugin queue and action');
}
function checkAttachment(){
  const project=join(root,'existing');
  const local=join(project,'子目录','file.txt');
  write(local,'keep this file');
  cli('load','pi','--to','pi','--attach',project,'--on-conflict','skip-workspace');
  assert.equal(readFileSync(local,'utf8'),'keep this file');
  assert.equal(readFileSync(join(project,skill),'utf8').replaceAll('\\','/'),note(project));
}
function sendExtras(){
  const cwd=join(root,'sender');
  const sessions=cli('sessions','--dir',cwd).sessions;
  assert.equal(sessions.length,hosts.length);
  const team=join(archive,'team.capsule');
  const saved=cli('save','1,2','--dir',cwd,'-t','team','-w','all','-o',team);
  assert.equal(saved.sessionCount,2);
  assert.equal(cli('inspect',team).sessionCount,2);
  const lesson=join(archive,'lesson.capsule');
  const shared=cli('save','--from','pi','--share','-s','none','-p','remap','-I','notes.txt','-t','lesson');
  assert.equal(cli('export','lesson','-o',lesson).image,shared.image);
  const info=cli('inspect',lesson);
  assert.equal(info.content.chat,'text');
  assert.equal(info.content.paths,'remap');
  assert.equal(info.content.skills,'none');
  assert.equal(info.workspaceFiles,1);
  assert.deepEqual(cli('audit',lesson).findings,[]);
  const pi=sessions.find(row=>row.harness==='pi');
  const moved=cli('move',String(pi.index),'--dir',cwd,'--to','claude','--into',join(root,'subset'),
    '-w','used','-I','notes.txt');
  assert.equal(readFileSync(join(moved.restored.workspace,'子目录','file.txt'),'utf8'),header);
  assert.equal(readFileSync(join(moved.restored.workspace,'notes.txt'),'utf8'),header);
  assert.ok(existsSync(moved.restored.session));
  console.log('saved collection, audited share and moved selected files');
}
function checkGit(){
  const cwd=join(root,'sender');
  // Git is the default mode in a repository. Start with no commits so
  // this test needs neither a remote nor an author identity.
  env.PATH=process.env.PATH;
  env.GIT_CONFIG_NOSYSTEM='1';
  function git(dir,...args){
    const result=spawnSync('git',args,{cwd:dir,env,encoding:'utf8',timeout:20000});
    assert.equal(result.status,0,String(result.error??result.stderr));
    return result.stdout;
  }
  stage='Git init and add';
  git(cwd,'init','-q','-b','topic');
  git(cwd,'add','notes.txt');
  writeFileSync(join(cwd,'notes.txt'),'unstaged edit\n',{flag:'a'});
  stage='Git workspace save';
  const saved=cli('save','--dir',cwd,'--harness','pi','-t','tracked');
  stage='Git workspace mode selection';
  assert.equal(cli('inspect',saved.image).workspaceMode,'git');
  stage='Git workspace restore';
  const {workspace}=cli('load',saved.image,'pi','--into',join(root,'checkout'),'--isolated-state');
  stage='Git branch comparison';
  assert.equal(git(workspace,'branch','--show-current').trim(),'topic');
  for(const args of [['status','--porcelain'],['diff'],['diff','--cached']]){
    stage='Git '+args.join(' ')+' comparison';
    assert.equal(git(workspace,...args),git(cwd,...args));
  }
  console.log('restored Git branch, staged, unstaged and untracked paths');
  // Exercise two spellings of the same root even on volumes without 8.3 names.
  const alias=join(root,'SENDER');
  if(process.platform==='win32' && existsSync(alias)){
    stage='Git root alias selection';
    git(cwd,'config','core.worktree',alias);
    const again=cli('save','--dir',cwd,'--harness','pi','-t','alias','--no-stat-cache');
    assert.equal(cli('inspect',again.image).workspaceMode,'git');
  }
}
function receiveExtras(){
  const team=cli('load',join(archive,'team.capsule'),'claude','--isolated-state','--into',join(root,'team'));
  assert.equal(team.sessionCount,2);
  assert.equal(team.restored.length,2);
  assert.equal(team.restored[0].workspace,team.restored[1].workspace);
  assert.equal(new Set(team.restored.map(item=>item.sessionId)).size,2);
  for(const item of team.restored){
    assert.ok(existsSync(item.session));
    assert.match(item.resume,/CLAUDE_CONFIG_DIR/);
    assert.ok(item.resume.includes(item.sessionId));
  }
  const lesson=cli('load',join(archive,'lesson.capsule'),'pi','--into',join(root,'lesson'));
  assert.equal(readFileSync(join(lesson.workspace,'notes.txt'),'utf8'),header);
  assert.ok(!existsSync(join(lesson.workspace,'子目录','file.txt')));
  console.log('restored collection and shared lesson');
}
function checkRelay(first){
  const load=(ref,host)=>cli('load',ref,'--to',host,'--into',join(root,'relay-'+host));
  const next=load('pi-claude','codex');
  const original=join('capsule-history',first,'native.jsonl');
  const bytes=readFileSync(join(next.artifacts,original));
  const saved=cli('save','-w','all','-t','relay','--harness','codex','--dir',next.workspace,'--pick',next.sessionId);
  const final=load(saved.image,'pi');
  assert.deepEqual(readFileSync(join(final.artifacts,original)),bytes);
  assert.equal(readFileSync(join(final.workspace,'子目录','file.txt'),'utf8'),header+'continued\n');
}
// Add completed tool pairs to the final Pi turn. A historical write must
// appear in the conversation without creating that file on the receiver.
function addFileCalls(rows,cwd){
  const answer=rows.pop();
  const calls=['read','write'].map(name=>({
    type:'toolCall',name,id:'call_'+name,arguments:name==='read'
      ?{path:join(cwd,'子目录','file.txt')}:{path:join(cwd,'子目录','past.txt'),content:'previous edit'},
  }));
  const request={...answer,id:'request',message:{...answer.message,content:calls,stopReason:'toolUse'}};
  rows.push(request);
  for(const call of calls){
    rows.push({type:'message',id:'result_'+call.name,parentId:rows.at(-1).id,timestamp:answer.timestamp,
      message:{role:'toolResult',toolCallId:call.id,toolName:call.name,isError:false,timestamp:0,
        content:[{type:'text',text:call.name==='read'?header:'Historical write completed.'}]}});
  }
  rows.push({...answer,parentId:rows.at(-1).id});
}
function send(host){
  const cwd=join(root,'sender');
  const fixture=join(repo,'test/regression-corpus/RC-002-codex-ambient-xml-and-file-mentions/native',host+'.jsonl');
  const rows=readFileSync(fixture,'utf8').trimEnd().split('\n').map(line=>JSON.parse(line, (key,value)=>
    key==='cwd'?cwd:value));
  if(host==='pi')addFileCalls(rows,cwd);
  if(host==='codex'){
    const event=type=>({type:'event_msg',timestamp:rows[0].timestamp,payload:{type}});
    rows.splice(1,0,event('task_started'));
    rows.push(event('task_complete'));
  }
  const id=rows[0].id??rows[0].sessionId??rows[0].payload.id;
  const session={
    pi:join(env.PI_CODING_AGENT_DIR,'sessions','--fixture--',id+'.jsonl'),
    dsh:join(env.DSH_HOME,'sessions','--fixture--',id,'session.v4.jsonl'),
    codex:join(env.CODEX_HOME,'sessions','2025','01','01','rollout-'+id+'.jsonl'),
    claude:join(env.CLAUDE_CONFIG_DIR,'projects',cwd.replace(/[^a-zA-Z0-9]/g,'-'),id+'.jsonl'),
  }[host];
  write(session,rows.map(row=>JSON.stringify(row)+'\n').join(''));
  const found=discover(host,cwd);
  assert.equal(found.id,id);
  const saved=cli('save','-w','all','-t',host,'--dir',cwd,'--harness',host,'--pick',id,'-o',join(archive,host+'.capsule'));
  console.log('sent',host,saved.image);
  return saved.image;
}
function receive(source,target,expected,os){
  const name=source+'-'+target;
  const workspace=join(root,name);
  const loaded=cli('load',source,'--into',workspace,'--to',target);
  assert.equal(loaded.image,expected);
  assert.equal(loaded.platform.source.os,os);
  assert.equal(loaded.platform.target.os,process.platform);
  assert.equal(loaded.workspace,workspace);
  assert.equal(readFileSync(join(workspace,'AGENTS.md'),'utf8'),header);
  const nested=join(workspace,'子目录','file.txt');
  assert.equal(readFileSync(nested,'utf8'),header);
  writeFileSync(nested,'continued\n',{flag:'a'});
  assert.ok(loaded.resume.includes(loaded.sessionId),loaded.resume);
  const history=readFileSync(loaded.session,'utf8');
  assert.ok(history.includes('启动控制台。') && history.includes('示例占位符已保留。'),name);
  if(source==='pi'){
    const past=join(workspace,'子目录','past.txt');
    assert.ok(!existsSync(past),'A historical write was replayed');
    const rows=history.trimEnd().split('\n').map(line=>JSON.parse(line));
    const fileCall=name=>['read','write'].includes(name?.toLowerCase());
    if(target==='codex'){
      const commands=rows.filter(row=>row.payload?.type==='function_call')
        .map(row=>JSON.parse(row.payload.arguments).cmd.replaceAll("'\\''","'"));
      for(const path of [nested,past])assert.ok(commands.some(cmd=>cmd.includes(path)),name+' missing relocated path');
    }else{
      const calls=target==='dsh'
        ?rows.filter(row=>row.type==='tool/call' && fileCall(row.data.name)).map(row=>JSON.parse(row.data.arguments).file_path)
        :rows.flatMap(row=>row.message?.content??[]).filter(block=>fileCall(block.name))
          .map(block=>target==='pi'?block.arguments.path:block.input.file_path);
      assert.deepEqual(calls,[nested,past],name);
    }
  }
  if(target==='codex' && (codex || process.platform==='win32'))
    assert.equal(loaded.codexIndex.status,'indexed',loaded.codexIndex.message);
  let args;
  if(target==='dsh'){
    // Only the DSH plugin can acknowledge native registration.
    assert.equal(loaded.registration.status,'queued');
    if(source!==target){
      const tools=loaded.handoff.availableTargetTools;
      assert.ok(tools.includes(process.platform==='win32'?'pwsh':'bash'));
      assert.ok(!tools.includes(process.platform==='win32'?'bash':'pwsh'));
    }
    const job=join(env.DSH_HOME,'capsule-imports','pending',loaded.sessionId);
    assert.equal(JSON.parse(readFileSync(join(job,'request.json'),'utf8')).workspace,workspace);
    assert.deepEqual(readFileSync(join(job,'session.jsonl')),readFileSync(loaded.session));
    args=['--session',loaded.session];
  }else{
    const found=discover(target,workspace);
    assert.equal(found.id,loaded.sessionId);
    assert.equal(found.nativeCwd,workspace);
    args=['--pick',found.id];
  }
  const copied=cli('save','-w','all','-t',name,'--dir',workspace,'--harness',target,...args);
  assert.ok(copied.image);
  if(target==='codex' && codex){
    const probe=spawnSync(python,[join(repo,'test/codex-imported-context-probe.py'),env.CAPSULE_CODEX_BIN,
      loaded.sessionId,workspace],{env:{...env,PYTHONUTF8:'1'},cwd:workspace,encoding:'utf8',timeout:45000});
    assert.equal(probe.status,0,probe.error?.message??probe.stderr);
    const result=JSON.parse(probe.stdout);
    assert.ok(result.indexedBeforeResume && result.indexedAfterResume);
    assert.deepEqual(result.turnsResumed,['completed','completed']);
    assert.deepEqual(result.turnsAfter,result.turnsResumed);
  }
  console.log('restored and captured',name);
}
// Keep the failing stage visible in Actions annotations without publishing
// command output, profile paths or session content.
let stage=mode+' setup';
try{
  if(mode==='send'){
    mkdirSync(archive,{recursive:true});
    write(join(root,'sender','AGENTS.md'),header);
    write(join(root,'sender','notes.txt'),header);
    write(join(root,'sender','子目录','file.txt'),header);
    write(join(root,'sender',skill),note(join(root,'sender')));
    const images={};
    for(const host of hosts){
      stage='send '+host;
      images[host]=send(host);
    }
    stage='collection, share and move';
    sendExtras();
    checkGit();
    stage='write image manifest';
    write(join(archive,'images.json'),JSON.stringify({os:process.platform,images}));
  }else{
    if(codex){
      assert.ok(python,'Pass the Python executable with the native Codex binary');
      env.CAPSULE_CODEX_BIN=resolve(codex);
      write(join(env.CODEX_HOME,'config.toml'),[
        'model_provider="fixture"','model="fixture"','[model_providers.fixture]','name="Fixture"',
        'base_url="http://127.0.0.1:1/v1"','wire_api="responses"','requires_openai_auth=false','',
      ].join('\n'));
    }else if(process.platform==='win32')indexShim();
    stage='direct Codex restore';
    const {os,images}=JSON.parse(readFileSync(join(archive,'images.json'),'utf8'));
    const direct=cli('load',join(archive,'codex.capsule'),'codex','--into',join(root,'direct'));
    const restored=direct.restored??direct;
    assert.equal(restored.image,images.codex);
    assert.ok(existsSync(restored.session));
    assert.equal(readFileSync(join(restored.workspace,'AGENTS.md'),'utf8'),header);
    for(const source of hosts){
      stage='import '+source;
      const imported=cli('import',join(archive,source+'.capsule'),'--ref',source,'--force');
      assert.equal(imported.image,images[source]);
      for(const target of hosts){
        stage='restore '+source+' to '+target;
        receive(source,target,images[source],os);
      }
    }
    stage='relay';
    checkRelay(images.pi);
    stage='attach';
    checkAttachment();
    stage='collection and share restore';
    receiveExtras();
    stage='T3 and Pi Roam integrations';
    checkIntegrations();
    stage='store verification';
    assert.equal(cli('doctor').store.valid,true);
  }
}catch(error){
  if(process.env.GITHUB_ACTIONS==='true')console.error('::error file=scripts/migration-smoke.mjs::Migration failed during '+stage);
  throw error;
}finally{rmSync(root,{recursive:true,force:true,maxRetries:3});}
