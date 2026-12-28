import {lstatSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {capsuleHome} from '../capsule-paths.ts';
import {openReadOnlyDatabase} from '../sqlite.ts';
import {checkedIndex,sessionPath} from './index.ts';
import {roamBinding,roamHistoryProfile,type RoamAuthority} from './local.ts';
import {digest,type RoamLabels} from './messages.ts';
import {roamMains,roamRoster,type RoamScan} from './roam-index.ts';
import {lineReader} from './search.ts';

/** UTC epoch milliseconds, inclusive start and exclusive end. */
export interface RoamRange {from?:number;until?:number}
export interface RoamReference {id:string;line:number;proof:string;version:string}
interface Row extends Omit<RoamLabels,'date'> {
  id:string;line:number;role:'user'|'assistant';at:number|null;gaps:string;native_id:string;
  proof:string;start:number;size:number;path:string;sha:string;
}
interface Receipt extends Pick<RoamScan,'status'|'skipped'|'partial'|'binding'> {
  run:string;finished:string;valid:string|null;listing_failed:number;retained:number;nonce:string;roster:string;
}

class ScopeError extends Error {}
function requireRefresh():never{throw new ScopeError('Refresh local Pi Roam History and select again.');}
function checkRange(range:RoamRange){
  const {from,until}=range;
  if(Object.keys(range).some(k=>k!=='from' && k!=='until') ||
    [from,until].some(t=>t!==undefined && (!Number.isSafeInteger(t) || Math.abs(t)>8.64e15)) ||
    from!==undefined && until!==undefined && from>=until)throw new ScopeError('Invalid UTC message range.');
  return {from,until};
}

function describe(row:Row,profile:string,version:string){
  if(row.path!==sessionPath('local','pi-roam',profile,row.native_id) || digest(row.path)!==row.id ||
    !['self','other','unknown'].includes(row.speaker) || !['shared','private','unknown'].includes(row.audience) ||
    !['native','imported','unknown'].includes(row.origin) ||
    row.at!==null && (!Number.isSafeInteger(row.at) || row.at<=0 || row.at>8.64e15))
    requireRefresh();
  const {id,line,role,at,speaker,audience,origin}=row;
  const date:RoamLabels['date']=at===null?'unknown':'message';
  const proof=digest(version,row.sha,row.proof,JSON.stringify([id,line,role,at,speaker,audience,origin,row.start,row.size]));
  return {id,line,role,at,speaker,audience,origin,date,proof,visibleOnly:row.gaps.includes('"visible-only"')};
}

// Only trusted local code constructs this closure. Never pass an RPC request
// as env, home or authority. A new read transaction is used for every call.
export function roamHistoryScope(env=process.env,home=capsuleHome(),authority?:RoamAuthority){
  let profile:string;
  try{profile=roamHistoryProfile(env);}catch{return requireRefresh();}
  const binding=()=>roamBinding(profile,authority?.current());

  function query(range:RoamRange,ref?:RoamReference){
    const {from,until}=checkRange(range);
    const path=join(home,'history'),stat=lstatSync(path);
    if(!stat.isDirectory() || process.getuid && stat.uid!==process.getuid())requireRefresh();
    const root=realpathSync(path),db=openReadOnlyDatabase(checkedIndex(root));
    try{
      db.exec('PRAGMA busy_timeout=3000; PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN');
      if(db.prepare('SELECT version FROM state').get()?.version!==1)requireRefresh();
      const scan=db.prepare('SELECT * FROM roam_scans WHERE profile=?').get(profile) as unknown as Receipt|undefined;
      if(!scan || !['complete','partial','failed'].includes(scan.status) ||
        scan.binding!==binding() || authority && scan.binding==='offline')requireRefresh();
      const {roster,retained}=roamRoster(db,profile,scan.run);
      if(roster!==scan.roster || retained!==scan.retained)requireRefresh();
      const version=digest('roam-v1',profile,scan.nonce,roster,scan.binding,JSON.stringify([from,until]));
      if(ref && ref.version!==version)requireRefresh();
      const params:(string|number)[]=[profile,scan.run];
      let sql=`WITH mains AS (SELECT s.id,s.path,s.sha,s.gaps,p.native_id${roamMains} AND s.seen=?)
        SELECT s.*,m.line,m.role,m.proof,m.start,m.size,r.speaker,r.audience,r.origin,r.at
        FROM mains s JOIN messages m ON m.sid=s.id JOIN roam_lines r ON r.sid=m.sid AND r.line=m.line
        WHERE m.side=0 AND m.role IN ('user','assistant')`;
      if(scan.status==='failed')sql+=' AND 0';
      if(from!==undefined){sql+=' AND r.at>=?';params.push(from);}
      if(until!==undefined){sql+=' AND r.at<?';params.push(until);}
      if(ref){sql+=' AND s.id=? AND m.line=?';params.push(ref.id,ref.line);}
      const statement=db.prepare(sql+' ORDER BY r.at,s.id,m.line');
      const lines=[];
      let text:string|undefined;
      for(const row of statement.iterate(...params) as unknown as Iterable<Row>){
        const line=describe(row,profile,version);
        if(ref){
          if(line.proof!==ref.proof || line.id!==ref.id || line.line!==ref.line)requireRefresh();
          if(!authority || line.role!=='user' || line.speaker!=='self' || line.audience!=='private' ||
             line.origin!=='native' || line.date!=='message')throw new ScopeError('Personal evidence is unavailable.');
          const reader=lineReader(root);
          try{
            const m=reader.read({...row,source:'local',harness:'pi-roam'});
            if(m.sidechain || m.role!==line.role || m.time!==line.at || typeof m.text!=='string' ||
               m.roam?.speaker!==line.speaker || m.roam.audience!==line.audience ||
               m.roam.origin!==line.origin || m.roam.date!==line.date)requireRefresh();
            text=m.text;
          }finally{reader.close();}
        }
        lines.push(line);
      }
      if(scan.binding!==binding() || ref && text===undefined)requireRefresh();
      const {finished,valid,status,skipped,partial}=scan;
      return {version,scan:{finished,valid,status,skipped,partial,retained,listingFailed:!!scan.listing_failed},lines,text};
    }finally{db.close();}
  }
  function read(range:RoamRange,ref?:RoamReference){
    try{return query(range,ref);}
    catch(error){
      if(error instanceof ScopeError)throw error;
      // Includes old indexes, unsupported SQLite and filesystem errors.
      // A caller must never learn a local path or a native identifier.
      return requireRefresh();
    }
  }
  return {
    metadata(range:RoamRange={}){
      const {version,scan,lines}=read(range);
      return {version,scan,lines};
    },
    readPersonal(ref:RoamReference,range:RoamRange={}){
      if(!ref || !/^[0-9a-f]{64}$/.test(ref.id) || !Number.isSafeInteger(ref.line) || ref.line<1 ||
         Object.keys(ref).some(k=>!['id','line','proof','version'].includes(k)))requireRefresh();
      return read(range,ref).text!;
    },
  };
}
