import {expect,test} from 'bun:test';
import {spawnSync} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {writeNativeFixture} from './regression-corpus/RC-002-codex-ambient-xml-and-file-mentions/fixture.ts';

test('Pi → Roam preserves large file IDs through registration and only rolls back its own project',()=>{
  const root=realpathSync(mkdtempSync(join(process.env.AGENT_GO_TEST_TMP??tmpdir(),'roam-publication-')));
  try{
    const cwd=join(root,'source'),home=join(root,'home'),state=join(home,'.capsule');
    mkdirSync(cwd);
    mkdirSync(home);
    const env={HOME:home,USERPROFILE:home,CAPSULE_HOME:state,CAPSULE_PI_ROAM_HOME:join(home,'instance'),
      CAPSULE_NO_UPDATE_CHECK:'1',PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,TEMP:root,TMP:root,TMPDIR:root};
    const cli=join(import.meta.dir,'../lib/cli.js');
    const session=writeNativeFixture('pi',root,cwd);
    const saved=spawnSync('node',[cli,'save','--harness','pi','--session',session,'-t','example','-w','none','--json'],
      {env,cwd,encoding:'utf8',timeout:15000});
    expect(saved.status,saved.stderr).toBe(0);
    const load=(project:string,replace=false)=>spawnSync('node',[
      '--require',join(import.meta.dir,'pi-roam-identity.cjs'),cli,'load','example','--to','pi-roam','--into',project,'--json',
    ],{env:{...env,TEST_ROAM_PROJECT:project,TEST_ROAM_REPLACE:replace?'1':'0'},cwd,encoding:'utf8',timeout:15000});
    const replaced=join(root,'replaced');
    const rejected=load(replaced,true);
    expect(rejected.status).not.toBe(0);
    expect(rejected.stderr).toContain('Pi Roam project changed');
    expect(readFileSync(join(replaced,'keep.txt'),'utf8')).toBe('replacement');
    const inbox=join(state,'pi-roam-inbox');
    expect(existsSync(inbox)).toBe(false);

    const blocked=join(root,'blocked');
    writeFileSync(inbox,'unavailable');
    expect(load(blocked).status).not.toBe(0);
    expect(existsSync(blocked)).toBe(false);
    rmSync(inbox);

    const project=join(root,'restored');
    const restored=load(project);
    expect(restored.status,restored.stderr).toBe(0);
    expect(JSON.parse(restored.stdout).registration).toMatchObject({status:'queued',workspace:project});
  }finally{rmSync(root,{recursive:true,force:true});}
},60000);
