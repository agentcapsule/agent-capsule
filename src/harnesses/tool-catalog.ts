// Keep tool metadata independent of native runtime imports. Transfer and
// diagnostic code can consult the catalog without loading a host plugin.
import {antigravityPathFields,antigravityTools,normalizeAntigravityTool} from './antigravity/dialect.ts';
import {codexBuiltinNames} from '../codex-builtins.ts';
import {DSH_BUILTIN_SIGNATURES} from '../tool-dialects-catalog.ts';
import type {Harness} from './catalog.ts';
import type {RecordValue} from '../types.ts';

type Normalized={name:string;args:RecordValue;audit:string}|{reason:string};
export interface ToolDialect {
  defaults:readonly string[];
  names:readonly string[];
  pathFields(name:string):readonly string[];
  normalize?:(name:string,args:RecordValue)=>Normalized;
}
const piBuiltins = new Set(['read','write','edit','bash','powershell','grep','find','ls']);
const dshBuiltins = new Set([
  'read','read_image','write','edit','apply_patch','str_replace_editor','bash','pwsh','grep','glob',
  'todo_write','working_directory','skill','job_output','job_list','job_kill',
  'schedule_create','schedule_list','schedule_view','schedule_edit',
  'get_goal','create_goal','update_goal','ask_user_question','exit_plan_mode','subagent','subagent_fork',
  'list_subagent_models','send_message','interrupt_agent','list_agents','wait_agent','workflow',
  'web_search','web_fetch','present','office_render','office_convert','office_recalculate','plugin_manager',
  ...DSH_BUILTIN_SIGNATURES.map(signature=>signature.name),
]);

const claudeDefault=['Read','Write','Edit','Bash','ToolSearch','Skill'];
const qoderFileTools=['Read','Write','Edit'];
const qoderTools=[...qoderFileTools,'Bash'];
function normalizeQoderTool(name:string,args:RecordValue):Normalized {
  if(name==='Bash')return {reason:'Qoder shell history is not a portable execution or permission contract.'};
  const unverified={reason:'Qoder tool arguments do not match the portable file-operation schema.'};
  if(typeof args.file_path!=='string' || !args.file_path || args.file_path.includes('\0'))return unverified;
  const keys=(allowed:string[])=>Object.keys(args).every(key=>key==='file_path'||allowed.includes(key));
  if(name==='Write' && (!keys(['content']) || typeof args.content!=='string'))return unverified;
  if(name==='Read' && (!keys(['offset','limit']) || ['offset','limit'].some(key=>{
    const n=args[key];return n!==undefined && (typeof n!=='number' || !Number.isSafeInteger(n) || n<1);
  })))return unverified;
  if(name==='Read' && typeof args.limit==='number' && args.limit>2000)
    return {reason:'The historical Qoder read exceeds the portable 2000-line window; the original result is retained.'};
  if(name==='Edit' && (!keys(['old_string','new_string','replace_all']) || typeof args.old_string!=='string' || !args.old_string ||
    typeof args.new_string!=='string' || args.old_string===args.new_string ||
    (args.replace_all!==undefined && typeof args.replace_all!=='boolean')))return unverified;
  return {name:name.toLowerCase(),args,audit:`Mapped the Qoder CLI ${name} argument shape.`};
}
export const harnessDialects:Record<Harness,ToolDialect>={
  'pi-roam':{defaults:[],names:[],pathFields:()=>[]},
  pi:{defaults:['read','bash','edit','write'],names:[...piBuiltins],
    pathFields:name=>['read','write','edit','grep','find','ls'].includes(name)?['path']:[]},
  dsh:{defaults:['read','read_image','write','edit',process.platform==='win32'?'pwsh':'bash','grep','glob','todo_write','working_directory'],names:[...dshBuiltins],
    pathFields:name=>name==='str_replace_editor'?['file_path','path']:
      ['read','read_image','write','edit'].includes(name)?['file_path']:
      ['grep','glob'].includes(name)?['path']:['bash','pwsh'].includes(name)?['workdir']:name==='working_directory'?['cd']:[]},
  codex:{defaults:['exec_command','apply_patch','write_stdin','update_plan','view_image'],names:codexBuiltinNames,
    pathFields:name=>name==='view_image'?['path']:['exec_command','shell_command','shell'].includes(name)?['workdir']:[]},
  claude:{defaults:claudeDefault,names:[...claudeDefault,'Glob','Grep','MultiEdit','LS','TodoWrite','Agent','Task','TaskCreate','TaskUpdate','TaskList','ListAgents','ReportFindings','ScheduleWakeup','Workflow'],
    pathFields:name=>['Read','Edit','MultiEdit','Write'].includes(name)?['file_path']:['LS','Glob','Grep'].includes(name)?['path']:[]},
  t3code:{defaults:[],names:[],pathFields:()=>[]},
  qoder:{defaults:qoderTools,names:qoderTools,pathFields:name=>qoderFileTools.includes(name)?['file_path']:[],normalize:normalizeQoderTool},
  antigravity:{defaults:[],names:antigravityTools,normalize:normalizeAntigravityTool,
    pathFields:name=>Object.hasOwn(antigravityPathFields,name)?[antigravityPathFields[name as keyof typeof antigravityPathFields]]:[]},
};
