import {posix,win32} from 'node:path';
import {humanPreview,sessionTitle} from '../../desktop-text.ts';
import {qoderVersion} from '../../harness-compatibility.ts';
import {observedWorkspaceNote} from '../../save-boundary.ts';
import {jsonLines,MAX_SESSION_RECORD_BYTES,rowsFromFile} from '../../session-io.ts';
import type {ProjectionDisposition} from '../../session-spool.ts';
import type {Image,Json,RecordValue} from '../../types.ts';

export const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const toolId=/^[a-zA-Z0-9_-]{1,128}$/;
export const toolName=/^[a-zA-Z0-9_.:-]{1,128}$/;
const metadata=new Set(['custom-title','ai-title','workspace-directories','runtime-config','file-history-snapshot','last-prompt','token-stats']);
const attachments=new Set(['environment','date_change','session_context','hook_error_during_execution','post_compact_restored_files','agent_listing_delta','skill_listing']);
export const limit=32_768;
export const completedPrefix='completed-prefix';
export const questionOnly='question-only';
export const observedWorkspace='observed-workspace';

export interface Identity {id:string;cwd:string;version:string}
interface ScanOutput {
  archive?:boolean;
  allowUnanswered?:boolean;
  identity?:(value:Identity)=>void;
  native?:(row:RecordValue)=>void;
  view?:(row:RecordValue,disposition?:ProjectionDisposition)=>void;
}
interface SkillBinding {
  path:string; boundSave:boolean; boundObserved:boolean; boundMove:boolean; boundHistoryMove:boolean;
}
interface SkillRequest extends Partial<SkillBinding> {
  name:string; text:string; node:string; promptId:string; submittedAt:number;
  interactive?:true; hasActivity?:boolean; bashCall?:RecordValue;
}
interface Compact {
  source:RecordValue;
  frame:RecordValue;
  metadata:RecordValue;
  segment?:{head:string;anchor:string;tail:string;retained:string[]};
  summary?:RecordValue;
}
export function object(value:unknown):value is RecordValue {
  return !!value && typeof value==='object' && !Array.isArray(value);
}
export function requireQoder(value:unknown,reason:string):asserts value {
  if(!value)throw new Error('Qoder CLI: '+reason);
}
export function isId(value:unknown):value is string {return typeof value==='string' && uuid.test(value);}
function portableNodeId(node:string){return node.startsWith('user:')?node.slice(5):node;}
export function isPath(value:unknown):value is string {return typeof value==='string' && !value.includes('\0') && (posix.isAbsolute(value)||win32.isAbsolute(value));}

function slashSkill(body:string,text:string){
  const name=/^<command-message>([A-Za-z0-9_.:-]{1,96})<\/command-message>\r?\n<command-name>\/\1<\/command-name>(?:\r?\n|$)/.exec(body)?.[1];
  if(name && text.trim().split(/\s+/,1)[0]==='/'+name)return name;
}

function skillBinding(path:string,instructions:string,sessionId:string):SkillBinding {
  const caller=' --caller-id '+sessionId;
  const observed=caller+' --observe-workspace -w ';
  return {path,boundSave:instructions.includes(caller+' -w none -s none --json'),
    boundObserved:instructions.includes(observed+'all -s local --json')||instructions.includes(observed+'MODE -s SKILLS --json'),
    boundMove:instructions.includes(observed+'MODE -s SKILLS --to TARGET --into ../NEW-DIR --isolated-state --json'),
    boundHistoryMove:instructions.includes(caller+' -w none -s none --to TARGET --into ../NEW-DIR --isolated-state --json')};
}

export function sameJson(actual:unknown,expected:unknown):boolean {
  if(actual===expected)return true;
  if(Array.isArray(expected))return Array.isArray(actual) && actual.length===expected.length && expected.every((x,i)=>sameJson(actual[i],x));
  return object(expected) && object(actual) && Object.keys(expected).length===Object.keys(actual).length &&
    Object.entries(expected).every(([key,value])=>Object.hasOwn(actual,key)&&sameJson(actual[key],value));
}

function historicalInput(value:unknown):value is RecordValue {
  if(!object(value))return false;
  let nodes=0;
  function bounded(value:Json,depth:number):boolean {
    if(++nodes>100_000 || depth>32)return false;
    if(Array.isArray(value))return value.every(item=>bounded(item,depth+1));
    if(object(value))return Object.entries(value).every(([key,item])=>key!=='__proto__' && bounded(item,depth+1));
    return typeof value!=='number' || Number.isFinite(value);
  }
  return bounded(value,0);
}

