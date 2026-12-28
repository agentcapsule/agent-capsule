import {existsSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {capsuleHome} from '../../capsule-paths.ts';
import {singleLine} from '../../display-text.ts';
import {indexName,epoch} from '../../history/index.ts';
import {localQwenCandidates,readLocalQwen} from '../../history/office/archive.ts';
import type {Session} from '../../history/read.ts';
import type {SaveOptions} from '../../image.ts';
import {nativeAdmission} from '../../json-admission.ts';
import {portableWorkspace} from '../../portable-paths.ts';
import {MAX_SESSION_RECORD_BYTES,SessionChangedError,stamp,writeJsonRows} from '../../session-io.ts';
import type {RecordValue} from '../../types.ts';
import {harnessDialects} from '../tool-catalog.ts';
import type {HarnessAdapter,IndexedSession,SessionRecord} from '../types.ts';
import {stageQwenFiles} from './files.ts';
import {qwenArtifactPaths,qwenFilesFormat,qwenFilesNotice,qwenFormat,qwenHeader,qwenNotice,qwenSourceId} from './format.ts';

const refresh='Run cap recall --local --harness qwenwork, then cap sessions --harness qwenwork.';
const tailNote='QwenWork omitted text before the first question or after the last visible answer.';

function transcript(source:Session){
  if(source.gaps.length)return;
  const first=source.messages.findIndex(message=>message.role==='user');
  let end=source.messages.length;
  while(end>first+1 && source.messages[end-1].role!=='assistant')end--;
  if(first<0 || end<=first+1)return;
  const messages=source.messages.slice(first,end);
  return {id:source.id,messages,modified:epoch(messages.at(-1)!.time)??0,
    notes:[qwenNotice,...(first||end!==source.messages.length?[tailNote]:[])]};
}

function readThread(path:string,record?:SessionRecord){
  if(record?.harness!=='qwenwork' || !record.historyOnly || path!==join(dirname(dirname(path)),'history',indexName))
    throw new Error('Select an indexed QwenWork session. '+refresh);
  const row=readLocalQwen(dirname(dirname(path)),record.id,record.revision);
  if(!row)throw new SessionChangedError();
  return transcript(row);
}

function selected(path:string,record?:SessionRecord){
  const thread=readThread(path,record);
  if(!thread)throw new SessionChangedError();
  return thread;
}

export function qwenSaveOptions(options:SaveOptions):SaveOptions {
  if(options.record?.harness!=='qwenwork' || !options.record.historyOnly)throw new Error('Select an indexed QwenWork session. '+refresh);
  if(options.workspaceMode && options.workspaceMode!=='none' || options.content && (options.content.chat!=='text' || options.content.skills!=='none') ||
    options.view || options.leaf || options.parent || options.resources || options.workspaceAlias || options.include?.length ||
    options.includeEphemeral || options.runtime || options.activeCaller)throw new Error('QwenWork supports only -c text -w none -s none, without includes, views, leaf or parent');
  if(options.fileSelection && (options.share || options.content?.turns || options.content && options.content.paths!=='keep'))
    throw new Error('Selected QwenWork files cannot be combined with --share, --turns or path rewriting.');
  return {...options,workspace:portableWorkspace,workspaceMode:'none',localHandoff:false,statCache:false,
    content:options.content??{chat:'text',skills:'none',paths:'keep'}};
}

export const qwenAdapter:HarnessAdapter<'qwenwork'>={
  id:'qwenwork',dialect:harnessDialects.qwenwork,visibleMessages:rows=>rows,
  supportsFileSelection:true,
  continuationArtifacts(store,image){return image.artifacts?qwenArtifactPaths(store,image.artifacts):[];},
  ...nativeAdmission('qwenwork'),captureFiles:'sidecars',caller:null,receiver:null,
  *files(_home,_includeSkipped,context){
    if(!context?.explicit)return;
    const home=capsuleHome(context.env,context.userHome);
    const session=join(home,'history',indexName);
    if(!existsSync(session))throw new Error('No indexed QwenWork history. '+refresh);
    for(const {id,revision,modified} of localQwenCandidates(home))yield {session,modified,
      record:{harness:'qwenwork',id,revision,historyOnly:true}} satisfies IndexedSession;
  },
  async discover(session,workspace,_roots,includeSkipped,indexed){
    if(!indexed || workspace!==undefined)return;
    const base={harness:'qwenwork' as const,session,id:indexed.record.id,version:qwenFormat,workspace:portableWorkspace,nativeCwd:portableWorkspace,
      association:'history-only' as const,completedAtMs:indexed.modified,updatedAtMs:indexed.modified};
    const skipped=(reason:string)=>includeSkipped?{...base,title:'QwenWork transcript',skipped:reason}:undefined;
    try{
      const thread=readThread(session,indexed.record);
      if(!thread)return skipped('no complete visible exchange or history has known gaps');
      const users=thread.messages.filter(message=>message.role==='user');
      return {...base,completedAtMs:thread.modified,updatedAtMs:thread.modified,
        firstMessage:singleLine(users[0].text).slice(0,300),lastMessage:singleLine(users.at(-1)!.text).slice(0,300)};
    }catch(error){
      if(['EIO','EMFILE','ENFILE'].includes((error as NodeJS.ErrnoException).code??''))throw error;
      return skipped('indexed history is unavailable or changed; run cap recall again');
    }
  },
  assertRecord(path,record){try{selected(path,record);}catch{throw new SessionChangedError();}},
  parse({session,directory,record,leafId,runtime,fileSelection}){
    if(leafId || runtime)throw new Error('QwenWork does not support --leaf or --runtime');
    const thread=selected(session,record);
    const artifactsPath=fileSelection && (fileSelection.workspace.length||fileSelection.attachments.length)
      ?stageQwenFiles(dirname(dirname(session)),thread.id,record!.revision,fileSelection,directory):undefined;
    const header=qwenHeader(thread.id),nativePath=join(directory,'native.jsonl'),messagesPath=join(directory,'messages.jsonl');
    const headerPath=join(directory,'header.json'),modelPath=join(directory,'model.json');
    const messages:RecordValue[]=thread.messages.map(({role,text,time})=>({role,content:[{type:'text',text}],
      ...(typeof time==='number' && time>0?{timestamp:time}:{})}));
    writeJsonRows(nativePath,[header,...messages]);
    writeJsonRows(messagesPath,messages);
    writeFileSync(headerPath,JSON.stringify({capsuleQwenWork:header,agentGoEnvironment:{version:1}}),{mode:0o600});
    writeFileSync(modelPath,'{}',{mode:0o600});
    return {version:1,harness:'qwenwork',harnessVersion:artifactsPath?qwenFilesFormat:qwenFormat,directory,nativePath,messagesPath,headerPath,modelPath,
      artifactsPath,sourceStamp:stamp(resolve(session)),notes:artifactsPath?[qwenFilesNotice,...thread.notes.slice(1)]:thread.notes,
      memory:{payload:'bounded-records',recordLimitBytes:MAX_SESSION_RECORD_BYTES,
        index:'bounded-linear',metadata:'one indexed office transcript and v1 object identifiers'}};
  },
  sourceId:qwenSourceId,
};
