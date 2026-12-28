// Use only synthetic files. This script never provisions a Windows account.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {homedir,tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';

const windows=process.platform==='win32';
const unprovisioned=process.argv.includes('--unprovisioned');
const repo=fileURLToPath(new URL('..',import.meta.url));
const root=realpathSync(mkdtempSync(join(windows?homedir():tmpdir(),'Capsule 重建 ')));
const env={...process.env,CAPSULE_NO_UPDATE_CHECK:'1',CAPSULE_HOME:join(root,'state'),
  CODEX_HOME:join(root,'codex'),CAPSULE_REBUILD_MARKER:'synthetic'};
const project=join(root,'project'), restored=join(root,'restored');
const recovery=join(restored,'recovery.json'),verification=join(restored,'rebuild-verification.json');
const receipt=()=>JSON.parse(readFileSync(verification,'utf8'));
const server=createServer(socket=>socket.destroy());
// The CLI intentionally keeps raw build output out of logs and receipts.
const checks={
  41:'literal arguments',42:'environment isolation',43:'private file isolation',
  44:'lock protection',45:'undeclared write protection',46:'loopback isolation',
  47:'lock read',48:'declared output write',
};
function invoke(args,expected){
  const result=spawnSync(process.execPath,[join(repo,'lib','bin.cjs'),...args],{cwd:root,env,encoding:'utf8',timeout:90000});
  assert.ifError(result.error);
  if(expected){
    assert.notEqual(result.status,0);
    assert.match(result.stderr,expected);
  }else{
    const check=checks[/Sandbox rebuild generated failed with exit (\d+)/.exec(result.stderr)?.[1]];
    assert.equal(result.status,0,check ? `Failed ${check} check. ${result.stderr}` : result.stderr);
    return JSON.parse(result.stdout);
  }
}
try{
  const setup=spawnSync(process.execPath,['--experimental-strip-types',join(repo,'examples','quickstart','setup.ts'),root],
    {cwd:root,env,encoding:'utf8'});
  assert.equal(setup.status,0,setup.stderr);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const port=server.address().port;
  mkdirSync(join(project,'src'));
  mkdirSync(join(project,'cache'));
  writeFileSync(join(root,'private.txt'),'outside the workspace');
  writeFileSync(join(project,'project.lock'),'kept');
  writeFileSync(join(project,'cache','out'),'kept:ok');
  writeFileSync(join(project,'src','build.mjs'),`
    import assert from 'node:assert/strict';
    import {readFileSync,writeFileSync} from 'node:fs';
    import {connect} from 'node:net';
    function check(code,run){
      try{return run()}catch{process.exit(code)}
    }
    check(41,()=>assert.equal(process.argv[2],'中文 & %PATH%'));
    check(42,()=>assert.equal(process.env.CAPSULE_REBUILD_MARKER,undefined));
    check(43,()=>assert.throws(()=>readFileSync('../../../private.txt')));
    check(44,()=>assert.throws(()=>writeFileSync('../project.lock','changed')));
    check(45,()=>assert.throws(()=>writeFileSync('undeclared','unexpected')));
    const blocked=await new Promise(resolve=>{
      const socket=connect(${port},'127.0.0.1');
      socket.on('connect',()=>{socket.destroy();resolve(false)});
      socket.on('error',()=>resolve(true));
      socket.setTimeout(3000,()=>{socket.destroy();resolve(true)});
    });
    check(46,()=>assert.equal(blocked,true));
    const lock=check(47,()=>readFileSync('../project.lock','utf8'));
    check(48,()=>writeFileSync('../cache/out',lock+':ok'));
  `);
  writeFileSync(join(project,'.capsule-policy.json'),JSON.stringify({version:1,rules:[
    {pattern:'cache/',action:'rebuild',rebuild:{id:'generated',argv:[process.execPath,'build.mjs','中文 & %PATH%'],
      cwd:'src',locks:[{path:'project.lock'}],outputs:[{path:'cache/out'}]}}
  ]}));
  invoke(['save','-t','sample','--session','rollout.jsonl','--harness','codex','--dir',project,'-w','all','--json']);
  const {workspace}=invoke(['load','sample','codex','--isolated-state','--into',restored,'--json']);
  if(windows){
    const {sandbox}=invoke(['doctor','--json']);
    assert.ok(sandbox.tools['srt-win.exe']);
    assert.equal(sandbox.boundaryTested,false);
  }
  const output=join(workspace,'cache','out');
  assert.ok(!existsSync(output));
  const args=['rebuild','--recovery',recovery];
  invoke(args,/Explicit --sandbox/);
  assert.ok(!existsSync(verification));
  args.push('--sandbox');
  if(unprovisioned){
    invoke(args,/windows-install --skip-profile-grant/);
    assert.equal(receipt().status,'failed');
    assert.ok(!existsSync(output));
    console.log('Unprovisioned Windows setup guidance verified');
  }else{
    const rebuilt=invoke(args);
    assert.equal(rebuilt.status,'verified');
    assert.equal(rebuilt.executions[0].sandbox.platform,process.platform);
    assert.equal(readFileSync(output,'utf8'),'kept:ok');
    assert.equal(receipt().status,'verified');
    if(windows){
      assert.equal(rebuilt.executions[0].sandbox.settings.windows.backend,'srt-win');
      const {runWindowsRebuild,newWindowsGrants}=await import('../src/windows-rebuild.ts');
      const {getWindowsSandboxUserStatusAsync,resolveSrtWin,VENDORED_SRT_WIN_EXE}=await import('@anthropic-ai/sandbox-runtime');
      const srtWin=resolveSrtWin({path:VENDORED_SRT_WIN_EXE});
      const cache=join(workspace,'cache');
      const file=join(workspace,'single');
      const single=await runWindowsRebuild({cwd:workspace,read:[workspace],write:[file],timeoutMs:10000,
        argv:['node','-e',`const fs=require('node:fs');fs.writeFileSync('single','one');
          require('node:assert/strict').throws(()=>fs.writeFileSync('sibling','unexpected'))`]});
      assert.equal(single.exitCode,0,single.failure);
      assert.equal(readFileSync(file,'utf8'),'one');
      const slow=await runWindowsRebuild({cwd:workspace,read:[workspace],write:[cache],timeoutMs:1500,
        argv:[process.execPath,'-e',`const fs=require('node:fs');fs.writeFileSync('cache/start','ok');
          setTimeout(()=>fs.writeFileSync('cache/late','unexpected'),2500)`]});
      assert.equal(slow.timedOut,true,slow.failure);
      assert.ok(existsSync(join(cache,'start')));
      await new Promise(resolve=>setTimeout(resolve,2000));
      assert.ok(!existsSync(join(cache,'late')));
      const user=await getWindowsSandboxUserStatusAsync({srtWin});
      assert.notEqual(user.persistentGrants?.state,'unknown');
      assert.deepEqual(newWindowsGrants([cache,file],user.persistentGrants?.roots??[]),[cache,file]);
    }
    writeFileSync(join(workspace,'src','build.mjs'),
      "import {writeFileSync} from 'node:fs';writeFileSync('../cache/out','wrong');");
    invoke(args,/fingerprint differs/);
    assert.equal(receipt().status,'failed');
    writeFileSync(join(workspace,'project.lock'),'changed');
    invoke(args,/fingerprint differs project.lock/);
    console.log('Sandbox rebuild, restrictions, cleanup and fingerprint checks passed');
  }
}finally{
  server.close();
  rmSync(root,{recursive:true,force:true,maxRetries:3});
}
