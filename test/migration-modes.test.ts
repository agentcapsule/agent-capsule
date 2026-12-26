import {expect,test} from 'bun:test';
import {mkdtempSync,readFileSync,rmSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Store} from '../src/store.ts';
import {restoreTree} from '../src/tree.ts';

test.skipIf(process.platform==='win32')('Windows trees restore privately without changing native POSIX modes',()=>{
  const base=mkdtempSync(join(tmpdir(),'capsule-mode-'));
  try{
    const store=new Store(join(base,'store'));
    const file=(mode:number)=>store.putJson({kind:'file',mode,chunks:[store.put(Buffer.from('content'))]});
    const tree=(mode:number)=>store.putJson({kind:'tree',mode,entries:[
      {kind:'file',name:'edit',id:file(0o666)},
      {kind:'file',name:'readonly',id:file(0o444)},
      {kind:'file',name:'script',id:file(0o755)},
    ]});
    const windows=join(base,'windows');
    const root=store.putJson({kind:'tree',mode:0o666,entries:[{kind:'tree',name:'nested',id:tree(0o666)}]});
    restoreTree(store,root,windows,[],undefined,{sourceOS:'win32'});
    const mode=(...paths:string[])=>statSync(join(...paths)).mode&0o777;
    expect(mode(windows)).toBe(0o700);
    const nested=join(windows,'nested');
    expect(mode(nested)).toBe(0o700);
    expect(mode(nested,'edit')).toBe(0o600);
    expect(mode(nested,'readonly')).toBe(0o400);
    expect(mode(nested,'script')).toBe(0o600);
    expect(readFileSync(join(nested,'edit'),'utf8')).toBe('content');
    const native=join(base,'native');
    restoreTree(store,tree(0o750),native);
    expect(mode(native)).toBe(0o750);
    expect(mode(native,'script')).toBe(0o755);
  }finally{rmSync(base,{recursive:true,force:true});}
});
