import {expect,test} from 'bun:test';
import {execFileSync,spawnSync} from 'node:child_process';
import {chmodSync,existsSync,linkSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,readlinkSync,realpathSync,rmSync,statSync,symlinkSync,utimesSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createBundle,unbundle} from '../src/bundle.ts';
import {qoderProjectKey} from '../src/harnesses/qoder/adapter.ts';
import {planQoderCollection,restoreCollection} from '../src/desktop-restore.ts';
import type {Collection,FileNode,RecordValue,TreeNode} from '../src/types.ts';
import {restoreTree,snapshotTree} from '../src/tree.ts';
import {load,save,saveCollection,type SaveOptions} from '../src/image.ts';
import {preflightGitRestore} from '../src/git-state.ts';
import {Store} from '../src/store.ts';
import {rowsFromFile,writeJsonRows} from '../src/session-io.ts';
import {registeredHarnesses,restorableHarnesses} from '../src/harnesses/catalog.ts';
import {t3Fixture,t3Input,projection as t3Projection} from './t3code-fixture.ts';
import {snapshot as t3Snapshot} from '../src/harnesses/t3code/adapter.ts';
import {sourceNative,writeNativeFixture,qoderFixtureId,toolId,resultText,finalAnswer} from './regression-corpus/RC-002-codex-ambient-xml-and-file-mentions/fixture.ts';
import {nativeSurface} from './regression-corpus/native-surface.ts';
import {writeComplexRollout} from './regression-corpus/RC-004-dsh-deepseek-system-update-resume/fixture.ts';
import {paginatedRollout,turns,customReceiverConfig} from './regression-corpus/RC-005-codex-custom-provider-and-paginated-history/fixture.ts';
import {gitEnvironment} from './regression-corpus/RC-007-cross-platform-git-degraded-env/fixture.ts';

const cli=resolve(import.meta.dir,'../src/cli.ts');
const fresh=()=>realpathSync(mkdtempSync(join(process.env.AGENT_GO_TEST_TMP??tmpdir(),'capsule-corpus-')));
const run=(args:string[],cwd:string,env:NodeJS.ProcessEnv)=>spawnSync(process.execPath,[cli,...args,'--json'],{cwd,env,encoding:'utf8',timeout:15000});
function success(args:string[],cwd:string,env:NodeJS.ProcessEnv) {
  const child=run(args,cwd,env);
  expect(child.status,child.stderr||child.error?.message).toBe(0);
  return JSON.parse(child.stdout);
}

const appleSilicon=process.platform==='darwin'&&process.arch==='arm64';

function fixtureGit(root:string){
  const env={...gitEnvironment(root,'no-global-config'),QODER_CONFIG_DIR:join(root,'profile'),
    GIT_AUTHOR_NAME:'Fixture',GIT_AUTHOR_EMAIL:'fixture@example.invalid',GIT_COMMITTER_NAME:'Fixture',GIT_COMMITTER_EMAIL:'fixture@example.invalid'};
  const git=(cwd:string,...args:string[])=>execFileSync('git',args,{cwd,env,encoding:'utf8'}).trimEnd();
  const workspace=join(root,'project');mkdirSync(workspace);
  git(workspace,'init','-q','--template=','-b','main');
  writeFileSync(join(workspace,'AGENTS.md'),'# Synthetic local instructions\n');
  writeFileSync(join(workspace,'draft.txt'),'baseline\n');
  git(workspace,'add','--','AGENTS.md','draft.txt');git(workspace,'commit','-qm','Synthetic baseline');
  return {git,env,workspace};
}

if(process.platform==='linux'||appleSilicon)test('RC-009 Qoder chat share recipe omits captured local skills',async()=>{
  const root=fresh();
  try{
    const workspace=join(root,'source'),skill=join(workspace,'.qoder','skills','sample');
    mkdirSync(skill,{recursive:true});
    writeFileSync(join(skill,'SKILL.md'),'---\nname: sample\ndescription: Synthetic fixture.\n---\nSynthetic local skill.\n');
    const env={...gitEnvironment(root,'no-global-config'),QODER_CONFIG_DIR:join(root,'profile')};
    const store=new Store(join(root,'source-store')),peer=new Store(join(root,'inspect-store'));
    const source=save(store,{harness:'qoder',workspace,session:writeNativeFixture('qoder',root,workspace),workspaceMode:'all',
      content:{chat:'full',skills:'local',paths:'keep'}}).image;
    const recipe=readFileSync(resolve(import.meta.dir,'../skills/qoder/SKILL.md'),'utf8')
      .match(/^\| `\/cap share IMAGE TURNS OUTPUT` \| `~\/\.capsule\/bin\/cap (.+) --json` \|$/m)?.[1];
    expect(recipe).toBeDefined();
    async function exportImage(args:string[],output:string){
      success([...args,'--store',store.root],workspace,env);
      return peer.image((await unbundle(peer,join(workspace,output))).image);
    }
    const control=await exportImage(['save','--from',source,'--turns','1','--share','-o','./control.capsule'],'control.capsule');
    expect(control.resources).toBeDefined();
    restoreTree(peer,control.resources!,join(root,'control-resources'));
    expect(readFileSync(join(root,'control-resources','skills','sample','SKILL.md'),'utf8')).toContain('Synthetic local skill.');
    const operands:Record<string,string>={IMAGE:source,TURNS:'1','./OUTPUT':'./share.capsule'};
    const shared=await exportImage(recipe!.split(' ').map(part=>operands[part]??part),'share.capsule');
    expect(shared.workspaceMode).toBe('none');expect(shared.resources).toBeUndefined();
    expect(peer.json<TreeNode>(shared.workspace).entries).toEqual([]);
  }finally{rmSync(root,{recursive:true,force:true});}
});

if(process.platform==='linux'||appleSilicon)test('RC-009 Qoder history-only saves and derives use history-only defaults',()=>{
  const root=fresh();
  try{
    const cwd=join(root,'project'),session=join(root,qoderFixtureId+'.jsonl');mkdirSync(cwd);
    writeFileSync(join(cwd,'unpublished.txt'),'synthetic pending edit\n');
    const records=sourceNative('qoder',cwd),env={...gitEnvironment(root,'no-global-config'),QODER_CONFIG_DIR:join(root,'profile')};
    const store=new Store(join(root,'store'));
    const args=['--store',store.root];
    const [last]=records.slice(-1);
    for(const [boundary,rows] of [
      ['question-only',records.slice(0,1)],
      ['completed-prefix',[...records.slice(0,-1),{...last,isApiErrorMessage:true,
        message:{role:'assistant',content:[{type:'text',text:'synthetic API error'}],stop_reason:null}}]],
    ] as const){
      if(existsSync(session))rmSync(session);
      writeJsonRows(session,rows);
      const capture=['save','--harness','qoder','--session',session,...args];
      const saved=success(capture,cwd,env),original=store.image(saved.image);
      expect(original.workspaceMode).toBe('none');expect(original.resources).toBeUndefined();
      expect(store.json(original.workspace)).toEqual({kind:'tree',entries:[]});
      expect(store.json(original.view.header)).toMatchObject({capsuleQoder:{boundary}});
      expect(run([...capture,'-w','all'],cwd,env).stderr).toContain('with -w none -s none');
      expect(run([...capture,'-s','local'],cwd,env).status).not.toBe(0);
      const derive=['save','--from',saved.image,'--turns','1',...args];
      const derived=store.image(success(derive,cwd,env).image);
      expect(derived.workspaceMode).toBe('none');expect(derived.resources).toBeUndefined();
      expect(run([...derive,'-w','used'],cwd,env).stderr).toContain('derive a history-only image');
    }
  }finally{rmSync(root,{recursive:true,force:true});}
});

if(process.platform==='linux'||appleSilicon)test('RC-009 Qoder bindings agree for explicit and inferred load targets',async()=>{
  const root=fresh();
  try{
    const cwd=join(root,'project'),bin=join(root,'bin');mkdirSync(cwd);mkdirSync(bin);
    writeFileSync(join(bin,'qoder'),'#!/bin/sh\nprintf "1.2.5\\n"\n',{mode:0o700});
    const base:NodeJS.ProcessEnv=gitEnvironment(root,'no-global-config');
    const env={...base,PATH:bin+':'+(base.PATH??process.env.PATH??''),QODER_CONFIG_DIR:join(root,'profile')};
    const sender=new Store(join(root,'sender')),session=writeNativeFixture('qoder',root,cwd);
    const {image}=save(sender,{harness:'qoder',session,workspace:cwd,workspaceMode:'none'});
    const archive=join(root,'test.capsule');await createBundle(sender,image,archive);
    for(const [name,target] of [['explicit',['--to','qoder']],['inferred',[]]] as const){
      const into=join(root,name),peer=join(root,'peer-'+name);
      const out=success(['load',archive,...target,'--here','--into',into,'--store',peer],cwd,env);
      expect(out.restored).toMatchObject({harness:'qoder',workspace:cwd,qoderHome:join(into,'state','qoder')});
      expect(existsSync(out.restored.session)).toBe(true);
    }
  }finally{rmSync(root,{recursive:true,force:true});}
});

if(process.platform==='linux'||appleSilicon)test('RC-009 Qoder live store migration defaults to portable workspace files',()=>{
  const root=fresh();
  try{
    const {workspace,env}=fixtureGit(root),session=writeNativeFixture('qoder',root,workspace),source=join(root,'source');
    for(const [name,flags,mode] of [
      ['explicit',['--target','qoder'],'all'],['inferred',[],'all'],['history',['--target','qoder','-w','none'],'none'],
    ] as const){
      const peer=new Store(join(root,'peer-'+name)),into=join(root,'restore-'+name);
      const moved=success(['migrate','--to',peer.root,'--into',into,'--store',source,'--ref',name,
        '--harness','qoder','--session',session,...flags],workspace,env);
      expect(moved.restored.harness).toBe('qoder');
      expect(peer.readRef(name)).toBe(moved.image);
      expect(peer.image(moved.image).workspaceMode).toBe(mode);
      expect(peer.image(moved.image).git).toBeUndefined();
      expect(existsSync(join(moved.restored.workspace,'.git'))).toBe(false);
      if(mode==='all')expect(readFileSync(join(moved.restored.workspace,'draft.txt'),'utf8')).toBe('baseline\n');
      else expect(existsSync(join(moved.restored.workspace,'draft.txt'))).toBe(false);
    }
  }finally{rmSync(root,{recursive:true,force:true});}
});

if(process.platform==='linux'||appleSilicon)test('RC-009 Qoder move honors explicit skill selection without working files',()=>{
  const root=fresh();
  try{
    const workspace=join(root,'project'),skill=join(workspace,'.agents','skills','sample');
    mkdirSync(skill,{recursive:true});
    const marker='---\nname: sample\ndescription: Synthetic fixture.\n---\nSynthetic skill text.\n';
    writeFileSync(join(skill,'SKILL.md'),marker);
    const session=writeNativeFixture('qoder',root,workspace),store=new Store(join(root,'store'));
    const env={...gitEnvironment(root,'no-global-config'),QODER_CONFIG_DIR:join(root,'profile')};
    for(const skills of ['none','local']){
      const into=join(root,'restore-'+skills);
      const out=success(['move','--harness','qoder','--session',session,'--to','qoder','--into',into,'--store',store.root,'-w','none','-s',skills],workspace,env);
      expect(store.image(out.image).workspaceMode).toBe('none');
      expect(readdirSync(out.restored.workspace)).toEqual([]);
      if(skills==='none'){
        expect(store.image(out.image).resources).toBeUndefined();
        expect(existsSync(join(into,'resources'))).toBe(false);
      }else{
        expect(store.image(out.image).resources).toBeDefined();
        expect(readFileSync(join(out.restored.resources,'skills','sample','SKILL.md'),'utf8')).toBe(marker);
        expect(out.restored.activatedResources).toEqual([]);
      }
    }
    expect(readFileSync(join(skill,'SKILL.md'),'utf8')).toBe(marker);
  }finally{rmSync(root,{recursive:true,force:true});}
});

if(process.platform==='linux'||appleSilicon)test('RC-009 Qoder admits requested resources and profiles before publishing a bundle',async()=>{
  const root=fresh();
  try{
    const workspace=join(root,'project'),profile=join(root,'private'),bin=join(root,'bin'),extra=join(root,'extra');
    for(const path of [workspace,bin,extra])mkdirSync(path);
    mkdirSync(join(profile,'projects'),{recursive:true,mode:0o700});
    const sentinel=join(profile,'settings.json');writeFileSync(sentinel,'{"fixture":true}\n');
    const binary=join(bin,'qoder'),version=(v:string)=>writeFileSync(binary,`#!/bin/sh\nprintf '%s\\n' '${v}'\n`,{mode:0o700});
    version('1.2.4');
    const base:NodeJS.ProcessEnv=gitEnvironment(root,'no-global-config');
    const env={...base,PATH:bin+':'+base.PATH,QODER_CONFIG_DIR:join(root,'active')};
    const session=writeNativeFixture('qoder',root,workspace),source={harness:'qoder' as const,workspace,session};
    const sender=new Store(join(root,'sender')),receiver=new Store(join(root,'receiver'));
    const previous=save(receiver,{...source,workspaceMode:'none',ref:'work'}).image;
    const snapshot=()=>readdirSync(join(receiver.root,'objects'),{recursive:true}).sort(),before=snapshot();
    writeFileSync(join(workspace,'draft.txt'),'portable file\n');
    const plain=save(sender,{...source,workspaceMode:'all'}).image,archive=join(root,'plain.capsule'),into=join(root,'target');
    await createBundle(sender,plain,archive);
    const args=['--to','qoder','--into',into,'--store',receiver.root,'--ref','work'];
    for(const [flags,message] of [
      [['--activate-resources'],'requires a local Qoder restore with a resource pack'],
      [['--qoder-profile',join(root,'missing')],'existing, private Qoder profile'],
      [['--qoder-profile',profile],'requires CLI 1.2.5'],
    ] as const){
      const denied=run(['load',archive,...args,...flags],workspace,env);
      expect(denied.status).toBe(1);expect(denied.stderr).toContain(message);
      expect(receiver.readRef('work')).toBe(previous);expect(snapshot()).toEqual(before);expect(existsSync(into)).toBe(false);
      expect(readdirSync(join(profile,'projects'))).toEqual([]);
    }
    const collectionRoot=join(root,'collection-fixtures');mkdirSync(collectionRoot);
    const collection=saveCollection(sender,qoderCollectionInputs(collectionRoot,workspace,{workspaceMode:'none'})).image;
    const collectionArchive=join(root,'collection.capsule');await createBundle(sender,collection,collectionArchive);
    const deniedCollection=run(['load',collectionArchive,...args,'--activate-resources'],workspace,env);
    expect(deniedCollection.status).toBe(1);expect(deniedCollection.stderr).toContain('No selected collection member has a Qoder resource pack');
    expect(receiver.readRef('work')).toBe(previous);expect(snapshot()).toEqual(before);expect(existsSync(into)).toBe(false);
    const imported=new Store(join(root,'import'));
    success(['import',archive,'--store',imported.root,'--ref','work'],workspace,env);
    expect(imported.readRef('work')).toBe(plain);
    version('1.2.5');
    const projects=join(profile,'projects'),bucket=join(projects,qoderProjectKey(join(into,'workspace')));
    const active=env.QODER_CONFIG_DIR;mkdirSync(active,{mode:0o700});
    for(const [path,selection] of [[active,'current'],[projects,profile],[bucket,profile]]){
      if(process.getuid?.()===0)break;
      mkdirSync(path,{recursive:true,mode:0o700});chmodSync(path,0o500);
      try{
        const denied=run(['load',archive,...args,'--qoder-profile',selection],workspace,env);
        expect(denied.status,denied.stderr).toBe(1);expect(denied.stderr).toContain('publication directory is not writable');
        expect(receiver.readRef('work')).toBe(previous);expect(snapshot()).toEqual(before);
        expect(existsSync(into)).toBe(false);expect(readdirSync(path)).toEqual([]);
        expect(readFileSync(sentinel,'utf8')).toBe('{"fixture":true}\n');
      }finally{chmodSync(path,0o700);}
    }
    writeFileSync(join(extra,'AGENTS.md'),'Portable test instructions.\n');
    const packed=save(sender,{...source,workspaceMode:'all',resources:extra,content:{chat:'full',skills:'local',paths:'keep'}}).image;
    const valid=join(root,'valid.capsule');await createBundle(sender,packed,valid);
    if(appleSilicon){
      const aclProfile=join(root,'profile-with-acl');
      mkdirSync(join(aclProfile,'projects'),{recursive:true,mode:0o700});
      execFileSync('/bin/chmod',['+a','everyone allow list',aclProfile]);
      const denied=run(['load',valid,...args,'--qoder-profile',aclProfile],workspace,env);
      expect(denied.status).toBe(1);expect(denied.stderr).toContain('unsafe permissions');
      expect(receiver.readRef('work')).toBe(previous);expect(snapshot()).toEqual(before);expect(existsSync(into)).toBe(false);
      expect(readdirSync(join(aclProfile,'projects'))).toEqual([]);
    }
    chmodSync(projects,0o500);
    const out=(()=>{
      try{return success(['load',valid,...args,'--qoder-profile',profile,'--activate-resources'],workspace,env);}
      finally{chmodSync(projects,0o700);}
    })();
    expect(receiver.readRef('work')).toBe(packed);
    expect(out.restored.qoderHome).toBe(profile);
    expect(readFileSync(out.restored.qoderLaunch.instructions,'utf8')).toBe('Portable test instructions.\n');
    expect(readFileSync(sentinel,'utf8')).toBe('{"fixture":true}\n');
  }finally{rmSync(root,{recursive:true,force:true});}
},30000);

