import {expect,test} from 'bun:test';
import {antigravityCallerFixture,confirmed,business} from './regression-corpus/RC-006-active-caller-multi-step-probe-and-retry/antigravity.ts';
import {createHash,randomUUID} from 'node:crypto';
import {execFileSync,spawnSync} from 'node:child_process';
import {appendFileSync,existsSync,linkSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,renameSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {Store,canonical} from '../src/store.ts';
import {validateDistributionGraph} from '../src/distribution.ts';
import {saveFromImage} from '../src/save-content.ts';
import {claudeProjectDirectory} from '../src/claude-transcript.ts';
import {codexRecord} from '../src/codex-rollout.ts';
import type {Json,RecordValue} from '../src/types.ts';
import {load} from '../src/image.ts';
import {callerEffects} from '../src/caller-tools.ts';
import {callerTranscriptBytes,inspectCallerTail,writeCallerPrefix} from '../src/caller-checkpoint.ts';
import {registeredHarnesses,getHarnessAdapter} from '../src/harnesses/registry.ts';
import {qoderFixtureId,sourceNative,question,finalAnswer} from './regression-corpus/RC-002-codex-ambient-xml-and-file-mentions/fixture.ts';
const end='Completed business reply';
const meta='Capture this session with Capsule';
const cli=resolve(import.meta.dir,'../src/cli.ts');

for(const source of registeredHarnesses.filter(id=>getHarnessAdapter(id).caller))test('RC-006 '+source+' skill captures only the verified previous native turn',async()=>{
  if(source==='qoder'){
    if(process.platform!=='linux'&&(process.platform!=='darwin'||process.arch!=='arm64'))return;
    const root=realpathSync(mkdtempSync(join(process.env.AGENT_GO_TEST_TMP??tmpdir(),'caller-qoder-')));
    try{
      const workspace=join(root,'workspace'),home=join(root,'home'),profile=join(root,'qoder-profile');
      const capsule=join(home,'.capsule'),pool=join(profile,'projects','fixture');
      mkdirSync(workspace);mkdirSync(pool,{recursive:true});
      writeFileSync(join(workspace,'current-only.txt'),'not a snapshot of the previous turn');
      const session=join(pool,qoderFixtureId+'.jsonl'),template=join(profile,'skills','cap','SKILL.md');
      const closed=sourceNative('qoder',workspace);
      const head={cwd:workspace,version:'1.2.5',entrypoint:'cli',isSidechain:false,sessionId:qoderFixtureId};
      const args=['save','-t','current','--harness','qoder','--allow-active-caller-turn','--caller-id',qoderFixtureId,'-w','none','-s','none','--json'];
      const env={...process.env,HOME:home,CAPSULE_HOME:capsule,QODER_CONFIG_DIR:profile};
      const run=(a:string[]=args,cwd=workspace)=>spawnSync(process.execPath,[cli,...a],{cwd,encoding:'utf8',env});
      function request(text:string,parent:Json,time=new Date().toISOString()):[RecordValue,RecordValue]{
        const uuid=randomUUID(),promptId=randomUUID();
        return [{...head,type:'user',uuid,parentUuid:parent,promptId,requestSetId:randomUUID(),timestamp:time,
          humanInput:{text,mode:'prompt'},origin:{kind:'human'},
          message:{role:'user',content:'<command-message>cap</command-message>\n<command-name>/cap</command-name>\n'}},
        {...head,type:'user',uuid:randomUUID(),parentUuid:uuid,promptId,timestamp:time,isMeta:true,origin:{kind:'human'},
          invokedSkill:{name:'cap',path:template},message:{role:'user',content:[
            ' -w none -s none --json',
            ' --observe-workspace -w MODE -s SKILLS --json',
            ' --observe-workspace -w MODE -s SKILLS --to TARGET --into ../NEW-DIR --isolated-state --json',
            ' -w none -s none --to TARGET --into ../NEW-DIR --isolated-state --json',
          ].map(command=>'fixture-only host body --caller-id '+qoderFixtureId+command).join('\n')}}];
      }
      function finish(parent:Json):RecordValue{
        return {...head,type:'assistant',uuid:randomUUID(),parentUuid:parent,timestamp:new Date().toISOString(),
          message:{role:'assistant',stop_reason:'end_turn',content:[{type:'text',text:'trailing admin response'}]}};
      }
      const admin=request('/cap images',closed.at(-1)!.uuid),adminReply=finish(admin.at(-1)!.uuid);
      const preceding=[...closed,...admin,adminReply];
      const active=request('/cap save',adminReply.uuid);
      const put=(rows:RecordValue[])=>{
        const contents=rows.map(row=>JSON.stringify(row)+'\n').join('');writeFileSync(session,contents);return contents;
      };
      const thinking:RecordValue={...finish(active[1].uuid),message:{role:'assistant',stop_reason:null,content:[{type:'thinking',thinking:'pending reasoning'}]}};
      put([...preceding,...active,thinking]);
      const withoutDispatch=run();
      expect(withoutDispatch.status).toBe(1);
      expect(withoutDispatch.stderr).toContain('dispatch');
      expect(existsSync(join(capsule,'store','refs','current'))).toBe(false);
      expect(existsSync(join(capsule,'store','objects'))).toBe(false);
      function dispatch(parent:Json,commandArgs:string[]):RecordValue{
        const command=JSON.stringify(join(capsule,'bin','cap'))+' '+commandArgs.join(' ');
        return {...finish(parent),message:{role:'assistant',stop_reason:'tool_use',
          content:[{type:'tool_use',id:'own_bash',name:'Bash',input:{command}}]}};
      }
      const pending=dispatch(thinking.uuid,args),dispatchLine=JSON.stringify(pending)+'\n';
      const original=put([...preceding,...active,thinking])+dispatchLine;
      const writer=Bun.spawn([process.execPath,'-e',
        "await Bun.sleep(65); require('node:fs').appendFileSync(process.argv[1],process.argv[2])",session,dispatchLine],
        {cwd:workspace,env,stdout:'ignore',stderr:'pipe'});
      const success=run();
      expect(await writer.exited).toBe(0);
      expect(success.status,success.stderr).toBe(0);
      const receipt=JSON.parse(success.stdout),store=new Store(join(capsule,'store')),image=store.image(receipt.image);
      expect(receipt.source).toMatchObject({session,workspace});
      expect(image.workspaceMode).toBe('none');
      expect(image.resources).toBeUndefined();
      expect(store.json(image.workspace)).toEqual({kind:'tree',entries:[]});
      expect(store.json(image.view.header)).toMatchObject({capsuleQoder:{boundary:'completed-prefix'}});
      const native=image.native.flatMap(object=>readFileSync(store.objectPath(object),'utf8').trimEnd().split('\n').map(line=>JSON.parse(line)));
      expect(native.map(row=>row.uuid)).toEqual(closed.map(row=>row.uuid));
      expect(JSON.stringify(native)).toContain(finalAnswer);
      const view=image.view.messages.map(object=>store.json(object));
      expect(JSON.stringify(view)).not.toMatch(/\/cap|fixture-only host body|trailing admin response|current-only\.txt/);
      expect(readFileSync(session,'utf8')).toBe(original);
      const currentRef=store.readRef('current');
      function fail(result:ReturnType<typeof run>,reason:RegExp){
        expect(result.status).toBe(1);expect(result.stderr).toMatch(reason);
        expect(store.readRef('current')).toBe(currentRef);
      }
      const without=args.filter(a=>a!=='--caller-id'&&a!==qoderFixtureId);
      fail(run(without),/session UUID/);
      fail(run(args.map(a=>a===qoderFixtureId?'${QODER_SESSION_ID}':a)),/session UUID/);
      fail(run(args.map(a=>a===qoderFixtureId?randomUUID():a)),/locate the caller/);
      fail(run(args,root),/current workspace/);
      const withFiles=[...args];withFiles[withFiles.indexOf('-w')+1]='all';
      fail(run(withFiles),/local save -w none -s none/);
      fail(run(['move','--to','pi','--harness','qoder','--allow-active-caller-turn','--caller-id',qoderFixtureId,'--json']),/fresh isolated sibling directory/);
      const duplicate=join(profile,'projects','duplicate');mkdirSync(duplicate);
      writeFileSync(join(duplicate,qoderFixtureId+'.jsonl'),original);
      fail(run(),/multiple candidates/);
      rmSync(duplicate,{recursive:true});
      for(const [rows,reason] of [
        [[...preceding,...request('/cap sessions',adminReply.uuid)],/no open native/],
        [[...preceding,active[0]],/not yet recorded/],
        [[...preceding,active[0],{...active[1],promptId:randomUUID()}],/ambiguous host-injected/],
        [[...preceding,active[0],{...active[1],invokedSkill:{name:'cap',path:join(root,'unbound','SKILL.md')}}],/stale, ambiguous/],
        [[...preceding,...request('/cap save',adminReply.uuid,'2000-01-01T00:00:00Z')],/stale, ambiguous/],
        [[...preceding,...active,finish(active[1].uuid)],/no open native/],
        [[...preceding,...active,thinking,{...pending,message:{...(pending.message as RecordValue),content:[{type:'tool_use',
          id:'own_bash',name:'Bash',input:{command:JSON.stringify(join(capsule,'bin','cap'))+' '+args.join(' '),cwd:[]}}]}}],/dispatch is stale, ambiguous/],
        [[...preceding,...active,{...finish(active[1].uuid),message:{role:'assistant',stop_reason:'tool_use',
          content:[{type:'tool_use',id:'recorded_old_call',name:'Bash',input:{command:'cap save'}}]}}],/stale, ambiguous/],
        [[...preceding,...active,thinking,pending,{...head,type:'user',uuid:randomUUID(),parentUuid:pending.uuid,
          timestamp:new Date().toISOString(),message:{role:'user',content:[{type:'tool_result',tool_use_id:'own_bash',content:'already finished'}]}}],/stale, ambiguous/],
        [request('/cap save',null),/preceding completed business turn/],
      ] as [RecordValue[],RegExp][]){
        put(rows);fail(run(),reason);
      }
      put([...preceding,...active,finish(active[1].uuid)]);
      const standalone=run(['save','-t','external','--harness','qoder','--session',session,'-w','none','-s','none','--json']);
      expect(standalone.status,standalone.stderr).toBe(0);
      expect(readFileSync(join(workspace,'current-only.txt'),'utf8')).toBe('not a snapshot of the previous turn');
      const observe=['save','--harness','qoder','--allow-active-caller-turn','--caller-id',qoderFixtureId,'--observe-workspace','-w','all','-s','local','--json'];
      writeFileSync(join(workspace,'console.txt'),'referenced working file');
      const localSkill=join(workspace,'.qoder','skills','example');mkdirSync(localSkill,{recursive:true});
      writeFileSync(join(localSkill,'SKILL.md'),'---\nname: example\ndescription: Fixture.\n---\nLocal skill\n');
      const initialRefs=readdirSync(join(store.root,'refs')).sort();
      put([...preceding,...active]);
      fail(run(observe),/explicit \/cap save observed/);
      expect(readdirSync(join(store.root,'refs')).sort()).toEqual(initialRefs);
      const observedRows=request('/cap save observed',adminReply.uuid);
      const observedPrefix=put([...preceding,...observedRows]);
      const delayedDispatch=JSON.stringify(dispatch(observedRows[1].uuid,observe))+'\n';
      const openObserved=observedPrefix+delayedDispatch;
      const observeAtDispatch=`
        import {appendFileSync,writeFileSync} from 'node:fs';
        import {join} from 'node:path';
        import {save} from ${JSON.stringify(resolve(import.meta.dir,'../src/image.ts'))};
        import {Store} from ${JSON.stringify(resolve(import.meta.dir,'../src/store.ts'))};
        import {progressChannel} from ${JSON.stringify(resolve(import.meta.dir,'../src/progress.ts'))};
        const {workspace,session,dir,callerId,args,delayedDispatch,drift}=JSON.parse(process.env.CAPSULE_TEST_OBSERVATION);
        const wait=Atomics.wait;
        let appended=false;
        // Append at the real dispatch wait rather than racing a timer.
        Atomics.wait=(...args)=>{
          if(args[3]!==20)return wait(...args);
          Atomics.wait=wait;
          appendFileSync(session,delayedDispatch);appended=true;
          return 'timed-out';
        };
        progressChannel.subscribe(event=>{
          if(event?.stage==='verify' && drift==='workspace')writeFileSync(join(workspace,'current-only.txt'),'changed while reading');
          if(event?.stage==='verify' && drift==='session')appendFileSync(session,'\\n');
        });
        try{
          const captured=save(new Store(dir),{harness:'qoder',session,workspace,workspaceMode:'all',observeWorkspace:true,
            activeCaller:{id:callerId,nativeCwd:workspace,workspace,args},newRef:true,ref:'observed-checkpoint',
            content:{chat:'full',skills:'local',paths:'keep'}});
          if(!appended)throw new Error('The caller did not wait for the dispatch');
          console.log(JSON.stringify(captured));
        }catch(error){console.error(error.message);process.exitCode=1;}
      `;
      const deferredObservation=(drift?:'workspace'|'session')=>{
        writeFileSync(session,observedPrefix);
        return spawnSync(process.execPath,['-e',observeAtDispatch],{cwd:workspace,encoding:'utf8',env:{...env,
          CAPSULE_TEST_OBSERVATION:JSON.stringify({workspace,session,dir:store.root,callerId:qoderFixtureId,args:observe,delayedDispatch,drift})}});
      };
      fail(deferredObservation('workspace'),/Workspace changed during Qoder observation/);
      writeFileSync(join(workspace,'current-only.txt'),'not a snapshot of the previous turn');
      fail(deferredObservation('session'),/Session changed during capture/);
      expect(readdirSync(join(store.root,'refs')).sort()).toEqual(initialRefs);
      const captured=deferredObservation();expect(captured.status,captured.stderr).toBe(0);
      const observation=JSON.parse(captured.stdout),observedImage=store.image(observation.image);
      expect(observedImage.workspaceMode).toBe('all');
      expect(store.json(observedImage.view.header)).toMatchObject({capsuleQoder:{boundary:'observed-workspace'}});
      expect(observedImage.notes.some(note=>note.includes('not a same-turn snapshot'))).toBe(true);
      expect(observedImage.native).toEqual(image.native);
      expect(observedImage.resources).toBeDefined();
      expect(validateDistributionGraph(store,observation.image).has(observation.image)).toBe(true);
      const storedBeforeFork=readdirSync(join(store.root,'objects'),{recursive:true}).sort();
      fail(run(['fork',observation.image,'--ref','current','--json']),/Cannot fork an observed Qoder archive/);
      expect(readdirSync(join(store.root,'objects'),{recursive:true}).sort()).toEqual(storedBeforeFork);
      const restored=load(store,observation.image,join(root,'observed-restore'),'qoder');
      expect(readFileSync(join(restored.workspace,'current-only.txt'),'utf8')).toBe('not a snapshot of the previous turn');
      expect(readFileSync(join(restored.resources!,'skills','example','SKILL.md'),'utf8')).toContain('Local skill');
      expect(readFileSync(session,'utf8')).toBe(openObserved);
      const used=['save',...observe.slice(1,-5),'-w','used','-s','none','--json'];
      const putInvocation=(text:string,commandArgs:string[],responseGroup?:string)=>{
        const requestRows=request(text,adminReply.uuid);
        const parent=requestRows[1].uuid;
        if(responseGroup===undefined){put([...preceding,...requestRows,dispatch(parent,commandArgs)]);return;}
        const narration:RecordValue={...finish(parent),responseGroupId:'fixture_response',message:{id:'msg_fixture',role:'assistant',
          stop_reason:null,content:[{type:'text',text:'I will move the completed conversation.'}]}};
        const call=dispatch(narration.uuid,commandArgs);
        put([...preceding,...requestRows,narration,{...call,responseGroupId:responseGroup,message:{...(call.message as RecordValue),id:'msg_fixture'}}]);
      };
      putInvocation('/cap save observed used none',used);
      const savedUsed=run(used);expect(savedUsed.status,savedUsed.stderr).toBe(0);
      const selected=store.image(JSON.parse(savedUsed.stdout).image);
      expect(selected.workspaceMode).toBe('used');expect(selected.resources).toBeUndefined();
      expect(store.json(selected.workspace)).toMatchObject({entries:[{name:'console.txt'}]});
      const skillsOnly=[...used.slice(0,-5),'-w','none','-s','local','--json'];
      putInvocation('/cap save observed none local',skillsOnly);
      const onlySkills=run(skillsOnly);expect(onlySkills.status,onlySkills.stderr).toBe(0);
      const skillsImage=store.image(JSON.parse(onlySkills.stdout).image);
      expect(store.json(skillsImage.workspace)).toEqual({kind:'tree',entries:[]});expect(skillsImage.resources).toBeDefined();

      const move=(destination:string,scope:string,skills:string)=>['move',...observe.slice(1,-6),
        ...(scope==='none'&&skills==='none'?[]:['--observe-workspace']),'-w',scope,'-s',skills,'--to','qoder','--into','../'+destination,'--isolated-state','--json'];
      putInvocation('/cap move-current qoder direct used none',move('direct','used','none'));
      fail(run(move('unauthorized','used','none')),/matching the command/);
      expect(existsSync(join(root,'unauthorized'))).toBe(false);
      const moved=run(move('direct','used','none'));expect(moved.status,moved.stderr).toBe(0);
      const direct=JSON.parse(moved.stdout).restored;
      expect(readFileSync(join(direct.workspace,'console.txt'),'utf8')).toBe('referenced working file');
      expect(existsSync(join(direct.workspace,'current-only.txt'))).toBe(false);
      expect(direct.qoderHome).not.toBe(profile);
      putInvocation('/cap move-current qoder history none',move('history','none','none'));
      const history=run(move('history','none','none'));expect(history.status,history.stderr).toBe(0);
      expect(readdirSync(JSON.parse(history.stdout).restored.workspace)).toEqual([]);

      const git=(cwd:string,...a:string[])=>execFileSync('git',a,{cwd,encoding:'utf8',env:{...env,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',
        GIT_AUTHOR_NAME:'Fixture',GIT_AUTHOR_EMAIL:'fixture@example.invalid',GIT_COMMITTER_NAME:'Fixture',GIT_COMMITTER_EMAIL:'fixture@example.invalid'}});
      git(workspace,'init','-q','--template=','-b','main');git(workspace,'add','console.txt');git(workspace,'commit','-qm','Base');
      writeFileSync(join(workspace,'console.txt'),'staged');git(workspace,'add','console.txt');writeFileSync(join(workspace,'console.txt'),'unstaged');
      const gitArgs=move('git-direct','git','none');
      putInvocation('/cap move-current qoder git-direct git none',gitArgs,'fixture_response');
      const movedGit=run(gitArgs);expect(movedGit.status,movedGit.stderr).toBe(0);
      const gitRestored=JSON.parse(movedGit.stdout).restored,gitWork=gitRestored.workspace;
      expect(readFileSync(gitRestored.session,'utf8')).not.toContain('I will move the completed conversation.');
      expect(git(gitWork,'show',':console.txt')).toBe('staged');
      expect(readFileSync(join(gitWork,'console.txt'),'utf8')).toBe('unstaged');
      expect(readFileSync(join(gitWork,'current-only.txt'),'utf8')).toBe('not a snapshot of the previous turn');
      expect(readFileSync(join(workspace,'console.txt'),'utf8')).toBe('unstaged');
      const beforeMismatch=readdirSync(join(store.root,'objects'),{recursive:true}).sort();
      const badGitArgs=move('git-unbound','git','none');
      putInvocation('/cap move-current qoder git-unbound git none',badGitArgs,'unrelated_response');
      fail(run(badGitArgs),/invalid assistant response fragment/);
      expect(existsSync(join(root,'git-unbound'))).toBe(false);
      expect(readdirSync(join(store.root,'objects'),{recursive:true}).sort()).toEqual(beforeMismatch);

      renameSync(workspace,join(root,'offline-source'));
      const derived=saveFromImage(store,observation.image,{content:{chat:'calls',skills:'local',paths:'keep',turns:'1'},workspaceMode:'used'});
      const excerpt=store.image(derived.image);
      expect(store.json(excerpt.view.header)).toMatchObject({capsuleQoder:{boundary:'observed-workspace'}});
      expect(excerpt.notes).toContain(observedImage.notes.find(note=>note.includes('not a same-turn snapshot'))!);
      expect(store.json(excerpt.workspace)).toMatchObject({entries:[{name:'console.txt'}]});
      expect(validateDistributionGraph(store,derived.image).has(observation.image)).toBe(false);
      const falselyPure=store.putJson({...excerpt,view:{...excerpt.view,header:store.putJson({
        ...store.json<RecordValue>(excerpt.view.header),capsuleQoder:{...store.json<RecordValue>(excerpt.view.header).capsuleQoder as RecordValue,boundary:'completed-prefix'},
      })}});
      expect(()=>validateDistributionGraph(store,falselyPure)).toThrow('without workspace or resources');
      const shared=run(['save','--from',observation.image,'--turns','2','--share','--json'],root);
      expect(shared.status,shared.stderr).toBe(0);
      const share=store.image(JSON.parse(shared.stdout).image);
      expect(share.workspaceMode).toBe('none');expect(share.resources).toBeUndefined();
      expect(store.json(share.view.header)).toMatchObject({capsuleQoder:{boundary:'completed-prefix'}});
      const sharedText=JSON.stringify(share.view.messages.map(id=>store.json(id)));
      expect(sharedText).toContain(finalAnswer);expect(sharedText).not.toContain(question);
      expect(validateDistributionGraph(store,JSON.parse(shared.stdout).image).has(observation.image)).toBe(false);
      const sharedFiles=run(['save','--from',observation.image,'--turns','1','--share','-w','used','-s','none','--json'],root);
      expect(sharedFiles.status,sharedFiles.stderr).toBe(0);
      const portable=store.image(JSON.parse(sharedFiles.stdout).image);
      expect(store.json(portable.view.header)).toMatchObject({capsuleQoder:{boundary:'observed-workspace'}});
      expect(portable.notes).toContain(observedImage.notes.find(note=>note.includes('not a same-turn snapshot'))!);
      expect(store.json(portable.workspace)).toMatchObject({entries:[{name:'console.txt'}]});
      expect(portable.resources).toBeUndefined();
      expect(portable.cwd).not.toBe(workspace);
      const tampered=store.putJson({...observedImage,notes:[]});
      expect(()=>validateDistributionGraph(store,tampered)).toThrow('invalid observed workspace archive');
    }finally{rmSync(root,{recursive:true,force:true});}
    return;
  }
  if(source==='antigravity'){
    for(const scenario of ['safe','write','wrong-id','unbound','unowned-artifact'] as const){
      const root=realpathSync(mkdtempSync(join(process.env.AGENT_GO_TEST_TMP??tmpdir(),'caller-agy-'))),project=join(root,'paper');
      try{
        writeFileSync(join(root,'package.json'),'{}');
        const fixture=antigravityCallerFixture(root,project,scenario);
        if(scenario==='safe'){
          const {restored}=await fixture.run();
          const store=new Store(join(fixture.env.CAPSULE_HOME,'store'));
          const image=store.image(restored.image);
          const source=image.native.flatMap(id=>readFileSync(store.objectPath(id),'utf8').trimEnd().split('\n').map(s=>JSON.parse(s)));
          expect(source.map(row=>row.step_index)).toEqual([0,1]);
          expect(source[0].content).toContain(business);
          expect(source[1].content).toBe(confirmed);
          expect(restored.registration.status).toBe('queued');
        }else{
          const expected=scenario==='write'?/writ|chang|modif|写|修改/i:
            scenario==='unowned-artifact'?/artifact has no verified step owner/i:/caller|session|workspace|conversation/i;
          await expect(fixture.run()).rejects.toThrow(expected);
          expect(existsSync(join(fixture.env.DSH_HOME,'sessions'))).toBe(false);
        }
        expect(readFileSync(fixture.session)).toEqual(fixture.before);
      }finally{rmSync(root,{recursive:true,force:true});}
    }
    return;
  }
  if(source!=='codex' && source!=='claude')throw new Error('Add a native RC-006 active-turn fixture for '+source);
  const host=source;
  const root=realpathSync(mkdtempSync(join(process.env.AGENT_GO_TEST_TMP??tmpdir(),'caller-')));
  try{
    const project=join(root,'research paper'),home=join(root,'home'),capsule=join(home,'.capsule');
    const id=randomUUID(),sibling=randomUUID(),time=new Date().toISOString();
    const pool=host==='codex'?join(home,'.codex/sessions/2026/11/27'):join(home,'.claude/projects',claudeProjectDirectory(project));
    mkdirSync(pool,{recursive:true});mkdirSync(project);writeFileSync(join(project,'paper.tex'),'stable business file');
    const pathFor=(sid:string)=>join(pool,host==='codex'?'rollout-2026-11-27T08-00-00-'+sid+'.jsonl':sid+'.jsonl');
    const flags=['--harness',host,'--allow-active-caller-turn',...(host==='claude'?['--caller-id',id]:[]),'--json'];
    const args=['save','-t','current',...flags];
    const launcher=join(capsule,'bin/cap'),cmd=JSON.stringify(launcher)+' '+args.join(' ');
    const response=(p:RecordValue)=>codexRecord('response_item',p);
    const event=(type:string)=>codexRecord('event_msg',{type});
    const message=(role:string,text:string)=>({type:'message',role,content:[{type:role==='user'?'input_text':'output_text',text}]});
    const auth={CODEX_THREAD_ID:host==='codex'?id:undefined,
      CLAUDE_CODE_SESSION_ID:host==='claude'?id:undefined,CLAUDE_SESSION_ID:undefined};
    const env={...process.env,HOME:home,CODEX_HOME:join(home,'.codex'),CLAUDE_CONFIG_DIR:join(home,'.claude'),CAPSULE_HOME:capsule,PI_CODING_AGENT_DIR:join(home,'.pi','agent'),...auth};
    const run=(a:string[]=args)=>spawnSync(process.execPath,[cli,...a],{cwd:project,encoding:'utf8',env});
    function rows(sid:string,line:string,includePriorTool=false):RecordValue[]{
      if(host==='codex')return [
        codexRecord('session_meta',{id:sid,cwd:project,timestamp:time,cli_version:'0.166.0-alpha.6',originator:'Codex Desktop'}),
        event('task_started'),response(message('user','Apply my feedback')),response(message('assistant',end)),event('task_complete'),
        event('task_started'),response(message('user',meta)),
        ...(includePriorTool?[response({type:'function_call',name:'exec_command',arguments:'{"cmd":"pwd"}',call_id:'prior'})]:[]),
        response({type:'function_call',name:'exec_command',arguments:JSON.stringify({cmd:line}),call_id:'pkg'})];
      const hash=(v:Json)=>createHash('sha256').update(canonical(v)).digest('hex');
      const head={cwd:project,sessionId:sid,version:'2.1.332',timestamp:time,isSidechain:false};
      const u=randomUUID(),a=randomUUID(),u2=randomUUID(),request=randomUUID();
      const input={role:'user',content:[{type:'text',text:'Apply my feedback'}]};
      const shape={system:[],tools:[]},params={model:'fixture',max_tokens:100};
      return [
        {...head,type:'user',uuid:u,parentUuid:null,message:input},
        {type:'api-request-shape',sessionId:sid,shape,shapeHash:hash(shape)},
        {type:'api-request-blob',sessionId:sid,message:input,hash:hash(input)},
        {type:'api-request',sessionId:sid,id:request,shapeHash:hash(shape),params,keep:0,tail:[hash(input)],cacheControl:[],
          requestDigest:hash({...params,...shape,messages:[input]})},
        {...head,type:'assistant',uuid:a,parentUuid:u,requestRef:request,apiBlockIndex:0,message:{id:'msg-one',role:'assistant',stop_reason:'end_turn',content:[{type:'text',text:end}]}},
        {...head,type:'user',uuid:u2,parentUuid:a,message:{role:'user',content:meta}},
        {...head,type:'assistant',uuid:randomUUID(),parentUuid:u2,message:{role:'assistant',stop_reason:'tool_use',content:[
          ...(includePriorTool?[{type:'tool_use',id:'prior',name:'Read',input:{file_path:'business.tex'}}]:[]),
          {type:'tool_use',id:'pkg',name:'Bash',input:{command:line}}]}}
      ];
    }
    function put(sid:string,command:string,prior=false){
      const text=rows(sid,command,prior).map(row=>JSON.stringify(row)+'\n').join('');
      writeFileSync(pathFor(sid),text);return text;
    }
    // A marker in the parent must not expand the caller's workspace.
    writeFileSync(join(root,'package.json'),'{}');
    const original=put(id,cmd);put(sibling,cmd);
    const ok=run();expect(ok.status,ok.stderr).toBe(0);
    const saved=JSON.parse(ok.stdout),store=new Store(join(capsule,'store'));
    expect(saved.source.session).toBe(pathFor(id));
    expect(saved.source.workspace).toBe(project);
    const mismatch=run([...args,'--dir',root]);
    expect(JSON.parse(mismatch.stderr).code).toBe('CALLER_WORKSPACE');
    expect(readFileSync(pathFor(id),'utf8')).toBe(original);
    const restored=load(store,saved.image,join(root,'output'),host);
    const sealed=readFileSync(restored.session,'utf8');
    expect(sealed).toContain(end);expect(sealed).not.toContain(meta);
    expect(sealed).not.toContain('--allow-active-caller-turn');
    const move=['move','--to','pi',...flags];
    const beforeMove=put(id,JSON.stringify(launcher)+' '+move.join(' '));
    const moved=run(move);
    expect(moved.status,moved.stderr).toBe(0);
    const target=JSON.parse(moved.stdout).restored;
    expect(target.workspace).toBe(project);
    expect(target.workspaceMode).toBe('none');
    const received=readFileSync(target.session,'utf8');
    expect(received).toContain(end);
    expect(received).not.toContain(meta);
    expect(readFileSync(pathFor(id),'utf8')).toBe(beforeMove);
    if(host==='codex'){
      const interrupted=rows(id,cmd);
      interrupted.splice(5,0,event('task_started'),response(message('user','Canceled question')),event('turn_aborted'));
      writeFileSync(pathFor(id),interrupted.map(row=>JSON.stringify(row)+'\n').join(''));
      const previous=run();
      expect(previous.status,previous.stderr).toBe(0);
      const recovered=load(store,JSON.parse(previous.stdout).image,join(root,'previous'),host);
      expect(readFileSync(recovered.session,'utf8')).not.toContain('Canceled question');
    }
    const loading:RecordValue[]=rows(id,cmd);
    const tail=loading.pop()!;
    if(host==='codex'){
      loading.push(response({type:'function_call',name:'exec_command',call_id:'read-skill',
        arguments:JSON.stringify({cmd:'cat '+join(home,'.codex/skills/capsule/SKILL.md')})}),
        response({type:'function_call_output',call_id:'read-skill',output:'Skill documentation'}),
        response({type:'function_call',name:'functions.request_user_input_async',call_id:'choose',
          arguments:JSON.stringify({questions:[{title:'Keep both copies?'}]})}),
        response({type:'function_call_output',call_id:'choose',output:'{}'}),
        response({type:'custom_tool_call',name:'exec',call_id:'capture',
          input:'text(await tools.exec_command('+JSON.stringify({cmd})+'))'}));
    }else{
      const skill=randomUUID(),result=randomUUID();
      loading.push({...tail,uuid:skill,message:{role:'assistant',content:[{type:'tool_use',name:'Skill',id:'load',input:{skill:'capsule'}}]}},
        {...tail,type:'user',uuid:result,parentUuid:skill,message:{role:'user',content:[{type:'tool_result',tool_use_id:'load',content:'Skill documentation'}]}},
        {...tail,parentUuid:result});
    }
    writeFileSync(pathFor(id),loading.map(r=>JSON.stringify(r)+'\n').join(''));
    const afterSkill=run();expect(afterSkill.status,afterSkill.stderr).toBe(0);
    for(const directory of [JSON.stringify(project),"'"+project+"'",'.']){
      put(id,'cd '+directory+' && '+cmd);
      const result=run();expect(result.status,result.stderr).toBe(0);
    }
    if(host==='claude'){
      for(const [envName,provided,literal] of [
        ['CLAUDE_CODE_SESSION_ID','','""'],
        ['CLAUDE_CODE_SESSION_ID','','"${CLAUDE_SESSION_ID}"'],
        ['CLAUDE_SESSION_ID','  ','"  "'],
      ] as const){
        const cliArgs=args.map(arg=>arg===id?provided:arg);
        put(id,cmd.replace(id,literal));
        const single={...env,CLAUDE_CODE_SESSION_ID:undefined,CLAUDE_SESSION_ID:undefined,[envName]:id};
        const fallback=spawnSync(process.execPath,[cli,...cliArgs],{cwd:project,encoding:'utf8',env:single});
        expect(fallback.status,fallback.stderr).toBe(0);
      }
    }
    // Pure observers (including a simultaneous read) and shell pipelines do
    // not make a meta turn part of the captured business conversation.
    const ctx={id,nativeCwd:project,workspace:project,args};
    const direct='cap '+args.join(' ');
    function checkpoint():string{
      const directory=mkdtempSync(join(root,'prefix-'));
      return readFileSync(writeCallerPrefix(host,pathFor(id),directory,ctx),'utf8');
    }
    for(const line of [cmd+' && pwd','cd '+JSON.stringify(project)+' && pwd && '+cmd,
      'NO_COLOR=1 '+cmd+' 2>&1 | head -n 8', 'pwd; ls; '+cmd]){
      put(id,line.replace(JSON.stringify(launcher),'cap'),true);
      expect(checkpoint()).toContain(end);
      expect(inspectCallerTail(host,pathFor(id),ctx).pendingCallId).toBe('pkg');
    }
    if(host==='claude'){
      // The slash request and its expanded skill are flushed before the
      // executing Bash call in Claude Code 2.1.348.
      const batch=rows(id,direct);
      const bash=batch.pop()!,ask=batch.at(-1)!;
      const head={cwd:project,sessionId:id,version:'2.1.348',timestamp:time,isSidechain:false};
      Object.assign(ask,head,{message:{role:'user',content:'<command-message>cap</command-message>\n<command-name>/cap</command-name>'}});
      const skill={...head,type:'user',isMeta:true,uuid:randomUUID(),parentUuid:ask.uuid,message:{role:'user',content:[{type:'text',text:'Save the current chat.'}]}};
      Object.assign(bash,head,{parentUuid:skill.uuid});
      const initial=[...batch,skill].map(x=>JSON.stringify(x)+'\n').join('');
      const line=JSON.stringify(bash)+'\n';
      writeFileSync(pathFor(id),initial);
      const writer=Bun.spawn([process.execPath,'-e',
        "await Bun.sleep(65); require('node:fs').appendFileSync(process.argv[1],process.argv[2])",pathFor(id),line],
        {cwd:project,env,stdout:'ignore',stderr:'pipe'});
      const prefix=checkpoint();
      expect(await writer.exited).toBe(0);
      expect(prefix).toContain(end);
      expect(prefix).not.toContain('command-message');
      expect(prefix).not.toContain('Save the current chat.');
      const second={...bash,uuid:randomUUID(),parentUuid:bash.uuid,message:{role:'assistant',content:[
        {type:'tool_use',id:'second',name:'Bash',input:{command:direct}}]}};
      writeFileSync(pathFor(id),initial+line+JSON.stringify(second)+'\n');
      expect(checkpoint).toThrow('identify the running');
      writeFileSync(pathFor(id),initial);
      expect(checkpoint).toThrow('identify the running');
    }
    const beforeRejection=store.readRef('current');
    for(const shell of ['echo '+JSON.stringify(cmd),'cd '+JSON.stringify(root)+' && '+cmd,
      'cd "$(pwd)" && '+cmd,cmd+' > paper.tex','touch paper.tex; '+cmd,
      'cd . && '+cmd.replace(launcher,'$(pwd)/cap')]){
      put(id,shell.replace(JSON.stringify(launcher),'cap'));expect(checkpoint).toThrow();
      expect(store.readRef('current')).toBe(beforeRejection);
    }
    const calls=rows(id,direct);
    if(host==='codex'){
      const shell=response({type:'local_shell_call',id:'local',status:'completed',action:{type:'exec',command:['touch','draft.txt']}});
      writeFileSync(pathFor(id),[...calls.slice(0,-1),shell,calls.at(-1)].map(r=>JSON.stringify(r)+'\n').join(''));
      expect(checkpoint).toThrow('file-changing operation');
      for(const type of ['DynamicToolCall','CollabAgentToolCall','McpToolCall','ImageGeneration']){
        const tool=codexRecord('event_msg',{type:'item_completed',item:{type,id:'pending'}});
        writeFileSync(pathFor(id),[...calls.slice(0,-1),tool,calls.at(-1)].map(r=>JSON.stringify(r)+'\n').join(''));
        expect(checkpoint).toThrow('read-only');
      }
      calls.splice(-1,0,response({type:'custom_tool_call',name:'apply_patch',call_id:'patch',input:'recorded only'}));
    }else{
      const last=calls[calls.length-1].message as RecordValue;
      (last.content as RecordValue[]).unshift({type:'tool_use',id:'change-file',name:'Edit',input:{file_path:'paper.tex'}});
    }
    writeFileSync(pathFor(id),calls.map(r=>JSON.stringify(r)+'\n').join(''));
    // Fallback identity discovery must not silently ignore a matching sibling
    // just because the sibling's current turn also contains a file edit.
    expect(inspectCallerTail(host,pathFor(id),ctx).pendingCallId).toBe('pkg');
    const mixed=run();expect(mixed.status).toBe(1);
    expect(JSON.parse(mixed.stderr)).toMatchObject({code:'CALLER_WRITE',next:expect.stringContaining('separate')});
    expect(mixed.stderr).toContain('本轮有文件修改');expect(store.readRef('current')).toBe(beforeRejection);
    put(id,direct);
    expect(()=>writeCallerPrefix(host,pathFor(id),mkdtempSync(join(root,'stale-')),{...ctx,expectedCallId:'old'})).toThrow('invocation changed');
    if(host==='codex'){
      const first=rows(id,cmd);
      writeFileSync(pathFor(id),[first[0],...first.slice(5)].map(r=>JSON.stringify(r)+'\n').join(''));
      expect(run().stderr).toContain('preceding completed business turn');
    }
    rmSync(pathFor(id));
    const noFallback=run();expect(noFallback.status).toBe(1);expect(noFallback.stderr).toContain('locate the caller');
  }finally{rmSync(root,{recursive:true,force:true});}
},50000);

if(process.platform==='linux'||process.platform==='darwin'&&process.arch==='arm64')test('Qoder interactive save skips failed model attempts and binds a split Bash dispatch',()=>{
  const root=realpathSync(mkdtempSync(join(process.env.AGENT_GO_TEST_TMP??tmpdir(),'qoder-interactive-')));
  try{
    const cwd=join(root,'project'),profile=join(root,'profile'),capsule=join(root,'capsule');
    const id=randomUUID(),pool=join(profile,'projects','bucket'),session=join(pool,id+'.jsonl');
    const skillPath=join(profile,'skills','cap','SKILL.md');
    mkdirSync(cwd);mkdirSync(pool,{recursive:true});
    const args=['save','-t','interactive','--harness','qoder','--allow-active-caller-turn','--caller-id',id,'-w','none','-s','none','--json'];
    const command=JSON.stringify(join(capsule,'bin','cap'))+' '+args.join(' ');
    const row=(type:string,parentUuid:Json,more:RecordValue):RecordValue=>({type,cwd,version:'1.2.5',entrypoint:'cli',isSidechain:false,
      sessionId:id,uuid:randomUUID(),parentUuid,timestamp:new Date().toISOString(),...more});
    const user=(parent:Json,text:string,more:RecordValue={})=>row('user',parent,{uuid:'user:'+randomUUID(),humanInput:{text,mode:'prompt'},
      origin:{kind:'human'},promptId:randomUUID(),requestSetId:randomUUID(),message:{role:'user',content:text},...more});
    const turn=(parent:Json,text:string)=>row('assistant',parent,{message:{role:'assistant',stop_reason:'end_turn',content:[{type:'text',text}]}});
    const info=(parent:Json,content:string)=>row('system',parent,{subtype:'informational',level:'info',content});
    const caveat=(parent:Json)=>row('user',parent,{isMeta:true,message:{role:'user',content:'<local-command-caveat>Interactive host only</local-command-caveat>'}});
    const local=(parent:Json,name:string,args:string)=>row('user',parent,{message:{role:'user',content:`<command-message>${name}</command-message>\n<command-name>/${name}</command-name>\n<command-args>${args}</command-args>`}});
    const leaf=(node:RecordValue)=>({type:'active-leaf',sessionId:id,leafUuid:node.uuid,explicit:false});
    const first=user(null,'Original input'), firstAnswer=turn(first.uuid,'Original reply');
    const resume=info(firstAnswer.uuid,'Resumed interactive session'), failed=user(resume.uuid,'Dropped request after catalog failure');
    const roster=row('attachment',failed.uuid,{attachment:{type:'agent_listing_delta',addedLines:[]}});
    const rejected=row('system',roster.uuid,{subtype:'error',level:'error',content:'The selected model is unavailable (10404). Run /model to choose another model.'});
    const modelCaveat=caveat(rejected.uuid), model=local(modelCaveat.uuid,'model','fixture-model');
    const selected=row('user',model.uuid,{isMeta:true,message:{role:'user',content:'<local-command-stdout>Private model details</local-command-stdout>'}});
    const answered=user(selected.uuid,'New business question'), completed=turn(answered.uuid,'New complete business answer');
    const capCaveat=caveat(completed.uuid), cap=local(capCaveat.uuid,'cap','save'), activated=info(cap.uuid,'Native skill announcement');
    const skill=user(activated.uuid,'/cap save',{isMeta:true,invokedSkill:{name:'cap',path:skillPath},
      message:{role:'user',content:'Fixture skill --caller-id '+id+' -w none -s none --json'}});
    const attachment=row('attachment',skill.uuid,{attachment:{type:'skill_listing',content:'Private skill inventory'}});
    const fragment=(parent:Json,content:RecordValue[],stop:Json=null)=>row('assistant',parent,{responseGroupId:'fixture_response',
      message:{id:'msg_fixture',role:'assistant',content,stop_reason:stop}});
    const narration=fragment(attachment.uuid,[{type:'text',text:'Save narration before dispatch'}]);
    const dispatch=fragment(narration.uuid,[{type:'tool_use',id:'call_Bash',name:'Bash',input:{command}}]);
    const trailer=fragment(dispatch.uuid,[{type:'redacted_thinking',data:'hidden'}],'tool_use');
    const result=row('user',dispatch.uuid,{promptId:skill.promptId,sourceToolAssistantUUID:dispatch.uuid,
      message:{role:'user',content:[{type:'tool_result',tool_use_id:'call_Bash',content:'Synthetic result'}]}});
    const prefix=[first,firstAnswer,{type:'worktree-state',sessionId:id,worktreeSession:null},resume,leaf(resume),failed,roster,
      rejected,leaf(rejected),modelCaveat,model,leaf(model),selected,answered,completed];
    const caller=[capCaveat,cap,leaf(cap),activated,skill,leaf(skill),attachment,narration];
    const store=new Store(join(capsule,'store'));
    const run=(rows:RecordValue[],options=args)=>{
      const original=rows.map(r=>JSON.stringify(r)+'\n').join('');writeFileSync(session,original);
      const proc=spawnSync(process.execPath,[cli,...options],{cwd,encoding:'utf8',env:{...process.env,CAPSULE_HOME:capsule,QODER_CONFIG_DIR:profile,
        HOME:join(root,'home')}});
      expect(readFileSync(session,'utf8')).toBe(original);
      return proc;
    };
    {
      const proc=run([...prefix,...caller,dispatch,trailer,leaf(trailer)]);expect(proc.status,proc.stderr).toBe(0);
      const image=store.image(JSON.parse(proc.stdout).image),native=image.native.flatMap(hash=>readFileSync(store.objectPath(hash),'utf8')
        .trimEnd().split('\n').map(line=>JSON.parse(line)));
      expect(native.map(r=>r.uuid)).toEqual([String(first.uuid).slice(5),firstAnswer.uuid,String(answered.uuid).slice(5),completed.uuid]);
      expect(native[2].parentUuid).toBe(firstAnswer.uuid);
      expect(image.workspaceMode).toBe('none');expect(image.resources).toBeUndefined();
      expect(JSON.stringify(image.view.messages.map(message=>store.json(message)))).not.toMatch(/catalog failure|skill inventory|Save narration|model details/);
    }
    const saved=store.readRef('interactive');
    const invalid:[RecordValue[],RegExp][]=[
      [[...prefix,...caller],/dispatch.*not yet recorded/],
      [[...prefix,...caller.map(r=>r===cap?{...r,message:local(null,'cap','images').message}:r)],/ambiguous host-injected/],
      [[...prefix,...caller,{...dispatch,message:{...(dispatch.message as RecordValue),content:[{type:'tool_use',id:'call_Bash',name:'Bash',input:{command:'pwd'}}]}}],/stale, ambiguous/],
      [[...prefix,...caller,dispatch,{...trailer,responseGroupId:'another_response'}],/invalid assistant response fragment/],
      [[...prefix,...caller,dispatch,trailer,{...result,sourceToolAssistantUUID:trailer.uuid}],/unsupported or incomplete transcript ancestry/],
      [[...prefix,...caller,dispatch],/stale, ambiguous/],
      [[...prefix,...caller,dispatch,result],/invalid interactive tool result link/],
      [[...prefix,...caller,dispatch,trailer,result],/stale, ambiguous/],
    ];
    for(const [variant,error] of invalid){
      const proc=run(variant);expect(proc.status,proc.stderr).toBe(1);expect(proc.stderr).toMatch(error);
      expect(store.readRef('interactive')).toBe(saved);
    }
    const finished=turn(result.uuid,'Finished local save');
    const closed=[...prefix,...caller,dispatch,trailer,leaf(trailer),result,finished];
    const off=run(closed,['save','-t','finished','--harness','qoder','--session',session,'-w','none','-s','none','--json']);
    expect(off.status,off.stderr).toBe(0);
    const offlineId=JSON.parse(off.stdout).image,offline=store.image(offlineId);
    expect(validateDistributionGraph(store,offlineId).has(offlineId)).toBe(true);
    expect(JSON.stringify(offline.view.messages.map(hash=>store.json(hash)))).toContain('Save narration before dispatch');
    const retryCaveat=caveat(finished.uuid),retrySlash=local(retryCaveat.uuid,'cap','save');
    const retryInfo=info(retrySlash.uuid,'Native skill announcement');
    const retry=user(retryInfo.uuid,'/cap save',{isMeta:true,message:{role:'user',
      content:'Skill /cap is already loaded above; instructions unchanged. Arguments: save'}});
    const replay=[retryCaveat,retrySlash,leaf(retrySlash),retryInfo,retry];
    const retryDispatch=fragment(retry.uuid,[{type:'tool_use',id:'call_second',name:'Bash',input:{command}}]);
    const retryTrailer=fragment(retryDispatch.uuid,[{type:'redacted_thinking',data:'hidden'}],'tool_use');
    {
      const proc=run([...closed,...replay,retryDispatch,retryTrailer,leaf(retryTrailer)]);expect(proc.status,proc.stderr).toBe(0);
      const again=store.image(JSON.parse(proc.stdout).image);
      expect(again.native).toEqual(store.image(saved!).native);
      expect(again.workspaceMode).toBe('none');expect(again.resources).toBeUndefined();
    }
    for(const variant of [
      [...closed,...replay.slice(0,-1),{...retry,message:{role:'user',content:'Skill /cap is already loaded above; instructions unchanged. Arguments: images'}}],
      [...prefix,{...retryCaveat,parentUuid:completed.uuid},...replay.slice(1)],
    ]){
      const proc=run(variant);expect(proc.status,proc.stderr).toBe(1);expect(proc.stderr).toMatch(/ambiguous host-injected/);
    }
    const noSkip=run([...prefix.map(r=>r===rejected?{...r,content:'Unrecognized failure'}:r),...caller]);
    expect(noSkip.stderr).toMatch(/unsupported transcript diagnostic/);
  }finally{rmSync(root,{recursive:true,force:true});}
},20_000);

test('handoff aliases only identify the exact pending caller',()=>{
  for(const verb of ['move','mv','migrate']){
    const args=[verb,'--harness','codex','--allow-active-caller-turn','--to','pi','--json'];
    const ctx={args,workspace:realpathSync(tmpdir())};
    const effects=(cmd:string)=>callerEffects('codex','exec_command',{cmd},ctx);
    expect(effects('cap '+args.join(' '))).toEqual(['caller']);
    expect(effects('cap '+args.join(' ').replace('--to pi','--to claude'))).not.toContain('caller');
    expect(effects('cap load demo')).toEqual(['unknown']);
  }
});

test('classifies the effects of an observed JS and shell call without executing it',()=>{
  const ctx={args:['move','--to','dsh','--allow-active-caller-turn'],workspace:realpathSync(tmpdir())};
  const cmd='cap '+ctx.args.join(' ');
  const effects=(code:string)=>callerEffects('codex','js_repl',{code},ctx);
  expect(effects('await tools.exec_command({cmd:'+JSON.stringify(cmd+' 2>&1')+'})')).toEqual(['caller']);
  expect(effects('const r=await tools.exec_command({cmd:"pwd"}); nodeRepl.write(r.output);')).toEqual(['read']);
  expect(effects('await tools.exec_command({cmd:"ls"}); await tools.exec_command({cmd:'+JSON.stringify(cmd)+'})')).toEqual(['read','caller']);
  expect(effects('text(await tools.exec_command({cmd:"printf x > paper.tex; '+cmd+'"}));')).toEqual(['write','read','caller']);
  expect(effects('text(await tools.exec_command({cmd:"'+cmd+'"})); extraWork()')).toEqual(['unknown']);
  expect(callerEffects('codex','shell_command',{command:"echo '"+cmd+"'"},ctx)).toEqual(['read']);
  expect(callerEffects('claude','Bash',{command:'rm target; '+cmd},ctx)).toEqual(['write','caller']);
  expect(callerEffects('codex','exec_command',{cmd:"awk 'BEGIN{exit}' && "+cmd},ctx)).toEqual(['unknown','caller']);
});

test('a growing rollout yields appended operations and detects a rewritten prefix',()=>{
  const root=mkdtempSync(join(process.env.AGENT_GO_TEST_TMP??tmpdir(),'capsule-active-extent-'));
  try{
    const path=join(root,'session.jsonl');
    writeFileSync(path,'earlier');
    const growing=callerTranscriptBytes(path);
    expect(growing.next().value!.toString()).toBe('earlier');
    appendFileSync(path,'new file operation');
    expect(growing.next().value!.toString()).toBe('new file operation');
    expect(growing.next().done).toBe(true);
    const changed=callerTranscriptBytes(path);
    changed.next();
    writeFileSync(path,'different, much longer transcript entirely');
    expect(()=>changed.next()).toThrow('transcript changed');
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('file redirects and tee permit private temporary logs outside the project only',()=>{
  const base=realpathSync(mkdtempSync(join(process.env.AGENT_GO_TEST_TMP??tmpdir(),'caller-redirect-')));
  const project=join(base,'project'),log=join(base,'capture.log');
  try{
    mkdirSync(project);writeFileSync(log,'');writeFileSync(join(project,'existing'),'');
    const ctx={workspace:project,args:['save','--allow-active-caller-turn']};
    const run=(command:string)=>callerEffects('claude','Bash',{command},ctx);
    const pack='cap '+ctx.args.join(' ');
    expect(run(pack+' 2>&1 | tee '+log)).toEqual(['caller','read']);
    expect(run(pack+' >> '+log)).toEqual(['caller']);
    expect(run(pack+' 2> missing.log')).toContain('write');
    expect(run(pack+' | tee '+join(project,'existing'))).toContain('write');
    const link=join(base,'linked.log');symlinkSync(log,link);
    expect(run(pack+' > '+link)).toContain('write');
    linkSync(log,join(project,'second-name'));
    expect(run(pack+' > '+log)).toContain('write');
    expect(run(pack+' -o existing')).toEqual(['unknown']);
    expect(callerEffects('claude','Bash',{command:pack+' -o existing'},{...ctx,args:[...ctx.args,'-o','existing']})).toEqual(['caller-output']);
  }finally{rmSync(base,{recursive:true,force:true});}
});

test('Antigravity CLI foreground caller uses its indexed workspace and excludes daemon or write calls', async()=>{
  const {antigravityCallerEffects}=await import('../src/harnesses/antigravity/caller-effects.ts');
  const args=['move','--harness','antigravity','--to','pi','--allow-active-caller-turn'];
  const ctx={args,workspace:process.cwd()};
  const call={toolSummary:'Move this conversation',CommandLine:'cap '+args.join(' ')};
  expect(antigravityCallerEffects('run_command',call,ctx)).toEqual(['caller']);
  expect(antigravityCallerEffects('run_command',{...call,IsDaemon:true},ctx)).toEqual(['unknown']);
  expect(antigravityCallerEffects('run_command',{...call,RequestedTerminalID:'another'},ctx)).toEqual(['unknown']);
  expect(antigravityCallerEffects('edit_file',{},ctx)).toEqual(['write']);
  expect(antigravityCallerEffects('read_file',{Path:'fixture.md'},ctx)).toEqual(['read']);
  expect(antigravityCallerEffects('ask_question',{questions:[]},ctx)).toEqual(['read']);
});

test('static Code Mode bindings preserve exact caller commands and reject unknown effects',()=>{
  const ctx={workspace:realpathSync(tmpdir()),args:['save','-t','demo','--allow-active-caller-turn']};
  const effects=(input:string)=>callerEffects('codex','functions.exec',{input},ctx);
  const cmd='cap '+ctx.args.join(' ');
  const setup='const name="demo"; const cmd=`cap save -t ${name} --allow-active-caller-turn`; ';
  expect(effects(setup+'const opts={cmd}; const result=await tools.exec_command(opts); text(JSON.stringify(result));')).toEqual(['caller']);
  expect(effects('const run=async cmd=>tools.exec_command({cmd}); text(await run("'+cmd+'"));')).toEqual(['caller']);
  expect(effects(setup+'const ok=true; if(ok){await tools.exec_command({cmd});}')).toEqual(['caller']);
  expect(effects('const cmd="touch data"; await tools.exec_command({cmd});')).toEqual(['write']);
  for(const code of [
    'let cmd="pwd"; await tools.exec_command({cmd})',
    'const cmd=process.env.CMD; await tools.exec_command({cmd})',
    'const cmd=`pwd ${unknown()}`; await tools.exec_command({cmd})',
    'if(flag) await tools.exec_command({cmd:"pwd"});',
    'const run=cmd=>{other();return tools.exec_command({cmd})};await run("pwd")',
    'const tools=1;await tools.exec_command({cmd:"pwd"})',
    'const result=await tools.exec_command({cmd:"pwd"}); text(JSON.stringify(other()))',
    'await tools.exec_command({cmd:"pwd",shell:"custom"})',
    'const opts={cmd:"pwd"};opts.cmd="touch x";await tools.exec_command(opts)',
    'const cmd="pwd";await tools.exec_command({cmd});sideEffect()',
  ])expect(effects(code)).toEqual(['unknown']);
});

test('read-only CLI probes do not authorize output paths, subprocesses or writes',()=>{
  const ctx={workspace:realpathSync(tmpdir()),args:[]};
  const effects=(cmd:string)=>callerEffects('codex','exec_command',{cmd},ctx);
  for(const cmd of ['cap images --json','cap image ls --json','cap inspect example','cap plan --estimate-cas','cap diff a b','cap audit a',
    'command -v cap','uname -s','du -sh .','df -h .','stat source','cap --version'])
    expect(effects(cmd)).toEqual(['read']);
  for(const cmd of ['cap plan > file','cap images -o file','cap image ls --store local','cap image rm demo','cap image rename a b','cap inspect foo --store local','cap save -t test --help > file',
    'find . -delete','git status --output=file','cap plan && touch file','stat source | tee file','cap export demo'])
    expect(effects(cmd).some(effect=>effect==='unknown'||effect==='write')).toBe(true);
  expect(callerEffects('claude','AskUserQuestion',{questions:[]},ctx)).toEqual(['read']);
  expect(callerEffects('codex','request_user_input',{questions:[]},ctx)).toEqual(['read']);
  expect(callerEffects('codex','functions.request_user_input',{questions:[]},ctx)).toEqual(['read']);
  const ask='request_user_input_async';
  for(const name of [ask,'functions.'+ask]){
    expect(callerEffects('codex',name,{questions:[]},ctx)).toEqual(['read']);
    expect(callerEffects('claude',name,{questions:[]},ctx)).toEqual(['unknown']);
    expect(callerEffects('codex',name,null,ctx)).toEqual(['unknown']);
  }
  for(const name of ['mcp__node_repl.'+ask,'mcp__other__'+ask,ask+'_write'])
    expect(callerEffects('codex',name,{questions:[]},ctx)).toEqual(['unknown']);
});
