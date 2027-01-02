import spawn from 'cross-spawn';
import {hostCommand} from './host-command.ts';
import {closeSync,existsSync,openSync,opendirSync,readSync} from 'node:fs';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {executable} from './host-locations.ts';

export interface CodexIndexReceipt {
  status:'indexed'|'unavailable'|'pending';
  method:'app-server';
  message?:string;
  titleApplied?:boolean;
}

const validId=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const rolloutName=/^rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-([0-9a-f-]{36})(?:_([0-9a-f-]{36}))?\.jsonl$/i;
interface RolloutMeta {threadId:string;historyBase?:string}
interface RolloutFile {path:string;owner:string;physical:string}

function rolloutMeta(path:string):RolloutMeta|undefined{
  let fd:number|undefined;
  try{
    fd=openSync(path,'r');
    const buffer=Buffer.alloc(1024*1024);
    const size=readSync(fd,buffer,0,buffer.length,0);
    const end=buffer.subarray(0,size).indexOf(0x0a);
    const row=JSON.parse(buffer.subarray(0,end<0?size:end).toString('utf8'));
    if(row?.type!=='session_meta')return undefined;
    const id=row.payload?.id,base=row.payload?.history_base?.thread_id;
    if(typeof id!=='string'||!validId.test(id))return undefined;
    return {threadId:id,...(typeof base==='string'&&validId.test(base)?{historyBase:base.toLowerCase()}:{})};
  }catch{
    return undefined;
  }finally{
    if(fd!==undefined)closeSync(fd);
  }
}

// Restored lineage segments are archived under their physical file IDs; walk
// the history_base chain from the active leaf so every ancestor can be resumed.
function codexAncestry(home:string,sessionId:string):string[]{
  const files:RolloutFile[]=[];
  let entries=0;
  function walk(directory:string,depth:number){
    if(depth>4||!existsSync(directory))return;
    let iterator;
    try{iterator=opendirSync(directory);}catch{return;}
    try{
      for(let entry=iterator.readSync();entry;entry=iterator.readSync()){
        if(++entries>100000)throw new Error('Codex rollout inventory exceeds its limit');
        const path=join(directory,entry.name);
        if(entry.isDirectory()&&depth<4)walk(path,depth+1);
        else if(entry.isFile()){
          const match=rolloutName.exec(entry.name);if(!match||!validId.test(match[1])||match[2]&&!validId.test(match[2]))continue;
          files.push({path,owner:match[1].toLowerCase(),physical:(match[2]??match[1]).toLowerCase()});
        }
      }
    }finally{iterator.closeSync();}
  }
  walk(join(home,'sessions'),0);walk(join(home,'archived_sessions'),0);
  const id=sessionId.toLowerCase(),leaf=files.find(file=>file.owner===id||file.physical===id);
  if(!leaf)return [];
  const leafMeta=rolloutMeta(leaf.path);
  if(!leafMeta?.historyBase)return [];
  const ancestry:string[]=[],seen=new Set([id,leaf.physical]);
  let next:string|undefined=leafMeta.historyBase;
  while(next){
    if(seen.has(next)||ancestry.length>=32)throw new Error('Codex rollout lineage is cyclic or too deep');
    seen.add(next);
    const parent=files.filter(file=>file.physical===next).sort((a,b)=>a.path.localeCompare(b.path))[0];
    const meta=parent&&rolloutMeta(parent.path);
    if(!meta)throw new Error('Missing or unreadable Codex lineage rollout');
    ancestry.push(meta.threadId);
    next=meta.historyBase;
  }
  return ancestry.reverse();
}

/** Repair the receiver's native index through its API without sending a turn.
 * Current CLI pickers initially read SQLite, not loose files. Archived lineage
 * rollouts are resumed oldest-first so the app-server projects every inherited
 * history segment before the leaf is indexed. */