if(process.platform==='linux'||appleSilicon)test('RC-009 Qoder validates resource contents before publishing activation',async()=>{
  const root=fresh();
  try{
    const workspace=join(root,'source'),pack=join(root,'pack'),skill=join(pack,'skills','sample');
    mkdirSync(workspace);mkdirSync(skill,{recursive:true});
    const skillFile=join(skill,'SKILL.md'),instruction=join(pack,'AGENTS.md');
    const document=(name:string)=>`---\nname: ${name}\ndescription: Synthetic fixture.\n---\nSynthetic skill text.\n`;
    const session=writeNativeFixture('qoder',root,workspace),source={harness:'qoder' as const,workspace,session};
    const env={...gitEnvironment(root,'no-global-config'),QODER_CONFIG_DIR:join(root,'profile')};
    const sender=new Store(join(root,'sender')),receiver=new Store(join(root,'receiver'));
    const previous=save(receiver,{...source,workspaceMode:'none',ref:'work'}).image;
    const snapshot=()=>readdirSync(join(receiver.root,'objects'),{recursive:true}).sort(),before=snapshot();
    const into=join(root,'target'),args=['--to','qoder','--into',into,'--store',receiver.root,'--ref','work','--activate-resources'];
    const archive=async(name:string,keepBothInstructions=false)=>{
      const {image}=save(sender,{...source,workspaceMode:keepBothInstructions?'full':'all',resources:pack,
        content:keepBothInstructions?undefined:{chat:'full',skills:'local',paths:'keep'}});
      const file=join(root,name+'.capsule');await createBundle(sender,image,file);return {image,file};
    };
    const reject=(file:string,reason:string)=>{
      const denied=run(['load',file,...args],workspace,env);
      expect(denied.status).toBe(1);expect(denied.stderr).toContain(reason);
      expect(receiver.readRef('work')).toBe(previous);expect(snapshot()).toEqual(before);expect(existsSync(into)).toBe(false);
    };
    writeFileSync(skillFile,document('mismatch'));
    const malformed=await archive('malformed');
    reject(malformed.file,'Expected a named, user-invocable skill');
    const passive=success(['load',malformed.file,'--to','qoder','--into',join(root,'passive'), '--store',join(root,'passive-store')],workspace,env);
    expect(passive.restored.activatedResources).toEqual([]);
    expect(readFileSync(join(passive.restored.resources,'skills','sample','SKILL.md'),'utf8')).toBe(document('mismatch'));
    const imported=new Store(join(root,'import'));
    success(['import',malformed.file,'--store',imported.root,'--ref','work'],workspace,env);
    expect(imported.readRef('work')).toBe(malformed.image);
    const oversizedBytes=1024*1024+1;
    writeFileSync(skillFile,document('sample'));writeFileSync(instruction,Buffer.alloc(oversizedBytes,0x61));
    reject((await archive('large-instruction')).file,'requires a regular, bounded instruction file');
    writeFileSync(join(workspace,'AGENTS.md'),'Preferred synthetic instruction.\n');
    const preferred=await archive('preferred-workspace',true),packed=sender.image(preferred.image);
    expect(sender.json<TreeNode>(packed.workspace).entries.some(entry=>entry.name==='AGENTS.md'&&entry.kind==='file')).toBe(true);
    const conflicting=sender.json<TreeNode>(packed.resources!).entries.find(entry=>entry.name==='AGENTS.md');
    expect(conflicting?.kind).toBe('file');
    const {chunks}=sender.json<FileNode>(conflicting!.id!);
    expect(chunks.reduce((size,id)=>size+statSync(sender.objectPath(id)).size,0)).toBe(oversizedBytes);
    const out=success(['load',preferred.file,...args],workspace,env);
    expect(receiver.readRef('work')).toBe(preferred.image);
    expect(readFileSync(join(out.restored.qoderHome,'AGENTS.md'),'utf8')).toBe('Preferred synthetic instruction.\n');
    expect(out.restored.activatedResources).toContain('state/qoder/skills/sample');
    expect(readFileSync(join(out.restored.qoderHome,'skills','sample','SKILL.md'),'utf8')).toContain('disable-model-invocation: true');
  }finally{rmSync(root,{recursive:true,force:true});}
});

if(process.platform==='linux'||appleSilicon)test('RC-009 Qoder rejects plain attach conflicts before publishing a bundle',async()=>{
  const root=fresh();
  try{
    const workspace=join(root,'source'),target=join(root,'target'),incompatible=join(root,'incompatible');
    for(const path of [workspace,target,incompatible])mkdirSync(join(path,'docs'),{recursive:true});
    const file='docs/draft.txt',incoming='Synthetic archived draft.\n',existing='Synthetic receiving draft.\n';
    const instruction='agents.md',sourceSetup='Synthetic source instructions.\n',targetSetup='Synthetic target instructions.\n';
    writeFileSync(join(workspace,file),incoming);mkdirSync(join(incompatible,file));
    writeFileSync(join(workspace,instruction),sourceSetup);
    writeFileSync(join(workspace,'CLAUDE.md'),'Synthetic missing setup.\n');
    writeFileSync(join(target,'AGENTS.md'),targetSetup);
    if(!existsSync(join(target,instruction)))writeFileSync(join(target,instruction),targetSetup);
    const source={harness:'qoder' as const,workspace,session:writeNativeFixture('qoder',root,workspace)};
    const env={...gitEnvironment(root,'no-global-config'),QODER_CONFIG_DIR:join(root,'profile')};
    const sender=new Store(join(root,'sender')),peer=new Store(join(root,'peer'));
    const previous=save(peer,{...source,workspaceMode:'none',ref:'work'}).image;
    const {image}=save(sender,{...source,workspaceMode:'all'}),archive=join(root,'attach.capsule');await createBundle(sender,image,archive);
    const objects=()=>readdirSync(join(peer.root,'objects'),{recursive:true}).sort(),before=objects();
    const args=(project:string,into:string)=>['load',archive,'--to','qoder','--attach',project,'--into',into,'--store',peer.root,'--ref','work'];
    for(const [project,policy,reason] of [[target,[],'Attach conflict: '+instruction],[incompatible,['--on-conflict','backup'],'Attach file/directory conflict: '+file]] as const){
      const into=join(root,'rejected'),entries=()=>readdirSync(project,{recursive:true}).sort(),original=entries();
      const rejected=run([...args(project,into),...policy],workspace,env);
      expect(rejected.status).toBe(1);expect(rejected.stderr).toContain(reason);
      expect(peer.readRef('work')).toBe(previous);expect(objects()).toEqual(before);
      expect(existsSync(into)).toBe(false);expect(entries()).toEqual(original);
      expect(readFileSync(join(target,instruction),'utf8')).toBe(targetSetup);
    }
    if(process.getuid?.()!==0){
      const blocked=join(root,'readonly');mkdirSync(blocked,{mode:0o500});
      try{
        for(const policy of ['fail','backup','skip-workspace']){
          const rejected=run([...args(target,join(blocked,'restore')),'--on-conflict',policy],workspace,env);
          expect(rejected.status,rejected.stderr).toBe(1);
          expect(rejected.stderr).toContain('Attach state directory parent is not writable');
          expect(peer.readRef('work')).toBe(previous);expect(objects()).toEqual(before);
          expect(readdirSync(blocked)).toEqual([]);
          expect(readFileSync(join(target,instruction),'utf8')).toBe(targetSetup);
        }
        const rejected=run(args(blocked,join(root,'restore-readonly')),workspace,env);
        expect(rejected.status,rejected.stderr).toBe(1);expect(rejected.stderr).toContain('Attach project is not writable');
        expect(peer.readRef('work')).toBe(previous);expect(objects()).toEqual(before);
        expect(readdirSync(blocked)).toEqual([]);expect(existsSync(join(root,'restore-readonly'))).toBe(false);
        const nested=join(root,'nested-target'),child=join(nested,'docs');mkdirSync(child,{recursive:true});
        chmodSync(child,0o500);
        try{
          for(const policy of ['fail','backup']){
            const denial=run([...args(nested,join(root,'restore-nested')),'--on-conflict',policy],workspace,env);
            expect(denial.status,denial.stderr).toBe(1);expect(denial.stderr).toContain('Attach directory is not writable');
            expect(peer.readRef('work')).toBe(previous);expect(objects()).toEqual(before);
            expect(readdirSync(child)).toEqual([]);expect(existsSync(join(root,'restore-nested'))).toBe(false);
          }
        }finally{chmodSync(child,0o700);}
      }finally{chmodSync(blocked,0o700);}
    }
    const imported=new Store(join(root,'import'));
    success(['import',archive,'--store',imported.root,'--ref','work'],workspace,env);
    expect(imported.readRef('work')).toBe(image);
    writeFileSync(join(target,file),existing);
    const skipped=success([...args(target,join(root,'skipped')),'--on-conflict','skip-workspace'],workspace,env);
    expect(skipped.restored.attachReceipt.skipped).toContain('docs');
    expect(readFileSync(join(target,file),'utf8')).toBe(existing);
    expect(readFileSync(join(target,instruction),'utf8')).toBe(targetSetup);
    expect(readFileSync(join(target,'CLAUDE.md'),'utf8')).toBe('Synthetic missing setup.\n');
    const backup=join(root,'backup'),restored=success([...args(target,backup),'--on-conflict','backup'],workspace,env);
    expect(restored.restored.attachReceipt.backedUp.sort()).toEqual(['CLAUDE.md',instruction,file].sort());
    expect(peer.readRef('work')).toBe(image);
    expect(readFileSync(join(backup,'backups',file),'utf8')).toBe(existing);
    expect(readFileSync(join(backup,'backups',instruction),'utf8')).toBe(targetSetup);
    expect(readFileSync(join(target,file),'utf8')).toBe(incoming);
    expect(readFileSync(join(target,instruction),'utf8')).toBe(sourceSetup);
  }finally{rmSync(root,{recursive:true,force:true});}
});

if(process.platform==='linux'||appleSilicon)test('RC-009 Qoder admits attached links against the planned project before publishing',async()=>{
  const root=fresh();
  try{
    const workspace=join(root,'source'),target=join(root,'target');mkdirSync(workspace);mkdirSync(target);
    symlinkSync('anchor',join(workspace,'intro'));symlinkSync('intro',join(target,'anchor'));
    const source={harness:'qoder' as const,workspace,session:writeNativeFixture('qoder',root,workspace)};
    const env={...gitEnvironment(root,'no-global-config'),QODER_CONFIG_DIR:join(root,'profile')};
    const sender=new Store(join(root,'sender')),peer=new Store(join(root,'peer'));
    const previous=save(peer,{...source,workspaceMode:'none',ref:'work'}).image;
    const {image}=save(sender,{...source,workspaceMode:'all'}),archive=join(root,'link.capsule'),into=join(root,'restore');
    expect(sender.json<TreeNode>(sender.image(image).workspace).entries).toContainEqual({name:'intro',kind:'link',target:'anchor'});
    await createBundle(sender,image,archive);
    const objects=()=>readdirSync(join(peer.root,'objects'),{recursive:true}).sort(),before=objects();
    const args=['load',archive,'--to','qoder','--attach',target,'--into',into,'--store',peer.root,'--ref','work'];
    const denied=run(args,workspace,env);
    expect(denied.status,denied.stderr).toBe(1);expect(denied.stderr).toContain('Cyclic symbolic link');
    expect(peer.readRef('work')).toBe(previous);expect(objects()).toEqual(before);expect(existsSync(into)).toBe(false);
    expect(readdirSync(target)).toEqual(['anchor']);expect(readlinkSync(join(target,'anchor'))).toBe('intro');
    rmSync(join(target,'anchor'));writeFileSync(join(target,'anchor'),'receiving content\n');
    success(args,workspace,env);
    expect(peer.readRef('work')).toBe(image);expect(readlinkSync(join(target,'intro'))).toBe('anchor');
    expect(readFileSync(join(target,'intro'),'utf8')).toBe('receiving content\n');

    const searchOnly=join(target,'reference');
    mkdirSync(searchOnly);writeFileSync(join(searchOnly,'Notes.txt'),'existing notes\n');
    linkSync(join(searchOnly,'Notes.txt'),join(searchOnly,'Copy.txt'));
    const lookupName=existsSync(join(searchOnly,'notes.txt'))?'notes.txt':'Notes.txt';
    rmSync(join(workspace,'intro'));symlinkSync('reference/'+lookupName,join(workspace,'lookup'));
    const {image:lookupImage}=save(sender,{...source,workspaceMode:'all'}),lookupArchive=join(root,'lookup.capsule');
    await createBundle(sender,lookupImage,lookupArchive);
    if(process.getuid?.()!==0)chmodSync(searchOnly,0o111);
    try{
      success(['load',lookupArchive,'--to','qoder','--attach',target,'--into',join(root,'lookup-restore'),
        '--store',peer.root,'--ref','work'],workspace,env);
      expect(peer.readRef('work')).toBe(lookupImage);
      expect(readFileSync(join(target,'lookup'),'utf8')).toBe('existing notes\n');
    }finally{chmodSync(searchOnly,0o700);}
  }finally{rmSync(root,{recursive:true,force:true});}
});

