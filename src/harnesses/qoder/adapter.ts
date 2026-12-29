import {createHash,randomUUID} from 'node:crypto';
import {codexShellFrameCount,codexShellResults,codexShellScript} from '../../codex-shell-trace.ts';
import type {ToolHandoff} from '../../dialect-stream.ts';
import {inside} from '../../paths.ts';
import {closeSync,lstatSync,openSync,readFileSync,writeFileSync} from 'node:fs';
import {basename,dirname,isAbsolute,join,relative,resolve} from 'node:path';
import {relocateBuiltinPaths,type ToolPathBindings} from '../../tool-paths.ts';
import {assertStamp,jsonLines,fileBuffers,MAX_SESSION_RECORD_BYTES,prefixDigest,rowsFromFile,stamp,writeAll,writeJsonRows,type SourceStamp} from '../../session-io.ts';
import {openMessageOutput,type CaptureSpool} from '../../session-spool.ts';
import {qoderHostSupported,qoderVersion} from '../../harness-compatibility.ts';
import type {DiscoveredSession} from '../../session-discovery.ts';
import {markPreviousTurn,markUnanswered,observedWorkspaceNote,unansweredNote} from '../../save-boundary.ts';
import type {Store} from '../../store.ts';
import {shellEffects} from '../../caller-tools.ts';
import {callerTranscriptBytes} from '../../caller-checkpoint.ts';
import type {Harness,Image,Json,RecordValue} from '../../types.ts';
import {sameSessionDirectory,sessionDirectory,workspaceMissing} from '../../worktree-roots.ts';
import {claudeTranscripts} from '../session-files.ts';
import {harnessDialects} from '../tool-catalog.ts';
import type {HarnessAdapter,NativeCaller,NativeReplay} from '../types.ts';
import {harnessHome} from '../catalog.ts';
import {nativeAdmission} from '../../json-admission.ts';

import {uuid,toolName,limit,completedPrefix,questionOnly,observedWorkspace,object,requireQoder,isId,isPath,sameJson,inlineImage,identityOf,prefixRows,qoderHistoryBoundary,scanQoderTranscript,type Identity} from './format.ts';

function observedRequest(text:string,id:string):string[]|undefined{
  const save=/^\/cap[ \t]+save[ \t]+observed(?:[ \t]+(used|all|git|none)(?:[ \t]+(none|local))?)?$/.exec(text);
  const prefix=['--harness','qoder','--allow-active-caller-turn','--caller-id',id];
  if(save)return ['save',...prefix,'--observe-workspace','-w',save[1]??'all','-s',save[2]??'local','--json'];
  const move=/^\/cap[ \t]+move-current[ \t]+(qoder|claude|codex|pi|dsh)[ \t]+([A-Za-z0-9][A-Za-z0-9._-]{0,63})[ \t]+(used|all|git|none)(?:[ \t]+(none|local))?$/.exec(text);
  if(move){
    const skills=move[4]??(move[3]==='none'?'none':'local');
    const scope=move[3]==='none'&&skills==='none'?[]:['--observe-workspace'];
    return ['move',...prefix,...scope,'-w',move[3],'-s',skills,'--to',move[1],'--into','../'+move[2],'--isolated-state','--json'];
  }
}

