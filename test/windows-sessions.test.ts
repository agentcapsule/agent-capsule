import {expect,test} from 'bun:test';
import {spawnSync} from 'node:child_process';
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';

const root=resolve(import.meta.dir,'..');

test('Windows can list and filter local sessions and capture the selected session',async()=>{
  const temp=realpathSync(mkdtempSync(join(process.env.AGENT_GO_TEST_TMP??tmpdir(),'capsule-sessions-')));
  try{
    const home=join(temp,'测试 profile'),codex=join(home,'.codex'),capsule=join(home,'.capsule');
    const env={CAPSULE_NO_UPDATE_CHECK:'1',HOME:home,USERPROFILE:home,CODEX_HOME:codex,CAPSULE_HOME:capsule,
      PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,TMPDIR:temp,TMP:temp,TEMP:temp,CI:'true'};
    const state=join(codex,'sessions','2025','01','01');
    mkdirSync(state,{recursive:true});
    const fixture=spawnSync(process.execPath,[join(root,'examples/quickstart/setup.ts'),temp],{env,encoding:'utf8'});
    expect(fixture.status,fixture.stderr).toBe(0);
    const file=join(state,'rollout-example.jsonl');
    copyFileSync(join(temp,'rollout.jsonl'),file);
    const original=readFileSync(file,'utf8');
    const run=(...args:string[])=>spawnSync('node',[join(root,'lib','bin.cjs'),...args],
      {cwd:join(temp,'project'),env,encoding:'utf8'});
    const listed=run('sessions','codex','--dir',join(temp,'project'),'--grep','evidence','--json');
    expect(listed.status,listed.stderr||listed.stdout).toBe(0);
    const result=JSON.parse(listed.stdout);
    expect(result.sessions).toHaveLength(1);
    expect(result.sessions[0]).toMatchObject({harness:'codex',status:'ready',workspace:join(temp,'project')});
    const other=run('sessions','--dir',join(temp,'paper'),'--json');
    expect(other.status,other.stderr).toBe(0);
    expect(JSON.parse(other.stdout).sessions).toEqual([]);
    const all=run('sessions','-a','-n','1');
    expect(all.status,all.stderr).toBe(0);
    expect(all.stdout).toContain('Review the evidence');
    const help=run('sessions','--help','--all').stdout;
    expect(help).toContain('--grep');
    expect(help).toContain('--pick');
    const saved=run('save','1','--dir',join(temp,'project'),'-t','example','-w','all','--json');
    expect(saved.status,saved.stderr||saved.stdout).toBe(0);
    expect(JSON.parse(saved.stdout).ref).toBe('example');
    expect(readFileSync(file,'utf8')).toBe(original);
    expect(existsSync(join(capsule,'store'))).toBe(true);
    const audit=spawnSync('node',['--expose-gc','--require',join(import.meta.dir,'doctor-gc.cjs'),
      join(root,'lib','bin.cjs'),'doctor','--json'],{cwd:join(temp,'project'),env,encoding:'utf8'});
    const {doctorFailure}=await import(join(root,'scripts/migration-diagnostics.mjs'));
    expect(audit.status,doctorFailure(audit)).toBe(0);
    const store=JSON.parse(audit.stdout).store;
    expect(store.valid).toBe(true);
    expect(store.seal.status).toBe('verified');
    expect(store.seal.objects).toBeGreaterThan(1);

    // Both IDs round to the same Number. A stable one must register, while a
    // replacement must be rejected and left alone during rollback.
    for(const mode of ['stable','replaced']){
      const project=join(temp,mode);
      const load=spawnSync('node',['--require',join(import.meta.dir,'large-file-id.cjs'),
        join(root,'lib','bin.cjs'),'load','example','--to','pi-roam','--into',project,'--json'],
        {cwd:temp,env:{...env,CAPSULE_PI_ROAM_HOME:join(home,'roam'),TEST_PROJECT:project,TEST_ID_MODE:mode},encoding:'utf8'});
      if(mode==='stable'){
        expect(load.status).toBe(0);
        expect(JSON.parse(load.stdout).registration.status).toBe('queued');
      }else{
        expect(load.status).toBe(1);
        expect((load.stderr+load.stdout).includes('Pi Roam project changed')).toBe(true);
      }
      expect(existsSync(project)).toBe(true);
    }
  }finally{rmSync(temp,{recursive:true,force:true});}
},30000);
