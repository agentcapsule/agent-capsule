import {closeSync,constants,fstatSync,openSync,readSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {isHistoryClient} from './clients.ts';
import {digest,type Message} from './messages.ts';

export type HistoryLine={id:string;path:string;source:string;harness:string;size:number;start:number;proof:string};
export class HistoryFileChanged extends Error {}

// Re-check the path and the bytes before returning any text, even for an
// index that was changed, copied from elsewhere, or interrupted mid-update.
export function lineReader(root:string){
  let previous='',fd:number|undefined;
  const changed=()=>new HistoryFileChanged('History file is missing or changed. Repeat cap recall for the affected source.');
  const close=()=>{if(fd!==undefined)closeSync(fd);fd=undefined;};
  function read(row:HistoryLine):Message{
    if(row.path!==previous || fd===undefined){
      close();
      const [top,machine,client,file,...extra]=row.path.split('/');
      if(extra.length || top!=='sessions' || machine!==digest(row.source) || !isHistoryClient(client) ||
        client!==row.harness || !/^[0-9a-f]{64}\.jsonl$/.test(file) || digest(row.path)!==row.id)throw changed();
      const path=join(root,row.path);
      if(realpathSync(path)!==path)throw changed();
      fd=openSync(path,constants.O_RDONLY|constants.O_NONBLOCK|constants.O_NOFOLLOW);
      const stat=fstatSync(fd);
      if(!stat.isFile() || stat.nlink!==1)throw changed();
      previous=row.path;
    }
    if(!Number.isSafeInteger(row.size) || row.size<1 || row.size>128*1024*1024 ||
       !Number.isSafeInteger(row.start) || row.start<0)throw changed();
    const bytes=Buffer.allocUnsafe(row.size);
    for(let n=0;n<row.size;){
      const read=readSync(fd,bytes,n,row.size-n,row.start+n);
      if(!read)throw changed();
      n+=read;
    }
    if(createHash('sha256').update(bytes).digest('hex')!==row.proof)throw changed();
    return JSON.parse(bytes.toString('utf8'));
  }
  return {read,close};
}