const qoderCaller:NativeCaller={
  nativeId:()=>undefined,
  fileId:path=>basename(path,'.jsonl'),
  header(row){
    if(row.type==='user' && row.isSidechain===false && isId(row.sessionId) && isPath(row.cwd))
      return {id:row.sessionId,cwd:row.cwd};
  },
  checkpoint(source,directory,caller){
    requireQoder(qoderHostSupported() && ['save','move'].includes(caller.args[0]),'the /cap caller route requires local save or move on Linux or Apple Silicon macOS');
    requireQoder(lstatSync(source).isFile() && basename(source)===caller.id+'.jsonl' &&
      sameSessionDirectory(process.cwd(),caller.nativeCwd),'caller is not in the current Qoder workspace');
    let sourceStamp:SourceStamp|undefined;
    const data=scanQoderTranscript(awaiting=>jsonLines(callerTranscriptBytes(source,awaiting,stable=>{sourceStamp=stable;})),
      {allowUnanswered:true});
    requireQoder(sourceStamp,'native transcript did not reach a stable checkpoint');
    assertStamp(source,sourceStamp);
    const current=data.skill,observed=caller.args.includes('--observe-workspace');
    const moving=caller.args[0]==='move',request=current && observedRequest(current.text.trim(),caller.id);
    requireQoder(data.id===caller.id && data.cwd===caller.nativeCwd && data.partial && current && current.name==='cap' &&
      (!data.awaitedRequest || data.awaitedRequest===current.node) &&
      (observed||moving?request && sameJson(request,caller.args):/^\/cap(?:[ \t]+save)?$/.test(current.text.trim())),
      observed||moving?'an explicit /cap save observed or /cap move-current request matching the command is required':'no open native /cap save request for this caller');
    const paths=[join(harnessHome('qoder'),'skills','cap','SKILL.md'),join(caller.nativeCwd,'.qoder','skills','cap','SKILL.md')];
    const age=Date.now()-current.submittedAt;
    const bash=current.bashCall;
    const effects=bash && shellEffects(bash.command,{args:caller.args,workspace:caller.workspace??caller.nativeCwd},bash.workdir??bash.cwd);
    requireQoder(current.path && paths.includes(resolve(current.path)) && (moving?(observed?current.boundMove:current.boundHistoryMove):observed?current.boundObserved:current.boundSave) &&
      !current.hasActivity && age>=-5000 && age<=5*60_000,'the native /cap save request is stale, ambiguous or not yet recorded');
    if(!data.businessRows)throw new Error('Self-capture needs a preceding completed business turn. 请先完成至少一轮业务对话。');
    requireQoder(bash && !data.uncommittedDispatch && (bash.run_in_background===undefined||bash.run_in_background===false) &&
      (bash.dangerouslyDisableSandbox===undefined||bash.dangerouslyDisableSandbox===false) &&
      [bash.cwd,bash.workdir].every(dir=>dir===undefined||typeof dir==='string'&&dir.length>0&&!dir.includes('\0')) &&
      (bash.cwd===undefined||bash.workdir===undefined||bash.cwd===bash.workdir) && effects?.length===1 && effects[0]==='caller',
      'the native /cap dispatch is stale, ambiguous or not yet recorded; finish the turn and save the session manually');
    const path=join(directory,'caller.jsonl');
    writeJsonRows(path,prefixRows(source,data.businessRows));
    assertStamp(source,sourceStamp);
    return {path,count:data.businessRows,sourceStamp,...(observed?{qoderObserved:true as const}:{})};
  },
};

export function qoderArchiveView(store:Store,native:string[],environment:RecordValue,boundary?:ReturnType<typeof qoderHistoryBoundary>):Image['view']{
  function* bytes(){for(const id of native)yield* fileBuffers(store.objectPath(id));}
  const messages:string[]=[],summaryRows:number[]=[];
  const admitted=scanQoderTranscript(jsonLines(bytes()),{archive:true,allowUnanswered:boundary===questionOnly,view(message,disposition){
    if(disposition?.capsuleCompactionContext)summaryRows.push(messages.length);
    messages.push(store.putJson(message));
  }});
  const header=store.putJson({capsuleQoder:{id:admitted.id,cwd:admitted.cwd,...(boundary?{boundary}:{})},agentGoEnvironment:environment});
  return {header,messages,model:store.putJson({}),...(summaryRows.length?{summaryRows}:{})};
}

export function qoderSuccessorRecord(session:string){return join(dirname(session),'.capsule-successor-'+basename(session,'.jsonl')+'.json');}

export function parseQoderSuccessor(text:string,id:string,sourceStamp:SourceStamp) {
  const link=JSON.parse(text);
  if(!object(link)||Object.keys(link).length!==7||link.version!==1||link.source!==id||!isId(link.target)||link.target===id||
    !sameJson(link.sourceStamp,sourceStamp)||typeof link.targetBytes!=='number'||!Number.isSafeInteger(link.targetBytes)||link.targetBytes<1||
    typeof link.targetHash!=='string'||!/^[a-f0-9]{64}$/.test(link.targetHash)||
    typeof link.businessTurns!=='number'||!Number.isSafeInteger(link.businessTurns)||link.businessTurns<1)return;
  return {target:link.target,targetBytes:link.targetBytes,targetHash:link.targetHash,businessTurns:link.businessTurns};
}

