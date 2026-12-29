import {createHash,randomUUID} from 'node:crypto';
import {constants,closeSync,fstatSync,fsyncSync,linkSync,lstatSync,mkdirSync,openSync,readFileSync,readdirSync,realpathSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {basename,dirname,isAbsolute,join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {history,keyPattern,type Line} from './history.ts';

const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const sessionPattern=/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,199}$/;
type Request={version:1;image:string;instance:string;workspace:string;identity:string;lines:Line[]};
export type Job=Request & {key:string};
export type Receipt={status:'registered'|'queued'|'failed';instance:string;key:string;workspace:string;sessionId?:string;error?:string;stage?:'prepare'};
// Preparing may wait for the device and owner. Only the returned operation
// may allocate a workspace. Direct bridges reserve before calling create.
export type Bridge=({create(job:Job):Promise<string>} | {prepareCreate(job:Job):Promise<()=>Promise<string>>}) & {
  commit(sessionId:string,job:Job):Promise<void>;
};
export const importTitle=(key:string)=>'Capsule '+key.slice(0,12);
function uncertainCreation(key:string){
  return new Error('Pi Roam session creation could not be confirmed. Automatic creation is blocked. Check this instance for "'+importTitle(key)+'" before choosing a new destination.');
}

function privateDir(path:string){
  mkdirSync(path,{recursive:true,mode:0o700});
  const info=lstatSync(path);
  if(!info.isDirectory() || (process.getuid && (info.uid!==process.getuid() || (info.mode&0o077)!==0)))
    throw new Error('Capsule inbox must be a private directory');
  return path;
}

export function folderIdentity(path:string){
  const stat=lstatSync(path,{bigint:true});
  if(!isAbsolute(path)||dirname(path)===path||!stat.isDirectory()||realpathSync(path)!==path)
    throw new Error('Capsule requires a physical project directory');
  return stat.dev+':'+stat.ino;
}

function read(path:string){
  let fd;
  try{fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);}
  catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return;throw error;}
  try{
    const stat=fstatSync(fd);
    if(!stat.isFile() || stat.size>56*1024*1024 || (process.getuid && (stat.uid!==process.getuid() || (stat.mode&0o077)!==0)))
      throw new Error('Unsafe Capsule inbox file');
    return JSON.parse(readFileSync(fd,'utf8'));
  }finally{closeSync(fd);}
}

// Publish by hard link for first-writer-wins. Never overwrite a request or
// the link from its import key to the server's allocated session.
function publish(path:string,value:unknown,replace=false){
  const tmp=join(dirname(path),'.'+randomUUID());
  const fd=openSync(tmp,'wx',0o600);
  try{
    try{writeFileSync(fd,JSON.stringify(value));fsyncSync(fd);}finally{closeSync(fd);}
    if(replace)renameSync(tmp,path);
    else linkSync(tmp,path);
    return true;
  }catch(error){
    if(!replace && (error as NodeJS.ErrnoException).code==='EEXIST')return false;
    throw error;
  }finally{try{unlinkSync(tmp);}catch{/* already renamed */}}
}

export function inbox(home:string,instance:string){
  if(!isAbsolute(instance))throw new Error('Expected Pi instance directory');
  const root=privateDir(join(privateDir(join(home,'pi-roam-inbox')),digest(instance)));
  return {instance,root,pending:privateDir(join(root,'pending')),receipts:privateDir(join(root,'receipts')),
    bindings:privateDir(join(root,'bindings')),listener:join(root,'listener.json')};
}
type Inbox=ReturnType<typeof inbox>;
const ticket=(queue:Inbox,key:string)=>({key,instance:queue.instance,listener:queue.listener,
  request:join(queue.pending,key+'.json'),receipt:join(queue.receipts,key+'.json')});

export function existingTicket(queue:Inbox,key:string,workspace:string){
  if(!keyPattern.test(key))throw new Error('Invalid Pi Roam registration ID');
  const job=ticket(queue,key);
  if(!read(job.receipt) && !read(job.request))throw new Error('Missing Pi Roam registration');
  return {...job,workspace};
}

export function enqueue(queue:Inbox,image:string,workspace:string,rows:unknown){
  if(!keyPattern.test(image))throw new Error('Invalid Capsule image ID');
  const job:Request={version:1,image,instance:queue.instance,workspace,identity:folderIdentity(workspace),lines:history(rows)};
  const next={...ticket(queue,digest(job)),workspace};
  const existing=read(next.receipt);
  // Retry on the allocated session, or before allocation was ever attempted.
  // A missing binding alone cannot prove that a creation was never sent.
  if(existing?.status==='failed' && existing.key===next.key && existing.instance===queue.instance && existing.workspace===workspace){
    const binding=read(join(queue.bindings,next.key+'.json'));
    if(binding?.sessionId || (existing.stage==='prepare' && binding===undefined))unlinkSync(next.receipt);
  }
  if(!read(next.receipt))publish(next.request,job);
  return next;
}

