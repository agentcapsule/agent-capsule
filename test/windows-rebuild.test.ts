import {expect,test} from 'bun:test';
import {spawnSync} from 'node:child_process';
import {existsSync,linkSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,win32} from 'node:path';
import {SandboxRuntimeConfigSchema, VENDORED_SRT_WIN_EXE} from '@anthropic-ai/sandbox-runtime';
import {fileURLToPath} from 'node:url';
import {checkWindowsRebuild,newWindowsGrants,windowsFailureDetail,windowsRebuildCommand,windowsRebuildPolicy,windowsSandboxHelper} from '../src/windows-rebuild.ts';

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
    return child;
  };
  writeFileSync(join(root,'check.cjs'),"require('node:fs').writeFileSync('args',JSON.stringify(process.argv.slice(2)))");
  const args=['space 中文','a"b','%PATH%','x & echo changed > injected','end\\','-flag'];
  expect(run([process.execPath,'check.cjs',...args]).status).toBe(0);
  expect(JSON.parse(readFileSync(join(root,'args'),'utf8'))).toEqual(args);
  expect(existsSync(join(root,'injected'))).toBe(false);
  const failed=run([process.execPath,'-e',`require('node:fs').writeSync(2,'EPERM: synthetic private text');process.exit(19)`]);
  expect(failed.status).toBe(19);
  expect(failed.stderr.trim()).toBe('[capsule:build:EPERM]');
  expect(windowsFailureDetail(failed.stderr)).toBe('build command, EPERM');
  expect(windowsFailureDetail('arbitrary SRT output')).toBe('Windows sandbox startup');
  expect(windowsFailureDetail('CreateProcessAsUserW(private)')).toBe('Windows sandbox startup, CreateProcessAsUserW');
  expect(windowsFailureDetail('[capsule:build:PRIVATE]')).toBe('build command');
  const missing=run(['capsule-missing-rebuild-tool']);
  expect(missing.status).toBe(127);
  expect(missing.stderr.trim()).toBe('[capsule:spawn:ENOENT]');
  expect(windowsFailureDetail(missing.stderr)).toBe('command launch, ENOENT');
  expect(run([process.execPath,'-e','setTimeout(()=>{},500)'],30).status).toBe(124);
}),20000);

test('Node can load a regular build entry when profile metadata above the workspace is denied',()=>fixture(root=>{
  const node=process.env.CAPSULE_NODE24??Bun.which('node')!;
  // A runner's temp directory can itself be an alias. Only the final
  // case below should exercise a redirected entry path.
  const workspace=join(realpathSync.native(root),'workspace');
  const cwd=join(workspace,'src');
  mkdirSync(cwd,{recursive:true});
  // Model a profile ACL: opening the granted file directly works, but
  // Node's component-by-component realpath walk fails above the grant.
  writeFileSync(join(cwd,'profile.cjs'),`
    const fs=require('node:fs'), path=require('node:path');
    const realpath=fs.realpathSync;
    fs.realpathSync=Object.assign(function(file,options){
      if(path.basename(file)==='build.mjs')
        throw Object.assign(Error('synthetic profile denial'),{syscall:'lstat',code:'EPERM',path:path.resolve('../..')});
      return realpath(file,options);
    },{native:realpath.native});
  `);
  writeFileSync(join(cwd,'build.mjs'),`
    import {writeFileSync} from 'node:fs';
    writeFileSync('result',JSON.stringify([process.argv.slice(2),process.execArgv]));
  `);
  const args=['中文 & %PATH%','--flag'];
  const run=(entry:string,denied:boolean)=>{
    const {shell,data}=windowsRebuildCommand([node,entry,...args],5000);
    const env={...process.env,NODE_OPTIONS:denied?'--require=./profile.cjs':''};
    return spawnSync(node,[...shell.args.filter(arg=>arg!=='--no-env-file'),data],{cwd,env,encoding:'utf8'});
  };
  for(const denied of [false,true]){
    const child=run('build.mjs',denied);
    expect(child.status,child.stderr).toBe(0);
    expect(JSON.parse(readFileSync(join(cwd,'result'),'utf8'))).toEqual([args,denied?['--preserve-symlinks-main']:[]]);
  }
  symlinkSync(cwd,join(workspace,'alias'),process.platform==='win32'?'junction':'dir');
  expect(run('../alias/build.mjs',true).status).toBe(1);
}),20000);