export function qoderContinuedSession(path:string,data:ReturnType<typeof scanQoderTranscript>):string|undefined {
  const sidecar=qoderSuccessorRecord(path),metadata=lstatSync(sidecar,{throwIfNoEntry:false});
  if(!metadata?.isFile()||metadata.size>16384)return;
  try{
    const link=parseQoderSuccessor(readFileSync(sidecar,'utf8'),data.id,stamp(path));
    if(!link)return;
    const target=join(dirname(path),link.target+'.jsonl');
    if(!lstatSync(target,{throwIfNoEntry:false})?.isFile())return;
    const before=stamp(target);
    if(Number(before.size)<=link.targetBytes||prefixDigest(target,link.targetBytes)!==link.targetHash)return;
    const successor=scanQoderTranscript(rowsFromFile(target));assertStamp(target,before);
    if(successor.id===link.target&&successor.cwd===data.cwd&&successor.businessTurns>link.businessTurns)return link.target;
  }catch{return undefined;}
}

async function discover(path:string,workspace:string|undefined,roots:Set<string>,includeSkipped:boolean):Promise<DiscoveredSession|undefined>{
  let observed:Identity|undefined;
  let data:ReturnType<typeof scanQoderTranscript>|undefined, skipped:string|undefined;
  try {
    data=scanQoderTranscript(rowsFromFile(path),{allowUnanswered:true,identity:identity=>{observed=identity;}});
    requireQoder(data.completedRows || data.question,'no complete turn at the end of the transcript');
  }
  catch(error){
    if(['EACCES','EPERM','EIO','EMFILE','ENFILE'].includes((error as NodeJS.ErrnoException).code??''))throw error;
    if(!includeSkipped || !observed)return;
    data=undefined;
    skipped=error instanceof Error && error.message.startsWith('Qoder CLI:')?error.message:'Invalid or incomplete Qoder CLI JSONL';
  }
  const identity=data??observed!;
  const root=sessionDirectory(identity.cwd);
  if(!root || (workspace && !roots.has(root)))return;
  const filenameMatches=basename(path,'.jsonl')===identity.id;
  if(!filenameMatches && !includeSkipped)return;
  const supersededBy=data&&filenameMatches?qoderContinuedSession(path,data):undefined;
  if(supersededBy && !includeSkipped)return;
  const session:DiscoveredSession={harness:'qoder',session:path,workspace:root,nativeCwd:identity.cwd,id:identity.id,version:identity.version,
    completedAtMs:data?.completedAtMs??0,firstMessage:data?.firstMessage,lastMessage:data?.lastMessage,
    title:data?.title,hasCompactionContext:data?.hasCompaction||undefined,
    workspaceMissing:workspaceMissing(root),association:workspace && root!==workspace?'worktree':'cwd',
    ...(supersededBy?{superseded:true,supersededBy}:{}),skipped:filenameMatches?skipped:'Qoder CLI: filename does not match the native session identity'};
  if(data?.question)markUnanswered(session,data.question);
  else if(data?.partial)markPreviousTurn(session,data.completedRows);
  return session;
}

export function qoderProjectKey(cwd:string):string {
  if(cwd.length>180||!isAbsolute(cwd)||/[\x00-\x1f\x7f]/.test(cwd))
    throw new Error('Qoder resume requires a short absolute project path without control characters.');
  return cwd.replace(/[^A-Za-z0-9]/g,'-');
}

export const qoderProfilePath=join('state','qoder');
function requireImport(value:unknown,message:string):asserts value {
  if(!value)throw new Error('Qoder import: '+message);
}

function blocks(content:Json):RecordValue[] {
  if(typeof content==='string')return [{type:'text',text:content}];
  requireImport(Array.isArray(content) && content.every(object),'invalid message blocks');
  return content;
}

const importedTools:Partial<Record<Harness,Record<string,string>>>={
  claude:{Read:'Read',Write:'Write',Edit:'Edit',Bash:'Bash'},
  pi:{read:'Read',write:'Write',edit:'Edit',bash:'Bash'},
  dsh:{read:'Read',write:'Write',edit:'Edit',bash:'Bash'},
  codex:{exec_command:'Bash'},
};

function workspacePath(path:Json|undefined,cwd:string){
  if(typeof path!=='string' || !path || path.startsWith('~') || path.startsWith('file:') || /[\x00-\x1f\x7f]/.test(path))return;
  const absolute=resolve(cwd,path);
  if(inside(cwd,absolute))return absolute;
}

