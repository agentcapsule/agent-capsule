import {qoderSkill} from '../../skill-recipe.ts';
import type {SkillIntegration} from '../integration-types.ts';

export const qoderIntegration={
  kind:'skill',option:'qoder',healthField:'qoderSkill',defaultMode:'explicit',verifyContents:true,
  setupHint:'Restart Qoder CLI and use /cap.',
  files({state,launcher}){
    return [{root:state,parts:['skills','cap','SKILL.md'],text:qoderSkill(launcher)}];
  },
} as const satisfies SkillIntegration;
