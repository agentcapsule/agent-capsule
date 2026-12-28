// Preload in the isolated restore process. Preserve the real filesystem except
// for the published directory's file ID, even on hosts with small inodes.
const fs=require('node:fs');
const lstat=fs.lstatSync,rename=fs.renameSync;
const first=2n**54n+1n;
let published=false,observed=false;
// On POSIX publishDirectory stats a reservation before the actual rename.
fs.renameSync=function(from,to){
  const result=rename(from,to);
  if(to===process.env.TEST_PROJECT)published=true;
  return result;
};
fs.lstatSync=function(path,options){
  const stat=lstat(path,options);
  if(!published || !stat || path!==process.env.TEST_PROJECT)return stat;
  const replaced=observed && process.env.TEST_ID_MODE==='replaced';
  const id=replaced ? first-1n : first;
  stat.ino=options?.bigint ? id : Number(id);
  observed=true;
  return stat;
};
require('node:module').syncBuiltinESMExports();
