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

export const powerShellWord=(value:string)=>"'"+value.replaceAll("'","''")+"'";
export const powerShellCommand=(path:string)=>'& '+powerShellWord(path);

export const windowsCommands=new Set([
  'version','recall','history','setup','doctor','sessions','images','plan',
  'save','inspect','audit','export','import','load','move','fork','diff',
]);

export const windowsHelp=[
  'Agent Capsule · Windows',
  '  cap doctor                         Check local clients and storage',
  '  cap sessions [--all]               Browse sessions without saving a selection',
  '  cap sessions --remember            Save row numbers for the following commands',
  '  cap save 1 -o work.capsule         Save a listed session and workspace',
  '  cap inspect work.capsule           Inspect before loading',
  '  cap load work.capsule --to codex --into ./copy',
  '  cap move 1 --to claude             Continue locally in Claude Code',
  '  Local migration preview: specify --to codex or --to claude.',
  '  Also available: plan, images, audit, export, import, fork and diff.',
  '  cap setup --skills [--antigravity]   Install conversation history skills',
  '  cap recall                         Choose Unix SSH hosts to add to this computer',
  '  cap recall --list-hosts            List SSH aliases without connecting',
  '  cap recall [--local | --host NAME ... | --all-hosts]',
  '  cap recall export [--index] [-o chats.hcapsule]',
  '  cap recall import FILE [--on-conflict keep-both]',
  '  cap setup --browser                 Show the Chrome extension folder',
  '  cap recall --web                    Receive selected chats from Chrome on this computer',
  '  cap recall agentsview <chatgpt|gemini> <sessions.db>',
  '  cap history [text] [--json]         Browse local history',
  '  cap history --status [--json]       Check the last local collection',
  'Run cap <command> --help for options. Plugin setup, remote migration and sandbox rebuild require WSL2.',
].join('\n');
