import {closeSync,constants,fstatSync,lstatSync,mkdirSync,openSync,readSync,realpathSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {basename,dirname,isAbsolute,join,relative,resolve,sep} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {readLocalQwen} from '../../history/office/archive.ts';
import type {OfficeAssetSelection} from '../../history/office/database.ts';
import {localQwenAssets} from '../../history/office/local.ts';
import {inside} from '../../paths.ts';
import {SessionChangedError} from '../../session-io.ts';
import type {SessionFileSelection} from '../types.ts';
import {maxQwenFiles,qwenFilePath} from './format.ts';

const maxFileBytes=50*1024**2;
const maxTotalBytes=128*1024**2;

function checkedName(value:unknown){
  if(typeof value!=='string'||value.includes('/'))return;
  try{return qwenFilePath(value);}catch{return;}
}

function localFiles(capsuleHome:string,id:string,revision:string){
  const indexed=readLocalQwen(capsuleHome,id,revision);
  if(!indexed)throw new SessionChangedError();
  const home=realpathSync(process.env.HOME??homedir());
  const selected:OfficeAssetSelection={id:indexed.nativeId,files:[]};
  const {root,session}=localQwenAssets(home,indexed.profile,selected);
  if(!session || !('messages' in session) || session.gaps.length || !isDeepStrictEqual(indexed.messages,session.messages))
    throw new Error('QwenWork conversation no longer matches the local database. Run cap recall again.');
  const first=indexed.messages.findIndex(row=>row.role==='user');
  const last=indexed.messages.findLastIndex(row=>row.role==='assistant');
  if(first<0||last<=first)throw new Error('Select a QwenWork conversation with a completed visible exchange.');
  const users=new Set(indexed.messages.slice(first,last).filter(row=>row.role==='user').map(row=>row.id));
  const uploads=join(root,'workspace');
  const directory=selected.directory;
  const attachments=selected.files.flatMap(file=>{
    if(!users.has(file.message))return [];
    // Do not fetch the part URL or open a path outside QwenWork's upload
    // cache. A workspace file outside that cache can be chosen with -I.
    const candidate=typeof file.path==='string' && isAbsolute(file.path) && resolve(file.path)===file.path && inside(uploads,file.path)
      ?file.path:undefined;
    const parts=candidate?relative(uploads,candidate).split(sep):[];
    const managed=parts.length===4 && directory===join(uploads,...parts.slice(0,2));
    const path=(parts.length===3||managed) && parts.at(-2)==='uploads' && parts.every(checkedName)?candidate:undefined;
    // Desktop clipboard images can use the full cache path as `filename`.
    // Expose only its basename, and only after binding it to the cache path.
    const name=checkedName(path && file.name===path?basename(path):file.name);
    return name?[{name,path}]:[];
  });
  let workspace:string|undefined;
  if(directory && isAbsolute(directory) && !/[\x00-\x1f]/.test(directory)){
    // Require the recorded root to be canonical and refuse redirects beneath it.
    const absolute=resolve(directory);
    try{
      if(directory===absolute && realpathSync(absolute)===absolute && lstatSync(absolute).isDirectory() && !inside(absolute,home) &&
        (!inside(root,absolute)||absolute!==uploads && inside(uploads,absolute))){
        const parts=relative(home,absolute).split(sep);
        if(!inside(home,absolute)||parts.every(part=>!part.startsWith('.'))||inside(uploads,absolute))workspace=absolute;
      }
    }catch(error){
      if(!['ENOENT','ENOTDIR','EACCES','EPERM','ELOOP'].includes((error as NodeJS.ErrnoException).code??''))throw error;
    }
  }
  return {workspace,attachments};
}

export function inspectQwenFiles(home:string,id:string,revision:string){
  const {workspace,attachments}=localFiles(home,id,revision);
  const counts=new Map<string,number>();
  for(const {name} of attachments)counts.set(name,(counts.get(name)??0)+1);
  return {workspace:workspace??null,attachments:attachments.map(({name,path})=>({name,
    selectable:!!path && counts.get(name)===1 && isRegular(path)}))};
}

function isRegular(path:string){
  try{
    const stat=lstatSync(path);
    return stat.isFile() && stat.nlink===1 && stat.size<=maxFileBytes && realpathSync(path)===path;
  }catch{return false;}
}

function readFile(path:string,limit:number){
  const before=lstatSync(path,{bigint:true});
  const unchanged=(after:typeof before)=>after.isFile() && after.nlink===1n && after.dev===before.dev && after.ino===before.ino &&
    after.size===before.size && after.mtimeNs===before.mtimeNs && after.ctimeNs===before.ctimeNs;
  if(!unchanged(before)||before.size>limit||realpathSync(path)!==path)
    throw new Error('Selected QwenWork file is unsafe or exceeds the size limit.');
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    if(!unchanged(fstatSync(fd,{bigint:true}))||realpathSync(path)!==path)throw new SessionChangedError();
    const bytes=Buffer.allocUnsafe(Number(before.size));
    for(let at=0;at<bytes.length;){
      const n=readSync(fd,bytes,at,bytes.length-at,at);
      if(!n)throw new SessionChangedError();
      at+=n;
    }
    if(!unchanged(fstatSync(fd,{bigint:true}))||!unchanged(lstatSync(path,{bigint:true}))||realpathSync(path)!==path)
      throw new SessionChangedError();
    return bytes;
  }finally{closeSync(fd);}
}

export function stageQwenFiles(home:string,id:string,revision:string,selection:SessionFileSelection,directory:string){
  if(selection.workspace.length+selection.attachments.length>maxQwenFiles)
    throw new Error(`Choose at most ${maxQwenFiles} QwenWork files.`);
  const {workspace,attachments}=localFiles(home,id,revision);
  const artifacts=join(directory,'artifacts');
  const canonicalNames=new Map<string,string>();
  let total=0;
  function stage(relativePath:string,source:string){
    for(let p=relativePath;p!=='.';p=dirname(p).split(sep).join('/')){
      const key=p.normalize('NFC').toLowerCase(),existing=canonicalNames.get(key);
      if(existing && (existing!==p||p===relativePath))throw new Error('Duplicate or conflicting QwenWork file selection');
      canonicalNames.set(key,p);
    }
    let bytes:Buffer;
    try{bytes=readFile(source,Math.min(maxFileBytes,maxTotalBytes-total));}
    catch(error){
      if(error instanceof SessionChangedError)throw error;
      throw new Error('Selected QwenWork file is missing, unsafe, unreadable, or exceeds the size limit.',{cause:error});
    }
    total+=bytes.length;
    const target=join(artifacts,relativePath);
    mkdirSync(dirname(target),{recursive:true,mode:0o700});
    writeFileSync(target,bytes,{flag:'wx',mode:0o600});
  }
  for(const name of selection.workspace){
    if(!workspace)throw new Error('The selected QwenWork conversation has no available local workspace.');
    stage('workspace/'+qwenFilePath(name),join(workspace,name));
  }
  for(const name of selection.attachments){
    if(!checkedName(name))throw new Error('Choose a QwenWork attachment by its exact filename.');
    const matches=attachments.filter(file=>file.name===name);
    if(matches.length!==1||!matches[0].path)throw new Error('QwenWork attachment is missing, ambiguous, or not stored in the local upload cache.');
    stage('attachments/'+name,matches[0].path);
  }
  return artifacts;
}
