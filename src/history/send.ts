import {once} from 'node:events';
import {writeFrame} from '../binary-frames.ts';
import {readHistory} from './read.ts';

// Standalone SSH entry. Only projected text travels over the wire. Keep
// arbitrarily long messages outside the bounded JSON control frames.
async function write(bytes:Buffer){
  if(!process.stdout.write(bytes))await once(process.stdout,'drain');
}
await writeFrame(write,{op:'history',version:1});
let count=0;
for(const result of readHistory()){
  if('reason' in result)await writeFrame(write,{op:'issue',...result});
  else {
    const {messages,...meta}=result;
    await writeFrame(write,{op:'begin',...meta});
    for(const [index,{text,...message}] of messages.entries()){
      const bytes=Buffer.from(text);
      await writeFrame(write,{op:'message',index,...message,size:bytes.length});
      await write(bytes);
    }
    await writeFrame(write,{op:'end',count:messages.length});
  }
  count++;
}
await writeFrame(write,{op:'done',count});