function mappedInput(source:Harness,name:string,args:RecordValue,cwd:string):RecordValue|undefined {
  const only=(...keys:string[])=>Object.keys(args).every(key=>keys.includes(key));
  if(name==='Bash'){
    const cmd=source==='codex'?'cmd':'command';
    const directory=source==='codex'||source==='dsh'?'workdir':undefined;
    const command=args[cmd];
    if(source==='codex' && args.max_output_tokens!==undefined &&
      (typeof args.max_output_tokens!=='number'||!Number.isSafeInteger(args.max_output_tokens)||args.max_output_tokens<1))return;
    if(typeof command!=='string'||!command.trim()||args.description!==undefined&&typeof args.description!=='string'||
      !only(cmd,'description',...(directory?[directory]:[]),
      ...(source==='codex'?['max_output_tokens']:[]))||
      directory && args[directory]!==undefined && workspacePath(args[directory],cwd)!==cwd)return;
    return {command,...(typeof args.description==='string'?{description:args.description}:{})};
  }
  const file=source==='pi'?'path':'file_path';
  const path=workspacePath(args[file],cwd);
  if(!path)return;
  if(name==='Read' && only(file,'offset','limit')){
    const {offset,limit}=args;
    if([offset,limit].some(n=>n!==undefined && (typeof n!=='number'||!Number.isSafeInteger(n)||n<1)))return;
    return {file_path:path,...(offset!==undefined?{offset}:{}),...(limit!==undefined?{limit}:{})};
  }
  if(name==='Write' && only(file,'content') && typeof args.content==='string')return {file_path:path,content:args.content};
  const oldKey=source==='pi'?'oldText':'old_string', newKey=source==='pi'?'newText':'new_string';
  const old=args[oldKey],next=args[newKey];
  if(name==='Edit' && only(file,oldKey,newKey,'replace_all') && typeof old==='string' && old && typeof next==='string' &&
    (args.replace_all===undefined||typeof args.replace_all==='boolean'))
    return {file_path:path,old_string:old,new_string:next,...(args.replace_all!==undefined?{replace_all:args.replace_all}:{})};
}

function resultBlocks(value:Json,omitted:(block:RecordValue)=>RecordValue|undefined):RecordValue[] {
  if(value==null)return [];
  let inlineBytes=0;
  return blocks(value).map((block):RecordValue=>{
    if(block.type==='text' && typeof block.text==='string')return {type:'text',text:block.text};
    if(block.type==='image'){
      const source=block.source;
      const image=object(source)&&source.type==='base64'?inlineImage(source.mediaType??source.media_type,source.data)
        :inlineImage(block.mimeType,block.data);
      if(image && (inlineBytes+=String(image.source.data).length)<=MAX_SESSION_RECORD_BYTES/2)return image;
    }
    const notice=omitted(block);
    requireImport(notice,'unsupported tool result block');
    return notice;
  });
}

function* codexNarration(messages:Iterable<RecordValue>):Generator<RecordValue> {
  // Codex marks individual text items as stopped, even before the next tool in that turn.
  let narration:RecordValue|undefined;
  for(const row of messages){
    if(row.role==='system'||row.role==='user'&&row.capsuleHostContext===true)continue;
    if(row.role!=='assistant'){
      if(narration)yield narration;
      narration=undefined;yield row;continue;
    }
    const parts=blocks(row.content);
    const content=narration?[...blocks(narration.content),...parts]:parts;
    if(row.stopReason==='stop' && parts.every(block=>block.type==='text'||block.type==='thinking'||block.type==='redacted_thinking')){
      narration={...row,content};continue;
    }
    narration=undefined; yield {...row,content};
  }
  if(narration)yield narration;
}

export function qoderCodexFrameCounts(messages:Iterable<RecordValue>):ReadonlyMap<string,number>|undefined {
  const counts=new Map<string,number>();
  for(const row of messages){
    if(row.role!=='toolResult'||typeof row.toolCallId!=='string')continue;
    if(counts.size>=limit)return;
    const text=typeof row.content==='string'?[{type:'text',text:row.content}]:row.content;
    const count=!counts.has(row.toolCallId)&&Array.isArray(text)&&text.every(block=>object(block)&&
      block.type==='text'&&typeof block.text==='string')?codexShellFrameCount(text as RecordValue[]):0;
    counts.set(row.toolCallId,count);
  }
  return counts;
}

