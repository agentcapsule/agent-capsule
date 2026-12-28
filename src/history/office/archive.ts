import {createHash} from 'node:crypto';
import {lstatSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {readObservation} from '../../observation-file.ts';
import {DatabaseSync,openReadOnlyDatabase,sqliteBackend} from '../../sqlite.ts';
import {checkedIndex,indexName,sessionPath} from '../index.ts';
import {digest,gaps,type Message} from '../messages.ts';
import {doubaoClients,type OfficeClient,type OfficeSelector} from '../clients.ts';
import type {Session} from '../read.ts';
import {officeTime} from './common.ts';

const invalid=():never=>{throw new Error('Office history changed or is incomplete. Refresh the selected history before export.');};
function hash(value:unknown){
  if(typeof value!=='string' || !/^[0-9a-f]{64}$/.test(value))return invalid();
  return value;
}

function officeIndex(home:string,active?:DatabaseSync){
  const path=join(home,'history');
  const dir=lstatSync(path,{throwIfNoEntry:false});
  if(!dir)return;
  if(!dir.isDirectory() || process.getuid && dir.uid!==process.getuid())invalid();
  const root=realpathSync(path);
  if(!lstatSync(join(root,indexName),{throwIfNoEntry:false}))return;
  const file=checkedIndex(root);
  const db=active??(sqliteBackend==='node:sqlite'?openReadOnlyDatabase(file):new DatabaseSync(file));
  try{
    if(!active){
      db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN');
      if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='office_profiles'").get()){
        db.close();
        return;
      }
      if(db.prepare('SELECT version FROM state').get()?.version!==1)invalid();
    }
    return {root,db};
  }catch(error){if(!active)db.close();throw error;}
}

const indexedFields='s.id,s.path,s.source,s.sha,s.gaps,p.profile,p.native_id';

function readIndexedOfficeSession(root:string,harness:OfficeClient,row:Record<string,unknown>):Session{
  const id=hash(row.native_id),profile=hash(row.profile),source=String(row.source);
  if(source!=='local' && source!=='import:'+harness && !/^import:[0-9a-f]{16}$/.test(source))invalid();
  const relative=sessionPath(source,harness,profile,id);
  if(relative!==row.path || digest(relative)!==row.id)invalid();
  const full=join(root,relative);
  if(realpathSync(full)!==full)invalid();
  const bytes=readObservation(full,512*1024**2);
  if(!bytes || createHash('sha256').update(bytes).digest('hex')!==row.sha)return invalid();
  const flags=JSON.parse(String(row.gaps));
  if(!Array.isArray(flags) || flags.length>gaps.length || flags.some(g=>!gaps.includes(g)))invalid();
  const messages:Message[]=[];
  for(const line of bytes.toString('utf8').trimEnd().split('\n')){
    const {id,role,time,text,sidechain}=JSON.parse(line);
    if(sidechain || !['user','assistant'].includes(role) || officeTime(time)!==time || !text || typeof text!=='string')invalid();
    messages.push({id:hash(id),role,time,text});
  }
  return {harness,id,profile,messages,gaps:flags};
}

const localQwen=" FROM sessions s JOIN office_profiles p ON p.sid=s.id WHERE s.harness='qwenwork' AND s.agent=0 AND s.source='local'";
const qwenRevision=(row:Record<string,unknown>)=>digest(String(row.sha),String(row.gaps));

// Enumerate and sort identities without opening any transcript files. Unlike an
// archive export, discovery can omit or diagnose one damaged session at a time.
export function* localQwenCandidates(home:string){
  const index=officeIndex(home);
  if(!index)return;
  const {db}=index;
  try {
    const rows=db.prepare("SELECT s.id,s.sha,s.gaps,(SELECT m.at FROM messages m WHERE m.sid=s.id AND m.role='assistant' ORDER BY m.line DESC LIMIT 1) modified"+
      localQwen+' ORDER BY s.id');
    for(const row of rows.iterate()){
      if(typeof row.id!=='string' || !/^[0-9a-f]{64}$/.test(row.id))continue;
      yield {id:row.id,revision:qwenRevision(row),modified:typeof row.modified==='number'?row.modified:0};
    }
  }finally{db.close();}
}

export function readLocalQwen(home:string,id:string,revision:string){
  const index=officeIndex(home);
  if(!index)return;
  const {root,db}=index;
  try {
    const row=db.prepare('SELECT '+indexedFields+localQwen+' AND s.id=?').get(hash(id));
    if(!row || qwenRevision(row)!==revision)return;
    const session=readIndexedOfficeSession(root,'qwenwork',row);
    return {...session,nativeId:session.id,id};
  }finally{db.close();}
}

// Package only previously indexed transcripts. Never open a client database
// or include deleted files that still exist in the local sessions directory.
export function* officeArchive(home:string,selectors:OfficeSelector[],profileId?:string,active?:DatabaseSync,importsOnly=false):Generator<Session>{
  const index=officeIndex(home,active);
  if(!index)return;
  const {root,db}=index;
  try{
    const rows=db.prepare('SELECT '+indexedFields+' FROM sessions s '+
      'LEFT JOIN office_profiles p ON p.sid=s.id WHERE s.harness=? AND s.agent=0 ORDER BY s.id');
    const clients=new Set<OfficeClient>();
    for(const selector of selectors){
      if(selector==='doubao')for(const client of doubaoClients)clients.add(client);
      else clients.add(selector);
    }
    for(const harness of clients){
      const selected=rows.all(harness).filter(row=>!importsOnly || row.source!=='local');
      const profiles=new Set(selected.map(row=>hash(row.profile)));
      const matches=[...profiles].filter(key=>profileId===undefined || key.slice(0,12)===profileId);
      if(profileId && !importsOnly && matches.length>1)
        throw new Error('Ambiguous '+harness+' profile ID.');
      for(const row of selected){
        if(profileId && !matches.includes(String(row.profile)))continue;
        yield readIndexedOfficeSession(root,harness,row);
      }
    }
  }finally{if(!active)db.close();}
}