export function inlineImage(mediaType:unknown,data:unknown) {
  if(typeof mediaType!=='string'||!['image/jpeg','image/png','image/gif','image/webp'].includes(mediaType)||
    typeof data!=='string'||data.length>8*1024*1024||data.length%4!==0||!/^[A-Za-z0-9+/]+={0,2}$/.test(data))return;
  return {type:'image',source:{type:'base64',mediaType,data}};
}

function resultContent(value:Json):string|RecordValue[] {
  if(typeof value==='string')return value;
  requireQoder(Array.isArray(value),'unsupported tool result content');
  return value.map((block):RecordValue=>{
    requireQoder(object(block),'unsupported tool result block');
    if(block.type==='text' && typeof block.text==='string')return {type:'text',text:block.text};
    const source=block.source;
    const image=block.type==='image'&&object(source)&&source.type==='base64'?inlineImage(source.mediaType,source.data):undefined;
    requireQoder(image,'unsupported tool result block');
    return image;
  });
}

function compactSegment(value:Json|undefined,tail:string,parents:Map<string,string|null>,retained:Set<string>,safeStarts:Set<string>):Compact['segment'] {
  if(value===undefined)return;
  requireQoder(object(value) && typeof value.headUuid==='string' && parents.has(value.headUuid) && isId(value.anchorUuid) && value.tailUuid===tail &&
    !parents.has(value.anchorUuid),'invalid compaction segment endpoints');
  const ids:string[]=[];
  let cursor:string|null=tail;
  while(cursor && ids.length<limit){
    ids.push(cursor);
    if(cursor===value.headUuid)break;
    cursor=parents.get(cursor)??null;
  }
  requireQoder(cursor===value.headUuid,'compaction segment is not a suffix of the current main chain');
  ids.reverse();
  requireQoder(value.messageUuids===undefined || sameJson(value.messageUuids,ids),'compaction segment UUIDs do not match the main chain');
  requireQoder(safeStarts.has(value.headUuid),'compaction segment splits a tool-call group');
  const kept=ids.filter(id=>retained.has(id));
  requireQoder(kept.length,'compaction segment has no portable conversation records');
  return {head:value.headUuid,anchor:value.anchorUuid,tail,retained:kept};
}