export async function acknowledgement(job:ReturnType<typeof enqueue>,timeout=5000):Promise<Receipt>{
  const {instance,key,workspace}=job;
  const end=performance.now()+timeout;
  for(;;){
    const receipt=read(job.receipt);
    if(receipt){
      if(receipt.key!==key||receipt.instance!==instance||receipt.workspace!==workspace||
        !(receipt.status==='registered' && typeof receipt.sessionId==='string' && sessionPattern.test(receipt.sessionId) ||
          receipt.status==='failed' && typeof receipt.error==='string'))throw new Error('Mismatched Pi Roam registration receipt');
      return receipt;
    }
    const pid=read(job.listener)?.pid;
    if(!Number.isSafeInteger(pid)||pid<1||performance.now()>=end)break;
    try{process.kill(pid,0);}catch{break;}
    await delay(50);
  }
  return {status:'queued',instance,key,workspace};
}

function validate(value:Request,key:string,instance:string):Job{
  if(value?.version!==1 || value.instance!==instance || !keyPattern.test(value.image) || digest(value)!==key ||
    folderIdentity(value.workspace)!==value.identity)throw new Error('Invalid or changed Capsule import destination');
  return {...value,key,lines:history(value.lines)};
}

// Only the server for this instance consumes this queue. Persist its allocation
// before calling the worker. An interrupted make has an ambiguous outcome and
// must never automatically create a second session.
const consumers=new Map<string,Promise<void>>();
export function drain(queue:Inbox,bridge:Bridge,signal?:AbortSignal):Promise<void>{
  const active=consumers.get(queue.root);
  if(active)return active;
  const work=consume(queue,bridge,signal).finally(()=>consumers.delete(queue.root));
  consumers.set(queue.root,work);
  return work;
}

async function consume(queue:Inbox,bridge:Bridge,signal?:AbortSignal){
  for(const name of readdirSync(queue.pending)){
    if(signal?.aborted)return;
    const key=basename(name,'.json');
    if(!keyPattern.test(key)||name!==key+'.json')continue;
    const {instance,receipt,request}=ticket(queue,key);
    const binding=join(queue.bindings,name);
    let workspace='';
    let stage:'prepare'|'create'|undefined;
    try{
      if(read(receipt)){unlinkSync(request);continue;}
      const raw=read(request);
      if(!raw)continue;
      if(typeof raw.workspace==='string')workspace=raw.workspace;
      const job=validate(raw,key,instance);
      const previous=read(binding);
      let sessionId=previous?.sessionId;
      if(!sessionId){
        if(previous!==undefined)throw uncertainCreation(key);
        stage='prepare';
        const create='prepareCreate' in bridge?await bridge.prepareCreate(job):()=>bridge.create(job);
        stage=undefined;
        if(signal?.aborted)return;
        validate(raw,key,instance);
        if(!publish(binding,{creating:true}))throw uncertainCreation(key);
        stage='create';
        sessionId=await create();
        if(typeof sessionId!=='string'||!sessionPattern.test(sessionId))throw new Error('Invalid Pi Roam session ID');
        publish(binding,{sessionId},true);
        stage=undefined;
      }
      if(signal?.aborted)return;
      if(typeof sessionId!=='string'||!sessionPattern.test(sessionId))throw new Error('Invalid Pi Roam session binding');
      validate(raw,key,instance);
      try{await bridge.commit(sessionId,job);}
      catch{
        // An interrupted RPC may already have committed. The marker makes
        // one re-read safe, including after a worker restart.
        if(signal?.aborted)return;
        validate(raw,key,instance);
        await bridge.commit(sessionId,job);
      }
      publish(receipt,{status:'registered',instance,key,workspace,sessionId});
      unlinkSync(request);
    }catch(error){
      if(signal?.aborted)return;
      const reason=stage==='create'?uncertainCreation(key):error;
      publish(receipt,{status:'failed',instance,key,workspace,...(stage==='prepare'?{stage}:{}),
        error:reason instanceof Error?reason.message:'Pi Roam import failed'});
    }
  }
}

export async function listen(queue:Inbox,bridge:Bridge,signal:AbortSignal){
  const nonce=randomUUID();
  publish(queue.listener,{pid:process.pid,nonce},true);
  try{
    while(!signal.aborted){
      await drain(queue,bridge,signal);
      await delay(300,undefined,{signal});
    }
  }catch(error){if(!signal.aborted)throw error;}
  finally{if(read(queue.listener)?.nonce===nonce)unlinkSync(queue.listener);}
}
