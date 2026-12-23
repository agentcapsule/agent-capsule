import {lstatSync,readdirSync,realpathSync} from 'node:fs';
import {homedir} from 'node:os';
import {basename,dirname,join,relative} from 'node:path';
import {codexBuffers} from '../codex-io.ts';
import {codexLineageProjectionRows,resolveCodexLineage} from '../codex-lineage.ts';
import {assertStamp,jsonLines,SessionChangedError,stamp} from '../session-io.ts';
import {harnessHomes,registeredHarnesses,type Harness} from '../harnesses/catalog.ts';
import {getHarnessAdapter} from '../harnesses/registry.ts';
import {sqliteRows} from '../harnesses/dsh/sqlite.ts';
import {assertDshJsonlCurrent} from '../harnesses/dsh/storage.ts';
import {readSummary} from '../harnesses/antigravity/index-db.ts';
import type {IndexedSession} from '../harnesses/types.ts';
import {antigravityMessages,claudeMessages,codexMessages,digest,dshMessages,piMessages,Transcript,type Message,type Gap} from './messages.ts';

export interface Session {
  harness:Harness;
  profile:string;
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

// Preserve a prefix only for malformed log data. Read errors, unstable files
// and failed SQLite snapshot checks invalidate the whole candidate.
function* logRows(path:string,out:Transcript){
  if(!lstatSync(path).isFile())throw new Error('Not a native file');
  const before=stamp(path);
  function* chunks(){
    yield* codexBuffers(path);
    yield Buffer.from('\n'); // A final valid JSON object need not end with LF.
  }
  try{yield* jsonLines(chunks());}
  catch(error){
    if(!(error instanceof SyntaxError) && !(error instanceof Error && /Incomplete compressed|record exceeds/.test(error.message)))throw error;
    out.gaps.add('incomplete-log');
  }
  assertStamp(path,before);
}

function* codexRows(path:string,out:Transcript){
  const rows=logRows(path,out);
  const first=rows.next();
  if(first.done)return;
  try{
    if(first.value?.type!=='session_meta')throw new Error('Missing rollout header');
    if(first.value.payload?.history_base){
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
    try{if(readSummary(root,out.id).count!==out.rows)out.gaps.add('missing-steps');}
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
    case 'claude':claudeMessages(logRows(source,out),out);break;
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

export function* readHistory(env:NodeJS.ProcessEnv=process.env,workspace=process.cwd()):Generator<SourceResult>{
  const userHome=env.HOME||homedir();
  const seen=new Set<string>();
  for(const harness of registeredHarnesses){
    for(const root of harnessHomes(harness,env,userHome)){
      const profile=digest(harness,root);
      const issues:Problem[]=[];
      const historyError=(error:unknown)=>issues.push({harness,reason:failure(error,'unsupported-database')});
      try{
        const adapter=getHarnessAdapter(harness);
        for(const source of adapter.files(root,true,{env,userHome,workspace,historyError})){
          const name=typeof source==='string'?relative(root,source).replace(/\.zstd?$/,''):source.record.id;
          let id=digest(profile,name);
          try{
            const out=project(harness,root,source);
            if(out.archived)continue;
            if(typeof out.id==='string' && out.id)id=digest(profile,out.id);
            if(!out.messages.size){
              yield {harness,id,reason:out.gaps.size?'unreadable-session':'no-visible-text'};
              continue;
            }
            if(seen.has(id))continue;
            seen.add(id);
            yield {harness,profile,id,messages:[...out.messages.values()],gaps:[...out.gaps]};
          }catch(error){yield {harness,id,reason:failure(error,'unreadable-session')};}
        }
      }catch(error){yield {harness,reason:failure(error,'unreadable-source')};}
      yield* issues;
    }
  }
}