if(process.platform==='linux'||appleSilicon)test('RC-009 Qoder checks archive names on the receiving filesystem before publishing',async()=>{
  const root=fresh();
  try{
    const workspace=join(root,'source'),target=join(root,'target');mkdirSync(workspace);mkdirSync(target);
    writeFileSync(join(workspace,'Pair.txt'),'first\n');writeFileSync(join(workspace,'other.txt'),'second\n');
    const caseInsensitive=existsSync(join(workspace,'pair.txt'));
    const source={harness:'qoder' as const,workspace,session:writeNativeFixture('qoder',root,workspace)};
    const env={...gitEnvironment(root,'no-global-config'),QODER_CONFIG_DIR:join(root,'profile')};
    const sender=new Store(join(root,'sender')),peer=new Store(join(root,'peer'));
    const previous=save(peer,{...source,workspaceMode:'none',ref:'work'}).image;
    const original=sender.image(save(sender,{...source,workspaceMode:'all'}).image),tree=sender.json<TreeNode>(original.workspace);
    const names=sender.putJson({...tree,entries:tree.entries.map(entry=>entry.name==='other.txt'?{...entry,name:'pair.txt'}:entry)});
    const image=sender.putJson({...original,workspace:names}),archive=join(root,'case.capsule');await createBundle(sender,image,archive);
    const objects=()=>readdirSync(join(peer.root,'objects'),{recursive:true}).sort(),before=objects();
    for(const [binding,into] of [[['--attach',target],join(root,'attach')],[[],join(root,'isolated')]] as const){
      const args=['load',archive,'--to','qoder','--into',into,'--store',peer.root,'--ref','work',...binding];
      if(caseInsensitive){
        const denied=run(args,workspace,env);
        expect(denied.status,denied.stderr).toBe(1);expect(denied.stderr).toContain('Archive names collide');
        expect(peer.readRef('work')).toBe(previous);expect(objects()).toEqual(before);
        expect(existsSync(into)).toBe(false);expect(readdirSync(target)).toEqual([]);
      }else{
        const restored=success(args,workspace,env),project=restored.restored.workspace;
        expect(readFileSync(join(project,'Pair.txt'),'utf8')).toBe('first\n');
        expect(readFileSync(join(project,'pair.txt'),'utf8')).toBe('second\n');
      }
      expect(readdirSync(root).some(name=>name.startsWith('.capsule-names-'))).toBe(false);
    }
    success(['import',archive,'--store',peer.root,'--ref','imported'],workspace,env);
    expect(peer.readRef('imported')).toBe(image);
    const work=caseInsensitive?previous:image;
    expect(peer.readRef('work')).toBe(work);
    const linkTree=sender.putJson({...tree,entries:[...tree.entries,{name:'Loop',kind:'link',target:'loop'}]});
    const linkImage=sender.putJson({...original,workspace:linkTree}),linkArchive=join(root,'link.capsule'),linkInto=join(root,'link');
    await createBundle(sender,linkImage,linkArchive);
    const linkArgs=['load',linkArchive,'--to','qoder','--into',linkInto,'--store',peer.root,'--ref','work'];
    if(caseInsensitive){
      const snapshot=objects(),denied=run(linkArgs,workspace,env);
      expect(denied.status,denied.stderr).toBe(1);expect(denied.stderr).toContain('Cyclic symbolic link');
      expect(peer.readRef('work')).toBe(work);expect(objects()).toEqual(snapshot);expect(existsSync(linkInto)).toBe(false);
    }else{
      const restored=success(linkArgs,workspace,env);
      expect(readdirSync(restored.restored.workspace)).toContain('Loop');
    }
  }finally{rmSync(root,{recursive:true,force:true});}
});

if(process.platform==='linux'||appleSilicon)test('RC-009 Qoder checks skip-workspace setup before publishing a bundle',async()=>{
  const root=fresh();
  try{
    const workspace=join(root,'source'),setup=join(workspace,'.agents','skills','example');
    const incompatible=join(root,'incompatible'),target=join(root,'target');
    mkdirSync(setup,{recursive:true});mkdirSync(incompatible);mkdirSync(target);
    writeFileSync(join(setup,'SKILL.md'),'---\nname: example\ndescription: Synthetic example.\n---\nReference material.\n');
    writeFileSync(join(workspace,'draft.txt'),'archived draft\n');
    writeFileSync(join(incompatible,'.agents'),'existing local file\n');
    writeFileSync(join(target,'draft.txt'),'existing draft\n');
    const source={harness:'qoder' as const,workspace,session:writeNativeFixture('qoder',root,workspace)};
    const env={...gitEnvironment(root,'no-global-config'),QODER_CONFIG_DIR:join(root,'profile')};
    const sender=new Store(join(root,'sender')),peer=new Store(join(root,'peer'));
    const previous=save(peer,{...source,workspaceMode:'none',ref:'work'}).image;
    const {image}=save(sender,{...source,workspaceMode:'all'}),archive=join(root,'setup.capsule');await createBundle(sender,image,archive);
    expect(sender.json<TreeNode>(sender.image(image).workspace).entries.map(entry=>entry.name)).toContain('.agents');
    const objects=()=>readdirSync(join(peer.root,'objects'),{recursive:true}).sort(),before=objects();
    const args=(project:string,into:string)=>['load',archive,'--to','qoder','--attach',project,'--into',into,
      '--on-conflict','skip-workspace','--store',peer.root,'--ref','work'];
    const rejected=join(root,'rejected'),denied=run(args(incompatible,rejected),workspace,env);
    expect(denied.status,denied.stderr).toBe(1);expect(denied.stderr).toMatch(/Attach file\/directory conflict|ENOTDIR/);
    expect(peer.readRef('work')).toBe(previous);expect(objects()).toEqual(before);expect(existsSync(rejected)).toBe(false);
    expect(readdirSync(incompatible)).toEqual(['.agents']);
    expect(readFileSync(join(incompatible,'.agents'),'utf8')).toBe('existing local file\n');
    if(process.getuid?.()!==0){
      const skills=join(target,'.agents','skills');mkdirSync(skills,{recursive:true});chmodSync(skills,0o500);
      try{
        const nested=join(root,'rejected-nested'),denied=run(args(target,nested),workspace,env);
        expect(denied.status,denied.stderr).toBe(1);expect(denied.stderr).toContain('Attach directory is not writable');
        expect(peer.readRef('work')).toBe(previous);expect(objects()).toEqual(before);expect(existsSync(nested)).toBe(false);
        expect(readdirSync(skills)).toEqual([]);
      }finally{chmodSync(skills,0o700);}
    }
    expect(readdirSync(root).some(name=>name.startsWith('.capsule-setup-'))).toBe(false);
    const accepted=success(args(target,join(root,'accepted')),workspace,env);
    expect(accepted.restored.attachReceipt.added).toContain('.agents/skills/example/SKILL.md');
    expect(readFileSync(join(target,'draft.txt'),'utf8')).toBe('existing draft\n');expect(peer.readRef('work')).toBe(image);
  }finally{rmSync(root,{recursive:true,force:true});}
});

if(process.platform==='linux'||appleSilicon)test('RC-009 Qoder rejects uncaptured history paths before publishing a bundle',async()=>{
  const root=fresh();
  try{
    const workspace=join(root,'source'),pack=join(root,'pack'),resource=join(pack,'AGENTS.md');
    mkdirSync(workspace);mkdirSync(pack);writeFileSync(resource,'Synthetic packaged instructions.\n');
    const source={harness:'qoder' as const,workspace,session:writeNativeFixture('qoder',root,workspace)};
    const env={...gitEnvironment(root,'no-global-config'),QODER_CONFIG_DIR:join(root,'profile')};
    const sender=new Store(join(root,'sender')),peer=new Store(join(root,'peer'));
    const previous=save(peer,{...source,workspaceMode:'none',ref:'work'}).image;
    const rows=sourceNative('qoder',workspace),call=((rows[1].message as RecordValue).content as RecordValue[])[0];
    const history=join(root,'history'),session=join(history,qoderFixtureId+'.jsonl');mkdirSync(history);
    call.name='Read';call.input={file_path:resource};writeJsonRows(session,rows);
    const objects=()=>readdirSync(join(peer.root,'objects'),{recursive:true}).sort(),before=objects();
    const into=join(root,'restore'),args=['--to','qoder','--into',into,'--store',peer.root,'--ref','work'];
    const {image}=save(sender,{...source,session,workspaceMode:'all'}),archive=join(root,'unmapped.capsule');await createBundle(sender,image,archive);
    const rejected=run(['load',archive,...args],workspace,env);
    expect(rejected.status).toBe(1);expect(rejected.stderr).toContain('A historical Qoder Read refers outside the captured workspace');
    expect(peer.readRef('work')).toBe(previous);expect(objects()).toEqual(before);expect(existsSync(into)).toBe(false);
    const imported=new Store(join(root,'import'));
    success(['import',archive,'--store',imported.root,'--ref','work'],workspace,env);
    expect(imported.readRef('work')).toBe(image);
    const packed=save(sender,{...source,session,workspaceMode:'full',resources:pack}).image,allowed=join(root,'mapped.capsule');
    await createBundle(sender,packed,allowed);
    const {restored}=success(['load',allowed,...args],workspace,env);
    const assistant=[...rowsFromFile(restored.session)].find(row=>row.type==='assistant')!;
    const tool=((assistant.message as RecordValue).content as RecordValue[])[0];
    expect(tool.input).toEqual({file_path:join(restored.resources,'AGENTS.md')});
    expect(readFileSync(join(restored.resources,'AGENTS.md'),'utf8')).toBe('Synthetic packaged instructions.\n');
    expect(peer.readRef('work')).toBe(packed);
  }finally{rmSync(root,{recursive:true,force:true});}
});

if(process.platform==='linux'||appleSilicon)test('RC-009 Qoder checks foreign projection before publishing imports or a collection',async()=>{
  const root=fresh();
  try{
    const workspace=join(root,'project'),fixture=t3Fixture(join(root,'t3'),workspace);
    const env={...gitEnvironment(root,'no-global-config'),QODER_CONFIG_DIR:join(root,'profile')};
    try{
      fixture.add('closed');
      fixture.add('different-closed',{},['Different synthetic prompt','Different synthetic reply']);
      fixture.add('consecutive',{},['First synthetic prompt','Second synthetic prompt','Synthetic reply']);
      const role=fixture.db.prepare('UPDATE '+t3Projection+'messages SET role=? WHERE message_id=?');
      role.run('user','consecutive-m1');role.run('assistant','consecutive-m2');
    }finally{fixture.db.close();}
    const source=(thread:string):SaveOptions=>{
      const {id,revision}=t3Snapshot(fixture.session,thread);
      return {harness:'t3code',session:fixture.session,record:{harness:'t3code',id,revision},workspace,workspaceMode:'none'};
    };
    const sender=new Store(join(root,'sender')),peer=new Store(join(root,'peer'));
    const prior=save(peer,{...source('closed'),ref:'work'}).image;
    const objects=()=>readdirSync(join(peer.root,'objects'),{recursive:true}).sort(),before=objects();
    const image=save(sender,source('consecutive')).image,archive=join(root,'consecutive.capsule'),into=join(root,'restore');
    await createBundle(sender,image,archive);
    const args=['--to','qoder','--into',into,'--store',peer.root,'--ref','work'];
    const rejected=run(['load',archive,...args],workspace,env);
    expect(rejected.status).toBe(1);expect(rejected.stderr).toContain('the preceding turn did not finish');
    expect(peer.readRef('work')).toBe(prior);expect(objects()).toEqual(before);expect(existsSync(into)).toBe(false);
    const accepted=new Store(join(root,'import-only'));
    success(['import',archive,'--store',accepted.root,'--ref','work'],workspace,env);expect(accepted.readRef('work')).toBe(image);
    const content={chat:'text',skills:'none',paths:'keep'} as const;
    const mixed=saveCollection(sender,[{
      options:{harness:'pi',session:writeNativeFixture('pi',root,workspace),workspace,workspaceMode:'none',content},
      title:'First synthetic member',updatedAtMs:2,
    },{options:{...source('consecutive'),content},title:'Second synthetic member',updatedAtMs:1}]).image;
    const collection=join(root,'mixed.capsule');await createBundle(sender,mixed,collection);
    await expect(unbundle(peer,collection,{ref:'work',admit(view,id){
      const value=view.collection(id)!;
      const targets=value.members.map(member=>({member,target:member.harness==='pi'?'pi' as const:'qoder' as const}));
      expect(targets.map(entry=>entry.target)).toEqual(['pi','qoder']);
      planQoderCollection(peer.root,view,id,value.workspace,targets,{project:workspace,into,here:false,isolated:true,loadOptions:{}});
    }})).rejects.toThrow('the preceding turn did not finish');
    expect(peer.readRef('work')).toBe(prior);expect(objects()).toEqual(before);expect(existsSync(into)).toBe(false);
    const valid=save(sender,source('different-closed')).image,allowed=join(root,'closed.capsule');
    expect(valid).not.toBe(prior);await createBundle(sender,valid,allowed);
    for(const roster of ['Read,Read','',',','Read,',',Read','Read, ,Write','Read Write']){
      const invalid=run(['load',allowed,...args,'--target-tools='+roster],workspace,env);
      expect(invalid.status,JSON.stringify(roster)).toBe(1);
      expect(invalid.stderr).toContain('Target tool names must be unique nonempty identifiers');
      expect(peer.readRef('work')).toBe(prior);expect(objects()).toEqual(before);expect(existsSync(into)).toBe(false);
    }
    const {restored}=success(['load',allowed,...args,'--target-tools',' Read , Write '],workspace,env);
    expect(restored.harness).toBe('qoder');expect(existsSync(restored.session)).toBe(true);expect(peer.readRef('work')).toBe(valid);
    expect(restored.handoff.availableTargetTools).toEqual(['Read','Write']);
  }finally{rmSync(root,{recursive:true,force:true});}
});

if(process.platform==='linux'||appleSilicon)test('RC-009 Qoder live migration preserves both stores when the Git base is unavailable',()=>{
  const root=fresh();
  try{
    const {workspace,env}=fixtureGit(root),session=writeNativeFixture('qoder',root,workspace);
    writeFileSync(join(workspace,'draft.txt'),'Synthetic changed draft.\n');
    const sender=new Store(join(root,'sender')),peer=new Store(join(root,'peer'));
    const source={harness:'qoder' as const,workspace,session,workspaceMode:'none' as const,ref:'work'};
    const previous=save(sender,source).image,previousPeer=save(peer,source).image;
    const objects=(store:Store)=>readdirSync(join(store.root,'objects'),{recursive:true}).sort();
    const before=objects(sender),beforePeer=objects(peer);
    const into=join(root,'destination');
    const args=['--into',into,'--ref','work','--store',sender.root,'--harness','qoder','--session',session];
    for(const target of [['--to','qoder'],['--to',peer.root,'--target','qoder'],['--to',peer.root]]){
      const failure=run(['migrate',...target,'-w','git',...args],workspace,env);
      expect(failure.status).toBe(1);expect(failure.stderr).toContain('Missing Git base');
      expect(sender.readRef('work'),target.join(' ')).toBe(previous);expect(objects(sender)).toEqual(before);
      expect(peer.readRef('work')).toBe(previousPeer);expect(objects(peer)).toEqual(beforePeer);
      expect(existsSync(into)).toBe(false);
    }
    const {restored}=success(['migrate','--to',peer.root,'--target','qoder','-w','all',...args],workspace,env);
    expect(sender.readRef('work')).toBe(restored.image);expect(peer.readRef('work')).toBe(restored.image);
    expect(readFileSync(join(restored.workspace,'draft.txt'),'utf8')).toBe('Synthetic changed draft.\n');
  }finally{rmSync(root,{recursive:true,force:true});}
});

