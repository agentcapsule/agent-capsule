import {isDeepStrictEqual} from 'node:util';
import {portableWorkspace} from '../../portable-paths.ts';
import {jsonLines} from '../../session-io.ts';
import {storeSessionRows} from '../../native-objects.ts';
import {assertName} from '../../object-format.ts';
import {assertHostName} from '../../host-fs.ts';
import {exclusionReason} from '../../tree.ts';
import type {Store} from '../../store.ts';
import type {FileNode,Image,RecordValue,TreeNode} from '../../types.ts';

export const qwenFormat='qwenwork-text-v1';
export const qwenFilesFormat='qwenwork-files-v1';
export const qwenNotice='QwenWork text only: workspace, skills, attachments and tool activity were not captured.';
export const qwenFilesNotice='QwenWork captured only the explicitly selected files as artifacts; no skills or tool activity were captured.';
export const qwenHeader=(id:string)=>({type:'qwenwork-transcript',version:1,id});
export const maxQwenFiles=64;

export function qwenFilePath(path:string){
  const parts=path.split('/');
  if(parts.length>16 || Buffer.byteLength(path)>512)throw new Error('QwenWork file path is too long');
  for(const part of parts){
    assertName(part);
    assertHostName(part,'win32');
    if(part.startsWith('.') || exclusionReason(part.toLowerCase(),'resources') ||
      /^(?:key|id_(?:rsa|ed25519|ecdsa|dsa)|(?:agents|claude|gemini|skill)\.md)$/i.test(part) || /\.(?:pem|key|p12|pfx)$/i.test(part))
      throw new Error('QwenWork protected files and paths are not selectable');
  }
  return path;
}

function check(condition:unknown):asserts condition {
  if(!condition)throw new Error('Invalid QwenWork text archive');
}

export function qwenSourceId(first:RecordValue,header:RecordValue){
  check(typeof first?.id==='string' && /^[a-f0-9]{64}$/.test(first.id) && isDeepStrictEqual(first,qwenHeader(first.id)));
  check(isDeepStrictEqual(header,{capsuleQwenWork:first,agentGoEnvironment:{version:1}}));
  return first.id;
}

// Supplementary files are inert data, never project configuration, a link,
// or an executable. The transcript itself is identical to the text format.
export function qwenArtifactPaths(store:Pick<Store,'json'>,root:string):string[]{
  const paths:string[]=[];
  function walk(id:string,prefix:string,depth:number){
    const node=store.json<TreeNode>(id);
    check(depth<=17 && node.kind==='tree' && node.entries.length>0 && node.entries.length<=maxQwenFiles);
    const names=new Set<string>();
    for(const item of node.entries){
      const key=item.name.normalize('NFC').toLowerCase();
      check(!names.has(key) && item.id);
      names.add(key);
      const path=prefix?prefix+'/'+item.name:item.name;
      if(!depth)check((item.name==='workspace'||item.name==='attachments') && item.kind==='tree');
      else qwenFilePath(path.slice(path.indexOf('/')+1));
      if(item.kind==='tree'){
        check(prefix!=='attachments' && paths.length<maxQwenFiles);
        walk(item.id,path,depth+1);
      }else{
        const file=store.json<FileNode>(item.id);
        check(item.kind==='file' && file.kind==='file' && (file.mode&0o111)===0 && paths.length<maxQwenFiles);
        paths.push(path);
      }
    }
  }
  walk(root,'',0);
  return paths;
}

// This is an explicit text transcript, not a dump of the host's private
// database. The view consumed by the receiver must match it row for row.
export function validateQwen(bytes:Iterable<Uint8Array>,continuation:boolean,archive?:{store:Pick<Store,'json'>;image:Image}){
  check(!continuation);
  const rows=jsonLines(bytes);
  const first=rows.next().value;
  check(first);
  const image=archive?.image;
  qwenSourceId(first,archive&&image?archive.store.json(image.view.header):{capsuleQwenWork:first,agentGoEnvironment:{version:1}});
  if(archive && image){
    check((image.artifacts?image.harnessVersion===qwenFilesFormat:image.harnessVersion===qwenFormat) &&
    image.cwd===portableWorkspace && image.workspaceMode==='none' &&
    image.content?.chat==='text' && image.content.skills==='none' && !image.view.hiddenUserRows && !image.view.summaryRows && !image.leafId &&
    !image.resources && !image.resourceRoot && !image.globalSkills && !image.git && !image.gitState && !image.policy &&
    !image.parent && !image.externalServices && !image.nativeExtensions && isDeepStrictEqual(archive.store.json(image.view.model),{}) &&
    isDeepStrictEqual(archive.store.json(image.workspace),{kind:'tree',entries:[]}));
    if(image.artifacts)qwenArtifactPaths(archive.store,image.artifacts);
  }
  let count=0,last:unknown;
  for(const row of rows){
    check((row.role==='user' || count>0 && row.role==='assistant') &&
      Object.keys(row).every(key=>key==='role'||key==='content'||key==='timestamp') &&
      (row.timestamp===undefined || typeof row.timestamp==='number' && Number.isSafeInteger(row.timestamp) && row.timestamp>0) &&
      Array.isArray(row.content) && row.content.length===1);
    const block=row.content[0];
    check(block && typeof block==='object' && !Array.isArray(block) && Object.keys(block).length===2 &&
      block.type==='text' && typeof block.text==='string' && block.text.trim());
    if(archive && image)check(count<image.view.messages.length && isDeepStrictEqual(row,archive.store.json(image.view.messages[count])));
    count++;
    last=row.role;
  }
  check(last==='assistant' && (!image || image.view.messages.length===count));
}

export function selectQwenText(store:Store,image:Image,ranges:{first:number;last:number}[],protectText?:(text:string)=>string):Image {
  if(image.content?.chat!=='text')throw new Error('QwenWork supports only -c text');
  if(!ranges.length && !protectText)return image;
  const header=store.json<RecordValue>(image.view.header);
  const messages:string[]=[];
  let turn=0,answered=false;
  function* rows(){
    yield header.capsuleQwenWork;
    for(const key of image.view.messages){
      const row=store.json<RecordValue>(key);
      if(row.role==='user')turn++;
      if(ranges.length && !ranges.some(range=>turn>=range.first && turn<=range.last))continue;
      if(protectText){const [block]=row.content as RecordValue[];block.text=protectText(String(block.text));}
      messages.push(protectText?store.putJson(row):key);
      answered=row.role==='assistant';
      yield row;
    }
  }
  const native=storeSessionRows(store,rows());
  if(!answered || ranges.some(range=>range.last>turn))throw new Error('Choose answered turns within the QwenWork conversation');
  return {...image,native,view:{...image.view,messages}};
}
