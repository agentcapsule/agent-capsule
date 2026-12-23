import {lstatSync,readdirSync,realpathSync} from 'node:fs';
import {homedir} from 'node:os';
import {basename,dirname,join,relative} from 'node:path';
import {ClaudeTranscript} from '../claude-checkpoint.ts';
import {verifyContinuation} from '../harnesses/native-discovery.ts';
import {createHash} from 'node:crypto';
import {codexBuffers,compressedRollout} from '../codex-io.ts';
import {codexLineageProjectionRows,resolveCodexLineage} from '../codex-lineage.ts';
import {assertStamp,fileBuffers,jsonLines,prefixDigest,rowsFromFile,SessionChangedError,stamp} from '../session-io.ts';
import {harnessHomes,registeredHarnesses,type Harness} from '../harnesses/catalog.ts';
import {getHarnessAdapter} from '../harnesses/registry.ts';
import {sqliteRows} from '../harnesses/dsh/sqlite.ts';
import {assertDshJsonlCurrent} from '../harnesses/dsh/storage.ts';
import {readSummary} from '../harnesses/antigravity/index-db.ts';
import type {IndexedSession} from '../harnesses/types.ts';
import {antigravityMessages,claudeMessages,codexMessages,digest,dshMessages,piMessages,projectLabel,Transcript,type Message,type Gap} from './messages.ts';

export interface Session {
  harness:Harness;
  profile:string;
  project?:string;
  subagent?:true;
  localVersion?:string;
  id:string;
  messages:Message[];
  gaps:Gap[];
}
export const problems=['permission-denied','changed','unreadable-session','unreadable-source','unsupported-database','no-visible-text'] as const;
export type Problem={harness:Harness;reason:typeof problems[number];id?:string};
export type SourceResult=Session|Problem;

function failure(error:unknown,fallback:Problem['reason']):Problem['reason']{
  if(error instanceof SessionChangedError)return 'changed';
  if(['EACCES','EPERM'].includes((error as NodeJS.ErrnoException)?.code??''))return 'permission-denied';
  return fallback;
}

// Bound live JSONL to its initial length. Accept concurrent appends only
// after checking the original bytes a second time on the same file.
function* logRows(path:string,out:Transcript){
  if(!lstatSync(path).isFile())throw new Error('Not a native file');
  const before=stamp(path),size=Number(before.size),compressed=compressedRollout(path);
  const hash=createHash('sha256');
  let read=0;
  function* chunks(){
    if(compressed)yield* codexBuffers(path);
    else for(const block of fileBuffers(path)){
      const bytes=block.subarray(0,size-read);
      hash.update(bytes);
      read+=bytes.length;
      yield bytes;
      if(read===size)break;
    }
    yield Buffer.from('\n'); // A final valid JSON object need not end with LF.
  }
  try{yield* jsonLines(chunks());}
  catch(error){
    if(!(error instanceof SyntaxError) && !(error instanceof Error && /Incomplete compressed|record exceeds/.test(error.message)))throw error;
    out.gaps.add('incomplete-log');
  }
  const after=stamp(path);
  if(!compressed && read===size && size>0 && Number(after.size)>size &&
      before.dev===after.dev && before.ino===after.ino && prefixDigest(path,size)===hash.digest('hex')){
    assertStamp(path,after);
    out.gaps.add('incomplete-log');
  }else assertStamp(path,before);
}

function* codexRows(path:string,out:Transcript){
  const rows=logRows(path,out);
  const first=rows.next();
  if(first.done)return;
  try{
    if(first.value?.type!=='session_meta')throw new Error('Missing rollout header');
    if(first.value.payload?.history_base){
      out.inherited=true;
      let lineage;
      try{lineage=resolveCodexLineage(path,false,false);}
      catch{out.gaps.add('missing-parent');}
      if(lineage){
        for(const item of codexLineageProjectionRows(lineage))yield item.row;
        lineage.verify();
        return;
      }
    }
    yield first.value;
    yield* rows;
  }finally{rows.return(undefined);}
}

function antigravity(root:string,path:string,out:Transcript){
  const rel=relative(root,path);
  if(realpathSync(path)!==join(realpathSync(root),rel))throw new Error('Unexpected mirror path');
  out.id=rel.split(/[\\/]/)[1];
  const chunk=/^\d+\.jsonl$/.test(basename(path));
  if(basename(path)!=='transcript_full.jsonl')out.gaps.add('incomplete-log');
  const dir=dirname(path);
  const paths=chunk?readdirSync(dir).filter(f=>/^\d+\.jsonl$/.test(f)).sort((a,b)=>parseInt(a)-parseInt(b)).map(f=>join(dir,f)):[path];
  function* steps(){for(const file of paths)yield* logRows(file,out);}
  antigravityMessages(steps(),out);
  if(lstatSync(join(root,'conversation_summaries.db'),{throwIfNoEntry:false})){
    try{
      const summary=readSummary(root,out.id);
      if(summary.count!==out.rows)out.gaps.add('missing-steps');
      out.project=projectLabel(summary.workspace);
      out.subagent=!!summary.parent_conversation_id || Number(summary.nesting_depth)>0;
    }
    catch{out.gaps.add('unreadable-index');}
  }
}