if(process.platform==='linux'||appleSilicon)test('RC-009 Qoder refuses missing isolated Git bases before publishing a bundle',async()=>{
  const root=fresh();
  try{
    const {git,workspace,env}=fixtureGit(root),session=writeNativeFixture('qoder',root,workspace);
    const source={harness:'qoder' as const,workspace,session},store=new Store(join(root,'source')),peer=new Store(join(root,'peer'));
    const previous=save(peer,{...source,workspaceMode:'none',ref:'work'}).image;
    const objects=()=>readdirSync(join(peer.root,'objects'),{recursive:true}).sort(),before=objects();
    const target=join(root,'target'),origin='https://fixture.invalid/repository.git';
    for(const [name,origins] of [['local',[]],['remote',[origin]]] as const){
      if(origins.length)git(workspace,'remote','add','origin',origin);
      const {image}=save(store,{...source,workspaceMode:'git'});
      expect(store.image(image).gitState).toMatchObject({base:git(workspace,'rev-parse','HEAD'),origins:[...origins]});
      const archive=join(root,name+'.capsule');await createBundle(store,image,archive);
      const rejected=run(['load',archive,'--to','qoder','--into',target,'--store',peer.root,'--ref','work'],workspace,env);
      expect(rejected.status).toBe(1);expect(rejected.stderr).toContain('Missing Git base');
      expect(peer.readRef('work')).toBe(previous);expect(objects()).toEqual(before);
      expect(existsSync(target)).toBe(false);
      const imported=new Store(join(root,'import-'+name));
      success(['import',archive,'--store',imported.root,'--ref','work'],workspace,env);
      expect(imported.readRef('work')).toBe(image);
    }
  }finally{rmSync(root,{recursive:true,force:true});}
});

if(process.platform==='linux'||appleSilicon)test('RC-009 Qoder verifies a legacy embedded Git base before publishing',async()=>{
  const root=fresh();
  try{
    const {git,workspace,env}=fixtureGit(root),session=writeNativeFixture('qoder',root,workspace);
    const source={harness:'qoder' as const,workspace,session},store=new Store(join(root,'source')),peer=new Store(join(root,'peer'));
    const previous=save(peer,{...source,workspaceMode:'none',ref:'work'}).image;
    const image=store.image(save(store,{...source,workspaceMode:'git'}).image),gitState={...image.gitState!};
    delete gitState.origins;
    const metadata=join(root,'metadata'),bundle=join(metadata,'base.bundle'),into=join(root,'restore');
    restoreTree(store,image.git!,metadata);
    const archive=async(name:string)=>{
      const git=snapshotTree(store,metadata,{count:0,excluded:[]},'git');
      const id=store.putJson({...image,git,gitState}),file=join(root,name+'.capsule');
      await createBundle(store,id,file);return {id,file};
    };
    const objects=()=>readdirSync(join(peer.root,'objects'),{recursive:true}).sort(),before=objects();
    const args=['--to','qoder','--into',into,'--store',peer.root,'--ref','work'];
    writeFileSync(bundle,'Synthetic invalid bundle\n');
    const invalid=await archive('invalid'),denied=run(['load',invalid.file,...args],workspace,env);
    expect(denied.status).toBe(1);expect(denied.stderr).toContain('bundle');
    expect(peer.readRef('work')).toBe(previous);expect(objects()).toEqual(before);expect(existsSync(into)).toBe(false);
    rmSync(bundle);git(workspace,'bundle','create',bundle,'HEAD');
    const valid=await archive('valid'),out=success(['load',valid.file,...args],workspace,env);
    expect(peer.readRef('work')).toBe(valid.id);
    expect(git(out.restored.workspace,'rev-parse','HEAD')).toBe(git(workspace,'rev-parse','HEAD'));
    expect(readFileSync(join(out.restored.workspace,'draft.txt'),'utf8')).toBe('baseline\n');
  }finally{rmSync(root,{recursive:true,force:true});}
});

if(process.platform==='linux'||appleSilicon)test('RC-009 Qoder rejects an occupied move destination before capture',()=>{
  const root=fresh();
  try{
    const workspace=join(root,'project'),occupied=join(root,'occupied'),dangling=join(root,'dangling'),store=join(root,'store');
    mkdirSync(workspace);mkdirSync(occupied);
    writeFileSync(join(occupied,'sentinel.txt'),'unchanged');
    symlinkSync(join(root,'missing'),dangling);
    const session=writeNativeFixture('qoder',root,workspace),before=readFileSync(session);
    const env={...gitEnvironment(root,'missing'),QODER_CONFIG_DIR:join(root,'qoder')};
    for(const into of [occupied,dangling,join(workspace,'inside')]){
      const rejected=run(['move','--session',session,'--harness','qoder','--to','qoder','--into',into,'--store',store],workspace,env);
      expect(rejected.status).toBe(1);
      expect(rejected.stderr).toContain(into===occupied||into===dangling?'Destination already exists':'outside the original workspace');
      expect(existsSync(join(store,'objects'))).toBe(false);
      expect(existsSync(join(store,'refs'))).toBe(false);
    }
    expect(readFileSync(join(occupied,'sentinel.txt'),'utf8')).toBe('unchanged');
    expect(readFileSync(session)).toEqual(before);
  }finally{rmSync(root,{recursive:true,force:true});}
});

if(process.platform==='linux'||appleSilicon)test('RC-009 Qoder live handoff rejects a long workspace before capture',()=>{
  const root=fresh();
  try{
    const workspace=join(root,'project'),source=join(root,'source'),peer=join(root,'peer');mkdirSync(workspace);
    const session=writeNativeFixture('qoder',root,workspace),original=readFileSync(session);
    const into=join(root,'x'.repeat(181-join(root,'workspace').length-1));
    const env={...gitEnvironment(root,'missing'),QODER_CONFIG_DIR:join(root,'profile')};
    const capture=['--session',session,'--harness','qoder','--store',source,'--ref','work','-w','none','-s','none'];
    const move=['move','--to','qoder',...capture];
    const reject=(args:string[],environment:NodeJS.ProcessEnv)=>{
      const rejected=run(args,workspace,environment);
      expect(rejected.status).toBe(1);
      expect(rejected.stderr).toContain('requires a short absolute project path');
      for(const store of [source,peer]){
        expect(existsSync(join(store,'objects'))).toBe(false);
        expect(existsSync(join(store,'refs'))).toBe(false);
      }
      expect(existsSync(into)).toBe(false);
      expect(readFileSync(session)).toEqual(original);
    };
    reject([...move,'--into',into],env);
    const longHome=join(root,'h'.repeat(181-root.length-1));
    reject(move,{...env,CAPSULE_HOME:longHome});
    expect(existsSync(join(longHome,'restores'))).toBe(false);
    reject(['migrate','--to',peer,'--target','qoder','--into',into,...capture],env);
    const allowed=success([...move,'--into',join(root,'short')],workspace,env);
    expect(allowed.restored.harness).toBe('qoder');
  }finally{rmSync(root,{recursive:true,force:true});}
});

if(process.platform==='linux'||appleSilicon)test('RC-009 Qoder validates bound workspaces before publishing a bundle',async()=>{
  const root=fresh();
  try{
    const workspace=join(root,'project'),profile=join(root,'profile'),short=join(root,'short');
    const long=join(root,'x'.repeat(181-root.length-1)),alias=join(root,'alias');
    for(const path of [workspace,profile,short,long])mkdirSync(path);
    symlinkSync(long,alias);
    const session=writeNativeFixture('qoder',root,workspace),sender=new Store(join(root,'sender')),receiver=new Store(join(root,'receiver'));
    const options={harness:'qoder' as const,session,workspace,workspaceMode:'none' as const};
    const {image}=save(sender,options),previous=save(receiver,{...options,workspaceMode:'all',ref:'work'}).image;
    const archive=join(root,'one.capsule');await createBundle(sender,image,archive);
    const objects=()=>readdirSync(join(receiver.root,'objects'),{recursive:true}).sort(),before=objects();
    const sidecar=join(root,'sidecar'),env={...gitEnvironment(root,'missing'),QODER_CONFIG_DIR:profile};
    const args=['load',archive,'--to','qoder','--ref','work','--store',receiver.root];
    const reject=(binding:string[],cwd:string,reason:string)=>{
      const proc=run([...args,'--into',sidecar,...binding],cwd,env);
      expect(proc.status).toBe(1);expect(proc.stderr).toContain(reason);
      expect(receiver.readRef('work')).toBe(previous);expect(objects()).toEqual(before);
      expect(existsSync(sidecar)).toBe(false);
    };
    reject(['--attach',alias],workspace,'requires a short absolute project path');
    reject(['--here'],long,'requires a short absolute project path');
    reject(['--attach',profile],workspace,'separate from existing Qoder profiles');
    const longSidecar=join(root,'s'.repeat(181-root.length-1));
    const restored=success([...args,'--attach',short,'--into',longSidecar],workspace,env);
    expect(restored.restored.workspace).toBe(short);
    expect(receiver.readRef('work')).toBe(image);
  }finally{rmSync(root,{recursive:true,force:true});}
});

if(process.platform==='linux'||appleSilicon)test('RC-009 Qoder plans default collection workspaces before publishing',async()=>{
  const root=fresh();
  try{
    const workspace=join(root,'project');mkdirSync(workspace);
    const sender=new Store(join(root,'sender')),receiver=new Store(join(root,'receiver'));
    const inputs=[qoderFixtureId,'00000000-0000-4000-8000-000000000009'].map((sessionId,index)=>{
      const session=join(root,sessionId+'.jsonl');writeJsonRows(session,sourceNative('qoder',workspace).map(row=>({...row,sessionId})));
      return {options:{harness:'qoder' as const,workspace,session,workspaceMode:'none' as const},title:`Session ${index+1}`,updatedAtMs:index};
    });
    const {image}=saveCollection(sender,inputs),previous=save(receiver,{...inputs[0].options,ref:'work'}).image;
    const archive=join(root,'two.capsule');await createBundle(sender,image,archive);
    const objects=()=>readdirSync(join(receiver.root,'objects'),{recursive:true}).sort(),before=objects();
    const longHome=join(root,'h'.repeat(181-root.length-1));
    const env={...gitEnvironment(root,'missing'),CAPSULE_HOME:longHome,QODER_CONFIG_DIR:join(root,'profile')};
    const args=['load',archive,'--to','qoder','--ref','work','--store',receiver.root];
    const rejected=run(args,workspace,env);
    expect(rejected.status).toBe(1);expect(rejected.stderr).toContain('requires a short absolute project path');
    expect(receiver.readRef('work')).toBe(previous);expect(objects()).toEqual(before);
    expect(existsSync(join(longHome,'restores'))).toBe(false);
    const into=join(root,'y'.repeat(180-join(root,'workspace').length-1));
    const restored=success([...args,'--into',into],workspace,env);
    expect(restored.sessionCount).toBe(2);
    expect(restored.restored.map((r:{workspace:string})=>r.workspace)).toEqual([join(into,'workspace'),join(into,'workspace')]);
    expect(receiver.readRef('work')).toBe(image);
  }finally{rmSync(root,{recursive:true,force:true});}
});

function qoderCollectionInputs(root:string,workspace:string,options:Pick<SaveOptions,'workspaceMode'|'content'>){
  return [qoderFixtureId,'00000000-0000-4000-8000-000000000009'].map((sessionId,index)=>{
    const session=join(root,sessionId+'.jsonl');writeJsonRows(session,sourceNative('qoder',workspace).map(row=>({...row,sessionId})));
    return {options:{harness:'qoder' as const,workspace,session,...options},title:`Session ${index+1}`,updatedAtMs:index};
  });
}

function mixedCollectionFixture(root:string){
  const workspace=join(root,'project');mkdirSync(workspace);
  const store=new Store(join(root,'store'));
  return {store,workspace,image:saveCollection(store,qoderCollectionInputs(root,workspace,{workspaceMode:'none'})).image};
}

function mixedRestore(root:string,fixture:ReturnType<typeof mixedCollectionFixture>,into:string,first:'pi'|'t3code',qoderHome=join(root,'profile'),retry=false,attach?:string){
  const code=`
    import {Store} from ${JSON.stringify(resolve(import.meta.dir,'../src/store.ts'))};
    import {restoreCollection} from ${JSON.stringify(resolve(import.meta.dir,'../src/desktop-restore.ts'))};
    const {dir,image,project,into,first,retry,attach}=JSON.parse(process.argv[1]);
    const store=new Store(dir),targets=store.collection(image).members.map((member,index)=>({member,target:index?'qoder':first}));
    const restore=()=>restoreCollection(store,image,targets,{project,into,here:false,isolated:first==='pi',loadOptions:{t3Provider:'codex',attach}});
    try{
      const runs=await restore(),again=retry?await restore():[];
      console.log(JSON.stringify({runs,again}));
    }catch(error){console.error(error.message);process.exitCode=1;}
  `;
  return spawnSync(process.execPath,['--no-env-file','-e',code,JSON.stringify({dir:fixture.store.root,image:fixture.image,
    project:fixture.workspace,into,first,retry,attach})],{cwd:fixture.workspace,encoding:'utf8',timeout:15000,
    env:{PATH:process.env.PATH,HOME:join(root,'home'),TMPDIR:root,CAPSULE_HOME:join(root,'capsule'),
      QODER_CONFIG_DIR:qoderHome,PI_CODING_AGENT_DIR:join(root,'pi'),CODEX_HOME:join(root,'codex'),T3CODE_HOME:join(root,'t3')}});
}

if(process.platform==='linux'||appleSilicon)test('RC-009 Qoder uses the physical workspace for a mixed collection',()=>{
  const root=fresh();
  try{
    const fixture=mixedCollectionFixture(root),physical=join(root,'physical'),alias=join(root,'alias');
    mkdirSync(physical);symlinkSync(physical,alias);
    const proc=mixedRestore(root,fixture,join(alias,'out'),'pi');expect(proc.status,proc.stderr).toBe(0);
    const {runs:[pi,qoder]}=JSON.parse(proc.stdout);
    const workspace=join(physical,'out','workspace');
    expect(realpathSync(pi.workspace)).toBe(workspace);
    expect(qoder.workspace).toBe(workspace);
    expect([...rowsFromFile(qoder.session)][0].cwd).toBe(workspace);
    expect(qoder.resumeArgv).toContain(workspace);
  }finally{rmSync(root,{recursive:true,force:true});}
});

if(process.platform==='linux'||appleSilicon)test('RC-009 Qoder rejects a mixed collection whose workspace overlaps a projected profile',()=>{
  const root=fresh();
  try{
    const fixture=mixedCollectionFixture(root),physical=join(root,'physical'),alias=join(root,'alias');
    mkdirSync(physical);symlinkSync(physical,alias);
    const into=join(alias,'out'),qoderHome=join(into,'workspace','profile');
    const proc=mixedRestore(root,fixture,into,'pi',qoderHome);
    expect(proc.status).toBe(1);expect(proc.stderr).toContain('separate from existing Qoder profiles');
    expect(existsSync(into)).toBe(false);expect(existsSync(qoderHome)).toBe(false);
  }finally{rmSync(root,{recursive:true,force:true});}
});

if(process.platform==='linux'||appleSilicon)test('RC-009 Qoder collection preserves native receipt reuse on retry',()=>{
  const root=fresh();
  try{
    const fixture=mixedCollectionFixture(root),into=join(root,'target');
    const proc=mixedRestore(root,fixture,into,'t3code',undefined,true);expect(proc.status,proc.stderr).toBe(0);
    const {runs,again}=JSON.parse(proc.stdout);
    expect(runs[0].workspace).toBe(into);expect(again[0].workspace).toBe(into);
    expect(again[0].sessionId).toBe(runs[0].sessionId);
    expect(again[0].reused).toBe(true);expect(again[1].harness).toBe('qoder');
    expect(again[1].workspace).toBe(into);
  }finally{rmSync(root,{recursive:true,force:true});}
});

