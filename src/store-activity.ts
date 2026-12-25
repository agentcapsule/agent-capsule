// A separate rollback-journal SQLite lock lets normal CAS readers/writers coexist.
// OS process exit releases the lock even when a process dies inside an upload.
import {mkdirSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {DatabaseSync} from './sqlite.ts';

const readers = new Map<string,{db:DatabaseSync;users:number;cleanup:Set<()=>void>}>();

/** Share resources only for the lifetime of overlapping operations on this store. */
export function onStoreIdle(root:string,cleanup:()=>void):boolean {
  const state=readers.get(resolve(root));
  if(!state)return false;
  state.cleanup.add(cleanup);
  return true;
}

function open(root:string):DatabaseSync {
  mkdirSync(root,{recursive:true,mode:0o700});
  return new DatabaseSync(join(root,'.gc-guard.sqlite'));
}

export function withStoreActivity<T>(root:string, operation:()=>T):T {
  root=resolve(root);
  let state=readers.get(root);
  if (!state) {
    const db=open(root);
    try {
      db.exec('PRAGMA busy_timeout=30000; BEGIN');
      db.prepare('SELECT count(*) FROM sqlite_schema').get();
    } catch(error) {db.close();throw error;}
    state={db,users:0,cleanup:new Set()};
    readers.set(root,state);
  }
  state.users++;
  const release=()=>{
    if (--state.users===0) {
      readers.delete(root);
      try{for(const cleanup of state.cleanup)cleanup();}
      finally{state.db.close();}
    }
  };
  try {
    const value=operation();
    if (value instanceof Promise) return value.finally(release) as T;
    release();
    return value;
  } catch(error) { release();throw error; }
}

export function withExclusiveMaintenance<T>(root:string, operation:()=>T):T {
  if (readers.has(resolve(root))) throw new Error('Store is active; retry collection when the current operation finishes');
  const db=open(root);
  try {
    try {db.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE');}
    catch(error) {throw new Error('Could not acquire exclusive store maintenance lock',{cause:error});}
    return operation();
  } finally {db.close();}
}