function project(harness:Harness,root:string,source:string|IndexedSession){
  const out=new Transcript();
  if(typeof source!=='string'){
    dshMessages(sqliteRows(source.session,source.record),out);
    return out;
  }
  switch(harness){
    case 'codex':codexMessages(codexRows(source,out),out);break;
    case 'claude':
      claudeMessages(logRows(source,out),out);
      if(out.continued && !out.gaps.size){
        try{
          const transcript=new ClaudeTranscript();
          for(const row of rowsFromFile(source))transcript.observe(row);
          if(!transcript.continuedIn)throw new Error('Missing continuation');
          verifyContinuation(source,transcript);
          return; // The successor contains a verified copy of this prefix.
        }catch{out.gaps.add('incomplete-log');}
      }
      break;
    case 'pi':piMessages(logRows(source,out),out);break;
    case 'dsh':
      if(!/session\.v4\.jsonl(?:\.zstd)?$/.test(source) ||
        readdirSync(dirname(source)).filter(f=>/^session\.v\d+\.jsonl(?:\.zstd)?$/.test(f)&&Number(f.split('.')[1].slice(1))>=4).length!==1)
        throw new Error('Ambiguous generation');
      dshMessages(logRows(source,out),out);
      assertDshJsonlCurrent(source,out.id);
      break;
    case 'antigravity':antigravity(root,source,out);break;
  }
  return out;
}

// A stable Codex thread can span several physical rollouts. Group just
// their paths so an earlier segment cannot win by directory order.
function* candidates(harness:Harness,files:Iterable<string|IndexedSession>){
  if(harness!=='codex'){for(const file of files)yield [file];return;}
  const groups=new Map<string,string[]>();
  try{
    for(const file of files){
      if(typeof file!=='string')throw new Error('Expected a rollout');
      const owner=/-([0-9a-f-]{36})(?:_[0-9a-f-]{36})?\.jsonl(?:\.zstd?)?$/i.exec(basename(file))?.[1];
      const key=owner?.toLowerCase()??file;
      const group=groups.get(key)??[];
      group.push(file);
      groups.set(key,group);
    }
  }finally{for(const group of groups.values())yield group.sort();}
}

export type Reuse=(profile:string,version:string)=>Session|undefined;
export function* readHistory(env:NodeJS.ProcessEnv=process.env,workspace=process.cwd(),reuse?:Reuse):Generator<SourceResult>{
  const userHome=env.HOME||homedir();
  const seen=new Map<string,Set<string>>();
  for(const harness of registeredHarnesses){
    for(const root of harnessHomes(harness,env,userHome)){
      const profile=digest(harness,root);
      const issues:Problem[]=[];
      const historyError=(error:unknown)=>issues.push({harness,reason:failure(error,'unsupported-database')});
      try{
        const adapter=getHarnessAdapter(harness);
        const files=adapter.files(root,true,{env,userHome,workspace,historyError});
        for(const group of candidates(harness,files)){
          const versions:{session:Session;name:string}[]=[];
          for(const source of group){
            const name=typeof source==='string'?relative(root,source):source.record.id;
            let id=digest(profile,name.replace(/\.zstd?$/,''));
            try{
              // Compressed rollouts are expensive to replay. Hash the actual
              // input, never just its size or mtime. A lineage, partial log
              // or multi-file version always needs fresh dependency checks.
              let localVersion:string|undefined;
              if(reuse && harness==='codex' && typeof source==='string' && group.length===1 && compressedRollout(source)){
                if(!lstatSync(source).isFile())throw new Error('Expected a regular rollout');
                const before=stamp(source),hash=createHash('sha256');
                for(const block of fileBuffers(source))hash.update(block);
                localVersion=digest('codex-visible-v1',profile,name,hash.digest('hex'));
                const copy=reuse(profile,localVersion);
                assertStamp(source,before);
                if(copy){versions.push({session:copy,name});continue;}
              }
              const out=project(harness,root,source);
              if(!out || out.archived)continue;
              if(typeof out.id==='string' && out.id)id=digest(profile,out.id);
              if(!out.messages.size){
                yield {harness,id,reason:out.gaps.size?'unreadable-session':'no-visible-text'};
                continue;
              }
              versions.push({session:{harness,profile,id,messages:[...out.messages.values()],gaps:[...out.gaps],
                ...(localVersion && !out.inherited && !out.gaps.size?{localVersion}:{}),
                ...(out.project?{project:out.project}:{}),...(out.subagent?{subagent:true}:{})},name});
            }catch(error){yield {harness,id,reason:failure(error,'unreadable-session')};}
          }
          versions.sort((a,b)=>a.session.gaps.length-b.session.gaps.length);
          for(const {session,name} of versions){
            const {id,messages}=session;
            // Compare the entire visible prefix including times, roles and
            // message identities. A divergent tail remains independently readable.
            if(versions.some(({session:other})=>other.id===id && other.messages.length>messages.length &&
                !other.gaps.length && messages.every((m,i)=>JSON.stringify(m)===JSON.stringify(other.messages[i]))))continue;
            const copies=seen.get(id)??new Set<string>();
            const hash=createHash('sha256');
            for(const message of messages)hash.update(JSON.stringify(message));
            const fingerprint=hash.digest('hex');
            if(copies.has(fingerprint))continue;
            if(copies.size)session.id=digest(id,name);
            copies.add(fingerprint);
            seen.set(id,copies);
            yield session;
          }
        }
      }catch(error){yield {harness,reason:failure(error,'unreadable-source')};}
      yield* issues;
    }
  }
}