if(process.platform==='linux'||appleSilicon)test('RC-009 mixed Qoder collections admit all destinations before publication',async()=>{
  const root=fresh(),capsule=join(root,'capsule'),codex=join(root,'codex');
  const previousEnv={CAPSULE_HOME:process.env.CAPSULE_HOME,CODEX_HOME:process.env.CODEX_HOME};
  process.env.CAPSULE_HOME=capsule;process.env.CODEX_HOME=codex;
  try{
    const {store,workspace,image}=mixedCollectionFixture(root),archive=join(root,'collection.capsule');
    await createBundle(store,image,archive);
    const peer=new Store(join(root,'peer'));
    const previous=save(peer,{harness:'qoder',workspace,session:join(root,qoderFixtureId+'.jsonl'),workspaceMode:'none',ref:'work'}).image;
    const objects=()=>readdirSync(join(peer.root,'objects'),{recursive:true}).sort(),before=objects();
    const deliver=(into:string|undefined,first:'qoder'|'pi'|'codex'|'t3code'='qoder',attach?:string,isolated=false,input=archive)=>unbundle(peer,input,{ref:'work',admit(view,id){
      const collection=view.collection(id)!,second=first==='qoder'?'pi' as const:'qoder' as const;
      const targets=collection.members.map((member,index)=>({member,target:index?second:first}));
      planQoderCollection(peer.root,view,id,collection.workspace,targets,{project:workspace,into,here:false,isolated,loadOptions:{attach,t3Provider:'codex'}});
    }});
    const internal=join(capsule,'recovery'),restricted=join(capsule,'restricted'),sidecar=join(root,'sidecar');
    const nested=join(workspace,'recovery'),codexSidecar=join(codex,'recovery');
    mkdirSync(restricted,{recursive:true});mkdirSync(codex);
    const separate='Choose a destination project separate from receiving profiles and the Capsule store';
    for(const [rejected,diagnostic] of [
      [()=>deliver(internal),separate],
      [()=>deliver(sidecar,'pi',restricted),separate],
      [()=>deliver(nested,'pi',workspace),'Attach project, state directory and Store must be disjoint'],
      [()=>deliver(codexSidecar,'codex',undefined,true),'Choose an isolated destination outside the active Codex home'],
    ] as const){
      await expect(rejected()).rejects.toThrow(diagnostic);
      expect(peer.readRef('work')).toBe(previous);expect(objects()).toEqual(before);
      for(const path of [internal,sidecar,nested,codexSidecar])expect(existsSync(path)).toBe(false);
      for(const path of [workspace,restricted,codex])expect(readdirSync(path)).toEqual([]);
    }
    process.env.CAPSULE_HOME=join(codex,'capsule');
    try{
      await expect(deliver(undefined,'codex')).rejects.toThrow('Choose an isolated destination outside the active Codex home');
      expect(peer.readRef('work')).toBe(previous);expect(objects()).toEqual(before);
      expect(readdirSync(codex)).toEqual([]);
    }finally{process.env.CAPSULE_HOME=capsule;}
    const readonly=join(root,'readonly'),readonlyArchive=join(root,'readonly.capsule'),readonlyInputs=join(root,'readonly-inputs');
    mkdirSync(readonlyInputs);
    chmodSync(workspace,0o555);
    try{
      const readonlyImage=saveCollection(store,qoderCollectionInputs(readonlyInputs,workspace,{workspaceMode:'all'})).image;
      expect(store.json<TreeNode>(store.collection(readonlyImage)!.workspace).mode).toBe(0o555);
      await createBundle(store,readonlyImage,readonlyArchive);
      for(const first of ['qoder','t3code'] as const){
        await expect(deliver(readonly,first,undefined,false,readonlyArchive)).rejects.toThrow('without owner read, write and search permissions');
        expect(peer.readRef('work')).toBe(previous);expect(objects()).toEqual(before);expect(existsSync(readonly)).toBe(false);
        expect(readdirSync(codex)).toEqual([]);expect(readdirSync(capsule)).toEqual(['restricted']);
      }
      await expect(deliver(readonly,'qoder',undefined,true,readonlyArchive)).resolves.toMatchObject({image:readonlyImage});
      expect(existsSync(readonly)).toBe(false);
    }finally{chmodSync(workspace,0o700);}
    const external=join(root,'external');
    await expect(deliver(external)).resolves.toMatchObject({image});
    expect(peer.readRef('work')).toBe(image);expect(existsSync(external)).toBe(false);
  }finally{
    for(const [key,value] of Object.entries(previousEnv))if(value===undefined)delete process.env[key];else process.env[key]=value;
    rmSync(root,{recursive:true,force:true});
  }
});

const mixedTargets=(collection:Collection)=>collection.members.map((member,index)=>({member,target:index?'qoder' as const:'pi' as const}));

if(process.platform==='linux'||appleSilicon)test('RC-009 a mixed Qoder collection applies the first receiver’s shared Git policy',async()=>{
  const root=fresh();
  try{
    const {workspace,git}=fixtureGit(root),target=join(root,'target'),into=join(root,'restore');
    git(root,'clone','-q','--no-hardlinks','--',workspace,target);
    const head=git(target,'rev-parse','HEAD'),index=git(target,'write-tree'),instructions=readFileSync(join(target,'AGENTS.md'));
    const store=new Store(join(root,'sender')),peer=new Store(join(root,'peer'));
    const inputs=qoderCollectionInputs(root,workspace,{workspaceMode:'git',content:{chat:'full',skills:'local',paths:'keep'}});
    const previous=save(peer,{...inputs[0].options,workspaceMode:'none',ref:'work'}).image;
    const storage=()=>readdirSync(join(peer.root,'objects'),{recursive:true}).sort();
    const gitObjects=()=>readdirSync(join(target,'.git','objects'),{recursive:true}).sort();
    const beforeStore=storage(),beforeGit=gitObjects();
    writeFileSync(join(workspace,'AGENTS.md'),'# Synthetic incoming instructions\n');
    writeFileSync(join(workspace,'draft.txt'),'staged\n');git(workspace,'add','--','AGENTS.md','draft.txt');
    writeFileSync(join(workspace,'draft.txt'),'unstaged\n');writeFileSync(join(workspace,'new.txt'),'untracked\n');
    const settings:Parameters<typeof planQoderCollection>[5]={project:target,into,here:false,isolated:true,loadOptions:{attach:target}};
    const incoming=async(name:string,options=settings)=>{
      const {image}=saveCollection(store,inputs),archive=join(root,name+'.capsule');await createBundle(store,image,archive);
      return unbundle(peer,archive,{ref:'work',admit(view,id){
        const collection=view.collection(id)!;
        planQoderCollection(peer.root,view,id,collection.workspace,mixedTargets(collection),options);
      }});
    };
    await expect(incoming('unbound',{...settings,loadOptions:{}})).rejects.toThrow('Missing Git base');
    expect(peer.readRef('work')).toBe(previous);expect(storage()).toEqual(beforeStore);expect(existsSync(into)).toBe(false);
    writeFileSync(join(target,'draft.txt'),'receiving edits\n');
    await expect(incoming('dirty')).rejects.toThrow('Dirty Git worktree');
    expect(peer.readRef('work')).toBe(previous);expect(storage()).toEqual(beforeStore);expect(gitObjects()).toEqual(beforeGit);
    expect(git(target,'rev-parse','HEAD')).toBe(head);expect(git(target,'write-tree')).toBe(index);
    expect(readFileSync(join(target,'draft.txt'),'utf8')).toBe('receiving edits\n');
    expect(readFileSync(join(target,'AGENTS.md'))).toEqual(instructions);expect(existsSync(into)).toBe(false);
    writeFileSync(join(target,'draft.txt'),'baseline\n');
    git(target,'update-index','--refresh');
    const {image}=await incoming('clean'),out=await restoreCollection(peer,image,mixedTargets(peer.collection(image)!),settings);
    expect(out.map(r=>[r.harness,r.workspace])).toEqual([['pi',target],['qoder',target]]);
    expect(git(target,'show',':AGENTS.md')).toBe('# Synthetic incoming instructions');
    expect(readFileSync(join(target,'AGENTS.md'),'utf8')).toBe('# Synthetic incoming instructions\n');
    expect(git(target,'rev-parse','HEAD')).toBe(head);expect(git(target,'show',':draft.txt')).toBe('staged');
    expect(readFileSync(join(target,'draft.txt'),'utf8')).toBe('unstaged\n');
    expect(readFileSync(join(target,'new.txt'),'utf8')).toBe('untracked\n');
    expect(git(target,'ls-files','--others','--exclude-standard')).toBe('new.txt');
  }finally{rmSync(root,{recursive:true,force:true});}
});

if(process.platform==='linux'||appleSilicon)test('RC-009 a mixed Qoder collection uses the shared plain attach policies',async()=>{
  const root=fresh();
  try{
    const workspace=join(root,'source'),target=join(root,'target');
    for(const [path,version] of [[workspace,'source'],[target,'target']]){
      mkdirSync(join(path,'.qoder'),{recursive:true});
      writeFileSync(join(path,'AGENTS.md'),'# Synthetic '+version+' instructions\n');
      writeFileSync(join(path,'.qoder','settings.json'),JSON.stringify({fixture:version}));
    }
    writeFileSync(join(workspace,'body.txt'),'portable business file\n');
    writeFileSync(join(target,'body.txt'),'receiving business file\n');
    const store=new Store(join(root,'store')),peer=new Store(join(root,'peer'));
    const inputs=qoderCollectionInputs(root,workspace,{workspaceMode:'all'});
    const previous=save(peer,{...inputs[0].options,workspaceMode:'none',ref:'work'}).image;
    const objects=()=>readdirSync(join(peer.root,'objects'),{recursive:true}).sort(),before=objects();
    const {image}=saveCollection(store,inputs),archive=join(root,'mixed.capsule'),into=join(root,'restore');
    expect(store.json<TreeNode>(store.collection(image)!.workspace).entries.map(entry=>entry.name)).toContain('AGENTS.md');
    await createBundle(store,image,archive);
    const settings=(onConflict:'fail'|'backup')=>({project:target,into,here:false,isolated:true,loadOptions:{attach:target,onConflict}});
    const deliver=(policy:'fail'|'backup')=>unbundle(peer,archive,{ref:'work',admit(view,id){
      const collection=view.collection(id)!;
      planQoderCollection(peer.root,view,id,collection.workspace,mixedTargets(collection),settings(policy));
    }});
    await expect(deliver('fail')).rejects.toThrow('Attach conflict: ');
    expect(peer.readRef('work')).toBe(previous);expect(objects()).toEqual(before);expect(existsSync(into)).toBe(false);
    expect(readFileSync(join(target,'body.txt'),'utf8')).toBe('receiving business file\n');
    await deliver('backup');
    const out=await restoreCollection(peer,image,mixedTargets(peer.collection(image)!),settings('backup'));
    expect(out.map(r=>r.harness)).toEqual(['pi','qoder']);
    expect(peer.readRef('work')).toBe(image);
    expect(out[0].attachReceipt?.backedUp.sort()).toEqual(['.qoder/settings.json','AGENTS.md','body.txt']);
    expect(out[1].attachReceipt).toBeUndefined();
    expect(readFileSync(join(into,'backups','AGENTS.md'),'utf8')).toBe('# Synthetic target instructions\n');
    expect(readFileSync(join(target,'AGENTS.md'),'utf8')).toBe('# Synthetic source instructions\n');
    expect(JSON.parse(readFileSync(join(target,'.qoder','settings.json'),'utf8'))).toEqual({fixture:'source'});
    expect(readFileSync(join(target,'body.txt'),'utf8')).toBe('portable business file\n');
  }finally{rmSync(root,{recursive:true,force:true});}
});

if(process.platform==='linux'||appleSilicon)test('RC-009 Qoder preserves a mixed Git collection receipt after the first member applied the workspace',()=>{
  const root=fresh();
  try{
    const {workspace,git}=fixtureGit(root),target=join(root,'target'),into=join(root,'restore');
    git(root,'clone','-q','--no-hardlinks','--',workspace,target);
    writeFileSync(join(workspace,'draft.txt'),'synthetic change\n');
    const store=new Store(join(root,'store')),{image}=saveCollection(store,qoderCollectionInputs(root,workspace,{workspaceMode:'git'}));
    const proc=mixedRestore(root,{store,workspace,image},into,'t3code',undefined,true,target);
    expect(proc.status,proc.stderr).toBe(0);
    const {runs,again}=JSON.parse(proc.stdout);
    expect(again[0]).toMatchObject({workspace:target,reused:true,sessionId:runs[0].sessionId});
    expect(again[1]).toMatchObject({workspace:target,harness:'qoder'});
    expect(readFileSync(join(target,'draft.txt'),'utf8')).toBe('synthetic change\n');
  }finally{rmSync(root,{recursive:true,force:true});}
});

if(process.platform==='linux'||appleSilicon)test('RC-009 Qoder checks for Git file collisions before publishing a restore',async()=>{
  const root=fresh();
  try{
    const workspace=join(root,'project'),target=join(root,'target'),into=join(root,'rejected');mkdirSync(workspace);
    const env={...gitEnvironment(root,'no-global-config'),QODER_CONFIG_DIR:join(root,'profile'),
      GIT_AUTHOR_NAME:'Fixture',GIT_AUTHOR_EMAIL:'fixture@example.invalid',GIT_COMMITTER_NAME:'Fixture',GIT_COMMITTER_EMAIL:'fixture@example.invalid'};
    const git=(cwd:string,...args:string[])=>execFileSync('git',args,{cwd,env,encoding:'utf8'}).trimEnd();
    const instructions='Receiving project instructions.\n';
    git(workspace,'init','-q','--template=','-b','main');
    writeFileSync(join(workspace,'AGENTS.md'),instructions);writeFileSync(join(workspace,'draft.txt'),'base\n');
    writeFileSync(join(workspace,'.gitattributes'),'untracked.txt filter=fixture\n');
    git(workspace,'add','--','AGENTS.md','draft.txt','.gitattributes');git(workspace,'commit','-qm','Synthetic baseline');
    git(root,'clone','-q','--no-hardlinks','--config','filter.fixture.required=true','--config','filter.fixture.clean=false',
      '--config','filter.fixture.smudge=cat','--',workspace,target);
    const head=git(target,'rev-parse','HEAD'),index=git(target,'write-tree');
    const session=writeNativeFixture('qoder',root,workspace),sender=new Store(join(root,'sender')),peer=new Store(join(root,'peer'));
    const source={harness:'qoder' as const,session,workspace};
    const seed=save(peer,{...source,workspaceMode:'none',ref:'work'}).image;
    const objects=(path:string)=>readdirSync(path,{recursive:true}).sort();
    const targetObjects=join(target,'.git','objects'),peerObjects=join(peer.root,'objects');
    const beforeGit=objects(targetObjects),beforePeer=objects(peerObjects);
    const capture=(skills:'local'|'none')=>save(sender,{...source,workspaceMode:'git',content:{chat:'full',skills,paths:'keep'}}).image;
    writeFileSync(join(workspace,'AGENTS.md'),'Synthetic incoming instructions.\n');writeFileSync(join(workspace,'draft.txt'),'staged\n');
    git(workspace,'add','--','AGENTS.md','draft.txt');writeFileSync(join(workspace,'draft.txt'),'unstaged\n');
    writeFileSync(join(workspace,'untracked.txt'),'untracked\n');
    const staged=capture('local');
    rmSync(join(workspace,'untracked.txt'));writeFileSync(join(workspace,'portable.txt'),'untracked\n');
    const ordinary=capture('none');
    rmSync(join(workspace,'portable.txt'));writeFileSync(join(workspace,'untracked.txt'),'untracked\n');
    git(workspace,'update-ref','refs/remotes/origin/main',head);git(workspace,'commit','-qm','Synthetic instruction change');
    writeFileSync(join(workspace,'AGENTS.md'),instructions);git(workspace,'add','AGENTS.md');
    const committed=capture('local');
    expect(sender.image(committed).gitState).toMatchObject({base:head,head:git(workspace,'rev-parse','HEAD')});
    const archive=join(root,'staged.capsule'),history=join(root,'committed.capsule');
    await createBundle(sender,staged,archive);await createBundle(sender,committed,history);
    const bindings=['--attach',target,'--into',into,'--ref','work'];
    const localFile=join(target,'untracked.txt');
    writeFileSync(join(target,'.git','info','exclude'),'untracked.txt\n');
    writeFileSync(localFile,'local ignored content\n');
    for(const input of [archive,history]){
      const proc=run(['load',input,'--to','qoder','--store',peer.root,...bindings],workspace,env);
      expect(proc.status,proc.stderr).toBe(1);expect(proc.stderr).toContain('Git restore would overwrite an existing file');
      expect(peer.readRef('work')).toBe(seed);expect(objects(peerObjects)).toEqual(beforePeer);
      expect(objects(targetObjects)).toEqual(beforeGit);expect(existsSync(into)).toBe(false);
      expect(git(target,'rev-parse','HEAD')).toBe(head);expect(git(target,'write-tree')).toBe(index);
      expect(git(target,'status','--porcelain')).toBe('');expect(readFileSync(join(localFile),'utf8')).toBe('local ignored content\n');
    }
    rmSync(localFile);writeFileSync(join(target,'.git','info','exclude'),'');
    const importOnly=new Store(join(root,'import-only'));
    success(['import',archive,'--store',importOnly.root,'--ref','retained'],workspace,env);
    expect(importOnly.readRef('retained')).toBe(staged);
    const allowed=join(root,'ordinary.capsule');await createBundle(sender,ordinary,allowed);
    const unrelated=join(root,'unrelated');mkdirSync(unrelated);git(unrelated,'init','-q','--template=','-b','main');
    success(['load',allowed,'--to','qoder','--store',peer.root,...bindings],workspace,
      {...env,GIT_DIR:join(unrelated,'.git'),GIT_WORK_TREE:unrelated});
    expect(peer.readRef('work')).toBe(ordinary);
    expect(git(target,'show',':AGENTS.md')).toBe(instructions.trimEnd());
    expect(readFileSync(join(target,'AGENTS.md'),'utf8')).toBe(instructions);
    expect(git(target,'show',':draft.txt')).toBe('staged');
    expect(readFileSync(join(target,'draft.txt'),'utf8')).toBe('unstaged\n');
    expect(git(target,'ls-files','--others','--exclude-standard')).toBe('portable.txt');
  }finally{rmSync(root,{recursive:true,force:true});}
});