export function* projectQoderHistory(messages:Iterable<RecordValue>,cwd:string,sessionId:string,source:Harness,
  changes:string[],handoff:ToolHandoff|undefined,declaredBuiltins:readonly string[]|undefined,customTools:readonly string[]=[],
  options:ToolPathBindings & {allowQuestion?:boolean;newId?:()=>string;rewriteBuiltins?:boolean;availableTargetTools?:readonly string[];
    sourceArchive?:string;codexShellFrames?:ReadonlyMap<string,number>}={}):Generator<RecordValue> {
  let parentUuid:string|null=null,open=false,completed=0,submitted=0,hasSummary=false,calls=0;
  const newId=options.newId??randomUUID;
  const pending=new Map<string,{ids:string[];sourceName:string;foldCodexShell:boolean}>(), outcomes=new Set<string>(), custom=new Set(customTools);
  const declared=declaredBuiltins && new Set(declaredBuiltins);
  const available=new Set(options.availableTargetTools??harnessDialects.qoder.defaults), rewrite=options.rewriteBuiltins!==false;
  const fallbackTime=options.newId?'2000-01-01T00:00:00.000Z':new Date().toISOString();
  const media=new Set(['image','input_image','image_url','audio','input_audio','video','file','input_file','document','resource','artifact']);
  const omitted=(block:RecordValue):RecordValue|undefined=>{
    const type=String(block.type),archive=options.sourceArchive;
    if(source==='qoder'||!archive||!media.has(type))return;
    const sha256=createHash('sha256').update(JSON.stringify(block)).digest('hex');
    handoff?.unavailableMedia?.push({type,sha256,archive,reason:'No verified inline Qoder encoding for this position or payload'});
    return {type:'text',text:`[Capsule: historical ${type} could not be embedded in Qoder; source archive ${archive}, SHA-256 ${sha256}.]`};
  };
  function row(type:'user'|'assistant',content:RecordValue[],stop:string|null,time:Json|undefined,authored?:string){
    const uuid=newId();
    const date=typeof time==='number'||typeof time==='string'?new Date(time):undefined;
    const native={type,cwd,version:qoderVersion,entrypoint:'cli',isSidechain:false,sessionId,uuid,parentUuid,
      timestamp:date && Number.isFinite(date.getTime()) && date.getTime()>0?date.toISOString():fallbackTime,
      ...(authored===undefined?{}:{humanInput:{text:authored,mode:'prompt'},origin:{kind:'human'},requestSetId:newId()}),
      message:{role:type,content,stop_reason:stop}};
    parentUuid=uuid;
    return native;
  }
  for(const message of source==='codex'?codexNarration(messages):messages){
    if(message.role==='system'||message.role==='user'&&message.capsuleHostContext===true)continue;
    if(message.capsuleCompactionContext===true){
      requireImport(message.role==='user' && !open && !pending.size,'compaction interrupts an unfinished turn');
      const parts=blocks(message.content);
      requireImport(parts.length && parts.every(block=>block.type==='text'&&typeof block.text==='string') &&
        parts.some(block=>String(block.text).trim()),'nontext or empty compaction context');
      const logicalParentUuid=parentUuid,{message:_message,...frame}=row('user',[],null,message.timestamp);
      yield {...frame,type:'system',subtype:'compact_boundary',level:'info',content:'Conversation compacted',parentUuid:null,
        logicalParentUuid,isCompactSummary:true,requiresActiveLeafCommit:true,compactMetadata:{trigger:'manual',preTokens:0}};
      const leaf=row('user',parts.map(part=>({type:'text',text:part.text})),null,message.timestamp);
      yield {...leaf,isCompactSummary:true,isCompactionPrefix:true,message:{role:'user',content:leaf.message.content}};
      yield {type:'active-leaf',sessionId,leafUuid:leaf.uuid,explicit:false,timestamp:Date.parse(leaf.timestamp),compactBoundaryUuid:frame.uuid};
      hasSummary=true;
      continue;
    }
    if(message.role==='user'){
      requireImport(!open && !pending.size,'the preceding turn did not finish');
      const parts=blocks(message.content).map(block=>block.type==='text'?block:omitted(block));
      requireImport(parts.length && parts.every(block=>block?.type==='text'&&typeof block.text==='string'),'unverified user content');
      const text=parts.map(block=>block!.text).join('\n');
      requireImport(text.trim(),'empty user input');
      open=true;submitted++;
      yield row('user',[{type:'text',text}],null,message.timestamp,text);
    }else if(message.role==='assistant'){
      requireImport(open,'assistant message outside a submitted turn');
      const content:RecordValue[]=[];
      let tools=0;
      for(const block of blocks(message.content)){
        if(block.type==='thinking'||block.type==='redacted_thinking')continue;
        if(block.type==='text'&&typeof block.text==='string'){content.push({type:'text',text:block.text});continue;}
        const notice=omitted(block);
        if(notice){content.push(notice);continue;}
        requireImport(block.type==='toolCall' && typeof block.id==='string' && block.id && !pending.has(block.id) &&
          typeof block.name==='string' && block.name,'invalid or duplicate historical tool call');
        const args=typeof block.arguments==='string'?JSON.parse(block.arguments) as unknown:block.arguments;
        requireImport(object(args),'historical tool arguments must be an object');
        const admitted=rewrite&&!custom.has(block.name)&&(!declared||declared.has(block.name));
        const shell=admitted&&available.has('Bash')&&source==='codex'&&['exec','js','js_repl'].includes(block.name)
          ?codexShellScript(args.input??args.code)?.map(command=>mappedInput('codex','Bash',command,cwd)):undefined;
        const frames=options.codexShellFrames?.get(block.id)??0;
        const foldCodexShell=!!shell?.length&&shell.every(object)&&frames>0&&(shell.length===1||shell.length===frames);
        const persistentDsh=source==='dsh'&&block.name==='bash'&&Object.keys(args).length===1&&typeof args.command==='string';
        const normalized=admitted&&source==='antigravity'?harnessDialects.antigravity.normalize?.(block.name,args):undefined;
        const canonical=normalized&&'args' in normalized?normalized:undefined;
        const candidate=foldCodexShell?'Bash':admitted?importedTools[canonical?'dsh':source]?.[canonical?.name??block.name]:undefined;
        const native=source==='qoder'||!rewrite;
        let target:RecordValue|undefined;
        if(!native&&candidate&&available.has(candidate)&&!foldCodexShell&&!persistentDsh){
          const input=canonical?.args??args;
          if(source==='pi'){
            try{
              const paths=relocateBuiltinPaths(source,block.name,input,cwd,options);
              if(!paths.unavailable)target=mappedInput(source,candidate,paths.args,cwd);
            }catch(error){
              if(!(error instanceof TypeError || error instanceof URIError))throw error;
            }
          }else target=mappedInput(canonical?'dsh':source,candidate,input,cwd);
        }
        const name=native&&toolName.test(block.name)?block.name:target||foldCodexShell?candidate!
          :'capsule_history_'+block.name.replace(/[^a-zA-Z0-9_-]/g,'_').slice(0,45);
        const inputs=foldCodexShell?shell!:[native?args:target??{source,tool:block.name,arguments:args}];
        const ids=inputs.map(input=>{
          const id='call_'+newId().replace(/-/g,'');content.push({type:'tool_use',id,name,input});return id;
        });
        calls+=ids.length;
        pending.set(block.id,{ids,sourceName:block.name,foldCodexShell});
        const outcome=JSON.stringify([block.name,name]);
        if(!outcomes.has(outcome)){
          handoff?.toolMap.push({source:block.name,target:target||foldCodexShell?[name]:[],category:target||foldCodexShell?'semantic':rewrite?'unmappable':'historical-only'});
          if(shell?.length&&!foldCodexShell)changes.push('Unattributed Codex shell output retained with its single historical call.');
          if(persistentDsh&&rewrite)changes.push('Persistent DSH shell state is not portable; the command and result remain historical.');
          outcomes.add(outcome);
        }
        tools++;
      }
      if(tools){
        requireImport(message.stopReason==='toolUse','tool call does not end at a tool boundary');
        yield row('assistant',content,'tool_use',message.timestamp);
      }else{
        if(!content.length && message.stopReason==null)continue;
        const textOnlyCompletion=(source==='t3code'||source==='pi-roam')&&message.stopReason===undefined;
        requireImport((message.stopReason==='stop'||textOnlyCompletion) && !pending.size && content.some(block=>String(block.text).trim()),
          'assistant turn is unfinished or has unpaired results');
        open=false;completed++;
        yield row('assistant',content,'end_turn',message.timestamp);
      }
    }else if(message.role==='toolResult'){
      const sourceId=message.toolCallId;
      const call=typeof sourceId==='string'?pending.get(sourceId):undefined;
      requireImport(open && call && (message.toolName===undefined||message.toolName===call.sourceName) &&
        (message.isError===undefined||typeof message.isError==='boolean'),'invalid or unpaired historical tool result');
      pending.delete(String(sourceId));
      const result=resultBlocks(message.content,omitted),failed=message.isError===true;
      const parts=call.foldCodexShell&&result.every(block=>block.type==='text')?codexShellResults(result,call.ids.length,failed):undefined;
      if(failed&&parts?.some(part=>part.childExitCode!==undefined)){
        const note='The outer Codex tool result was marked as an error; the paired commands use their recorded exit statuses.';
        if(!changes.includes(note))changes.push(note);
      }
      const content=parts?parts.map((part,i)=>({type:'tool_result',tool_use_id:call.ids[i],content:part.text,
        is_error:part.childExitCode===undefined?part.error:part.childExitCode!==0}))
        :call.ids.map((id,i)=>({type:'tool_result',tool_use_id:id,content:i===0?result:[],is_error:failed}));
      yield row('user',content,null,message.timestamp);
    }else throw new Error('Qoder import: unsupported history role');
  }
  const question=options.allowQuestion && !completed && !hasSummary && submitted===1 && open && calls===0;
  requireImport(((completed||hasSummary)&&!open || question) && !pending.size,'the source view must end at a completed turn');
  changes.push('Projected the visible source conversation into a new Qoder CLI session. Source instructions, provider state, and executable registrations are not installed.');
}

