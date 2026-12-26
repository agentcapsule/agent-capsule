import {win32} from 'node:path';

export const skillLauncher=(platform=process.platform)=>platform==='win32'?'cap.cmd':'cap';

// Use a relative path even for the runtime. An absolute profile name
// embedded in a UTF-8 batch file is lossy under legacy system code pages.
export function cmdLauncher(command:string,exe:string,cli:string,electron:boolean){
  const quote=(path:string)=>{
    const relative=win32.relative(win32.dirname(command),path);
    const prefix=win32.isAbsolute(relative)?'':'%~dp0';
    return '"'+prefix+relative.replaceAll('%','%%')+'"';
  };
  const invocation=' '+quote(cli)+' %*\r\n';
  return {invocation,launcher:'@echo off\r\nsetlocal DisableDelayedExpansion\r\n'+
    (electron?'set "ELECTRON_RUN_AS_NODE=1"\r\n':'')+quote(exe)+invocation};
}

export function powerShellLiteral(value:string){
  return "'"+value.replaceAll("'","''")+"'";
}

export function powerShellCommand(path:string){
  return '& '+powerShellLiteral(path);
}