if(process.platform==='linux'||appleSilicon)test('RC-009 Qoder checks staged Git names before publishing a new workspace',async()=>{
  const root=fresh();
  try{
    const workspace=join(root,'source');mkdirSync(workspace);
    const gitEnv={...gitEnvironment(root,'no-global-config'),QODER_CONFIG_DIR:join(root,'profile')};
    const git=(...args:string[])=>execFileSync('git',args,{cwd:workspace,env:gitEnv,encoding:'utf8'}).trimEnd();
    git('init','-q','--template=','-b','main');
    const unicode='note-\ufffd.txt';
    writeFileSync(join(workspace,'Pair.txt'),'first\n');
    writeFileSync(join(workspace,unicode),'valid UTF-8 filename\n');
    const insensitive=existsSync(join(workspace,'pair.txt'));
    git('add','--','Pair.txt',unicode);
    const sender=new Store(join(root,'sender')),peer=new Store(join(root,'peer'));
    const source={harness:'qoder' as const,workspace,session:writeNativeFixture('qoder',root,workspace)};
    const clean=save(sender,{...source,workspaceMode:'git'}).image;
    const secondFile=join(root,'second');writeFileSync(secondFile,'second\n');
    const second=git('hash-object','-w','--',secondFile);
    git('-c','core.ignoreCase=false','update-index','--add','--cacheinfo','100644,'+second+',pair.txt');
    if(!insensitive)writeFileSync(join(workspace,'pair.txt'),'second\n');
    expect(git('ls-files','-z').split('\0').filter(Boolean)).toEqual(['Pair.txt',unicode,'pair.txt']);
    const previous=save(peer,{...source,workspaceMode:'none',ref:'work'}).image;
    const {image}=save(sender,{...source,workspaceMode:'git'}),archive=join(root,'git-names.capsule'),into=join(root,'restore');
    expect(sender.image(image).gitState?.head).toBeUndefined();
    await createBundle(sender,image,archive);
    const objects=()=>readdirSync(join(peer.root,'objects'),{recursive:true}).sort(),before=objects();
    const args=['load',archive,'--to','qoder','--into',into,'--store',peer.root,'--ref','work'];
    if(insensitive){
      const denied=run(args,workspace,gitEnv);
      expect(denied.status,denied.stderr).toBe(1);expect(denied.stderr).toContain('Archive names collide');
      expect(peer.readRef('work')).toBe(previous);expect(objects()).toEqual(before);expect(existsSync(into)).toBe(false);
    }else{
      const {restored}=success(args,workspace,gitEnv);
      expect(readFileSync(join(restored.workspace,'Pair.txt'),'utf8')).toBe('first\n');
      expect(readFileSync(join(restored.workspace,'pair.txt'),'utf8')).toBe('second\n');
    }
    const unicodeRestore=load(sender,clean,join(root,'unicode-restore'),'qoder');
    expect(readdirSync(unicodeRestore.workspace)).toContain(unicode);
    expect(readFileSync(join(unicodeRestore.workspace,unicode),'utf8')).toBe('valid UTF-8 filename\n');
  }finally{rmSync(root,{recursive:true,force:true});}
});

if((process.platform==='linux'||appleSilicon)&&process.getuid?.()!==0)test('RC-009 Qoder checks Git write parents before publishing an attached restore',async()=>{
  const root=fresh();
  try{
    const {workspace,git,env}=fixtureGit(root),target=join(root,'target'),directory=join(target,'docs');
    mkdirSync(join(workspace,'docs'));writeFileSync(join(workspace,'docs','existing.txt'),'receiving content\n');
    git(workspace,'add','--','docs');git(workspace,'commit','-qm','Synthetic project directory');
    git(root,'clone','-q','--no-hardlinks','--',workspace,target);
    const head=git(target,'rev-parse','HEAD'),index=git(target,'write-tree');
    writeFileSync(join(workspace,'docs','new.txt'),'new content\n');git(workspace,'add','--','docs/new.txt');
    const sender=new Store(join(root,'sender')),peer=new Store(join(root,'peer'));
    const source={harness:'qoder' as const,workspace,session:writeNativeFixture('qoder',root,workspace)};
    const previous=save(peer,{...source,workspaceMode:'none',ref:'work'}).image;
    const {image}=save(sender,{...source,workspaceMode:'git'}),archive=join(root,'git-parent.capsule'),into=join(root,'restore');
    await createBundle(sender,image,archive);
    const objects=(path:string)=>readdirSync(path,{recursive:true}).sort();
    const gitObjects=join(target,'.git','objects'),storeObjects=join(peer.root,'objects');
    const beforeGit=objects(gitObjects),beforeStore=objects(storeObjects);
    const args=['load',archive,'--to','qoder','--attach',target,'--into',into,'--store',peer.root,'--ref','work'];
    chmodSync(directory,0o555);
    try{
      const denied=run(args,workspace,env);
      expect(denied.status,denied.stderr).toBe(1);expect(denied.stderr).toContain('project directory that is not writable');
      expect(peer.readRef('work')).toBe(previous);expect(objects(storeObjects)).toEqual(beforeStore);
      expect(objects(gitObjects)).toEqual(beforeGit);expect(existsSync(into)).toBe(false);
      expect(git(target,'rev-parse','HEAD')).toBe(head);expect(git(target,'write-tree')).toBe(index);
      expect(readdirSync(directory)).toEqual(['existing.txt']);
    }finally{chmodSync(directory,0o755);}
    success(args,workspace,env);
    expect(readFileSync(join(directory,'new.txt'),'utf8')).toBe('new content\n');
  }finally{rmSync(root,{recursive:true,force:true});}
});

if(process.platform==='linux'||appleSilicon)test('RC-009 Qoder Git admission checks a checkout without using its filters',()=>{
  const root=fresh();
  try{
    const {workspace,git}=fixtureGit(root),target=join(root,'target');
    writeFileSync(join(workspace,'.gitattributes'),'managed.txt filter=fixture\n');
    writeFileSync(join(workspace,'managed.txt'),'synthetic managed bytes\n');
    git(workspace,'add','--','.gitattributes','managed.txt');git(workspace,'commit','-qm','Synthetic checkout attributes');
    git(root,'clone','-q','--no-hardlinks','--config','filter.fixture.required=true','--config','filter.fixture.clean=false',
      '--config','filter.fixture.smudge=cat','--',workspace,target);
    writeFileSync(join(workspace,'draft.txt'),'staged draft\n');git(workspace,'add','--','draft.txt');
    const store=new Store(join(root,'store')),session=writeNativeFixture('qoder',root,workspace);
    const {image}=save(store,{harness:'qoder',workspace,session,workspaceMode:'git'});
    const managed=join(target,'managed.txt'),before=git(target,'write-tree'),modified=new Date('2001-01-01T00:00:00Z');
    utimesSync(managed,modified,modified);
    preflightGitRestore(store,store.image(image),target);
    expect(git(target,'write-tree')).toBe(before);expect(readFileSync(managed,'utf8')).toBe('synthetic managed bytes\n');
    load(store,image,join(root,'restored'),'qoder',{attach:target});
    expect(readFileSync(join(target,'draft.txt'),'utf8')).toBe('staged draft\n');
    expect(git(target,'show',':draft.txt')).toBe('staged draft');
    expect(readFileSync(managed,'utf8')).toBe('synthetic managed bytes\n');
  }finally{rmSync(root,{recursive:true,force:true});}
});

if(process.platform==='linux'||appleSilicon)test('RC-009 Qoder refuses changes to filter-managed Git paths before publishing',async()=>{
  const root=fresh();
  try{
    const {workspace,git,env}=fixtureGit(root),target=join(root,'target');
    const rule='draft.txt filter=fixture\n',custom='checkout.attributes',customBase='# Synthetic checkout attributes\n';
    writeFileSync(join(workspace,'.gitattributes'),rule);
    writeFileSync(join(workspace,custom),customBase);
    git(workspace,'add','--','.gitattributes',custom);git(workspace,'commit','-qm','Synthetic checkout attributes');
    git(root,'clone','-q','--no-hardlinks','--config','filter.fixture.required=true','--config','filter.fixture.clean=tr A-Z a-z',
      '--config','filter.fixture.smudge=tr a-z A-Z','--config','core.attributesFile='+custom,'--',workspace,target);
    const draft=join(target,'draft.txt'),old=new Date('2001-01-01T00:00:00Z');
    utimesSync(draft,old,old);git(target,'update-index','--refresh');
    expect(git(target,'status','--porcelain')).toBe('');expect(readFileSync(draft,'utf8')).toBe('BASELINE\n');
    const head=git(target,'rev-parse','HEAD'),index=git(target,'write-tree');
    const sender=new Store(join(root,'sender')),peer=new Store(join(root,'peer'));
    const source={harness:'qoder' as const,workspace,session:writeNativeFixture('qoder',root,workspace)};
    const previous=save(peer,{...source,workspaceMode:'none',ref:'work'}).image;
    const objects=(dir:string)=>readdirSync(dir,{recursive:true}).sort();
    const gitObjects=join(target,'.git','objects'),peerObjects=join(peer.root,'objects');
    const beforeGit=objects(gitObjects),beforePeer=objects(peerObjects);
    const changes=[
      ()=>{writeFileSync(join(workspace,'draft.txt'),'updated\n');git(workspace,'add','--','draft.txt');},
      ()=>{writeFileSync(join(workspace,'.gitattributes'),rule+'AGENTS.md filter=fixture\n');git(workspace,'add','--','.gitattributes');},
      ()=>git(workspace,'rm','--','draft.txt'),
      ()=>{writeFileSync(join(workspace,custom),'AGENTS.md filter=fixture\n');git(workspace,'add','--',custom);},
    ];
    let last='';
    for(const [i,change] of changes.entries()){
      change();
      const {image}=save(sender,{...source,workspaceMode:'git'}),archive=join(root,`filtered-${i}.capsule`),into=join(root,`rejected-${i}`);
      await createBundle(sender,image,archive);last=archive;
      const denied=run(['load',archive,'--to','qoder','--attach',target,'--into',into,'--store',peer.root,'--ref','work'],workspace,env);
      expect(denied.status,denied.stderr).toBe(1);expect(denied.stderr).toContain('Git restore would change a filter-managed path');
      expect(peer.readRef('work')).toBe(previous);expect(objects(peerObjects)).toEqual(beforePeer);
      expect(objects(gitObjects)).toEqual(beforeGit);expect(existsSync(into)).toBe(false);
      expect(git(target,'rev-parse','HEAD')).toBe(head);expect(git(target,'write-tree')).toBe(index);
      expect(readFileSync(draft,'utf8')).toBe('BASELINE\n');expect(readFileSync(join(target,'.gitattributes'),'utf8')).toBe(rule);
      expect(readFileSync(join(target,custom),'utf8')).toBe(customBase);
      git(workspace,'restore','--staged','--worktree','--','.gitattributes','draft.txt',custom);
    }
    success(['import',last,'--store',peer.root,'--ref','imported'],workspace,env);
    expect(peer.readRef('imported')).toBeDefined();expect(peer.readRef('work')).toBe(previous);
  }finally{rmSync(root,{recursive:true,force:true});}
});

if(process.platform==='linux'||appleSilicon)test('RC-009 Qoder restores project instructions with ordinary Git deltas',()=>{
  const root=fresh();
  try{
    const workspace=join(root,'project'),target=join(root,'target');mkdirSync(workspace);
    const env={...gitEnvironment(root,'no-global-config'),QODER_CONFIG_DIR:join(root,'profile'),
      GIT_AUTHOR_NAME:'Fixture',GIT_AUTHOR_EMAIL:'fixture@example.invalid',GIT_COMMITTER_NAME:'Fixture',GIT_COMMITTER_EMAIL:'fixture@example.invalid'};
    const git=(cwd:string,...args:string[])=>execFileSync('git',args,{cwd,env,encoding:'utf8'});
    const instructions='Receiving project instructions.\n',sourceInstructions='Source project instructions.\n';
    git(workspace,'init','-q','--template=','-b','main');
    writeFileSync(join(workspace,'AGENTS.md'),instructions);writeFileSync(join(workspace,'draft.txt'),'base\n');
    git(workspace,'add','--','AGENTS.md','draft.txt');git(workspace,'commit','-qm','Synthetic baseline');
    git(root,'clone','-q','--',workspace,target);
    writeFileSync(join(workspace,'AGENTS.md'),sourceInstructions);writeFileSync(join(workspace,'draft.txt'),'staged\n');
    git(workspace,'add','--','AGENTS.md','draft.txt');writeFileSync(join(workspace,'draft.txt'),'unstaged\n');
    writeFileSync(join(workspace,'new.txt'),'untracked\n');
    const session=writeNativeFixture('qoder',root,workspace),store=new Store(join(root,'store'));
    const snapshot=(skills:'local'|'none')=>save(store,{harness:'qoder',session,workspace,workspaceMode:'git',
      content:{chat:'full',skills,paths:'keep'}}).image;
    const image=snapshot('local');expect(store.image(image).resources).toBeDefined();
    const here=join(root,'here');git(root,'clone','-q','--',target,here);
    const originalHead=git(target,'rev-parse','HEAD');
    for(const [folder,binding] of [[target,{attach:target}],[here,{qoderHere:here}]] as const){
      load(store,image,join(root,folder===here?'restore-here':'restore-attach'),'qoder',binding);
      expect(git(folder,'rev-parse','HEAD')).toBe(originalHead);
      expect(git(folder,'show',':AGENTS.md')).toBe(sourceInstructions);
      expect(readFileSync(join(folder,'AGENTS.md'),'utf8')).toBe(sourceInstructions);
      expect(git(folder,'show',':draft.txt')).toBe('staged\n');
      expect(readFileSync(join(folder,'draft.txt'),'utf8')).toBe('unstaged\n');
      expect(git(folder,'ls-files','--others','--exclude-standard')).toBe('new.txt\n');
      expect(readFileSync(join(folder,'new.txt'),'utf8')).toBe('untracked\n');
    }
  }finally{rmSync(root,{recursive:true,force:true});}
});

