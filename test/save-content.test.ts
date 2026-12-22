import {afterEach,expect,test} from 'bun:test';
import {mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {tmpdir} from 'node:os';
import {Store,saveCaptureRecords,load,type RecordValue} from '../src/index.ts';
import {treePaths} from '../src/inspect.ts';
import {saveSettings} from '../src/save-options.ts';

const clean:(()=>void)[]=[];
afterEach(()=>{for(const release of clean.splice(0))release();});
function fixture(){
  const root=realpathSync(mkdtempSync(join(process.env.AGENT_GO_TEST_TMP??tmpdir(),'content-')));
  const home=join(root,'home'),workspace=join(home,'project'),old=process.env.HOME;
  process.env.HOME=home;
  clean.push(()=>{
    if(old===undefined)delete process.env.HOME;else process.env.HOME=old;
    rmSync(root,{recursive:true,force:true});
  });
  const put=(name:string,body=name)=>{
    mkdirSync(dirname(name),{recursive:true});
    writeFileSync(name,body);
  };
  const store=new Store(join(root,'store'));
  for(const path of ['AGENTS.md','CLAUDE.md','GEMINI.md','skills/one/SKILL.md','.agents/skills/two/SKILL.md','src/used','src/extra','other'])
    put(join(workspace,path),path+' '+workspace);
  const global=(name:string)=>join(home,'.codex','skills',name,'SKILL.md');
  for(const name of ['seen','failed','unused'])put(global(name));
  put(join(dirname(global('seen')),'demo'),'helper');
  symlinkSync(dirname(global('unused')),dirname(global('link')));
  const calls=['src/used',global('seen'),global('failed'),global('link')].map((path,i)=>
    ({type:'toolCall',name:'read',id:'call'+i,arguments:{path}}));
  const messages:RecordValue[]=[
    {role:'user',content:'First '+workspace+' '+global('unused')},
    {role:'assistant',content:[{type:'thinking',thinking:'HIDDEN-THOUGHT'},...calls]},
    ...calls.map(({name,id})=>({role:'toolResult',toolCallId:id,toolName:name,isError:id==='call2',
      details:{private:'RAW-TRACE'},content:[{type:'text',text:'RAW-OUTPUT'}]})),
    {role:'assistant',content:[{type:'text',text:'First answer'}]},
    {role:'user',content:'Second question'},
    {role:'assistant',content:[{type:'text',text:'Second answer'}]},
  ];
  const native:RecordValue[]=[{type:'session',version:3,id:'source',cwd:workspace,timestamp:'2025-01-01T00:00:00Z'},
    ...messages.map((message,i)=>({type:'message',id:String(i+1),parentId:i?String(i):null,message}))];
  const capture={harness:'pi' as const,harnessVersion:'1.5.2',header:{systemPrompt:'PRIVATE-PROMPT'},model:{},native,messages,notes:[]};
  const save=(flags:Parameters<typeof saveSettings>[0],include?:string[],exclude?:string[])=>{
    const saved=saveCaptureRecords(store,capture,{workspace,session:'fixture',...saveSettings(flags),include,exclude});
    return store.image(saved.image);
  };
  const paths=(id?:string)=>id?[...treePaths(store,id)].map(e=>e.path):[];
  return {save,store,paths,workspace,root,home,capture,put};
}

test('workspace baselines, includes and exclusions are independent of local rules and successful global reads',()=>{
  const {save,paths}=fixture();
  expect(save({}).workspaceMode).toBe('used');
  expect(paths(save({workspace:'all',skills:'none'}).workspace)).toEqual(['other','src/extra','src/used']);
  expect(paths(save({workspace:'used'}).workspace)).toEqual(['src/used']);
  const local=save({workspace:'none'},['src'],['src/used']);
  expect(paths(local.workspace)).toEqual(['src/extra']);
  expect(paths(local.resources)).toEqual(['AGENTS.md','CLAUDE.md','GEMINI.md','skills/one/SKILL.md','skills/two/SKILL.md']);
  expect(save({workspace:'all',skills:'none'}).resources).toBeUndefined();
  const auto=save({workspace:'none',skills:'auto'});
  expect(auto.globalSkills).toEqual(['seen']);
  expect(paths(auto.resources)).toContain('skills/seen/demo');
  expect(paths(auto.workspace)).toEqual([]);
});
