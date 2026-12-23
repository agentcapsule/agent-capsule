import {previousTurnEnd} from './save-boundary.ts';
import {createHash,randomUUID} from 'node:crypto';
import {fstatSync,mkdirSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {capsuleHome} from './cli-paths.ts';
import {assertSessionProofUnchanged,discoverSessions,freezeSessionSelection,markChangedDuringScan,type DiscoveredSession,type SelectionStamp,type SessionSelectionProof} from './session-discovery.ts';
import {fileBuffers,SessionChangedError} from './session-io.ts';

interface Selection {
  id:string;
  harness:DiscoveredSession['harness'];
  workspace:string;
  session:string;
  fingerprint:SelectionStamp;
  previous?:{end:number;digest:string};
  ancestors?:SessionSelectionProof['files'];
}

// Permit an append to an already open turn only if all originally listed
// bytes survive, including the header, and discovery selects the same cut.
function prefixDigest(path:string,bytes:number){
  if(!Number.isSafeInteger(bytes)||bytes<=0)throw new SessionChangedError();
  const hash=createHash('sha256');
  for(const chunk of fileBuffers(path)){
    hash.update(chunk.subarray(0,bytes));
    bytes-=chunk.length;
    if(bytes<=0)return hash.digest('hex');
  }
  throw new SessionChangedError();
}

function acceptActiveAppend(row:Selection,ready:DiscoveredSession){
  if(!row.previous||previousTurnEnd(ready)!==row.previous.end)return;
  const before=row.fingerprint,after=freezeSessionSelection(ready).files[0].stamp;
  if(!('size' in before)||!('size' in after)||before.dev!==after.dev||before.ino!==after.ino||
    Number(after.size)<=Number(before.size))return;
  if(prefixDigest(ready.session,Number(before.size))!==row.previous.digest)throw new SessionChangedError();
  row.fingerprint=after;
}

function listPath(cwd:string) {
  const directory = join(capsuleHome(),'recent');
  const terminal = process.env.TERM_SESSION_ID || process.env.WT_SESSION || process.env.TMUX_PANE || process.env.SSH_TTY ||
    (process.stdin.isTTY?'tty-'+fstatSync(0).rdev:'');
  const key = createHash('sha256').update(JSON.stringify([cwd,terminal])).digest('hex');
  return {directory, file:join(directory,key + '.json')};
}

// Persist only identifiers needed to resolve the exact list printed by this
// terminal. The sealed session content and title stay in the host's profile.
export function rememberCliRecent(rows:DiscoveredSession[],cwd=process.cwd()) {
  const selections:(Selection|null)[]=rows.map(row=>{
    if(row.skipped)return null;
    const {id,harness,workspace,session}=row;
    const proof=freezeSessionSelection(row);
    let previous:Selection['previous'];
    try{
      const end=previousTurnEnd(row),source=proof.files[0].stamp;
      if(end!==undefined && 'size' in source)previous={end,digest:prefixDigest(session,Number(source.size))};
      assertSessionProofUnchanged(proof);
    }
    catch(error){
      markChangedDuringScan(row,error);
      return null;
    }
    const [source,...ancestors]=proof.files;
    return {id,harness,workspace,session,fingerprint:source.stamp,previous,...(ancestors.length?{ancestors}:{})};
  });
  const {file,directory}=listPath(cwd);
  mkdirSync(directory,{recursive:true,mode:0o700});
  const tmp=join(directory,randomUUID()+'.tmp');
  try {
    writeFileSync(tmp,JSON.stringify(selections),{mode:0o600,flag:'wx'});
    renameSync(tmp,file);
  } finally { rmSync(tmp,{force:true}); }
}

// Watch mode follows new generations of this exact session. One-shot
// selection also checks the frozen source generation and its ancestors.
export async function refreshCliSelection(row:Pick<Selection,'workspace'|'harness'|'id'|'session'>) {
  const ready=(await discoverSessions(row.workspace,{harness:row.harness})).find(
    candidate=>candidate.session===row.session && candidate.id===row.id && candidate.workspace===row.workspace);
  if(!ready)throw new Error('This conversation is no longer available. Run cap sessions again.');
  return ready;
}

export async function cliRecentSelection(number:number,cwd=process.cwd()){
  return (await cliRecentSelections([number],cwd))[0];
}

export async function cliRecentSelections(numbers:Iterable<number>,cwd=process.cwd()){
  let selections:(Selection|null)[];
  try {selections=JSON.parse(readFileSync(listPath(cwd).file,'utf8'));}
  catch {throw new Error('Run cap sessions in this directory first.');}
  const batches=new Map<string,DiscoveredSession[]>();
  const result:DiscoveredSession[]=[];
  for(const number of numbers){
    const row=selections[number-1];
    if(row===null)throw new Error('This session was skipped. Run cap sessions to see why.');
    if(!row)throw new Error('Choose a number shown by cap sessions.');
    const key=JSON.stringify([row.workspace,row.harness]);
    let batch=batches.get(key);
    if(!batch){
      batch=await discoverSessions(row.workspace,{harness:row.harness});
      batches.set(key,batch);
    }
    const ready=batch.find(candidate=>candidate.session===row.session && candidate.id===row.id && candidate.workspace===row.workspace);
    if(!ready)throw new Error('This conversation is no longer available. Run cap sessions again.');
    acceptActiveAppend(row,ready);
    const [source,...ancestors]=freezeSessionSelection(ready).files;
    if(JSON.stringify(source.stamp)!==JSON.stringify(row.fingerprint))throw new SessionChangedError();
    assertSessionProofUnchanged({version:1,files:[source]});
    if(JSON.stringify(ancestors)!==JSON.stringify(row.ancestors??[]))
      throw new Error('Session changed since selection. Run cap sessions again.');
    result.push(ready);
  }
  return result;
}