if(process.platform==='linux'||appleSilicon)test('RC-009 Qoder rejects a cross-platform bundle before publishing objects or refs',async()=>{
  const root=fresh();
  try{
    const workspace=join(root,'project');mkdirSync(workspace);
    const session=writeNativeFixture('qoder',root,workspace),original=readFileSync(session);
    const sender=new Store(join(root,'sender'));
    const {image}=save(sender,{harness:'qoder',workspace,session,workspaceMode:'none'});
    const foreign=sender.putJson({...sender.image(image),platform:{os:process.platform==='linux'?'darwin':'linux',arch:'arm64'}});
    const archive=join(root,'foreign.capsule');await createBundle(sender,foreign,archive);
    const receiver=new Store(join(root,'receiver'));
    const {image:previous}=save(receiver,{harness:'qoder',workspace,session,workspaceMode:'none',ref:'work'});
    const objects=()=>readdirSync(join(receiver.root,'objects'),{recursive:true}).sort();
    const before=objects();
    const into=join(root,'rejected');
    const profile=join(root,'profile');mkdirSync(join(profile,'projects'),{recursive:true});
    const env={...gitEnvironment(root,'missing'),QODER_CONFIG_DIR:profile};
    const checkRejection=(input:string,target:string[],destination=into,reason='Qoder resume requires an admitted')=>{
      const rejected=run(['load',input,...target,'--into',destination,'--ref','work','--store',receiver.root],workspace,env);
      expect(rejected.status).toBe(1);
      expect(rejected.stderr).toContain(reason);
      expect(existsSync(destination)).toBe(false);
      expect(receiver.readRef('work')).toBe(previous);
      expect(objects()).toEqual(before);
      expect(readdirSync(receiver.root).filter(name=>name.startsWith('.capsule-admit-'))).toEqual([]);
      expect(readFileSync(session)).toEqual(original);
    };
    checkRejection(archive,['--to','qoder']);
    const synced=run(['migrate',foreign,'--store',sender.root,'--to',receiver.root,'--target','qoder','--into',into,'--ref','work'],workspace,env);
    expect(synced.status).toBe(1);
    expect(synced.stderr).toContain('Qoder resume requires an admitted');
    expect(receiver.readRef('work')).toBe(previous);
    expect(objects()).toEqual(before);
    expect(existsSync(into)).toBe(false);
    checkRejection(archive,[]);
    const secondId='00000000-0000-4000-8000-000000000009',secondSession=join(root,secondId+'.jsonl');
    writeJsonRows(secondSession,sourceNative('qoder',workspace).map(row=>({...row,sessionId:secondId})));
    const {image:collectionId}=saveCollection(sender,[session,secondSession].map((session,index)=>({
      options:{harness:'qoder' as const,workspace,session,workspaceMode:'none' as const},title:'Session '+index,updatedAtMs:index})));
    const collection=sender.collection(collectionId)!;
    const last=collection.members.at(-1)!;
    const second=sender.putJson({...sender.image(last.image),platform:sender.image(foreign).platform});
    const withForeign=sender.putJson({...collection,members:[collection.members[0],{...last,image:second}]});
    const group=join(root,'mixed-platform.capsule');await createBundle(sender,withForeign,group);
    checkRejection(group,['--to','qoder']);

    const compatible=join(root,'compatible.capsule');await createBundle(sender,image,compatible);
    const tooLong=join(root,'x'.repeat(181-join(root,'workspace').length-1));
    checkRejection(compatible,['--to','qoder'],tooLong,'requires a short absolute project path');
    const deniedGrab=run(['grab',archive,'--to','qoder','--store',receiver.root],workspace,env);
    expect(deniedGrab.status).toBe(1);
    expect(deniedGrab.stderr).toContain('Qoder resume requires an admitted');
    expect(receiver.readRef('work')).toBe(previous);
    expect(objects()).toEqual(before);
    const project=join(root,'grab-project');mkdirSync(project);
    const grabbed=success(['grab',compatible,'--to','qoder','--store',receiver.root],project,env);
    expect(grabbed.restored).toMatchObject({harness:'qoder',workspace:project});
    expect(existsSync(grabbed.restored.session)).toBe(true);
    const loaded=success(['load',compatible,'--to','qoder','--into',into,'--ref','work','--store',receiver.root],workspace,env);
    expect(loaded.restored.harness).toBe('qoder');
    expect(receiver.readRef('work')).toBe(image);
  }finally{rmSync(root,{recursive:true,force:true});}
});

if(appleSilicon)test('RC-009 Mac Qoder restores all or selected members of a same-platform collection',async()=>{
  const root=fresh();
  try{
    const workspace=join(root,'project');mkdirSync(workspace);
    writeFileSync(join(workspace,'draft.txt'),'synthetic workspace\n');
    const sender=new Store(join(root,'sender'));
    const source=[qoderFixtureId,'00000000-0000-4000-8000-000000000009'].map((sessionId,index)=>{
      const session=join(root,sessionId+'.jsonl');
      writeJsonRows(session,sourceNative('qoder',workspace).map(row=>({...row,sessionId})));
      return {options:{harness:'qoder' as const,session,workspace,workspaceMode:'all' as const},title:`Session ${index+1}`,updatedAtMs:index};
    });
    const collection=saveCollection(sender,source);
    const archive=join(root,'two-sessions.capsule');await createBundle(sender,collection.image,archive);
    const receiver=join(root,'receiver'),env={...gitEnvironment(root,'missing'),QODER_CONFIG_DIR:join(root,'qoder')};
    const args=['load',archive,'--to','qoder','--store',receiver];
    const into=join(root,'all-sessions');
    const all=success([...args,'--into',into,'--ref','all'],workspace,env);
    expect(all.sessionCount).toBe(2);
    expect(all.restored.every((item:{harness:string;workspace:string;session:string})=>
      item.harness==='qoder'&&item.workspace===join(into,'workspace')&&existsSync(item.session))).toBe(true);
    expect(new Set(all.restored.map((item:{sessionId:string})=>item.sessionId)).size).toBe(2);
    expect(readFileSync(join(into,'workspace','draft.txt'),'utf8')).toBe('synthetic workspace\n');
    expect(new Store(receiver).readRef('all')).toBe(collection.image);
    expect(readdirSync(receiver).filter(name=>name.startsWith('.capsule-admit-'))).toEqual([]);

    const selected=success([...args,'--into',join(root,'one-session'),'--ref','selected','--pick','1'],workspace,env);
    expect(selected.sessionCount).toBe(1);
    expect(selected.restored[0].harness).toBe('qoder');
    expect(readFileSync(join(selected.restored[0].workspace,'draft.txt'),'utf8')).toBe('synthetic workspace\n');
    expect(new Store(receiver).readRef('selected')).toBe(collection.image);
    expect(readdirSync(receiver).filter(name=>name.startsWith('.capsule-admit-'))).toEqual([]);

    const storedOutput=join(root,'stored');
    const stored=success(['load','selected','--to','qoder','--store',receiver,'--into',storedOutput],workspace,env);
    expect(stored.sessionCount).toBe(2);
    expect(stored.restored.every((item:{workspace:string;session:string})=>
      item.workspace===join(storedOutput,'workspace')&&existsSync(item.session))).toBe(true);
  }finally{rmSync(root,{recursive:true,force:true});}
});

for(const target of restorableHarnesses.filter(host=>host!=='codex'&&(host!=='qoder'||process.platform==='linux'||appleSilicon))){
  test('RC-003 Codex JS shell and chunk frames appear only in the '+target+' native tool lane',()=>{
    const dir=fresh();
    try {
      const cwd=join(dir,'project');
      const answer=writeComplexRollout(dir,cwd);
      const store=new Store(join(dir,'store'));
      const {image}=save(store,{harness:'codex',workspace:cwd,session:join(dir,'rollout-deepseek-fixture.jsonl')});
      const restored=load(store,image,join(dir,'receiver'),target,target==='t3code'?{t3Provider:'claude'}:{});
      const native=target==='t3code'?'claude':target;
      expect(restored.harness).toBe(native);
      const surface=nativeSurface(native,rowsFromFile(restored.session));
      expect(surface.conversation.filter(m=>m.role==='assistant').map(m=>m.text))
        .toEqual(['我先查看控制台状态。',answer,'没有运行测试。']);
      if(target==='pi-roam'){
        expect(readFileSync(restored.session,'utf8')).not.toMatch(/console-online|verified-path|toolCall|toolResult/);
        return;
      }
      const shells=surface.calls.filter(c=>c.name===(native==='claude'||native==='qoder'?'Bash':'bash'));
      expect(shells).toHaveLength(2);
      const results=shells.map(c=>surface.results.find(r=>r.id===c.id)?.text);
      expect(results).toEqual(['console-online\nlocal-status-ok\n','verified-path']);
    }finally{rmSync(dir,{recursive:true,force:true});}
  },10000);
}

if(process.platform==='linux'||appleSilicon)test('RC-003 Qoder retains output when a Codex script cannot be split',()=>{
  const root=fresh();
  try{
    const cwd=join(root,'project');writeComplexRollout(root,cwd);
    const session=join(root,'rollout-unattributed.jsonl');
    const raw=[...rowsFromFile(join(root,'rollout-deepseek-fixture.jsonl'))],output='Unframed output from two fixture calls.\nKeep both lines.';
    const script=raw.find(row=>row.payload?.call_id==='shell-probe'&&row.payload.type==='custom_tool_call');
    const result=raw.find(row=>row.payload?.call_id==='shell-probe'&&row.payload.type==='custom_tool_call_output');
    expect(script).toBeDefined();expect(result).toBeDefined();
    script.payload.input='text(await tools.exec_command({cmd:"pwd"})); text(await tools.exec_command({cmd:"pwd"}));';
    result.payload.output=output;
    writeJsonRows(session,raw);
    const store=new Store(join(root,'store'));
    const {image}=save(store,{harness:'codex',workspace:cwd,session});
    const restored=load(store,image,join(root,'receiver'),'qoder');
    const rows=[...rowsFromFile(restored.session)];
    const calls=rows.flatMap(row=>row.message?.content??[]).filter(block=>block.type==='tool_use');
    const archived=calls.filter(call=>call.name==='capsule_history_exec');
    expect(archived).toHaveLength(1);
    const paired=rows.flatMap(row=>row.message?.content??[]).find(block=>block.type==='tool_result'&&block.tool_use_id===archived[0].id);
    expect(paired).toMatchObject({is_error:false,content:[{type:'text',text:output}]});
    expect(calls.filter(call=>call.name==='Bash')).toHaveLength(1);
  }finally{rmSync(root,{recursive:true,force:true});}
});

if(process.platform==='linux'||appleSilicon)test('RC-003 Qoder preserves each exit status in a paired Codex shell batch',()=>{
  const root=fresh();
  try{
    const cwd=join(root,'project');writeComplexRollout(root,cwd);
    const raw=[...rowsFromFile(join(root,'rollout-deepseek-fixture.jsonl'))];
    const script=raw.find(row=>row.payload?.call_id==='shell-probe'&&row.payload.type==='custom_tool_call')!;
    const result=raw.find(row=>row.payload?.call_id==='shell-probe'&&row.payload.type==='custom_tool_call_output')!;
    const outputs=['First command succeeded.','Process exited with code 3\nSecond command failed.'];
    script.payload.input='text(await tools.exec_command({cmd:"pwd"})); text(await tools.exec_command({cmd:"false"}));';
    result.payload.output='Script completed\nOutput:\n'+JSON.stringify(outputs.map((output,i)=>({chunk_id:'fixture-'+i,output,exit_code:i?3:0})));
    const session=join(root,'rollout-mixed-status.jsonl');writeJsonRows(session,raw);
    const store=new Store(join(root,'store'));
    const {image}=save(store,{harness:'codex',workspace:cwd,session});
    const source=store.image(image).view.messages.map(object=>store.json(object));
    expect(source).toContainEqual(expect.objectContaining({toolCallId:'shell-probe',isError:true}));
    const restored=load(store,image,join(root,'receiver'),'qoder');
    const rows=[...rowsFromFile(restored.session)];
    const calls=rows.find(row=>row.message?.stop_reason==='tool_use'&&row.message.content.filter((block:{type:string})=>block.type==='tool_use').length===2);
    expect(calls).toBeDefined();
    const shell=calls!.message.content.filter((block:{type:string})=>block.type==='tool_use');
    expect(shell.map((block:{name:string;input:{command:string}})=>[block.name,block.input.command])).toEqual([['Bash','pwd'],['Bash','false']]);
    const results=rows.flatMap(row=>row.message?.content??[]).filter(block=>block.type==='tool_result');
    for(const [i,call] of shell.entries())expect(results.find(block=>block.tool_use_id===call.id))
      .toEqual({type:'tool_result',tool_use_id:call.id,is_error:i===1,content:outputs[i]});
    expect(restored.changes).toContain('The outer Codex tool result was marked as an error; the paired commands use their recorded exit statuses.');
  }finally{rmSync(root,{recursive:true,force:true});}
});

// Each newly registered reader must handle the same project without inspecting
// business files. Poisoned Git metadata also detects accidental Git traversal.
for(const host of registeredHarnesses){
  test('RC-001/007 '+host+' in-place move leaves unreadable workspace and unavailable Git untouched',()=>{
    const root=fresh(),project=join(root,'project'),blocked=join(project,'business');
    try{
      const env:NodeJS.ProcessEnv=gitEnvironment(root,'missing');
      mkdirSync(blocked,{recursive:true});
      writeFileSync(join(blocked,'data.bin'),'private fixture');
      writeFileSync(join(project,'.git'),'gitdir: missing-fixture-git-dir\n');
      chmodSync(blocked,0);
      const args=host==='t3code'?[]:['--session',writeNativeFixture(host,root,project)];
      if(host==='t3code'){t3Input(root,project);env.T3CODE_HOME=join(root,'profile');}
      const restored=success(['move',...args,'--harness',host,'--to','pi'],project,env).restored;
      const store=new Store(join(root,'home','.capsule','store'));
      const image=store.image(restored.image);
      expect([image.harness,image.workspaceMode,restored.workspace]).toEqual([host,'none',project]);
      expect(store.json<{entries:unknown[]}>(image.workspace).entries).toEqual([]);
      expect(existsSync(restored.session)).toBe(true);
    }finally{if(existsSync(blocked))chmodSync(blocked,0o700);rmSync(root,{recursive:true,force:true});}
  },15000);
}

