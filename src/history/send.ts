import {once} from 'node:events';
import {homedir} from 'node:os';
import {isAbsolute} from 'node:path';
import {historyFrames} from './frames.ts';
import {readHistory} from './read.ts';
import {historyReaders,isSSHReader,sshProfileReaders} from './clients.ts';
import {officeSource} from './office/local.ts';

const home=process.env.HOME||homedir();
if(!isAbsolute(home))throw new Error('SSH history requires an absolute home directory.');

// A remote filter is supplied by the initiating CLI, before file discovery.
const wanted=process.env.CAPSULE_RECALL_READERS?.split(',');
const selected=historyReaders.filter(id=>isSSHReader(id) && (!wanted || wanted.includes(id)));
function* sessions(){
  yield* readHistory(process.env,process.cwd(),undefined,selected);
  const clients=sshProfileReaders.filter(id=>!wanted || wanted.includes(id));
  yield* officeSource({clients,ifInstalled:clients},home).read();
}
for(const bytes of historyFrames(sessions())){
  if(!process.stdout.write(bytes))await once(process.stdout,'drain');
}
