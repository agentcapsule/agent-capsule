// Use a different process per side. Only the .capsule travels between hosts.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { dirname, join, resolve } = require('node:path');

const [, , mode, packageRoot, file, source] = process.argv;
assert.ok(['send','receive'].includes(mode) && packageRoot && file, 'send|receive <package> <archive> [source OS]');
const cli = resolve(packageRoot, 'lib/bin.cjs'), archive = resolve(file);
const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'exchange-')));
const project = join(root, '项目 A'), home = join(root, '用户 B');
// Exercise SQLite journals beyond MAX_PATH without exceeding USERPROFILE limits.
const capsule = process.platform==='win32'
  ? join(home, 'nested-'.repeat(16), 'profile-'.repeat(14), '.capsule')
  : join(home,'.capsule');
const env = {
  HOME:home, USERPROFILE:home, CAPSULE_HOME:capsule, CODEX_HOME:join(home,'.codex'),
  PATH:dirname(process.execPath), SystemRoot:process.env.SystemRoot, ComSpec:process.env.ComSpec,
  TEMP:root, TMP:root, TMPDIR:root, CAPSULE_NO_UPDATE_CHECK:'1', CAPSULE_AUTO_REFRESH_SKILLS:'0',
};
const note = '中文会话 🌍\r\nsecond line\r\n', binary = Buffer.from([0,1,13,10,127,128,255]);
function run(args, status=0) {
  const result = spawnSync(process.execPath, [cli,...args,'--json'], {env,cwd:project,encoding:'utf8',timeout:60000});
  assert.equal(result.status,status,String(result.error??'')+result.stderr+result.stdout);
  return JSON.parse(result.stdout || result.stderr);
}
try {
  mkdirSync(home,{recursive:true});
  mkdirSync(join(project,'子目录'),{recursive:true});
  writeFileSync(join(project,'package.json'),'{"private":true}\n');
  if (mode==='send') {
    const id=randomUUID(), timestamp='2026-11-26T10:02:00.000Z';
    const session=join(env.CODEX_HOME,'sessions','2026','11','26','rollout-2026-11-26T10-02-00-'+id+'.jsonl');
    mkdirSync(dirname(session),{recursive:true});
    const rows=[
      {type:'session_meta',payload:{id,timestamp,cwd:project,originator:'codex_exec',cli_version:'0.135.0',source:'exec'}},
      {type:'event_msg',payload:{type:'task_started'}},
      {type:'response_item',payload:{type:'message',role:'user',content:[{type:'input_text',text:'继续测试 🌍'}]}},
      {type:'event_msg',payload:{type:'user_message',message:'继续测试 🌍',local_images:[]}},
      {type:'response_item',payload:{type:'message',role:'assistant',content:[{type:'output_text',text:'验证文件'}]}},
      {type:'event_msg',payload:{type:'task_complete',last_agent_message:'验证文件'}},
    ];
    writeFileSync(session,rows.map(row=>JSON.stringify({timestamp,...row})+'\r\n').join(''));
    writeFileSync(join(project,'子目录','笔记.md'),note);
    writeFileSync(join(project,'data.bin'),binary);
    writeFileSync(join(project,'.env'),'EXCLUDED=test');
    const listed=run(['sessions','--remember']);
    assert.equal(listed.sessions[0]?.id,id,JSON.stringify(listed));
    run(['save','1','-w','used','-I',join('子目录','笔记.md'),'-I','data.bin','-o',archive]);
    assert.ok(existsSync(archive));
  } else {
    assert.ok(source);
    const dest=join(root,'接收 A');
    const load=path=>['load',path,'--to','codex','--isolated-state','--into',dest];
    const broken=join(root,'truncated.capsule');
    writeFileSync(broken,readFileSync(archive).subarray(0,64));
    assert.match(run(load(broken),1).error,/truncated/i);
    assert.ok(!existsSync(dest));
    const restored=run(load(archive));
    assert.equal(restored.platform.source.os,source);
    assert.equal(restored.platform.target.os,process.platform);
    assert.equal(restored.platform.changed,source!==process.platform || restored.platform.source.arch!==process.arch);
    const log=readFileSync(restored.session,'utf8');
    assert.equal(JSON.parse(log.split('\n')[0]).payload.cwd,restored.workspace);
    assert.match(log,/继续测试 🌍/);
    assert.match(log,/验证文件/);
    if (restored.platform.changed) assert.ok(log.includes(restored.platform.notice));
    assert.equal(readFileSync(join(restored.workspace,'子目录','笔记.md'),'utf8'),note);
    assert.deepEqual(readFileSync(join(restored.workspace,'data.bin')),binary);
    assert.ok(!existsSync(join(restored.workspace,'.env')));
    if(source==='win32' && process.platform!=='win32'){
      assert.equal(statSync(join(restored.workspace,'子目录')).mode&0o777,0o700);
      assert.equal(statSync(join(restored.workspace,'data.bin')).mode&0o777,0o600);
    }
    const claude=run(['load',archive,'--to','claude','--isolated-state','--into',join(root,'接收 B')]);
    const transcript=readFileSync(claude.session,'utf8');
    assert.match(transcript,/继续测试 🌍/);
    assert.match(transcript,/验证文件/);
    assert.equal(readFileSync(join(claude.workspace,'子目录','笔记.md'),'utf8'),note);
    if (restored.platform.changed) assert.ok(transcript.includes(restored.platform.notice));
  }
  console.log(mode,source??'',process.platform,process.arch,process.version,'passed');
} finally {
  rmSync(root,{recursive:true,force:true,maxRetries:5});
}
