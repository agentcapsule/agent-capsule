import {createHash,randomUUID} from 'node:crypto';
import type {DatabaseSync} from '../sqlite.ts';
import type {Message} from './messages.ts';

export interface RoamScan {
  profile:string;
  binding:string;
  status:'complete'|'partial'|'failed';
  listingFailed:boolean;
  skipped:number;
  partial:number;
}

// Both the receipt and each read bind the same main sessions. Losing a
// profile or link must never turn an incomplete mapping into an empty year.
export const roamMains=` FROM sessions s JOIN office_profiles p ON p.sid=s.id
  WHERE s.source='local' AND s.harness='pi-roam' AND s.agent=0 AND p.profile=?
  AND NOT EXISTS (SELECT 1 FROM history_links l WHERE l.child=s.id)`;

export function roamRoster(db:DatabaseSync,profile:string,run:string){
  const hash=createHash('sha256');
  const rows=db.prepare(`SELECT s.id,s.sha,s.path,s.gaps,s.seen,p.native_id,
    (SELECT count(*) FROM messages m JOIN roam_lines r ON r.sid=m.sid AND r.line=m.line
     WHERE m.sid=s.id AND m.side=0 AND m.role IN ('user','assistant')) AS lines`+roamMains+' ORDER BY s.id');
  let retained=0;
  for(const row of rows.iterate(profile)){
    if(row.seen!==run){retained++;continue;}
    hash.update(JSON.stringify([row.id,row.sha,row.path,row.gaps,row.native_id,row.lines]));
  }
  return {retained,roster:hash.digest('hex')};
}

// Additive tables keep older general History readers usable. Rebuild the
// projection on explicit scans even when the existing JSONL has the same SHA.
export function roamIndex(db:DatabaseSync){
  db.exec(`CREATE TABLE IF NOT EXISTS roam_lines (
    sid TEXT,line INTEGER,speaker TEXT,audience TEXT,origin TEXT,at INTEGER,PRIMARY KEY(sid,line));
    CREATE TABLE IF NOT EXISTS roam_scans (
    profile TEXT PRIMARY KEY,run TEXT,finished TEXT,valid TEXT,status TEXT,listing_failed INTEGER,
    skipped INTEGER,partial INTEGER,retained INTEGER,binding TEXT,nonce TEXT,roster TEXT)`);
  const drop=db.prepare('DELETE FROM roam_lines WHERE sid=?');
  drop.setReadBigInts?.(true);
  const insert=db.prepare('INSERT INTO roam_lines VALUES(?,?,?,?,?,?)');
  const remove=(id:string)=>{drop.run(id);};
  return {remove,add(id:string,messages:Message[]){
    remove(id);
    for(const [i,m] of messages.entries()){
      if(!m.roam || m.sidechain)continue;
      const {speaker,audience,origin,date}=m.roam;
      insert.run(id,i+1,speaker,audience,origin,date==='message'?m.time:null);
    }
  },finish(scan:RoamScan,run:string,finished:string){
    const {profile,status,binding,skipped,partial,listingFailed}=scan;
    const {retained,roster}=roamRoster(db,profile,run);
    const previous=db.prepare('SELECT valid FROM roam_scans WHERE profile=?').get(profile);
    // A new nonce also invalidates a rebuilt index or a permission-only
    // refresh with byte-identical text. Scanning a different Pi leaves it alone.
    db.prepare('INSERT OR REPLACE INTO roam_scans VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(profile,run,finished,status==='failed'?previous?.valid??null:finished,status,
        Number(listingFailed),skipped,partial,retained,binding,randomUUID(),roster);
  }};
}
