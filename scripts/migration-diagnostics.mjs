// Doctor also reports profile paths, ref names and parser errors. Only
// publish fixed categories and counts in the Actions annotation.
function category(message){
  if(typeof message!=='string')return 'other';
  const code=/\b(EBUSY|EACCES|EPERM|ENOENT|EMFILE|ENFILE|EIO|ENOSPC|SQLITE_BUSY|SQLITE_LOCKED)\b/.exec(message);
  if(code)return code[1];
  if(message.startsWith('Verified graph seal changed'))return 'seal-unavailable';
  if(message.includes('Corrupt sealed object'))return 'corrupt-sealed-object';
  if(message.includes('Corrupt object'))return 'corrupt-object';
  if(message.includes('Damaged graph journal'))return 'damaged-journal';
  if(message.includes('database is locked'))return 'database-locked';
  if(message.includes('statement has been finalized'))return 'statement-finalized';
  if(message.includes('database disk image is malformed'))return 'malformed-database';
  if(message.includes('Invalid object prefix'))return 'invalid-prefix';
  if(message.includes('SyntaxError'))return 'invalid-json';
  return 'other';
}

export function doctorFailure(result){
  const prefix='doctor exit='+(Number.isInteger(result.status)?result.status:'unknown');
  let store;
  try{store=JSON.parse(result.stdout)?.store;}catch{}
  if(!store || !Array.isArray(store.errors))return prefix+' no store report';
  const status=store.seal?.status;
  const seal=['absent','changed','corrupt','invalid','verified'].includes(status)?status:'unknown';
  const causes=[...new Set(store.errors.map(category))];
  return prefix+' store='+(store.valid===false?'invalid':store.valid===true?'valid':'unknown')+
    ' seal='+seal+' errors='+store.errors.length+' causes='+(causes.join(',')||'none');
}