export function rebindQoderMessage(row:RecordValue,{sourceCwd,cwd,resources}:NativeReplay['paths']):RecordValue {
  const message=row.message as RecordValue;
  const nativeCwd=String(row.cwd);
  if(!isAbsolute(nativeCwd))throw new Error('Qoder resume requires absolute workspace paths in the archived history.');
  const content=(message.content as RecordValue[]).map(block=>{
    if(block.type!=='tool_use')return block;
    const input={...block.input as RecordValue};
    for(const field of harnessDialects.qoder.pathFields(String(block.name))){
      const file=input[field];
      if(typeof file!=='string')continue;
      if(!file || file.startsWith('~') || file.includes('\0'))throw new Error('A historical Qoder file operation has an unsupported path.');
      const absolute=resolve(nativeCwd,file);
      const source=inside(nativeCwd,absolute)?nativeCwd:inside(sourceCwd,absolute)?sourceCwd:undefined;
      if(source)input[field]=join(cwd,relative(source,absolute));
      else if(resources&&inside(resources.source,absolute))input[field]=join(resources.target,relative(resources.source,absolute));
      else throw new Error(`A historical Qoder ${block.name} refers outside the captured workspace.`);
    }
    return {...block,input};
  });
  return {...message,content};
}

function* replayQoderHistory({rows,header,sourceId,sessionId,leafId,paths}:NativeReplay):Generator<RecordValue> {
  requireQoder(leafId===undefined,'selecting a branch is not supported');
  requireQoder(isId(sourceId)&&header.sessionId===sourceId,'archived session identity mismatch');
  const ids=new Map<string,string>();
  function rebind(value:unknown){
    const source=String(value);
    if(!ids.has(source))ids.set(source,randomUUID());
    return ids.get(source)!;
  }
  const cwd=paths.cwd;
  for(const row of rows()){
    if(row.type==='active-leaf'){
      yield {...row,sessionId,leafUuid:rebind(row.leafUuid),
        ...(row.compactBoundaryUuid?{compactBoundaryUuid:rebind(row.compactBoundaryUuid)}:{})};
      continue;
    }
    const uuid=rebind(row.uuid),parentUuid=row.parentUuid===null?null:rebind(row.parentUuid);
    if(row.type==='system'){
      const compactMetadata=row.compactMetadata as RecordValue;
      const segment=compactMetadata.preservedSegment as RecordValue|undefined;
      yield {...row,uuid,parentUuid,sessionId,cwd,logicalParentUuid:row.logicalParentUuid===null?null:rebind(row.logicalParentUuid),
        compactMetadata:{...compactMetadata,...(segment?{preservedSegment:{headUuid:rebind(segment.headUuid),
          anchorUuid:rebind(segment.anchorUuid),tailUuid:rebind(segment.tailUuid),messageUuids:(segment.messageUuids as string[]).map(rebind)}}:{})}};
      continue;
    }
    yield {...row,uuid,parentUuid,cwd,sessionId,...(row.requestSetId!==undefined?{requestSetId:randomUUID()}:{}),
      message:rebindQoderMessage(row,paths)};
  }
}

