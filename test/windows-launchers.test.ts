import {expect,test} from 'bun:test';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {bundledCodex,windowsCodex} from '../src/host-locations.ts';
import {windowsResume} from '../src/cli-paths.ts';

test('Windows prefers a verified Desktop CLI over PATH and npm, with an explicit override first',()=>{
  const root=mkdtempSync(join(process.env.AGENT_GO_TEST_TMP??tmpdir(),"User's 测试-"));
  try{
    const resources=join(root,'app','resources'),cli=join(resources,'codex.exe');
    const tools=join(root,'tools'),standalone=join(tools,process.platform==='win32'?'codex.exe':'codex');
    for(const dir of [resources,tools,join(root,'npm')])mkdirSync(dir,{recursive:true});
    for(const file of [cli,standalone,join(root,'npm','codex.cmd')])writeFileSync(file,'',{mode:0o755});
    const env={PATH:tools,PATHEXT:'.EXE;.CMD',APPDATA:root};
    const desktop=()=>bundledCodex(root,()=>'  --no-daemon\n  Run without the server');
    expect(windowsCodex(env,desktop)).toMatchObject({binary:cli,noDaemon:true});
    expect(windowsCodex({...env,CAPSULE_CODEX_BIN:standalone},()=>{throw new Error('Unexpected lookup');})?.binary).toBe(standalone);
    expect(windowsCodex(env,()=>undefined)?.binary.toLowerCase()).toBe(standalone.toLowerCase());
    expect(windowsCodex({...env,PATH:''},()=>bundledCodex(root,()=>undefined))?.binary).toBe(join(root,'npm','codex.cmd'));
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('Windows finds a relocated CLI inside the registered package without probing the GUI',()=>{
  const root=mkdtempSync(join(process.env.AGENT_GO_TEST_TMP??tmpdir(),'codex-package-'));
  try{
    const app=join(root,'app'),resources=join(app,'resources'),tools=join(resources,'runtime','bin');
    mkdirSync(tools,{recursive:true});
    writeFileSync(join(app,'Codex.exe'),'',{mode:0o755});
    const original=join(resources,'codex.exe'),updated=join(tools,'codex.exe');
    const checked:string[]=[];
    const probe=(file:string)=>{checked.push(file);return file===updated?'Usage: codex [OPTIONS]':undefined;};
    expect(bundledCodex(root,probe)).toBeUndefined();
    expect(checked).toEqual([]);
    writeFileSync(updated,'',{mode:0o755});
    expect(bundledCodex(root,probe)).toMatchObject({binary:updated,noDaemon:false});
    writeFileSync(original,'',{mode:0o755});
    expect(bundledCodex(root,probe)).toMatchObject({binary:updated,noDaemon:false});
    expect(checked).toEqual([updated,original,updated]);
    expect(bundledCodex('.',probe)).toBeUndefined();
    expect(bundledCodex(join(root,'uninstalled'),probe)).toBeUndefined();
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('PowerShell resume quotes names and restores the previous host state',()=>{
  const command=windowsResume("a'b [test]","My $CLI's.cmd",['resume'],"id'1",'CODEX_HOME',"User's profile");
  expect(command).toContain("Push-Location -LiteralPath 'a''b [test]' -ErrorAction Stop");
  expect(command).toContain("$env:CODEX_HOME='User''s profile'");
  expect(command).toContain("& 'My $CLI''s.cmd' resume 'id''1'");
  expect(command).toContain('finally { $env:CODEX_HOME=$oldHome; $env:PATH=$oldPath; Pop-Location }');
});
