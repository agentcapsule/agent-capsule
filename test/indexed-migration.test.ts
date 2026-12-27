import {expect,test} from 'bun:test';
import {spawnSync} from 'node:child_process';
import {existsSync,readdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {writeAntigravityFixture} from './antigravity-fixture.ts';
import {fixture} from './pi-roam-fixture.ts';
import {t3Fixture} from './t3code-fixture.ts';

test('Node exports and restores text from each indexed source without the original store',()=>{
  const {root,home,pis,project,worker,server}=fixture();
  const t3=t3Fixture(join(root,'t3'),project);
  try{t3.add();}finally{t3.db.close();}
  const anti=join(root,'antigravity');
  const step={created_at:'2026-01-01T00:00:00Z',status:'DONE'};
  writeAntigravityFixture(anti,project,[
    {...step,step_index:0,source:'USER_EXPLICIT',type:'USER_INPUT',content:'Review notes.'},
    {...step,step_index:1,source:'MODEL',type:'PLANNER_RESPONSE',model:'demo',content:'Reviewed notes.'},
  ]);
  const env={HOME:home,USERPROFILE:home,TMPDIR:root,TEMP:root,TMP:root,PATH:process.env.PATH,
    SystemRoot:process.env.SystemRoot,CAPSULE_NO_UPDATE_CHECK:'1',CAPSULE_HOME:join(root,'capsule'),
    CAPSULE_PI_ROAM_HOME:pis,T3CODE_HOME:t3.home,CAPSULE_ANTIGRAVITY_HOME:anti};
  const run=(...args:string[])=>{
    const child=spawnSync('node',[join(import.meta.dir,'../lib/bin.cjs'),...args,'--json'],
      {cwd:project,env,encoding:'utf8',timeout:20000});
    expect(child.status,String(child.error??child.stderr??child.stdout)).toBe(0);
    return JSON.parse(child.stdout);
  };
  // The server has committed rows in the live WAL. A copy of the main
  // database alone would not contain the session.
  expect(existsSync(server.path+'-wal')).toBe(true);
  expect(run('sessions','pi-roam').sessions[0]?.status).toBe('ready');
  worker.close();
  server.close();
  const stores=[server.path,worker.path,t3.session];
  const before=stores.map(path=>readFileSync(path));
  for(const [source,text] of [['pi-roam','final answer'],['t3code','An answer'],['antigravity','Reviewed notes.']]){
    const archive=join(root,source+'.capsule');
    const {sessions}=run('sessions',source);
    expect(sessions).toHaveLength(1);
    expect(sessions[0].status,sessions[0].skipped).toBe('ready');
    const saved=run('save','1','-t',source,'-c','text','-w','none','-o',archive);
    const result=run('load',archive,'pi','--into',join(root,'copy-'+source),'--isolated-state',
      '--store',join(root,'store-'+source));
    expect(result.image).toBe(saved.image);
    expect(readFileSync(result.session,'utf8')).toContain(text);
  }
  for(const [i,path] of stores.entries()){
    expect(readFileSync(path)).toEqual(before[i]);
    expect(existsSync(path+'-wal')||existsSync(path+'-shm')).toBe(false);
  }
  writeFileSync(server.path,'invalid synthetic database');
  expect(run('sessions','pi-roam').sessions[0]?.status).toBe('skipped');
  expect(readdirSync(root).filter(name=>name.startsWith('capsule-snapshot-'))).toEqual([]);
},60000);