export const qoderAdapter:HarnessAdapter<'qoder'>={
  id:'qoder',dialect:harnessDialects.qoder,visibleMessages:rows=>rows,captureFiles:'single-log',
  ...nativeAdmission('qoder'),
  *files(home){
    for(const file of claudeTranscripts(join(home,'projects')))if(uuid.test(basename(file,'.jsonl')))yield file;
  },
  discover,
  parse({session,directory,leafId,original,checkpoint}){
    requireQoder(leafId===undefined,'selecting a branch is not supported');
    requireQoder(lstatSync(session).isFile(),'session must be a regular JSONL file');
    const sourceStamp=stamp(session),nativePath=join(directory,'native.jsonl');
    const {id,cwd,partial,completedRows,question,hasCompaction}=scanQoderTranscript(rowsFromFile(session),{allowUnanswered:true});
    requireQoder(completedRows || question,partial&&hasCompaction?'no completed turn after committed compaction':'no complete turn at the end of the transcript');
    assertStamp(session,sourceStamp);
    requireQoder(basename(original)===id+'.jsonl','filename does not match the native session identity');
    const boundary=checkpoint?.qoderObserved?observedWorkspace:question?questionOnly:partial||checkpoint?completedPrefix:undefined;
    const spool:CaptureSpool={version:1,harness:'qoder',harnessVersion:qoderVersion,directory,nativePath,
      messagesPath:join(directory,'messages.jsonl'),headerPath:join(directory,'header.json'),modelPath:join(directory,'model.json'),
      notes:['Qoder CLI transcript capture omits host attachments, reasoning, profile state and executable settings.',
        ...(checkpoint?.qoderObserved?[observedWorkspaceNote]:checkpoint?['Saved the preceding completed Qoder business turn without the /cap request or current workspace.']:
          question?[unansweredNote]:partial?['Captured through the previous completed Qoder turn. The unfinished tail and current workspace are not included.']:[])],sourceStamp,
      memory:{payload:'bounded-records',recordLimitBytes:MAX_SESSION_RECORD_BYTES,index:'bounded-linear',metadata:'surface positions, validator coordinates and v1 object identifiers'}};
    const messages=openMessageOutput(spool), fd=openSync(nativePath,'wx',0o600);
    try{
      const selected=scanQoderTranscript(partial?prefixRows(session,question||completedRows):rowsFromFile(session),{allowUnanswered:!!question,
        native:row=>writeAll(fd,JSON.stringify(row)+'\n'),view:(row,disposition)=>messages.emit(row,disposition)});
      if(selected.unavailableImage)spool.notes.push('Qoder image attachments referenced outside the transcript are omitted; no URL or image bytes were imported.');
      assertStamp(session,sourceStamp);
      writeFileSync(spool.headerPath,JSON.stringify({capsuleQoder:{id,cwd,...(boundary?{boundary}:{})}}),{flag:'wx',mode:0o600});
      writeFileSync(spool.modelPath,'{}',{flag:'wx',mode:0o600});
    }finally{try{messages.close();}finally{closeSync(fd);}}
    return spool;
  },
  nativeHeader(header,workspace){
    const source=identityOf(header);
    requireQoder(sameSessionDirectory(String(source.cwd),workspace),'session workspace does not match the chosen directory');
    return {capsuleQoder:source};
  },
  sourceId(first,header){
    const source=identityOf(header);
    requireQoder(first.sessionId===source.id,'archived session identity mismatch');
    return String(source.id);
  },
  caller:qoderCaller,receiver:{
    replay:replayQoderHistory,newId:randomUUID,
    useId(id){
      requireQoder(isId(id),'invalid target session identity');
      return id;
    },
    sessionPath:({cwd,sessionId})=>join(qoderProfilePath,'projects',qoderProjectKey(cwd),sessionId+'.jsonl'),
    desktop:{kind:'file',path:({cwd,sessionId})=>join('projects',qoderProjectKey(cwd),sessionId+'.jsonl')},
    project:({messages,cwd,sessionId,changes,options})=>projectQoderHistory(messages,cwd,sessionId,
      options.sourceHarness??'qoder',changes,options.handoff,options.sourceToolProvenance==='schema-inferred'?undefined:options.sourceBuiltinTools,
      options.sourceCustomTools,options),
  },
};
