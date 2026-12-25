import {expect} from 'bun:test';
import {spawnSync} from 'node:child_process';
import {mkdirSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {dirname,join} from 'node:path';

export function expectHistoryPermissions(path:string,mode:0o600|0o700){
  const state=statSync(path);
  expect(state.isDirectory()).toBe(mode===0o700);
  if(process.platform!=='win32'){
    expect(state.mode&0o777).toBe(mode);
    return;
  }
  // Windows inherits the destination's DACL. Compare with a new sibling of
  // the same kind. This cannot make a shared parent directory private.
  const sibling=join(dirname(path),randomUUID());
  if(state.isDirectory())mkdirSync(sibling);
  else writeFileSync(sibling,'',{flag:'wx'});
  try{
    const get=state.isDirectory()?'[IO.Directory]::GetAccessControl':'[IO.File]::GetAccessControl';
    const acl=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
      "$ErrorActionPreference='Stop'; $a="+get+"($env:ITEM_PATH); $b="+get+"($env:CONTROL_PATH); "+
      "if (!$a.Access.Count -or $a.AreAccessRulesProtected -or $a.GetSecurityDescriptorSddlForm('Access') -ne $b.GetSecurityDescriptorSddlForm('Access')) { exit 1 }"],
      {env:{...process.env,ITEM_PATH:path,CONTROL_PATH:sibling},encoding:'utf8',timeout:30000});
    expect(acl.status,acl.stderr).toBe(0);
  }finally{rmSync(sibling,{recursive:state.isDirectory()});}
}
