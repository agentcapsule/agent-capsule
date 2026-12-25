import {expect,test} from 'bun:test';
import {mappedPath,portableLinkTarget,relocate} from '../src/paths.ts';
import {join} from 'node:path';
import {relocateBuiltinPaths} from '../src/tool-paths.ts';
import {workspacePath} from '../src/workspace-mode.ts';
import {assertName} from '../src/store.ts';
import {sourceLabelPath} from '../scripts/build-label.ts';

test('Bun source labels keep drive roots when the checkout and runtime are on different volumes',()=>{
  expect(sourceLabelPath('../../../C:/依赖 A/project.ts','win32')).toBe('C:/依赖 A/project.ts');
  expect(sourceLabelPath('..\\..\\D:\\src\\index.ts','win32')).toBe('D:\\src\\index.ts');
  expect(sourceLabelPath('../../other/index.ts','win32')).toBe('../../other/index.ts');
  expect(sourceLabelPath('../C:/src/index.ts','linux')).toBe('../C:/src/index.ts');
});

test('portable bindings use source and receiver syntax independently',()=>{
  const windows='D:\\Work A', unix='/projects/目标';
  expect(mappedPath('d:/work a/src/a.ts',[[windows,unix]])).toBe(unix+'/src/a.ts');
  expect(mappedPath(unix+'/src/a.ts',[[unix,windows]])).toBe(windows+'\\src\\a.ts');
  expect(mappedPath('D:\\Work AB\\a.ts',[[windows,unix]])).toBeUndefined();
  expect(mappedPath('E:\\Work A\\a.ts',[[windows,unix]])).toBeUndefined();
  expect(mappedPath('\\\\server\\share\\project\\x', [['\\\\server\\share\\project',unix]])).toBe(unix+'/x');
  expect(relocate({arguments:JSON.stringify({file_path:'D:/Work A/源.ts'})},[[windows,unix]]))
    .toEqual({arguments:JSON.stringify({file_path:unix+'/源.ts'})});
  const toUnix={sourceCwd:windows,sourceHome:'D:\\',pathMappings:[[windows,unix]] as [string,string][]};
  for(const path of ['src\\a.ts','file:///D:/Work%20A/src/a.ts','~\\Work A\\src\\a.ts'])
    expect(relocateBuiltinPaths('pi','read',{path},unix,toUnix).args.path).toBe(unix+'/src/a.ts');
  expect(relocateBuiltinPaths('pi','read',{path:'~\\other'},unix,toUnix).unavailable).toBeDefined();
  expect(relocateBuiltinPaths('pi','read',{path:'src/a.ts'},windows,
    {sourceCwd:unix,pathMappings:[[unix,windows]]}).args.path).toBe(windows+'\\src\\a.ts');
});

test.if(process.platform==='win32')('Windows validates user paths and archive components separately',()=>{
  const root=process.cwd();
  expect(portableLinkTarget(root,join(root,'alias'),root.replaceAll('\\','/')+'/src/index.ts')).toBe('src/index.ts');
  expect(workspacePath('.\\目录\\file.ts')).toBe('目录/file.ts');
  for(const path of ['..\\x','dir\\..\\x','C:\\x','\\\\host\\share','\\.git','a\\.git\\config'])
    expect(()=>workspacePath(path)).toThrow();
  for(const name of ['dir\\file','a:b','foo.','foo ','NUL','con.txt','Lpt1.log','COM²','a?b'])
    expect(()=>assertName(name)).toThrow('Invalid path component');
  for(const name of ['auxiliary','context.md','中文','com10.txt'])assertName(name);
});
