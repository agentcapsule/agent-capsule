import {truncateSync} from 'node:fs';
import {fileBuffers,positionedRows,reverseNativeRows} from '../session-io.ts';
import {previousTurnNote} from '../save-boundary.ts';
import type {CaptureSpool} from '../session-spool.ts';

export function milliseconds(value:unknown):number|undefined{
  const time=typeof value==='number'?value:typeof value==='string'?Date.parse(value):NaN;
  return Number.isFinite(time)?time:undefined;
}

export class DshTurnBoundary {
  private active?:number;
  completedAtMs?:number;
  previousTurn=false;
  end?:number;

  observe(row:any,end?:number){
    if(row.type==='turn/start'){
      if(this.active!==undefined||!Number.isInteger(row.data?.turn))throw new Error('invalid turn start');
      this.active=row.data.turn;
      this.previousTurn=this.completedAtMs!==undefined;
    }
    if(row.type==='turn/end'){
      if(this.active===undefined||row.data?.turn!==this.active)throw new Error('unpaired turn end');
      this.active=undefined;
      const kind=row.data?.reason?.kind;
      if(kind==='completed'){
        this.completedAtMs=milliseconds(row.time);
        this.end=end;
        this.previousTurn=false;
      }else if(!['aborted','interrupted','error'].includes(kind)){
        this.completedAtMs=undefined;
        this.previousTurn=false;
      }
    }
  }
}

// Walk only the current ancestry. A newer physical sibling may belong to a
// different branch. The native snapshot must end at the same selected leaf.
export function piBoundary(path:string,visit?:(row:any,retained:boolean)=>void){
  let ancestor:string|undefined,completedAtMs:number|undefined,cutoff:number|undefined;
  let unfinished=false;
  for(const {row,end} of reverseNativeRows(path)){
    if(!row||typeof row.id!=='string')return;
    if(ancestor!==undefined&&row.id!==ancestor)continue;
    if(completedAtMs===undefined&&row.type==='message'){
      const message=row.message;
      if(message?.role==='assistant'){
        if(!Array.isArray(message.content))return;
        if(message.stopReason==='stop'&&!message.content.some((item:any)=>item.type==='toolCall')){
          completedAtMs=milliseconds(row.timestamp??message.timestamp);
          if(completedAtMs===undefined)return;
          if(unfinished)cutoff=end;
        }else if(['aborted','error','toolUse','length','stop'].includes(message.stopReason))unfinished=true;
        else return;
      }else if(message?.role==='user'||message?.role==='toolResult')unfinished=true;
    }
    visit?.(row,completedAtMs!==undefined);
    if(row.parentId===null)return completedAtMs===undefined?undefined:{completedAtMs,cutoff};
    if(typeof row.parentId!=='string')return;
    ancestor=row.parentId;
  }
}

// The worker has already copied and decompressed the source into a private
// spool. Trim that file before the pinned projector reads even its first row.
export function trimTurnSnapshot(spool:CaptureSpool){
  let cutoff:number|undefined;
  if(spool.harness==='pi'&&!spool.leafId){
    cutoff=piBoundary(spool.nativePath)?.cutoff;
  }else if(spool.harness==='dsh'){
    const turns=new DshTurnBoundary();
    for(const {row,end} of positionedRows(fileBuffers(spool.nativePath)))turns.observe(row,end);
    if(turns.previousTurn)cutoff=turns.end;
  }
  if(cutoff!==undefined){
    truncateSync(spool.nativePath,cutoff);
    spool.notes.push(previousTurnNote);
  }
}
