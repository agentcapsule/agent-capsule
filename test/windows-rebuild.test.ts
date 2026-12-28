import {expect,test} from 'bun:test';
import {spawnSync} from 'node:child_process';
import {existsSync,linkSync,mkdirSync,mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,win32} from 'node:path';
import {SandboxRuntimeConfigSchema, VENDORED_SRT_WIN_EXE} from '@anthropic-ai/sandbox-runtime';
import {fileURLToPath} from 'node:url';
import {checkWindowsRebuild,newWindowsGrants,windowsRebuildCommand,windowsRebuildPolicy,windowsSandboxHelper} from '../src/windows-rebuild.ts';

function fixture(run:(root:string)=>void) {
  const root=mkdtempSync(join(process.env.AGENT_GO_TEST_TMP??tmpdir(),'rebuild [sample] '));
  try{run(root);}finally{rmSync(root,{recursive:true,force:true});}
}

test('Windows rebuild selects the packaged SRT helper and grants literal output paths only',()=>{
  const helper=windowsSandboxHelper(fileURLToPath(import.meta.resolve('@anthropic-ai/sandbox-runtime')));
  expect(helper).toBe(VENDORED_SRT_WIN_EXE);
  const settings=SandboxRuntimeConfigSchema.parse(windowsRebuildPolicy(helper,['project [test]'],['project [test]/cache']));
  expect(settings.windows).toMatchObject({backend:'srt-win',srtWin:{path:helper}});
  expect(settings.filesystem.allowRead).toEqual([{path:'project [test]',literal:true}]);
  expect(settings.filesystem.allowWrite).toEqual([{path:'project [test]/cache',literal:true}]);
  expect(settings.network).toMatchObject({allowedDomains:[],strictAllowlist:true,allowLocalBinding:false});
});

test('Windows cleanup preserves pre-existing grants across spelling changes',()=>{
  const root=win32.join('Z:', 'synthetic');
  const held=win32.join(root,'cache'),fresh=win32.join(root,'new');
  expect(newWindowsGrants([held,fresh],[win32.toNamespacedPath(held.toUpperCase())])).toEqual([fresh]);
});

test('Windows rebuild rejects aliases and grants overlapping locks before creating outputs',()=>fixture(root=>{
  const file={path:'project.lock',bytes:0,sha256:'0'.repeat(64)};
  const contract={id:'cache',cwd:'.',argv:['node'],paths:['cache'],locks:[file],outputs:[{...file,path:'cache/output'}]};
  writeFileSync(join(root,file.path),'');
  expect(()=>checkWindowsRebuild(root,contract)).not.toThrow();
  for(const path of ['PROJECT.LOCK','cache/../other','cache.','cache:stream','AUX','cache//out']){
    expect(()=>checkWindowsRebuild(root,{...contract,paths:[path]})).toThrow();
  }
  const other=join(root,'other');
  mkdirSync(other);
  symlinkSync(other,join(root,'cache'),process.platform==='win32'?'junction':'dir');
  expect(()=>checkWindowsRebuild(root,contract)).toThrow('links');
  linkSync(join(root,file.path),join(root,'alias'));
  expect(()=>checkWindowsRebuild(root,{...contract,paths:['alias']})).toThrow('links');
}));

test('the Windows sandbox relay preserves argument boundaries and reports errors and timeout',()=>fixture(root=>{
  const run=(argv:string[],timeoutMs=5000)=>{
    const {shell,data}=windowsRebuildCommand(argv,timeoutMs);
    const child=spawnSync(shell.exe,[...shell.args,data],{cwd:root,shell:false,encoding:'utf8',timeout:10000});
    if(child.error)throw child.error;
    return child.status;
  };
  writeFileSync(join(root,'check.cjs'),"require('node:fs').writeFileSync('args',JSON.stringify(process.argv.slice(2)))");
  const args=['space 中文','a"b','%PATH%','x & echo changed > injected','end\\','-flag'];
  expect(run([process.execPath,'check.cjs',...args])).toBe(0);
  expect(JSON.parse(readFileSync(join(root,'args'),'utf8'))).toEqual(args);
  expect(existsSync(join(root,'injected'))).toBe(false);
  expect(run([process.execPath,'-e','process.exit(19)'])).toBe(19);
  expect(run(['capsule-missing-rebuild-tool'])).toBe(127);
  expect(run([process.execPath,'-e','setTimeout(()=>{},500)'],30)).toBe(124);
}),20000);
