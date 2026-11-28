import { enqueue } from './outbox';
import { digest } from './permissions';
import { withLease } from './coordination';
import { executeIsolatedSkill,type SkillExecutionResult } from './skill-execution';
import { validateSkillInput,learningCases,validLearningReceipts,usableLearnedSkill } from './learned-skills';
import { SkillProposalSchema,SkillReviewSchema,skillVersionHash,type SkillLearning,type SkillSource,type SkillProposal,type SkillReview,type SkillCase } from './skill-contract';
import { stamp,type ActionRecord,type Agent,type Memory,type Room,type Store,type Task,type Trace } from './types';
export { validateSkillInput,usableLearnedSkill } from './learned-skills';

export const learningId=(taskId:string)=>'learning-'+digest(taskId).slice(0,32);
const finished=new Set(['published','skipped','rejected','failed']);
export interface LearningDeps {
  propose?:(source:SkillSource)=>Promise<SkillProposal>;
  review?:(source:SkillSource,contract:Omit<SkillProposal,'script'|'tests'>)=>Promise<SkillReview>;
  execute?:(script:string,input:Record<string,unknown>)=>Promise<SkillExecutionResult>;
}
export async function queueSkillLearning(store:Store,task:Task):Promise<SkillLearning|null>{
  if(task.status!=='completed'||task.evaluation||task.cancelRequested||task.learnSkills!==true)return null;
  const id=learningId(task.id);
  const job=(await store.mutate<SkillLearning>('skill_learning',id,task.ownerId,old=>old??{...stamp(task.ownerId,id),taskId:task.id,agentId:task.stack[0].agentId,state:'queued',checks:[]}))!;
  if(!finished.has(job.state)){
    const event=await enqueue(store,task.ownerId,id+'-requested','roost/skill.learn',{ownerId:task.ownerId,id});
    // An event accepted before a newly deployed function was synced can have no
    // consumer. Reannounce a stale queued job with a bounded new event identity.
    if(job.state==='queued'&&Date.parse(job.updatedAt)<Date.now()-90000&&event?.state==='sent')await enqueue(store,task.ownerId,id+'-recover-'+Math.floor(Date.now()/300000),'roost/skill.learn',{ownerId:task.ownerId,id});
  }
  return job;
}
function sanitized(value:unknown):unknown{
  if(typeof value==='string')return value.replace(/\bsk-[A-Za-z0-9_-]{16,}\b/g,'[redacted]').replace(/\bAKIA[A-Z0-9]{16}\b/g,'[redacted]').replace(/Bearer\s+[\w.+/=-]+/gi,'Bearer [redacted]').slice(0,12000);
  if(Array.isArray(value))return value.slice(0,100).map(sanitized);
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).slice(0,80).filter(([key])=>!/(password|secret|token|authorization|cookie|api.?key|__roost)/i.test(key)).map(([key,item])=>[key,sanitized(item)]));
  return value;
}
async function sourceFor(store:Store,task:Task):Promise<SkillSource|null>{
  const successful=(await store.list<ActionRecord>('action',task.ownerId)).filter(a=>a.taskId===task.id&&a.state==='completed'&&a.result?.ok===true&&!a.result.uncertain);
  // Reusing a published algorithm must not recursively teach another copy of it.
  if(successful.some(a=>a.action.name==='skill.run'))return null;
  const actions=successful.filter(a=>['file.read','file.write','shell.exec'].includes(a.action.name)).sort((a,b)=>a.createdAt.localeCompare(b.createdAt));
  if(!actions.length)return null;
  const counts=new Map<string,number>();for(const a of actions)counts.set(a.action.agentId,(counts.get(a.action.agentId)??0)+1);
  const agentId=[...counts].sort((a,b)=>b[1]-a[1])[0][0];
  const agent=await store.get<Agent>('agent',agentId,task.ownerId);if(!agent?.enabled||!agent.tools.includes('skill.run'))return null;
  return {taskId:task.id,agentId,prompt:String(sanitized(task.prompt)),result:String(sanitized(task.result??'')),actions:actions.filter(a=>a.action.agentId===agentId).slice(-12).map(a=>({id:a.id,tool:a.action.name,args:sanitized(a.action.args) as Record<string,unknown>,output:sanitized(a.result!.output)}))};
}
async function save(store:Store,job:SkillLearning,change:Partial<SkillLearning>){return store.put<SkillLearning>('skill_learning',{...job,...change,updatedAt:new Date().toISOString()});}
function parseCases(proposal:SkillProposal,values:SkillCase[]){
  return values.map(item=>({name:item.name,input:validateSkillInput(proposal.parameters,JSON.parse(item.inputJson)),expected:JSON.parse(item.expectedJson)}));
}
function validateProposal(proposal:SkillProposal){
  if(!proposal.name.trim()||!proposal.description.trim()||!proposal.inputDescription.trim()||!proposal.outputDescription.trim()||!proposal.script.trim()||proposal.parameters.length===0||proposal.tests.length<2)throw new Error('候选技能缺少明确输入、输出或至少两组样本');
  if(new Set(proposal.parameters.map(p=>p.name)).size!==proposal.parameters.length)throw new Error('技能参数名称重复');
  const cases=parseCases(proposal,proposal.tests);
  if(new Set(cases.map(c=>digest(c.input))).size!==cases.length)throw new Error('候选技能样本必须使用不同输入');
  if(/\bsk-[A-Za-z0-9_-]{16,}\b|\bAKIA[A-Z0-9]{16}\b/.test(proposal.script))throw new Error('候选技能包含凭据，不能发布');
}
async function traceLearning(store:Store,job:SkillLearning,task:Task){
  const id=job.id+'-result';const events=(await store.list<Trace>('trace',task.ownerId)).filter(t=>t.taskId===task.id);
  const summary=job.state==='published'?'已从本次任务生成并验证可复用技能':'技能学习：'+(job.reason??job.state);
  await store.mutate<Trace>('trace',id,task.ownerId,old=>old??{...stamp(task.ownerId,id),taskId:task.id,roomId:task.roomId,agentId:job.agentId,sequence:events.length+1,type:'memory',summary,data:{learningId:job.id,state:job.state,skillId:job.skillId,checks:job.checks.length}});
}
async function advance(store:Store,ownerId:string,id:string,deps:LearningDeps):Promise<SkillLearning>{
  let job=await store.get<SkillLearning>('skill_learning',id,ownerId);if(!job)throw new Error('技能学习记录不存在');
  if(finished.has(job.state))return job;
  const task=await store.get<Task>('task',job.taskId,ownerId);if(!task)throw new Error('来源任务不存在');
  const room=await store.get<Room>('room',task.roomId,ownerId);
  const end=async(state:'skipped'|'rejected',reason:string)=>{job=await save(store,job!,{state,reason});await traceLearning(store,job,task);return job;};
  if(task.status!=='completed'||task.evaluation||task.cancelRequested||task.learnSkills!==true||!room||room.archived)return end('skipped','来源任务或会话不再适合学习');
  if(!job.source){
    const source=await sourceFor(store,task);if(!source)return end('skipped','没有可提炼的成功文件或数据操作，保留任务结果即可');
    job=await save(store,job,{source,agentId:source.agentId,state:'summarizing'});
  }
  const agent=await store.get<Agent>('agent',job.agentId,ownerId);if(!agent?.enabled||!room.agentIds.includes(agent.id)||!agent.tools.includes('skill.run'))return end('skipped','来源角色已停用或没有技能执行能力');
  if(!job.proposal){
    const proposed=SkillProposalSchema.parse(await (deps.propose?deps.propose(job.source!):(await import('./skill-learning-model')).proposeSkill(store,ownerId,job.source!)));
    if(!proposed.reusable)return end('skipped',proposed.reason);
    try{validateProposal(proposed);}catch(error){return end('rejected',error instanceof Error?error.message:'候选技能结构无效');}
    return save(store,job,{proposal:proposed,state:'validating',versionHash:skillVersionHash(proposed)});
  }
  const proposal=job.proposal;
  try{validateProposal(proposal);if(skillVersionHash(proposal)!==job.versionHash)throw new Error('候选技能版本变化，原验证不可复用');}
  catch(error){return end('rejected',error instanceof Error?error.message:'候选技能无效');}
  if(!job.review){
    const {script:unusedScript,tests:unusedExamples,...contract}=proposal;
    const review=SkillReviewSchema.parse(await (deps.review?deps.review(job.source!,contract):(await import('./skill-learning-model')).reviewSkill(store,ownerId,job.source!,contract)));
    job=await save(store,job,{review});
    if(!review.accepted)return end('rejected',review.reason);
    // Common boundary inputs (e.g. []) can independently coincide. They do not
    // count as held-out evidence; at least two genuinely new inputs are required.
  }
  if(!job.review?.accepted)return end('rejected',job.review?.reason??'缺少独立复核');
  let cases:ReturnType<typeof learningCases>;
  try{
    cases=learningCases(job);
    if(!validLearningReceipts(job))throw new Error('已存验证回执与当前版本或样本不一致');
  }catch(error){return end('rejected',error instanceof Error?error.message:'独立验证样本无效');}
  if(job.checks.length<cases.length){
    const test=cases[job.checks.length];
    const result=await (deps.execute??executeIsolatedSkill)(proposal.script,test.input);
    const actualHash=result.ok?digest(result.output):undefined,expectedHash=digest(test.expected);
    const passed=result.ok&&actualHash===expectedHash;
    job=await save(store,job,{checks:[...job.checks,{name:test.name,kind:test.kind,passed,inputHash:digest(test.input),expectedHash,actualHash,error:passed?undefined:result.error??'真实输出与预期不一致',checkedAt:new Date().toISOString()}]});
    if(!passed)return end('rejected','技能验证未通过：'+test.name+'（'+(result.error??'输出不符')+'）');
    return job;
  }
  if(!validLearningReceipts(job,true))return end('rejected','缺少完整的通过记录');
  const versionHash=skillVersionHash(proposal),skillId='learned-skill-'+digest({ownerId,agentId:job.agentId,versionHash}).slice(0,32);
  const existing=await store.get<Memory>('memory',skillId,ownerId);
  if(existing&&(existing.archived||!existing.skill?.approved))return end('skipped','相同技能已被停用，不自动恢复');
  const now=new Date().toISOString();
  const memory:Memory={...stamp(ownerId,skillId),agentId:job.agentId,roomId:task.roomId,kind:'procedural',content:proposal.name+'\n'+proposal.description,sourceIds:[task.id],importance:0.7,accessCount:0,archived:false,day:now.slice(0,10),skill:{name:proposal.name,description:proposal.description,script:proposal.script,language:'javascript',approved:true,runtime:'isolated-json-v1',parameters:proposal.parameters,inputDescription:proposal.inputDescription,outputDescription:proposal.outputDescription,exampleInput:parseCases(proposal,proposal.tests)[0].input,learned:{jobId:job.id,sourceTaskIds:[task.id],versionHash,validatedAt:now,testCount:job.checks.length}}};
  const preserveProof=existing?await usableLearnedSkill(store,existing):false;
  await store.mutate<Memory>('memory',skillId,ownerId,old=>old?{...old,sourceIds:[...new Set([...old.sourceIds,task.id])],skill:{...old.skill!,learned:{...(preserveProof?old.skill!.learned!:memory.skill!.learned!),sourceTaskIds:[...new Set([...(old.skill?.learned?.sourceTaskIds??[]),task.id])]}}}:memory);
  job=await save(store,job,{state:'published',skillId,versionHash,reason:'原任务样本、独立新样本及重复执行均通过'});
  await traceLearning(store,job,task);return job;
}
export async function advanceSkillLearning(store:Store,ownerId:string,id:string,deps:LearningDeps={}):Promise<SkillLearning|null>{
  return withLease(store,ownerId,id,lease=>advance(lease.store,ownerId,id,deps));
}
export async function failSkillLearning(store:Store,ownerId:string,id:string){
  return store.mutate<SkillLearning>('skill_learning',id,ownerId,old=>old&&!finished.has(old.state)?{...old,state:'failed',reason:'自动学习暂未完成，已保存过程；原任务结果不受影响',updatedAt:new Date().toISOString()}:old);
}
