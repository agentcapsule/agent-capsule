import type {SkillFile} from './harnesses/integration-types.ts';
import {readFileSync} from 'node:fs';
import {shellWord} from './cli-paths.ts';
import {powerShellCommand} from './history/windows.ts';

const DEFAULT_LAUNCHER='~/.capsule/bin/cap';

// Paths resolve from src/ in the checkout and lib/ in the published bundle.
function renderSkill(relativePath:string, command:string){
  const bound=process.platform==='win32'?powerShellCommand(command):shellWord(command);
  if(process.platform==='win32' && relativePath.endsWith('/SKILL.md'))return [
    '---','name: capsule','description: Collect, import, export or search chat history (汇总、导入导出、检索历史会话).',
    '---','','# Capsule history','','Use PowerShell. Follow [the recall instructions](recall/README.md) relative to this file.',
    'Use '+bound+' for history. Other Capsule workflows require WSL2.','',
  ].join('\n');
  const template=readFileSync(new URL(relativePath,import.meta.url),'utf8');
  if(!template.includes(DEFAULT_LAUNCHER))throw new Error('Skill template missing default launcher '+DEFAULT_LAUNCHER+': '+relativePath);
  return template.replaceAll(DEFAULT_LAUNCHER,()=>bound);
}

export const codexSkill=(command:string)=>renderSkill('../skills/codex/SKILL.md',command);
export const claudeSkill=(command:string)=>renderSkill('../skills/claude/SKILL.md',command);
export const antigravitySkill=(command:string)=>renderSkill('../skills/antigravity/SKILL.md',command);

export function withRecall(root:string,dir:string[],skill:string,host:'codex'|'claude'|'antigravity',launcher:string):[SkillFile,SkillFile]{
  const parts=[...dir,'SKILL.md'];
  const guide=renderSkill('../skills/'+host+'/recall/README.md',launcher);
  return [{root,parts,text:skill},{root,parts:[...dir,'recall','README.md'],text:guide,companionOf:parts}];
}