export function scanQoderTranscript(input:Iterable<unknown>|((awaitingCall:()=>boolean)=>Iterable<unknown>),out:ScanOutput={}) {
  let identity:Identity|undefined, id:string|undefined, previous:string|null=null, retained:string|null=null;
  let open=false, terminalTail=false, completedAtMs=0, completedRows=0, businessRows=0,businessTurns=0,count=0;
  let capTurn=false, skill:SkillRequest|undefined, questionRows=0, unavailableImage=false;
  let localCommand:'caveat'|{name:string;args:string;announcement?:true}|undefined, loadedCap:SkillBinding|undefined;
  let deferredPrompt:{node:string;native:RecordValue;view:RecordValue}|undefined;
  let stream:{message:string;group:string;text:RecordValue[];bytes:number;dispatch?:{node:string;id:string};trailer?:string}|undefined;
  let firstMessage:string|undefined, lastMessage:string|undefined, submitted:string|undefined;
  let customTitle:string|undefined, generatedTitle:string|undefined, compact:Compact|undefined, hasCompaction=false;
  const nodes=new Set<string>(), calls=new Set<string>(), pending=new Map<string,string>();
  const parents=new Map<string,string|null>(), kept=new Set<string>(), safeStarts=new Set<string>();
  function emitPrompt(){
    if(!deferredPrompt)return;
    out.view?.(deferredPrompt.view);
    out.native?.(deferredPrompt.native);
    retained=deferredPrompt.node;
    kept.add(retained);
    deferredPrompt=undefined;
  }
  function finishCompact(frame:Compact, marker?:RecordValue){
    const summary=frame.summary!;
    const suffix=frame.segment?.retained;
    const boundary:RecordValue={...frame.frame,compactMetadata:{...frame.metadata,...(suffix?{preservedSegment:{
      headUuid:portableNodeId(suffix[0]),tailUuid:portableNodeId(suffix.at(-1)!),anchorUuid:summary.uuid,messageUuids:suffix.map(portableNodeId)}}:{})}};
    if(out.archive)requireQoder(sameJson(frame.source,boundary),'noncanonical compact boundary');
    out.native?.(boundary);
    out.native?.(summary);
    const timestamp=Date.parse(String(summary.timestamp));
    out.view?.({role:'user',content:(summary.message as RecordValue).content,timestamp},{capsuleCompactionContext:true});
    retained=suffix?.at(-1)??String(summary.uuid);
    kept.add(String(summary.uuid));
    if(marker){
      const leaf={type:'active-leaf',sessionId:summary.sessionId,leafUuid:portableNodeId(retained),explicit:false,timestamp,
        ...(frame.frame.requiresActiveLeafCommit?{compactBoundaryUuid:boundary.uuid}:{})};
      if(out.archive)requireQoder(sameJson(marker,leaf),'noncanonical compaction commit');
      out.native?.(leaf);
    }
    if(frame.segment)parents.set(frame.segment.head,frame.segment.anchor);
    hasCompaction=true; compact=undefined;
    if(open){
      // The old cutoff precedes a committed rewrite of the active context.
      completedRows=businessRows=0;
    }else{
      if(businessRows && businessRows===completedRows)businessRows=count;
      completedRows=count;
    }
  }
  let awaitedRequest:string|undefined;
  const rows=typeof input==='function'?input(()=>{
    if(!open||!businessRows||skill?.name!=='cap'||!skill.path||skill.hasActivity||
      (skill.bashCall && !(stream?.dispatch&&!stream.trailer)))return false;
    const age=Date.now()-skill.submittedAt;
    if(age< -5000||age>5*60_000)return false;
    awaitedRequest??=skill.node;
    return awaitedRequest===skill.node;
  }):input;
  for(const row of rows){
    requireQoder(++count<=limit,'transcript exceeds the linear reader record limit');
    requireQoder(object(row) && typeof row.type==='string','invalid transcript row');
    if(row.sessionId!==undefined){
      requireQoder(isId(row.sessionId) && (!id || row.sessionId===id),'inconsistent session identity');
      id=row.sessionId;
    }
    if(out.archive)requireQoder(['user','assistant','system','active-leaf'].includes(row.type),'non-conversation row in the portable archive');
    if(row.type==='worktree-state'){
      requireQoder(isId(row.sessionId) && row.worktreeSession===null && Object.keys(row).length===3,'unsupported worktree session state');
      continue;
    }
    if(metadata.has(row.type)){
      if(row.type==='custom-title' && typeof row.customTitle==='string')customTitle=sessionTitle(row.customTitle);
      if(row.type==='ai-title' && typeof row.aiTitle==='string')generatedTitle=sessionTitle(row.aiTitle);
      continue;
    }
    if(row.type==='active-leaf'){
      requireQoder(previous && row.explicit===false && !row.rewound && row.sessionId===id,'unsupported branch selection');
      if(compact?.summary && (compact.segment ?
          previous===compact.segment.anchor && row.leafUuid===compact.segment.tail :
          row.leafUuid===previous && row.compactBoundaryUuid===compact.frame.uuid)){
        requireQoder(compact.frame.requiresActiveLeafCommit ? row.compactBoundaryUuid===compact.frame.uuid :
          row.compactBoundaryUuid===undefined,'compaction commit references a different boundary');
        if(compact.segment)previous=compact.segment.tail;
        finishCompact(compact,row);
      }else requireQoder(!out.archive && row.leafUuid===previous && row.compactBoundaryUuid===undefined,'unsupported branch selection');
      continue;
    }
    const boundary=row.type==='system' && row.subtype==='compact_boundary';
    const diagnostic=!out.archive && row.type==='system' && (row.subtype==='informational'||row.subtype==='error');
    requireQoder(boundary || diagnostic || ['user','assistant','attachment'].includes(row.type),'unsupported transcript record');
    requireQoder(isId(row.sessionId) && isPath(row.cwd) && typeof row.version==='string','missing native identity');
    const sidechain=!out.archive && row.isSidechain===true;
    if(!identity && !sidechain){
      identity={id:row.sessionId,cwd:row.cwd,version:row.version};
      out.identity?.(identity);
    }
    requireQoder(row.version===qoderVersion && row.entrypoint==='cli','only Qoder CLI '+qoderVersion+' is supported');
    const userNode=!out.archive && row.type==='user' && typeof row.uuid==='string' && row.uuid.startsWith('user:') &&
      object(row.humanInput) && row.humanInput.mode==='prompt' && object(row.origin) && row.origin.kind==='human' &&
      isId(row.promptId) && isId(row.requestSetId) && isId(portableNodeId(row.uuid));
    requireQoder((isId(row.uuid) || userNode) && typeof row.uuid==='string','duplicate or missing transcript UUID');
    const nodeId=portableNodeId(row.uuid);
    requireQoder(!nodes.has(nodeId),'duplicate or missing transcript UUID');
    nodes.add(nodeId);
    if(sidechain){localCommand=undefined;emitPrompt();if(open && skill)skill.hasActivity=true;continue;}
    requireQoder(identity && row.cwd===identity.cwd,'workspace changed during session');
    requireQoder(row.isSidechain===false,'unsupported main transcript record');
    if(row.type!=='attachment')requireQoder(typeof row.timestamp==='string' && Number.isFinite(Date.parse(row.timestamp)),'invalid timestamp');
    const envelope={sessionId:identity.id,cwd:identity.cwd,version:qoderVersion,entrypoint:'cli',isSidechain:false,
      uuid:nodeId,timestamp:row.timestamp};
    if(boundary){
      emitPrompt();localCommand=undefined;loadedCap=undefined;
      if(open && skill)skill.hasActivity=true;
      const data=row.compactMetadata;
      requireQoder(!compact && !terminalTail && !stream && !pending.size && row.logicalParentUuid===previous && row.parentUuid===null &&
        row.isCompactSummary===true && object(data) && (previous && retained ||
          !previous && !retained && row.requiresActiveLeafCommit===true && data.preservedSegment===undefined),'invalid compaction boundary');
      requireQoder(data.trigger==='manual' || data.trigger==='auto','unsupported compaction trigger');
      requireQoder(row.requiresActiveLeafCommit===undefined || typeof row.requiresActiveLeafCommit==='boolean','invalid compaction commit flag');
      const segment=previous?compactSegment(data.preservedSegment,previous,parents,kept,safeStarts):undefined;
      const portable:RecordValue={trigger:data.trigger};
      for(const key of ['preTokens','postTokens','messagesSummarized','durationMs']){
        const value=data[key];
        if(value!==undefined){
          requireQoder(typeof value==='number' && Number.isSafeInteger(value) && value>=0,'invalid compaction statistics');
          portable[key]=value;
        }
      }
      compact={source:row,frame:{...envelope,type:'system',subtype:'compact_boundary',level:'info',content:'Conversation compacted',
        parentUuid:null,logicalParentUuid:retained===null?null:portableNodeId(retained),isCompactSummary:true,
        ...(row.requiresActiveLeafCommit===true?{requiresActiveLeafCommit:true}:{})},metadata:portable,segment};
      parents.set(row.uuid,null); previous=row.uuid;
      continue;
    }
    // The host can branch the result around the same response's reasoning-only stop marker.
    const dispatch=stream?.dispatch;
    const rejoins=dispatch && stream?.trailer===previous && row.type==='user' && row.humanInput===undefined &&
      row.parentUuid===dispatch.node && row.sourceToolAssistantUUID===dispatch.node && row.promptId===skill?.promptId;
    requireQoder(row.parentUuid===previous || rejoins,'unsupported or incomplete transcript ancestry');
    parents.set(row.uuid,rejoins?dispatch.node:previous); previous=row.uuid;
    if(!pending.size)safeStarts.add(row.uuid);
    if(diagnostic){
      requireQoder(!compact && !row.isCompactSummary && !row.isCompactionPrefix && typeof row.content==='string' && row.message===undefined,
        'unsupported transcript diagnostic');
      if(row.subtype==='informational'){
        requireQoder(row.level==='info','unsupported transcript diagnostic');
        if(open && skill)skill.hasActivity=true;
        if(localCommand && localCommand!=='caveat' && localCommand.name==='cap' && !localCommand.announcement)
          localCommand.announcement=true;
        else localCommand=undefined;
        continue;
      }
      requireQoder(row.level==='error' && row.content==='The selected model is unavailable (10404). Run /model to choose another model.' &&
        open && deferredPrompt && !terminalTail && !pending.size,'unsupported transcript diagnostic');
      // A catalog rejection has a submitted prompt but no model answer to archive.
      open=false;deferredPrompt=undefined;questionRows=0;submitted=undefined;localCommand=undefined;
      continue;
    }
    if(row.type==='attachment'){
      localCommand=undefined;
      const attachment=row.attachment;
      if(object(attachment) && (attachment.type==='image_file'||attachment.type==='invalid_image_file')){
        requireQoder(!out.archive && open && !compact && !pending.size && typeof attachment.filename==='string' &&
          (attachment.type==='invalid_image_file'?typeof attachment.reason==='string':
            typeof attachment.url==='string' && attachment.url.length<=8192 && /^https:\/\//i.test(attachment.url)),
          'unverified image attachment');
        unavailableImage=true;
        if(skill)skill.hasActivity=true;
        continue;
      }
      requireQoder(object(row.attachment) && attachments.has(String(row.attachment.type)) &&
        (!compact || compact.summary && row.isCompactionPrefix===true),'unsupported attachment');
      continue;
    }
    const m=row.message;
    requireQoder(object(m) && m.role===row.type,'invalid message envelope');
    const blocks:unknown=typeof m.content==='string' && row.type==='user'?[{type:'text',text:m.content}]:m.content;
    requireQoder(Array.isArray(blocks) && blocks.length>0 && blocks.every(object),'invalid message envelope');
    const parts=blocks as RecordValue[];
    if(row.type==='user')requireQoder(m.stop_reason==null,'invalid user stop reason');
    if(compact){
      requireQoder(!compact.summary && row.type==='user' && row.parentUuid===compact.frame.uuid && row.isCompactSummary===true &&
        row.isCompactionPrefix===true && row.humanInput===undefined && row.origin===undefined && !row.isMeta &&
        parts.every(b=>b.type==='text' && typeof b.text==='string'),'invalid or uncommitted compaction summary');
      compact.summary={...envelope,type:'user',parentUuid:row.parentUuid,isCompactSummary:true,isCompactionPrefix:true,
        message:{role:'user',content:parts.map(block=>({type:'text',text:block.text}))}};
      if(out.archive)requireQoder(sameJson(row,compact.summary),'noncanonical compaction summary');
      if(!compact.segment && !compact.frame.requiresActiveLeafCommit)finishCompact(compact);
      continue;
    }
    requireQoder(!row.isCompactSummary && !row.isCompactionPrefix,'summary without a verified compaction boundary');
    requireQoder(!terminalTail,'conversation continues after an unfinished terminal message');
    if(row.isApiErrorMessage){
      requireQoder(!out.archive && row.isApiErrorMessage===true && row.type==='assistant' && open &&
        parts.every(b=>b.type==='text' && typeof b.text==='string'),'unsupported API error record');
      terminalTail=true;
      if(skill)skill.hasActivity=true;
      continue;
    }
    if(!out.archive && !open && row.type==='user' && typeof m.content==='string' && row.humanInput===undefined &&
      row.invokedSkill===undefined && row.origin===undefined && row.promptId===undefined && row.requestSetId===undefined){
      if(row.isMeta===true && /^<local-command-caveat>[\s\S]*<\/local-command-caveat>\s*$/.test(m.content)){
        localCommand='caveat';continue;
      }
      const command=localCommand==='caveat' && row.isMeta===undefined &&
        /^<command-message>(cap|model)<\/command-message>\r?\n<command-name>\/\1<\/command-name>(?:\r?\n<command-args>([^<\r\n]{0,128})<\/command-args>)?\s*$/.exec(m.content);
      if(command){localCommand={name:command[1],args:command[2]??''};continue;}
      if(localCommand && localCommand!=='caveat' && localCommand.name==='model' && row.isMeta===true &&
        /^<local-command-stdout>[\s\S]*<\/local-command-stdout>\s*$/.test(m.content)){
        localCommand=undefined;continue;
      }
    }
    const detail=row.invokedSkill;
    let interactive:SkillBinding|undefined;
    if(!out.archive && !open && localCommand && localCommand!=='caveat' && localCommand.name==='cap' &&
      row.type==='user' && row.isMeta===true && object(row.humanInput) && typeof row.humanInput.text==='string' &&
      row.humanInput.text.trim().replace(/[ \t]+/g,' ')===('/cap '+localCommand.args).trim().replace(/[ \t]+/g,' ') &&
      typeof m.content==='string' && isId(row.promptId)){
      if(object(detail) && detail.name==='cap' && typeof detail.path==='string' && posix.isAbsolute(detail.path))
        interactive=skillBinding(detail.path,m.content,identity.id);
      // Qoder can omit the Skill body after the first load, but the latest native request must still match.
      else if(detail===undefined && localCommand.announcement &&
        m.content==='Skill /cap is already loaded above; instructions unchanged. Arguments: '+localCommand.args)
        interactive=loadedCap;
    }
    localCommand=undefined;
    if(!interactive && row.isMeta!==undefined && row.isMeta!==false){
      const invoked=open && skill && !skill.path && row.parentUuid===skill.node && row.promptId===skill.promptId &&
        object(row.origin)&&row.origin.kind==='human'&&object(detail)&&detail.name===skill.name&&typeof detail.path==='string'&&posix.isAbsolute(detail.path)&&
        typeof m.content==='string';
      requireQoder(!out.archive && row.isMeta===true && row.type==='user' && row.humanInput===undefined &&
        (invoked||!(object(row.origin) && row.origin.kind==='human')) && parts.every(b=>b.type==='text' && typeof b.text==='string'),
        'ambiguous host-injected record');
      if(invoked && skill && object(detail))Object.assign(skill,skillBinding(String(detail.path),String(m.content),identity.id));
      continue;
    }
    const timestamp=Date.parse(String(row.timestamp)), content:RecordValue[]=[];
    let human:RecordValue|undefined, deferredView:RecordValue|undefined, stop=m.stop_reason;
    if(row.type==='user' && row.humanInput!==undefined){
      requireQoder(!open && !pending.size,'previous turn is unfinished');
      requireQoder(object(row.humanInput) && row.humanInput.mode==='prompt' && typeof row.humanInput.text==='string' &&
        !!row.humanInput.text.trim() && object(row.origin) && row.origin.kind==='human' && isId(row.requestSetId) &&
        parts.every(b=>b.type==='text' && typeof b.text==='string'),'unsupported human input');
      const text=row.humanInput.text;
      const command=interactive?'cap':typeof m.content==='string'?slashSkill(m.content,text):undefined;
      const plain=!out.archive && typeof m.content==='string' && !text.trimStart().startsWith('/') && m.content===text && isId(row.promptId);
      if(typeof m.content==='string')requireQoder(plain || command && isId(row.promptId),'unsupported human input envelope');
      skill=command?{name:command,text,node:row.uuid,promptId:String(row.promptId),submittedAt:timestamp,
        ...(interactive?{interactive:true,...interactive}:{})}:undefined;
      if(interactive)loadedCap=interactive;
      capTurn=/^\/cap(?:\s|$)/.test(text.trim());
      if(!completedRows && !capTurn && !command)questionRows=count;
      human={humanInput:{text,mode:'prompt'},origin:{kind:'human'},requestSetId:row.requestSetId};
      content.push({type:'text',text}); open=true;
      submitted=sessionTitle(humanPreview(text));
      if(plain)deferredView={role:'user',content,timestamp};
      else out.view?.({role:'user',content,timestamp});
    }else if(row.type==='user'){
      if(skill)skill.hasActivity=true;
      requireQoder(open && pending.size,'unpaired tool result');
      if(dispatch)requireQoder(stream?.trailer && row.sourceToolAssistantUUID===dispatch.node && row.parentUuid===dispatch.node &&
        row.promptId===skill?.promptId && parts.length===1 && parts[0].tool_use_id===dispatch.id,'invalid interactive tool result link');
      stream=undefined;
      for(const block of parts){
        const name=typeof block.tool_use_id==='string'?pending.get(block.tool_use_id):undefined;
        requireQoder(block.type==='tool_result' && typeof block.tool_use_id==='string' && name &&
          (block.is_error===undefined || typeof block.is_error==='boolean'),'invalid or unpaired tool result');
        pending.delete(block.tool_use_id);
        const result=resultContent(block.content);
        content.push({type:'tool_result',tool_use_id:block.tool_use_id,content:result,is_error:block.is_error===true});
        out.view?.({role:'toolResult',toolCallId:block.tool_use_id,toolName:name,
          content:typeof result==='string'?[{type:'text',text:result}]:result,isError:block.is_error===true,timestamp});
      }
    }else{
      emitPrompt();
      const reasoning=(block:RecordValue)=>block.type==='thinking'||block.type==='redacted_thinking';
      const sameStream=stream?.message===m.id && stream?.group===row.responseGroupId;
      requireQoder(!stream || sameStream,'invalid assistant response fragment');
      if(!out.archive && open && typeof row.responseGroupId==='string' && row.responseGroupId &&
        typeof m.id==='string' && toolName.test(m.id)){
        const narration=parts.every(b=>reasoning(b)||b.type==='text'&&typeof b.text==='string');
        if(stop==null && narration && (stream||skill?.interactive||parts.some(b=>b.type==='text'))){
          requireQoder(!pending.size,'invalid assistant response fragment');
          stream??={message:m.id,group:row.responseGroupId,text:[],bytes:0};
          for(const block of parts)if(block.type==='text' && typeof block.text==='string'){
            stream.bytes+=Buffer.byteLength(block.text)+32;
            requireQoder(stream.bytes<=MAX_SESSION_RECORD_BYTES/2,'assistant response text exceeds the record limit');
            stream.text.push({type:'text',text:block.text});
          }
          continue;
        }
        if(stop==null && skill?.interactive){
          requireQoder(!pending.size && parts.length===1 && parts[0].type==='tool_use' && typeof parts[0].id==='string','invalid interactive tool fragment');
          stream??={message:m.id,group:row.responseGroupId,text:[],bytes:0};
          stream.dispatch={node:row.uuid,id:parts[0].id};
          stop='tool_use';
        }else if(stop==='tool_use' && parts.every(reasoning) && sameStream && stream?.dispatch && !stream.trailer){
          requireQoder(row.parentUuid===stream.dispatch.node && pending.has(stream.dispatch.id),'invalid interactive tool stop marker');
          stream.trailer=row.uuid;
          continue;
        }
      }
      requireQoder(!dispatch,'invalid interactive tool stop marker');
      requireQoder(open && (!pending.size || stop==='tool_use'),'assistant record outside a turn or before all results');
      const projected:RecordValue[]=[];
      if(stream){
        for(const text of stream.text){content.push(text);projected.push(text);}
        if(!stream.dispatch)stream=undefined;
      }
      for(const block of parts){
        if(block.type==='thinking'||block.type==='redacted_thinking')continue;
        if(block.type==='text' && typeof block.text==='string'){
          const text={type:'text',text:block.text}; content.push(text); projected.push(text); continue;
        }
        requireQoder(block.type==='tool_use' && typeof block.name==='string' && toolName.test(block.name) &&
          typeof block.id==='string' && toolId.test(block.id) && !calls.has(block.id) && historicalInput(block.input),
          'unsupported tool or assistant content');
        calls.add(block.id); pending.set(block.id,block.name);
        content.push({type:'tool_use',id:block.id,name:block.name,input:block.input});
        projected.push({type:'toolCall',id:block.id,name:block.name,arguments:block.input});
      }
      if(skill && content.length){
        const tools=content.filter(block=>block.type==='tool_use');
        if(!skill.bashCall && stop==='tool_use' && tools.length===1 && tools[0].name==='Bash' && object(tools[0].input))
          skill.bashCall=tools[0].input;
        else skill.hasActivity=true;
      }
      if(stop==null){
        requireQoder(!out.archive && content.every(block=>block.type==='text'),'unsupported unfinished assistant message');
        terminalTail=!!content.length;
        continue;
      }
      if(stop==='tool_use')requireQoder(content.some(block=>block.type==='tool_use'),'tool stop without a tool call');
      else{
        requireQoder(stop==='end_turn' && !pending.size && content.some(b=>b.type==='text'&&String(b.text).trim()),'turn did not end with a complete answer');
        open=false;stream=undefined; completedAtMs=timestamp; completedRows=count;
        if(!capTurn){businessRows=count;businessTurns++;}
        firstMessage??=submitted; lastMessage=submitted;
      }
      out.view?.({role:'assistant',content:projected,stopReason:stop==='tool_use'?'toolUse':'stop',timestamp});
    }
    // Host metadata and invisible records are not a portable identity or execution state.
    const admitted={type:row.type,...envelope,parentUuid:retained===null?null:portableNodeId(retained),...human,message:{role:m.role,content,stop_reason:row.type==='user'?null:stop}};
    if(deferredView){deferredPrompt={node:row.uuid,native:admitted,view:deferredView};continue;}
    if(out.archive)requireQoder(sameJson(row,admitted),'noncanonical conversation row in the portable archive');
    out.native?.(admitted);
    retained=row.uuid;
    kept.add(retained);
  }
  requireQoder(!compact,'compaction summary or active leaf was not committed');
  const partial=open || !!pending.size;
  const question=partial && !completedRows && !calls.size && !hasCompaction?questionRows:0;
  requireQoder(identity && (completedRows || out.allowUnanswered && (out.archive?question && count===1:partial)) &&
    (!out.archive || !partial || out.allowUnanswered&&question&&count===1),'no complete turn at the end of the transcript');
  emitPrompt();
  return {...identity,firstMessage:firstMessage??(question?submitted:undefined),lastMessage,title:customTitle||generatedTitle,
    hasCompaction,completedAtMs,completedRows,partial,businessRows,businessTurns,skill,question,unavailableImage,
    uncommittedDispatch:!!(stream?.dispatch && !stream.trailer),awaitedRequest};
}

export function* prefixRows(path:string,count:number) {
  for(const row of rowsFromFile(path)){
    yield row;
    if(--count===0)return;
  }
}

export function qoderHistoryBoundary(header:RecordValue){
  const value=object(header.capsuleQoder)?header.capsuleQoder.boundary:undefined;
  return value===completedPrefix||value===questionOnly||value===observedWorkspace?value:undefined;
}

export function identityOf(header:RecordValue){
  const value=header.capsuleQoder;
  requireQoder(object(value) && isId(value.id) && isPath(value.cwd),'missing archived session identity');
  return value;
}

export function validateQoderArchive(bytes:Iterable<Uint8Array>,image:Image,read:(id:string)=>RecordValue){
  const header=read(image.view.header), source=identityOf(header), env=header.agentGoEnvironment;
  requireQoder(image.harnessVersion===qoderVersion && image.leafId===undefined && !image.view.hiddenUserRows?.length &&
    sameJson(read(image.view.model),{}),'unsupported archived version, state or model');
  requireQoder(object(env) && env.version===1 && isPath(env.home) &&
    (env.workspaceAlias===undefined||isPath(env.workspaceAlias)), 'invalid archived environment');
  const expectedEnv={version:1,home:env.home,...(env.workspaceAlias!==undefined?{workspaceAlias:env.workspaceAlias}:{})};
  const boundary=qoderHistoryBoundary(header);
  requireQoder(sameJson(header,{capsuleQoder:{id:source.id,cwd:source.cwd,...(boundary?{boundary}:{})},agentGoEnvironment:expectedEnv}), 'noncanonical portable view header');
  if(boundary===observedWorkspace){
    const derived=image.derivedFrom!==undefined,content=image.content;
    const git=image.workspaceMode==='git';
    requireQoder(image.workspaceMode && ['none','used','all','git'].includes(image.workspaceMode) &&
      (git?image.git&&image.gitState:!image.git&&!image.gitState) && !image.artifacts && !image.externalServices?.length &&
      !image.parent && !image.branch && !image.globalSkills?.length && content && ['none','local'].includes(content.skills) &&
      (!image.resources||image.resourceRoot==='/agent-go/resources'&&content.skills==='local') && image.notes.includes(observedWorkspaceNote) &&
      (derived?(!image.workflow||image.workflow.source===image.derivedFrom):!image.workflow && content.chat==='full' &&
        content.paths==='keep' && !content.turns && (image.workspaceMode!=='none'||content.skills==='local'&&sameJson(read(image.workspace),{kind:'tree',entries:[]}))),
      'invalid observed workspace archive');
  }
  else if(boundary)requireQoder(image.workspaceMode==='none' && !image.resources && !image.git && !image.gitState &&
    !image.artifacts && !image.externalServices?.length && sameJson(read(image.workspace),{kind:'tree',entries:[]}),
    'a previous completed turn or submitted question can only be archived without workspace or resources');
  let at=0;
  const summaries:number[]=[];
  const admitted=scanQoderTranscript(jsonLines(bytes),{archive:true,allowUnanswered:boundary===questionOnly,view(message,disposition){
    if(disposition?.capsuleCompactionContext)summaries.push(at);
    const id=image.view.messages[at++];
    requireQoder(id && sameJson(read(id),message),'portable view does not match the admitted transcript');
  }});
  requireQoder(boundary!==questionOnly || admitted.question===1,'invalid submitted-question archive');
  requireQoder(at===image.view.messages.length && sameJson(image.view.summaryRows??[],summaries),'portable view does not match the admitted transcript');
  requireQoder(admitted.id===source.id && admitted.cwd===source.cwd &&
    (source.cwd===image.cwd||source.cwd===env.workspaceAlias),'portable workspace or session identity mismatch');
}

export function validateQoderStream(bytes:Iterable<Uint8Array>){
  scanQoderTranscript(jsonLines(bytes),{archive:true,allowUnanswered:true});
}
