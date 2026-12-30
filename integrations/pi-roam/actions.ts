import {execFile} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {lstatSync,mkdirSync} from 'node:fs';
import {homedir} from 'node:os';
import {basename,join} from 'node:path';
import {promisify} from 'node:util';
import {home,launcher,electron} from './home.ts';
import {keyPattern} from './history.ts';

const execute=promisify(execFile);
const projects=join(homedir(),'Capsule Projects');
export type Action='sessions'|'save'|'export'|'inspect'|'load';

interface SessionRow {
  id:string;workspace:string;firstMessage?:string;title?:string;association?:string;
  updatedAtMs?:number;completedAtMs:number;skipped?:string;hasCompactionContext?:boolean;
}

// Only send display fields and the exact selector to the owner page. Keep
// worker paths, absolute project paths and selection proofs on the server.
export function sessionOptions({sessions,truncated}:{sessions:SessionRow[];truncated:boolean}){
  return {truncated,sessions:sessions.map(row=>({
    id:row.id,
    preview:row.skipped || row.firstMessage || '',
    title:!row.skipped && row.title && row.title!=='History only · '+(row.firstMessage??'')?row.title:undefined,
    compacted:!!row.hasCompactionContext,
    project:row.skipped || row.association==='history-only'?'':basename(row.workspace),
    historyOnly:row.association==='history-only',
    updated:row.updatedAtMs??row.completedAtMs,
    unavailable:!!row.skipped,
  }))};
}

// An admitted owner can pick an ID or a local ref. No free-form CLI flags,
// shell, receiver path, external registry or working directory from the page.
export function argumentsFor(action:Action,value:string){
  if(action==='sessions')return value==='picker'?['sessions','pi-roam','-n','500']:['sessions','pi-roam'];
  if(action==='save'){
    if(!/^[a-zA-Z0-9][a-zA-Z0-9._-]*@[a-zA-Z0-9._%~-]+:[1-9]\d*$/.test(value))
      throw new Error('Choose a session from the list');
    return ['save',value,'--harness','pi-roam','-c','text'];
  }
  if(!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(value))throw new Error('Expected a local Capsule name or image ID');
  if(action==='inspect')return ['inspect',value];
  if(action==='export')return ['export',value,'-o',join(home,'exports',value+'-'+randomUUID()+'.capsule')];
  if(action==='load')return ['load',value,'--to','pi-roam'];
  throw new Error('Unknown Capsule action');
}

export async function runAction(instance:string,action:Action,value:string,signal?:AbortSignal){
  const invoke=async(args:string[])=>{
    const [file,...prefix]=launcher;
    const {stdout}=await execute(file,[...prefix,...args,'--json'],{
      cwd:home,signal,timeout:120000,maxBuffer:4*1024*1024,
      env:{HOME:process.env.HOME,PATH:process.env.PATH,CAPSULE_HOME:home,CAPSULE_PI_ROAM_HOME:instance,
        ...(process.platform==='win32'?{SystemRoot:process.env.SystemRoot,USERPROFILE:process.env.USERPROFILE,
          TEMP:process.env.TEMP,TMP:process.env.TMP}:{}),...(electron?{ELECTRON_RUN_AS_NODE:'1'}:{})},
    });
    return JSON.parse(stdout);
  };
  const args=argumentsFor(action,value.trim());
  if(action==='export'||action==='load'){
    const root=action==='load'?projects:join(home,'exports');
    mkdirSync(root,{recursive:true,mode:0o700});
    if(!lstatSync(root).isDirectory())throw new Error('Expected a local Capsule directory');
  }
  if(action==='load'){
    // Resolve the ref once. Reopening the same image from the palette
    // must not allocate a second project or overwrite user edits.
    const {id}=await invoke(['inspect',args[1]]);
    if(typeof id!=='string'||!keyPattern.test(id))throw new Error('Invalid Capsule image ID');
    args[1]=id;
    const folder=createHash('sha256').update(JSON.stringify([instance,id])).digest('hex');
    const project=join(projects,folder);
    const info=lstatSync(project,{throwIfNoEntry:false});
    if(info && !info.isDirectory())throw new Error('Expected a physical Capsule project');
    if(info)args.push('--here','--dir',project);
    else args.push('--into',project);
  }
  const receipt=await invoke(args);
  if(action==='sessions'){
    if(value==='picker')return JSON.stringify(sessionOptions(receipt));
    return receipt.sessions.map((s:SessionRow)=>s.id+'  '+(s.skipped??s.firstMessage??'')).join('\n')||'No sessions';
  }
  return JSON.stringify(receipt,null,2);
}
