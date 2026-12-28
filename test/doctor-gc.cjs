// Preload only in a disposable Node process. Collect between reading a blob
// ID and advancing the outer iterator, while its statement must still be live.
const {StatementSync}=require('node:sqlite');
const iterate=StatementSync.prototype.iterate;
let collected=false;
StatementSync.prototype.iterate=function(...args){
  if(!collected && this.sourceSQL.includes('FROM bytes')){
    collected=true;
    global.gc();
  }
  return iterate.apply(this,args);
};
process.on('exit',()=>{
  if(!collected)throw new Error('Doctor did not scan the sealed bytes');
});