for(const mode of ['missing','ownership','no-global-config'] as const){
  test('RC-007 '+mode+' preserves project discovery, in-place handoff and checkout data',()=>{
    const root=fresh(),project=join(root,'project');
    try{
      const env=gitEnvironment(root,mode);
      const home=join(root,'home');
      mkdirSync(project);
      execFileSync('git',['init','-q','--template=',project],{env:{...process.env,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'}});
      writeFileSync(join(project,'.gitignore'),'private-draft.txt\n');
      writeFileSync(join(project,'private-draft.txt'),'Local draft that must stay on this device.');
      const state=join(home,'.codex','sessions','2000','01','01');
      mkdirSync(state,{recursive:true});
      const rows=paginatedRollout(project);
      writeJsonRows(join(state,'rollout-git-fixture.jsonl'),rows);
      expect(success(['sessions'],project,env).sessions.filter((s:any)=>s.status==='ready')).toHaveLength(1);
      expect(success(['doctor'],project,env).store.valid).toBe(true);
      const {image}=success(['save','-t','checkpoint','--workspace','none'],project,env);
      const saved=new Store(join(home,'.capsule','store')).image(image);
      expect(saved.workspaceMode).toBe('none');
      expect(success(['load',image,'--to','pi','--here'],project,env).workspace).toBe(project);
      const ejected=success(['move','--harness','codex','--to','pi'],project,env);
      expect(ejected.restored.workspace).toBe(project);
      if(mode==='no-global-config'){
        const packed=success(['save','-t','full','-w','all','--harness','codex'],project,env);
        expect(packed.image).toBeTruthy();
        const restored=load(new Store(join(home,'.capsule','store')),packed.image,join(root,'restored'),'codex');
        expect(existsSync(join(restored.workspace,'private-draft.txt'))).toBe(false);
      }else{
        for(const args of [['save','-t','full','-w','all','--harness','codex'],['plan']]){
          const rejected=run(args,project,env);
          expect(rejected.status).toBe(1);
          expect(JSON.parse(rejected.stderr).error).toMatch(/Git/);
        }
        expect(new Store(join(home,'.capsule','store')).readRef('full')).toBeNull();
      }
      expect(readFileSync(join(project,'private-draft.txt'),'utf8')).toContain('must stay');
    }finally{rmSync(root,{recursive:true,force:true});}
  },20000);
}

test('RC-005 rematerializes every paginated item and selects the receiver provider',()=>{
  const root=fresh();
  try{
    const project=join(root,'project'),home=join(root,'home'),codex=join(home,'.codex');
    mkdirSync(codex,{recursive:true});mkdirSync(project);
    writeFileSync(join(codex,'config.toml'),customReceiverConfig);
    const env={...process.env,HOME:home,CODEX_HOME:codex,CAPSULE_HOME:join(home,'.capsule')};
    const rows=paginatedRollout(project), session=join(root,'rollout.jsonl');writeJsonRows(session,rows);
    const {image}=success(['save','-w','all','--harness','codex','--session',session],project,env);
    const restored=success(['load',image,'--to','codex','--here'],project,env);
    const output=[...rowsFromFile(restored.session)].map(r=>r.payload as any);
    expect(output[0]).toMatchObject({model_provider:'vault-provider',history_mode:'legacy',source:'cli'});
    expect(output.filter(r=>r.type==='user_message').map(r=>r.message)).toEqual(turns.map(p=>p[0]));
    expect(output.filter(r=>r.type==='agent_message').map(r=>r.message)).toEqual(turns.map(p=>p[1]));
    if(process.env.CAPSULE_CORPUS_NATIVE==='1'){
      const binary=process.env.CAPSULE_CODEX_BIN;
      if(!binary)throw new Error('Set CAPSULE_CODEX_BIN to the official Codex app-server executable for RC-005.');
      const reader=join(import.meta.dir,'regression-corpus/RC-005-codex-custom-provider-and-paginated-history/read-history.py');
      const host=spawnSync('python3',[reader,binary,restored.sessionId,project,JSON.stringify(turns)],{env,encoding:'utf8',timeout:30000});
      expect(host.status,host.stderr||host.error?.message).toBe(0);
      expect(JSON.parse(host.stdout)).toMatchObject({sidebar:true,turns:3,pages:3,nativeHistory:'turn-pages',resumed:true});
      console.info('RC-005 official app-server:',host.stdout.trim());
    }
  }finally{rmSync(root,{recursive:true,force:true});}
},40000);

test('RC-008 a case-only rename keeps the sole image reachable through the original ref file',()=>{
  const root=fresh(),project=join(root,'project');
  try{
    mkdirSync(project);
    const env=gitEnvironment(root,'no-global-config');
    const session=writeNativeFixture('codex',root,project);
    const saved=success(['save','--harness','codex','--session',session,'--dir',project,'-w','none','-t','Demo'],project,env);
    const before=statSync(saved.savedPath);
    const original=success(['store','fsck'],project,env);
    expect(success(['image','rename','Demo','demo','-f'],project,env).overwritten).toBe(false);
    const check=success(['store','fsck'],project,env);
    expect(check.valid).toBe(true);
    expect(check.refs).toEqual({demo:saved.image});
    expect(check.unreferenced).toBe(original.unreferenced);
    // Also catch copy-and-unlink on case-sensitive Linux runners.
    const lower=join(env.CAPSULE_HOME,'store','refs','demo');
    expect(statSync(lower).ino).toBe(before.ino);
    expect(success(['image','rename','demo','Demo'],project,env).overwritten).toBe(false);
    expect(success(['store','fsck'],project,env).refs).toEqual({Demo:saved.image});
    if(!existsSync(lower)){
      // Same spelling modulo case and even the same image ID, but two files.
      writeFileSync(lower,saved.image+'\n',{flag:'wx'});
      expect(run(['image','rename','Demo','demo'],project,env).status).toBe(1);
      expect(success(['store','fsck'],project,env).refs).toEqual({Demo:saved.image,demo:saved.image});
      expect(success(['image','rename','Demo','demo','-f'],project,env).overwritten).toBe(true);
    }
  }finally{rmSync(root,{recursive:true,force:true});}
});

if(process.platform==='linux'||appleSilicon)test('cap load imports a Claude archive into Qoder without modifying the current profile',()=>{
  const root=fresh();
  try{
    const workspace=join(root,'project'),profile=join(root,'current-qoder'),store=join(root,'sender');
    mkdirSync(workspace);mkdirSync(profile);
    const sentinel=join(profile,'keep.txt');writeFileSync(sentinel,'unmodified profile');
    writeFileSync(join(workspace,'working.txt'),'retained work');
    const session=writeNativeFixture('claude',root,workspace),original=readFileSync(session);
    const env={...gitEnvironment(root,'missing'),QODER_CONFIG_DIR:profile};
    const archive=join(root,'claude.capsule'),into=join(root,'received');
    success(['save','--harness','claude','--session',session,'--store',store,'-w','all','-s','none','-o',archive],workspace,env);
    const receiver=['load',archive,'--store',join(root,'receiver'),'--to','qoder'];
    const native=success([...receiver,'--into',into],workspace,env);
    expect(native).toMatchObject({harness:'qoder',source:{harness:'claude'},qoderHome:join(into,'state','qoder')});
    expect(native.resume).toContain('--resume '+native.sessionId);
    expect([...rowsFromFile(native.session)].at(-1)?.message.content[0].text).toBe(finalAnswer);
    expect(readFileSync(join(native.workspace,'working.txt'),'utf8')).toBe('retained work');
    expect(readFileSync(sentinel,'utf8')).toBe('unmodified profile');
    expect(existsSync(join(profile,'projects'))).toBe(false);
    expect(readFileSync(session)).toEqual(original);
    expect(run([...receiver,'--into',into],workspace,env).stderr).toContain('Destination already exists');
    const bound=success([...receiver,'--here'],workspace,env);
    expect(bound).toMatchObject({harness:'qoder',workspace,qoderHome:join(bound.directory,'state','qoder')});
    const moved=success(['move','--image',native.image,'--store',join(root,'receiver'),'--to','qoder','--into',join(root,'moved')],workspace,env);
    expect(moved.restored.harness).toBe('qoder');
    expect(readFileSync(join(moved.restored.workspace,'working.txt'),'utf8')).toBe('retained work');
    expect(existsSync(join(profile,'projects'))).toBe(false);
  }finally{rmSync(root,{recursive:true,force:true});}
},25000);

test('RC-009 Qoder capture rejects overlap with either configured or default profile roots',()=>{
  const root=fresh();
  try{
    const workspace=join(root,'project'),active=join(root,'active'),homeSession=join(root,'home-session');
    const env={...gitEnvironment(root,'missing'),QODER_CONFIG_DIR:active},fallback=join(env.HOME,'.qoder');
    for(const dir of [workspace,active,fallback,homeSession])mkdirSync(dir,{recursive:true});
    const session=writeNativeFixture('qoder',root,workspace),insideHome=writeNativeFixture('qoder',homeSession,env.HOME);
    const store=new Store(join(root,'store'));
    const original=save(store,{harness:'qoder',session,workspace,workspaceMode:'none',ref:'work'}).image;
    const objects=()=>readdirSync(join(store.root,'objects'),{recursive:true}).sort(),before=objects();
    const args=['save','--harness','qoder','--store',store.root,'--ref','work','-w','all','-s','local'];
    for(const [cwd,transcript,flags] of [
      [workspace,session,['--resources',active]],
      [workspace,session,['--resources',fallback]],
      [env.HOME,insideHome,[]],
    ] as const){
      const denied=run([...args,'--session',transcript,...flags],cwd,env);
      expect(denied.status,denied.stderr).toBe(1);
      expect(denied.stderr).toContain('Keep the Qoder CLI profile outside captured workspace and resource directories');
      expect(store.readRef('work')).toBe(original);expect(objects()).toEqual(before);
    }
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('Qoder CLI lists and exports a closed conversation without exporting profile state or running its tools',()=>{
  const root=fresh();
  try{
    const workspace=join(root,'project'),profile=join(root,'qoder-profile'),bucket=join(profile,'projects','fixture'),store=join(root,'store');
    mkdirSync(workspace);mkdirSync(bucket,{recursive:true});
    const source=join(bucket,qoderFixtureId+'.jsonl'),rows=sourceNative('qoder',workspace);
    rows[0].businessIdentity={profile:'fixture-profile-should-stay-local'};
    const attachment='00000000-0000-4000-8002-000000000097';
    rows[1].parentUuid=attachment;
    rows.splice(1,0,{type:'attachment',cwd:workspace,entrypoint:'cli',version:'1.2.5',isSidechain:false,sessionId:qoderFixtureId,
      uuid:attachment,parentUuid:rows[0].uuid,attachment:{type:'environment',text:'fixture-environment-should-stay-local'}});
    writeJsonRows(source,rows);
    const sidecar=join(bucket,qoderFixtureId,'state.json');
    mkdirSync(join(bucket,qoderFixtureId));
    writeFileSync(sidecar,'{"fixture":"fixture-sidecar-should-stay-local"}');
    const capturedArtifact=join(workspace,'current.txt');
    writeFileSync(capturedArtifact,'workspace file\n');
    const before=[readFileSync(source),readFileSync(sidecar)];
    const env={...gitEnvironment(root,'missing'),QODER_CONFIG_DIR:profile};
    const listed=success(['sessions','--harness','qoder'],workspace,env);
    expect(listed.sessions).toHaveLength(1);
    expect(listed.sessions[0]).toMatchObject({id:qoderFixtureId,harness:'qoder',status:'ready'});
    const archive=join(root,'example.capsule');
    const saved=success(['save','1','--harness','qoder','--store',store,'-t','original','-w','all','-s','none','-o',archive],workspace,env);
    const out=success(['load',archive,'--store',join(root,'peer'),'--to','pi','--into',join(root,'restored'),'--isolated-state'],workspace,env);
    expect(readFileSync(join(out.workspace,'current.txt'),'utf8')).toBe('workspace file\n');
    expect(existsSync(join(out.workspace,'console.txt'))).toBe(false);
    const surface=nativeSurface('pi',rowsFromFile(out.session));
    expect(surface.conversation.at(-1)).toEqual({role:'assistant',text:finalAnswer});
    expect(surface.calls).toEqual([{id:toolId,name:'write'}]);
    expect(surface.results).toEqual([{id:toolId,text:resultText}]);
    const bundle=readFileSync(archive);
    for(const text of ['fixture-profile-should-stay-local','fixture-environment-should-stay-local','fixture-sidecar-should-stay-local'])
      expect(bundle.includes(Buffer.from(text))).toBe(false);
    expect([readFileSync(source),readFileSync(sidecar)]).toEqual(before);
    const reduced=success(['save','--from','original','--store',store,'--share','-t','share'],workspace,env);
    const shareStore=new Store(store),share=shareStore.image(reduced.image);
    expect(share.workspaceMode).toBe('none');
    expect(share.content?.chat).toBe('text');
    const shared=JSON.stringify(share.view.messages.map(object=>shareStore.json(object)));
    expect(shared).toContain(finalAnswer);
    expect(shared).not.toContain(qoderFixtureId);
    expect(shared).not.toContain('toolCall');
    const embeddedProfile=join(workspace,'embedded-qoder-profile');
    mkdirSync(embeddedProfile);
    const protectedProfile=run(['save','--harness','qoder','--session',source,'--store',store,'-t','nested','-w','all'],
      workspace,{...env,QODER_CONFIG_DIR:embeddedProfile});
    expect(protectedProfile.status).toBe(1);
    expect(protectedProfile.stderr).toContain('Keep the Qoder CLI profile outside captured workspace and resource directories');
    expect(new Store(store).readRef('nested')).toBeNull();
    const target=join(root,'qoder receiver');
    const loadQoder=['load',archive,'--store',join(root,'qoder-peer'),'--to','qoder','--into',target];
    const mac=process.platform==='darwin'&&process.arch==='arm64';
    if(process.platform==='linux'||mac){
      const native=success(loadQoder,workspace,env);
      expect(native.harness).toBe('qoder');
      expect(native.workspace).toBe(join(target,'workspace'));
      expect(native.qoderHome).toBe(join(target,'state','qoder'));
      expect(native.sessionId).not.toBe(qoderFixtureId);
      expect(native.resume).toContain('qoder --config-dir ');
      expect(native.resume).toContain('--setting-sources user --strict-mcp-config --resume '+native.sessionId);
      expect(readFileSync(join(native.workspace,'current.txt'),'utf8')).toBe('workspace file\n');
      expect(existsSync(join(native.workspace,'console.txt'))).toBe(false);
      expect(run(loadQoder,workspace,env).stderr).toContain('Destination already exists');
    }else{
      expect(run(loadQoder,workspace,env).stderr).toContain('only on Linux');
      expect(existsSync(target)).toBe(false);
    }
    if(process.platform==='linux'||mac){
      const bound=success(['load',archive,'--to','qoder','--here'],workspace,env);
      expect(bound).toMatchObject({harness:'qoder',workspace,qoderHome:join(bound.directory,'state','qoder')});
    }
    if(process.platform==='linux'||mac){
      const moved=success(['move','--session',source,'--harness','qoder','--to','qoder','--into',join(root,'qoder moved')],workspace,env).restored;
      expect(moved).toMatchObject({harness:'qoder',qoderHome:join(moved.directory,'state','qoder')});
    }
    expect([readFileSync(source),readFileSync(sidecar)]).toEqual(before);
    const corruptions=[
      {log:rows.slice(0,4),reason:'no complete turn'},
      {log:[...rows.slice(0,-1),{...rows.at(-1)!,version:'1.2.6'}],reason:'only Qoder CLI 1.2.5 is supported'},
      {log:rows.map(row=>row.type==='user'&&row.humanInput===undefined
        ? {...row,message:{role:'user',content:[{type:'tool_result',tool_use_id:'unmatched',content:resultText}]}}
        : row),reason:'invalid or unpaired tool result'},
    ];
    for(const bad of corruptions){
      writeFileSync(source,bad.log.map(row=>JSON.stringify(row)+'\n').join(''));
      const rejected=run(['save','--harness','qoder','--session',source,'--store',store,'-t','original','-w','none'],workspace,env);
      expect(rejected.status).toBe(1);
      expect(rejected.stderr).toContain(bad.reason);
      expect(new Store(store).readRef('original')).toBe(saved.image);
    }
  }finally{rmSync(root,{recursive:true,force:true});}
},25000);