export async function indexCodexSession(home:string,sessionId:string,cwd:string,title?:string):Promise<CodexIndexReceipt>{
  const binary=process.env.CAPSULE_CODEX_BIN || executable('codex');
  if(!binary)return {status:'unavailable',method:'app-server',message:'Codex CLI was not found. Install it or add it to PATH before using the resume command.'};
  let ancestry:string[];
  try{ancestry=codexAncestry(home,sessionId);}catch(error){
    const reason=error instanceof Error?error.message:'query failed';
    return {status:'pending',method:'app-server',message:'Codex history indexing is pending (lineage: '+reason+'). Open the imported session by its resume command.'};
  }
  const env:NodeJS.ProcessEnv={...process.env,CODEX_HOME:home};delete env.CODEX_THREAD_ID;
  // Listing history does not need connectors or model access. Do not trigger
  // codex_apps authentication while registering a locally restored session.
  const {command,cwd:directory}=hostCommand(binary);
  const child=spawn.spawn(command,['app-server','--listen','stdio://','--disable','apps'],{env,cwd:directory,stdio:['pipe','pipe','ignore']});
  let sequence=0,bytes=0,stopped:Error|undefined,stage='startup';
  const pending=new Map<number,{resolve:(value:unknown)=>void;reject:(error:Error)=>void}>();
  const fail=(error:Error)=>{stopped=error;for(const request of pending.values())request.reject(error);pending.clear();};
  const closed=new Promise<void>(resolve=>child.once('close',()=>{fail(new Error('Codex history reader stopped'));resolve();}));
  child.on('error',()=>fail(new Error('Could not start Codex history reader')));
  child.stdin.on('error',()=>fail(new Error('Codex history reader closed its input')));
  const lines=createInterface({input:child.stdout});
  child.stdout.on('data',(chunk:Buffer)=>{if((bytes+=chunk.length)>8*1024*1024){fail(new Error('Codex history response exceeded its limit'));child.kill();}});
  lines.on('line',line=>{
    let response;
    try{response=JSON.parse(line);}catch{fail(new Error('Invalid Codex history response'));return;}
    const request=pending.get(response.id);if(!request)return;
    pending.delete(response.id);
    // Never echo arbitrary native errors: they can include private config.
    if(response.error)request.reject(new Error('Codex rejected the history query ('+String(response.error.code)+')'));
    else request.resolve(response.result);
  });
  const deadline=setTimeout(()=>{fail(new Error('Codex history indexing timed out'));child.kill();},Math.min(60000,15000+ancestry.length*5000));
  function rpc<T>(method:string,params:unknown):Promise<T>{
    if(stopped)return Promise.reject(stopped);
    const id=++sequence;
    return new Promise<T>((resolve,reject)=>{
      pending.set(id,{resolve:value=>resolve(value as T),reject});
      child.stdin.write(JSON.stringify({id,method,params})+'\n');
    });
  }
  type Page={data:{id:string}[];nextCursor?:string|null};
  const indexed=async()=>{
    const page=await rpc<Page>('thread/list',{cwd,currentAccountOnly:true,includedThreadIds:[sessionId],useStateDbOnly:true});
    return page.data.some(thread=>thread.id===sessionId);
  };
  try{
    stage='initialize';
    await rpc('initialize',{clientInfo:{name:'capsule_history_index',version:'1'},capabilities:{experimentalApi:true}});
    child.stdin.write(JSON.stringify({method:'initialized'})+'\n');
    for(const threadId of ancestry){
      stage='lineage';
      try{
        await rpc('thread/resume',{threadId,excludeTurns:true});
      }catch{
        // Newer app-servers reject resuming archived rollouts and require the
        // unarchive round-trip; older ones resume the archived file directly.
        await rpc('thread/unarchive',{threadId});
        try{
          await rpc('thread/resume',{threadId,excludeTurns:true});
        }finally{
          await rpc('thread/archive',{threadId});
        }
      }
    }
    stage='thread/read';
    await rpc('thread/read',{threadId:sessionId,includeTurns:false});
    stage='thread/list';
    if(!await indexed()){
      let cursor:string|null|undefined;
      for(let page=0;page<64;page++){
        const listed=await rpc<Page>('thread/list',{cwd,limit:100,modelProviders:[],currentAccountOnly:false,useStateDbOnly:false,...(cursor?{cursor}:{})});
        if(listed.data.some(thread=>thread.id===sessionId))break;
        cursor=listed.nextCursor;if(!cursor)break;
      }
    }
    if(!await indexed())throw new Error('Codex has not indexed the imported interactive session');
    if(title){
      stage='thread/name/set';
      await rpc(stage,{threadId:sessionId,name:title});
      stage='thread/read';
      const result=await rpc<{thread:{name?:string}}>(stage,{threadId:sessionId,includeTurns:false});
      if(result.thread.name!==title)throw new Error('Codex did not confirm the imported title');
      return {status:'indexed',method:'app-server',titleApplied:true};
    }
    return {status:'indexed',method:'app-server'};
  }catch(error){
    const reason=error instanceof Error?error.message:'query failed';
    return {status:'pending',method:'app-server',message:'Codex history indexing is pending ('+stage+': '+reason+'). Open the imported session by its resume command.'};
  }finally{
    clearTimeout(deadline);lines.close();child.stdin.end();
    const stop=setTimeout(()=>child.kill(),1000);
    await closed;clearTimeout(stop);
  }
}
