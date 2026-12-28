import {afterEach,beforeEach,expect,test} from 'bun:test';
import {execFileSync,spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {inspectText,planText} from '../src/cli-render.ts';

const cli=join(import.meta.dir,'../lib/cli.js');
const runtime=process.env.CAPSULE_NODE24??Bun.which('node')??process.execPath;
const timestamp='2025-01-01T00:00:00.000Z';
let root:string,project:string,env:NodeJS.ProcessEnv;
function session(cwd:string,questions:string[]){
  const id=randomUUID();
  const dir=join(env.CODEX_HOME!,'sessions','2025','01','01');
  mkdirSync(dir,{recursive:true});
  const rows:unknown[]=[{type:'session_meta',payload:{id,timestamp,cwd,originator:'codex_exec',cli_version:'0.135.0',source:'exec'}}];
  for(const [i,text] of questions.entries()){
    rows.push({type:'event_msg',payload:{type:'task_started'}},
      {type:'response_item',payload:{type:'message',role:'user',content:[{type:'input_text',text}]}},
      {type:'event_msg',payload:{type:'user_message',message:text,local_images:[]}});
    if(i===0)rows.push(
      {type:'response_item',payload:{type:'function_call',call_id:'tool-1',name:'exec_command',arguments:JSON.stringify({cmd:'cat note.txt'})}},
      {type:'response_item',payload:{type:'function_call_output',call_id:'tool-1',output:'private tool response'}});
    rows.push({type:'response_item',payload:{type:'message',role:'assistant',content:[{type:'output_text',text:'private reply'}]}},
      {type:'event_msg',payload:{type:'task_complete',last_agent_message:'private reply'}});
  }
  writeFileSync(join(dir,'rollout-'+id+'.jsonl'),rows.map(row=>JSON.stringify({timestamp,...row as object})).join('\n')+'\n');
  return id;
}
function run(args:string[],json=true){
  const result=spawnSync(runtime,[cli,...args,...json?['--json']:[]],{cwd:project,env,encoding:'utf8',timeout:30000,windowsHide:true});
  if(result.error)throw result.error;
  return result;
}
function ok(...args:string[]){
  const result=run(args);
  expect(result.status,result.stderr).toBe(0);
  return JSON.parse(result.stdout);
}
function rejected(...args:string[]){
  const result=run(args);
  expect(result.status,result.stdout).toBe(1);
  return result.stderr;
}
beforeEach(()=>{
  root=realpathSync(mkdtempSync(join(process.env.AGENT_GO_TEST_TMP??tmpdir(),'session-preview-')));
  const home=join(root,'home');
  project=join(root,'project');
  mkdirSync(project);
  env={HOME:home,USERPROFILE:home,CODEX_HOME:join(home,'.codex'),CAPSULE_HOME:join(home,'.capsule'),
    TMPDIR:root,TMP:root,TEMP:root,APPDATA:home,LOCALAPPDATA:home,PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,
    CAPSULE_NO_UPDATE_CHECK:'1',CAPSULE_AUTO_REFRESH_SKILLS:'0',GIT_CONFIG_NOSYSTEM:'1',CI:'true'};
  writeFileSync(join(project,'note.txt'),'local note');
  session(project,['Read the note','Another question']);
  expect(ok('sessions','codex').sessions).toHaveLength(1);
});
afterEach(()=>rmSync(root,{recursive:true,force:true}));

test('plan previews tool evidence, per-turn exclusions and Git recovery requirements',()=>{
  expect(ok('plan').notice).toContain('inventory');
  const plan=ok('plan','-w','used','--estimate-cas');
  expect(plan.summary.workspace.files).toBe(1);
  expect(plan.workspace.files[0].path).toBe('note.txt');
  expect(ok('plan','1','--turns','2').summary.workspace.files).toBe(0);
  for(const turns of ['99','1,99','1-3'])
    expect(rejected('plan','1','-w','used','--turns',turns)).toContain('outside');
  expect(ok('plan','1','-X','note.txt').summary.workspace.files).toBe(0);
  ok('save','1','-t','used');
  expect(ok('inspect','used').workspaceFiles).toBe(plan.summary.workspace.files);
  const git=(...args:string[])=>execFileSync('git',args,{cwd:project,env,encoding:'utf8'}).trim();
  git('init','-q','--template=');
  git('add','note.txt');
  git('-c','user.name=Fixture','-c','user.email=example@example.invalid','commit','-qm','base');
  writeFileSync(join(project,'note.txt'),'changed');
  writeFileSync(join(project,'new.txt'),'untracked');
  const delta=ok('plan','1');
  expect(delta.workspaceMode).toBe('git');
  expect(delta.git.base).toBe(git('rev-parse','HEAD'));
  expect(delta.git.warning).toContain('clean clone');
  expect(planText(delta,{columns:90})).toContain('clean clone');
  expect(ok('plan').git).toEqual(delta.git);
  ok('save','1','-t','delta');
  const image=ok('inspect','delta');
  expect(image.gitState.base).toBe(delta.git.base);
  expect(inspectText(image,{columns:90})).toContain('clean clone');
  expect(image.workspaceFiles).toBe(delta.summary.workspace.files);
},30000);

test('turn snippets are opt-in, filtered by share numbering and omit replies and tool details',()=>{
  ok('save','1','-t','private','-o','../private.capsule');
  expect(ok('inspect','private').turnPreviews).toBeUndefined();
  const report=ok('inspect','private','--preview-turns');
  const preview=report.turnPreviews;
  const text=inspectText(report,{columns:100});
  expect(text).toContain('1 call · 1 tool result');
  expect(text).toContain('0 calls · 0 tool results');
  expect(preview).toEqual([
    {turn:1,question:'Read the note',answered:true,toolCalls:1,toolResults:1},
    {turn:2,question:'Another question',answered:true,toolCalls:0,toolResults:0},
  ]);
  const archive=ok('inspect','../private.capsule','--preview-turns','--turns','2');
  expect(archive.turnPreviews).toEqual([preview[1]]);
  expect(rejected('inspect','private','--preview-turns','--turns','3')).toContain('outside');
  expect(rejected('save','--from','private','--share','--turns','pick')).toContain('interactive terminal');
  ok('save','--from','private','--share','--turns','2','-s','none','-t','lesson');
  expect(ok('inspect','lesson','--preview-turns').turnPreviews).toEqual([{...preview[1],turn:1}]);
},30000);

test('a shorter collection member does not hide another session’s selected question',()=>{
  session(project,['Short session']);
  expect(ok('sessions','codex').sessions).toHaveLength(2);
  ok('save','1,2','-t','collection','-w','none','-s','none');
  const result=ok('inspect','collection','--preview-turns','--turns','2');
  expect(result.members.flatMap((member:{turnPreviews:unknown[]})=>member.turnPreviews))
    .toMatchObject([{turn:2,question:'Another question'}]);
  const text=inspectText(result,{columns:90});
  expect(text).toContain('No matching turns');
  for(const output of [JSON.stringify(result),text])expect(output).not.toMatch(/Read the note|Short session/);
},30000);

test('cross-project IDs explain scope and empty filters clear the previous row numbers',()=>{
  const other=join(root,'another');
  mkdirSync(other);
  const id=session(other,['Other workspace']);
  const rows=ok('sessions','-a','codex').sessions;
  const index=String(rows.find((row:{id:string})=>row.id===id).index);
  expect(rejected('save',id,'-t','wrong')).toContain('--dir <project>');
  expect(ok('plan',index).session.id).toBe(id);
  expect(ok('plan',id,'--dir',other).session.id).toBe(id);
  const empty=run(['sessions','-a','codex','--grep','no-such-question'],false);
  expect(empty.stdout).toContain('Previous row numbers have been cleared');
  expect(run(['plan',index]).status).not.toBe(0);
},30000);
