import { skillVersionHash,type SkillLearning,type SkillParameter } from './skill-contract';
import type { Memory,Store } from './types';
import { digest } from './permissions';

export function validateSkillInput(parameters:SkillParameter[],input:unknown):Record<string,unknown>{
  if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('技能输入必须是 JSON 对象');
  if(JSON.stringify(input).length>64000)throw new Error('技能输入超过 64 KB');
  const value=input as Record<string,unknown>;
  if(Object.keys(value).some(key=>!parameters.some(p=>p.name===key)))throw new Error('技能输入含未声明参数');
  for(const p of parameters){
    if(!Object.hasOwn(value,p.name)){if(p.required)throw new Error('缺少技能参数：'+p.name);continue;}
    const item=value[p.name];
    const valid=p.type==='array'?Array.isArray(item):p.type==='object'?item!==null&&typeof item==='object'&&!Array.isArray(item):p.type==='number'?typeof item==='number'&&Number.isFinite(item):typeof item===p.type;
    if(!valid)throw new Error('技能参数类型错误：'+p.name);
  }
  return value;
}
export function learningCases(job:SkillLearning){
  const proposal=job.proposal;if(!proposal||!job.review?.accepted)throw new Error('缺少已通过的独立复核');
  if(skillVersionHash(proposal)!==job.versionHash)throw new Error('候选版本变化');
  const parse=(item:{name:string;inputJson:string;expectedJson:string})=>({name:item.name,input:validateSkillInput(proposal.parameters,JSON.parse(item.inputJson)),expected:JSON.parse(item.expectedJson)});
  const examples=proposal.tests.map(parse),seen=new Set(examples.map(c=>digest(c.input)));
  if(examples.length<2||seen.size!==examples.length)throw new Error('原任务样本不足或重复');
  const heldout=job.review.tests.map(parse).filter(c=>{const hash=digest(c.input);if(seen.has(hash))return false;seen.add(hash);return true;});
  if(heldout.length<2)throw new Error('独立验证需要至少两组未见过且互不重复的新输入');
  const cases:{name:string;input:Record<string,unknown>;expected:unknown;kind:'example'|'heldout'|'repeat'}[]=[...examples.map(c=>({...c,kind:'example' as const})),...heldout.map(c=>({...c,kind:'heldout' as const})),{...heldout[0],kind:'repeat'}];
  return cases;
}
export function validLearningReceipts(job:SkillLearning,complete=false):boolean{
  try{
    const cases=learningCases(job);
    if(job.checks.length>cases.length||complete&&job.checks.length!==cases.length)return false;
    return job.checks.every((check,index)=>{const test=cases[index],expectedHash=digest(test.expected);return check.passed&&check.kind===test.kind&&check.name===test.name&&check.inputHash===digest(test.input)&&check.expectedHash===expectedHash&&check.actualHash===expectedHash;});
  }catch{return false;}
}
export async function usableLearnedSkill(store:Store,memory:Memory):Promise<boolean>{
  const skill=memory.skill;
  if(!skill?.learned||!skill.approved||memory.archived||skill.language!=='javascript'||skill.runtime!=='isolated-json-v1'||!skill.parameters||!skill.inputDescription||!skill.outputDescription)return false;
  const hash=skillVersionHash({...skill,parameters:skill.parameters,inputDescription:skill.inputDescription,outputDescription:skill.outputDescription});
  if(hash!==skill.learned.versionHash)return false;
  const job=await store.get<SkillLearning>('skill_learning',skill.learned.jobId,memory.ownerId);
  return job?.state==='published'&&job.agentId===memory.agentId&&job.skillId===memory.id&&job.versionHash===hash&&job.checks.length===skill.learned.testCount&&validLearningReceipts(job,true);
}
export async function discoverLearnedSkills(store:Store,ownerId:string,agentId:string,query:string){
  const words=query.toLocaleLowerCase().match(/[a-z0-9]+|[\u3400-\u9fff]/g)??[];
  const values=(await store.list<Memory>('memory',ownerId)).filter(m=>m.skill?.learned&&!m.archived&&m.agentId===agentId)
    .map(memory=>({memory,score:words.filter(w=>memory.content.toLocaleLowerCase().includes(w)).length})).sort((a,b)=>b.score-a.score||b.memory.updatedAt.localeCompare(a.memory.updatedAt));
  const result=[];
  for(const {memory} of values.slice(0,24))if(await usableLearnedSkill(store,memory)){
    result.push({id:memory.id,name:memory.skill!.name,description:memory.skill!.description,parameters:memory.skill!.parameters,inputDescription:memory.skill!.inputDescription,outputDescription:memory.skill!.outputDescription,exampleInput:memory.skill!.exampleInput,versionHash:memory.skill!.learned!.versionHash});
    if(result.length===8)break;
  }
  return result;
}
