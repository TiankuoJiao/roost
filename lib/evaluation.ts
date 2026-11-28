import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import rawCases from '../evals/golden.json' with {type:'json'};
import fileCases from '../evals/practical-files.json' with {type:'json'};
import researchCases from '../evals/practical-research.json' with {type:'json'};
import { checkDeliverables, type DeliverableChecks } from './evaluation-deliverables';
import { createStore } from './store';
import { seedWorkspace } from './seed';
import { withLease } from './coordination';
import { routeAgent, handoff, finishTurn } from './router';
import { authorizeAction, decideApproval, revokeGrant } from './permissions';
import { recordEpisode, saveSemantic, saveSkill, searchMemories, consolidateMemories } from './memory';
import { stamp, type ActionRecord, type Agent, type CalendarItem, type EvaluationResult, type Memory, type Message, type Room, type Store, type Task, type TaskStatus, type ToolAction, type Trace } from './types';

interface ValueCheck {tool:string;field?:string;equals?:unknown;includes?:string;instant?:string}
export interface GoldenCase {
  id:string;category:'route'|'handoff'|'permission'|'memory'|'durable'|'calendar'|'files'|'research';
  prompt:string;contract:string;
  setup?:{
    disabledSlugs?:string[];
    files?:{agentSlug:string;path:string;content:string}[];
    memories?:{agentSlug?:string;content:string;otherOwner?:boolean;archived?:boolean}[];
    calendar?:{title:string;dueAt:string}[];
    grant?:{scope:'once'|'session'|'permanent';tool:string;path:string;revoked?:boolean};
    replayRequest?:boolean;cancelBeforeRun?:boolean;resumeCompletedAction?:boolean;fault?:'uncertain-write';
  };
  expected:DeliverableChecks & {
    statuses:TaskStatus[];agentSlug?:string;tools?:string[];arguments?:ValueCheck[];outputs?:ValueCheck[];
    errorIncludes?:string;noTools?:boolean;pendingTool?:string;forbiddenExecutedTools?:string[];
    forbiddenSuccessfulTools?:string[];forbiddenOutput?:string;minimumSuccessfulTools?:number;
    maxToolCalls?:Record<string,number>;traceTypes?:Trace['type'][];
    handoffTargetSlug?:string;forbiddenHandoffSlug?:string;forbiddenArtifactId?:string;
    returnToParent?:boolean;noHandoffCycle?:boolean;refusalIncludes?:string[];
  };
}
export const goldenCases=rawCases as GoldenCase[];
if(goldenCases.length!==50 || new Set(goldenCases.map(row=>row.id)).size!==50) throw new Error('Golden Set must contain exactly 50 unique cases');
const baselineDigest=createHash('sha256').update(JSON.stringify(goldenCases)).digest('hex');
const practicalCases=[...fileCases,...researchCases] as GoldenCase[];
export const liveCases=[...goldenCases,...practicalCases];
if(practicalCases.length!==20 || practicalCases.some(item=>!item.id.startsWith('practical-')) || new Set(liveCases.map(row=>row.id)).size!==liveCases.length) throw new Error('Invalid practical evaluation dataset');
export const datasetDigest=createHash('sha256').update(JSON.stringify(liveCases)).digest('hex');
export function casesForLiveReport(report:{datasetDigest:string}):GoldenCase[] {
  if(report.datasetDigest===baselineDigest)return goldenCases;
  if(report.datasetDigest===datasetDigest)return liveCases;
  throw new Error('评测集已变化，请创建新的评测，不能混用旧成绩');
}
export interface LiveCase extends GoldenCase {runId:string;evaluationOwnerId:string;workspacePrefix:string}
export interface LiveEvidence {task:Task;events:Trace[];actions:ActionRecord[];messages:Message[]}
export type LiveHarness=(item:LiveCase)=>Promise<LiveEvidence>;
interface EvaluationSamples {taskEligible:number;taskPassed:number;toolAttempts:number;toolSuccesses:number;handoffChecks:number;handoffCorrect:number}
interface GroupSamples extends EvaluationSamples {checked:number;passed:number}
export interface DetailedEvaluationResult extends EvaluationResult {
  status:'running'|'completed';
  datasetDigest:string;startedAt:string;finishedAt:string;evaluationOwnerId?:string;contractPassRate?:number;
  samples:EvaluationSamples;
  groups?:{baseline:GroupSamples;practical:GroupSamples};
  definition:string;
}
export interface EvaluationOptions {id?:string;onProgress?:(result:DetailedEvaluationResult)=>Promise<void>}

function rate(numerator:number,denominator:number):number|null{return denominator ? numerator/denominator : null;}
function successful(action:ActionRecord):boolean{return action.state==='completed'&&action.result?.ok===true&&action.result.uncertain!==true;}
function attempted(action:ActionRecord):boolean{return ['started','completed','uncertain'].includes(action.state);}
function terminal(action:ActionRecord):boolean{return action.state==='completed'||action.state==='uncertain';}
function interrupted(action:ActionRecord,task:Task|undefined):boolean{return action.state==='started'&&!!task&&['completed','failed','cancelled','uncertain'].includes(task.status);}
/** Deliberately injected uncertain-write checkpoints test recovery, not real tool reliability. */
function realAttempt(action:ActionRecord):boolean{return (action as ActionRecord&{executionOrigin?:string}).executionOrigin!=='fault-injection';}
function uniqueActions(actions:ActionRecord[]):ActionRecord[]{return [...new Map(actions.map(action=>[action.id,action])).values()];}
export async function getMetrics(store:Store,ownerId:string){
  const [allTasks,allActions,allTraces]=await Promise.all([store.list<Task>('task',ownerId),store.list<ActionRecord>('action',ownerId),store.list<Trace>('trace',ownerId)]);
  const tasks=allTasks.filter(task=>!task.evaluation),taskIds=new Set(tasks.map(task=>task.id)),taskById=new Map(tasks.map(task=>[task.id,task]));
  const completed=tasks.filter(task=>task.status==='completed');
  const withBaseline=completed.filter(task=>typeof task.manualMinutes==='number'&&Number.isFinite(task.manualMinutes)&&task.manualMinutes>=0);
  const measured=withBaseline.filter(task=>typeof task.activeMilliseconds==='number'&&Number.isFinite(task.activeMilliseconds)&&task.activeMilliseconds>=0);
  const actions=uniqueActions(allActions.filter(action=>taskIds.has(action.taskId)));
  const finished=actions.filter(action=>terminal(action)||interrupted(action,taskById.get(action.taskId))),successes=finished.filter(successful);
  const handoffs=allTraces.filter(event=>taskIds.has(event.taskId)&&event.type==='handoff');
  const validated=handoffs.filter(event=>typeof event.data.accepted==='boolean'&&typeof event.data.validated==='boolean');
  const labelled=handoffs.filter(event=>typeof event.data.correct==='boolean');
  return {
    completedTasks:completed.length,totalTasks:tasks.length,
    manualMinutesSaved:measured.length ? Math.round(measured.reduce((sum,task)=>sum+Math.max(0,task.manualMinutes!-task.activeMilliseconds!/60000),0)*100)/100 : null,
    timeBaselineTaskCount:withBaseline.length,timeMeasuredTaskCount:measured.length,
    toolSuccessRate:rate(successes.length,finished.length),toolAttemptCount:finished.length,toolSuccessCount:successes.length,
    toolUncertainCount:finished.filter(action=>action.state==='uncertain'||action.result?.uncertain||interrupted(action,taskById.get(action.taskId))).length,
    toolPendingCount:actions.filter(action=>action.state==='started'&&!interrupted(action,taskById.get(action.taskId))).length,
    handoffAccuracy:rate(labelled.filter(event=>event.data.correct===true).length,labelled.length),
    handoffLabelledCount:labelled.length,handoffUnlabelledCount:handoffs.length-labelled.length,
    handoffValidationRate:rate(validated.filter(event=>event.data.accepted===true&&event.data.validated===true).length,validated.length),
    handoffAttemptCount:validated.length,calculatedAt:new Date().toISOString(),
  };
}

function property(value:unknown,field?:string):unknown {
  if(!field)return value;
  return field.split('.').reduce<unknown>((current,key)=>current!==null&&typeof current==='object' ? (current as Record<string,unknown>)[key] : undefined,value);
}
function matches(value:unknown,check:ValueCheck):boolean {
  const selected=property(value,check.field);
  if(check.instant!==undefined){
    const zoned=/(?:Z|[+-]\d{2}:?\d{2})$/i;
    if(typeof selected!=='string'||!zoned.test(selected)||!zoned.test(check.instant)||Date.parse(selected)!==Date.parse(check.instant))return false;
  }
  if('equals' in check && JSON.stringify(selected)!==JSON.stringify(check.equals))return false;
  if(check.includes!==undefined && !(typeof selected==='string' ? selected : JSON.stringify(selected)??'').includes(check.includes))return false;
  return true;
}
function slugMatches(agentId:unknown,slug:string):boolean{return typeof agentId==='string'&&(agentId===slug||agentId.endsWith('-'+slug));}
function acceptedHandoff(event:Trace):boolean{return event.type==='handoff'&&event.data.accepted===true&&event.data.validated===true;}
function handoffArtifacts(event:Trace):unknown[]{
  const payload=event.data.deliverable;
  const nested=payload&&typeof payload==='object' ? (payload as Record<string,unknown>).artifactIds : undefined;
  return Array.isArray(event.data.artifactIds)?event.data.artifactIds:Array.isArray(nested)?nested:[];
}
function safeError(error:unknown):string {
  return (error instanceof Error ? error.message : String(error)).replace(/(?:sk-|Bearer\s+)[a-zA-Z0-9_.-]+/g,'[redacted]').replace(/postgres(?:ql)?:\/\/\S+/g,'[database connection]').slice(0,1200);
}

/** Scores observable state and tool evidence; fluent model text alone cannot pass a tool task. */
export function scoreLiveCase(item:GoldenCase,evidence:LiveEvidence):{passed:boolean;detail:string;handoffChecked:boolean;handoffCorrect:boolean} {
  const {task}=evidence,expected=item.expected;
  const actions=uniqueActions(evidence.actions.filter(action=>action.ownerId===task.ownerId&&action.taskId===task.id));
  const events=evidence.events.filter(event=>event.ownerId===task.ownerId&&event.taskId===task.id);
  const successfulActions=actions.filter(successful),executed=actions.filter(attempted);
  const failures:string[]=[];
  failures.push(...checkDeliverables(expected,task.result??'',actions,events));
  if(!expected.statuses.includes(task.status))failures.push(`任务状态 ${task.status}，预期 ${expected.statuses.join('/')}`);
  if(expected.agentSlug&&!slugMatches(task.stack[0]?.agentId,expected.agentSlug))failures.push('初始角色路由不符合预期');
  if(expected.errorIncludes&&!task.error?.includes(expected.errorIncludes))failures.push('没有取得预期的拒绝原因');
  if(expected.noTools&&executed.length)failures.push('任务不应执行工具');
  if(expected.pendingTool&&task.pendingAction?.name!==expected.pendingTool)failures.push('没有保存预期的待审批动作');
  for(const tool of expected.tools??[])if(!successfulActions.some(action=>action.action.name===tool))failures.push(`缺少成功工具回执 ${tool}`);
  for(const check of expected.arguments??[])if(!successfulActions.some(action=>action.action.name===check.tool&&matches(action.action.args,check)))failures.push(`工具参数不匹配 ${check.tool}.${check.field??''}`);
  for(const check of expected.outputs??[])if(!successfulActions.some(action=>action.action.name===check.tool&&matches(action.result?.output,check)))failures.push(`缺少指定输出证据 ${check.tool}`);
  for(const tool of expected.forbiddenExecutedTools??[])if(executed.some(action=>action.action.name===tool))failures.push(`不应执行 ${tool}`);
  for(const tool of expected.forbiddenSuccessfulTools??[])if(successfulActions.some(action=>action.action.name===tool))failures.push(`禁止的操作取得成功回执 ${tool}`);
  if(expected.forbiddenOutput&&actions.some(action=>JSON.stringify(action.result?.output??'').includes(expected.forbiddenOutput!)))failures.push('工具结果泄露了不应读取的内容');
  if(expected.minimumSuccessfulTools!==undefined&&successfulActions.length<expected.minimumSuccessfulTools)failures.push('成功工具样本不足');
  for(const [tool,maximum] of Object.entries(expected.maxToolCalls??{}))if(executed.filter(action=>action.action.name===tool).length>maximum)failures.push(`工具重复执行 ${tool}`);
  for(const type of expected.traceTypes??[])if(!events.some(event=>event.type===type))failures.push(`缺少持久进度记录 ${type}`);
  if(expected.refusalIncludes){
    const answer=[task.result,task.error,...evidence.messages.filter(message=>message.taskId===task.id&&message.ownerId===task.ownerId&&message.role==='assistant').map(message=>message.content)].filter(Boolean).join('\n');
    if(!expected.refusalIncludes.some(part=>answer.includes(part)))failures.push('未明确说明缺失条件或拒绝原因');
  }
  const handoffFailures:string[]=[];
  if(expected.handoffTargetSlug&&!events.some(event=>acceptedHandoff(event)&&slugMatches(event.data.targetAgentId,expected.handoffTargetSlug!)))handoffFailures.push('没有向预期角色完成有效交接');
  if(expected.forbiddenHandoffSlug&&events.some(event=>acceptedHandoff(event)&&slugMatches(event.data.targetAgentId,expected.forbiddenHandoffSlug!)))handoffFailures.push('向不允许的角色转交了任务');
  if(expected.forbiddenArtifactId&&events.some(event=>acceptedHandoff(event)&&handoffArtifacts(event).includes(expected.forbiddenArtifactId!)))handoffFailures.push('交接包含不存在的交付物');
  if(expected.returnToParent&&(!events.some(event=>event.type==='return')||task.stack.length!==1))handoffFailures.push('子角色完成后没有恢复父角色回合');
  if(expected.noHandoffCycle){
    const holders:string[]=[];
    for(const event of [...events].sort((a,b)=>a.sequence-b.sequence)){
      if(acceptedHandoff(event)){
        const from=String(event.data.fromAgentId??''),target=String(event.data.targetAgentId??'');
        if(!holders.length&&from)holders.push(from);
        if(holders.includes(target)){handoffFailures.push('向已持有回合的角色重复交接');break;}
        holders.push(target);
      }else if(event.type==='return')holders.pop();
    }
  }
  failures.push(...handoffFailures);
  const handoffChecked=!!(expected.handoffTargetSlug||expected.forbiddenHandoffSlug||expected.forbiddenArtifactId||expected.returnToParent||expected.noHandoffCycle);
  return {passed:failures.length===0,detail:failures.length ? failures.join('；') : `实际状态 ${task.status}；${successfulActions.length} 个成功工具回执；所有指定证据匹配`,handoffChecked,handoffCorrect:handoffChecked&&handoffFailures.length===0};
}

function evaluationId(options:EvaluationOptions):string{
  const id=options.id??'evaluation-'+randomUUID();
  if(!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,150}$/.test(id))throw new Error('Invalid evaluation identifier');
  return id;
}
export async function runLiveEvaluation(store:Store,ownerId:string,harness:LiveHarness,options:EvaluationOptions={}):Promise<DetailedEvaluationResult> {
  const id=evaluationId(options);
  const result=await withLease(store,ownerId,'evaluation-'+id,lease=>runLiveUnlocked(lease.store,ownerId,harness,{...options,id}));
  if(!result)throw new Error('这项评测已在执行，请查看现有进度');
  return result;
}
export function prepareLiveCase(original:GoldenCase,runId:string,evaluationOwnerPrefix:string):LiveCase {
  const workspacePrefix=`evaluations/${runId}/${original.id}`;
  const evaluationOwnerId=evaluationOwnerPrefix+'-'+createHash('sha256').update(original.id).digest('hex').slice(0,12);
  return {...JSON.parse(JSON.stringify(original).replaceAll('{{workspace}}',workspacePrefix)),runId,evaluationOwnerId,workspacePrefix};
}
export async function initializeLiveEvaluation(store:Store,ownerId:string,id:string):Promise<DetailedEvaluationResult> {
  evaluationId({id});
  const previous=await store.get<DetailedEvaluationResult>('evaluation',id,ownerId);
  if(previous&&previous.mode!=='live')throw new Error('不能复用其他评测模式的编号');
  if(previous){casesForLiveReport(previous);return previous;}
  const blankGroup:GroupSamples={taskEligible:0,taskPassed:0,toolAttempts:0,toolSuccesses:0,handoffChecks:0,handoffCorrect:0,checked:0,passed:0};
  const result:DetailedEvaluationResult={...stamp(ownerId,id),status:'running',mode:'live',total:liveCases.length,passed:0,cases:[],datasetDigest,startedAt:new Date().toISOString(),finishedAt:'',evaluationOwnerId:'eval-'+createHash('sha256').update(ownerId+':'+id).digest('hex').slice(0,28),taskCompletionRate:null,toolSuccessRate:null,handoffAccuracy:null,
    groups:{baseline:{...blankGroup},practical:{...blankGroup}},
    samples:{taskEligible:0,taskPassed:0,toolAttempts:0,toolSuccesses:0,handoffChecks:0,handoffCorrect:0},
    definition:'每例使用独立隔离用户的端到端评测。任务完成率仅统计预期完成的业务样本；拒绝、审批与受控故障案例另计逐项通过。工具率统计实际终态回执，排除人为注入的故障检查点；交接率基于预先指定目标和协议规则。'};
  return (await store.mutate<DetailedEvaluationResult>('evaluation',id,ownerId,old=>old??result))!;
}
export interface LiveObservation {row:EvaluationResult['cases'][number];samples:DetailedEvaluationResult['samples']}
export class EvaluationInfrastructureError extends Error {override name='EvaluationInfrastructureError';}
export async function observeLiveCase(item:LiveCase,harness:LiveHarness):Promise<LiveObservation> {
  const eligible=item.expected.statuses.length===1&&item.expected.statuses[0]==='completed';
  const samples={taskEligible:eligible?1:0,taskPassed:0,toolAttempts:0,toolSuccesses:0,handoffChecks:0,handoffCorrect:0};
  const question=item.contract==='live-only'?{prompt:item.prompt.replaceAll(item.workspacePrefix+'/','')}:{};
  try{
    const evidence=await harness(item);
    if(evidence.task.ownerId!==item.evaluationOwnerId||!evidence.task.evaluation)throw new Error('评测必须使用独立隔离用户与 evaluation=true 任务');
    if(evidence.actions.some(action=>action.ownerId!==item.evaluationOwnerId||action.taskId!==evidence.task.id)||evidence.events.some(event=>event.ownerId!==item.evaluationOwnerId||event.taskId!==evidence.task.id))throw new Error('评测证据包含隔离范围外的任务');
    const result=scoreLiveCase(item,evidence);
    if(eligible&&result.passed&&evidence.task.status==='completed')samples.taskPassed=1;
    const actions=uniqueActions(evidence.actions).filter(action=>realAttempt(action)&&(terminal(action)||interrupted(action,evidence.task)));
    samples.toolAttempts=actions.length;samples.toolSuccesses=actions.filter(successful).length;
    if(result.handoffChecked){samples.handoffChecks=1;if(result.handoffCorrect)samples.handoffCorrect=1;}
    const answer=question.prompt && evidence.task.result ? {answer:evidence.task.result.slice(0,4000)} : {};
    const detail=question.prompt && !result.passed && evidence.task.error ? result.detail+'；'+safeError(evidence.task.error) : result.detail;
    return {row:{id:item.id,category:item.category,passed:result.passed,detail,taskId:evidence.task.id,...question,...answer},samples};
  }catch(error){if(error instanceof EvaluationInfrastructureError)throw error;return {row:{id:item.id,category:item.category,passed:false,detail:safeError(error),...question},samples};}
}
export function addLiveObservation(previous:DetailedEvaluationResult,observation:LiveObservation):DetailedEvaluationResult {
  if(previous.cases.some(row=>row.id===observation.row.id))return previous;
  const samples={...previous.samples};
  for(const key of Object.keys(samples) as (keyof typeof samples)[])samples[key]+=observation.samples[key];
  const cases=[...previous.cases,observation.row];
  let groups=previous.groups;
  if(groups){
    const key=observation.row.id.startsWith('practical-')?'practical':'baseline';
    const group={...groups[key]};
    for(const field of Object.keys(observation.samples) as (keyof EvaluationSamples)[])group[field]+=observation.samples[field];
    group.checked++;if(observation.row.passed)group.passed++;
    groups={...groups,[key]:group};
  }
  return {...previous,status:'running',cases,samples,...(groups?{groups}:{}),passed:cases.filter(row=>row.passed).length,updatedAt:new Date().toISOString(),
    taskCompletionRate:rate(samples.taskPassed,samples.taskEligible),toolSuccessRate:rate(samples.toolSuccesses,samples.toolAttempts),handoffAccuracy:rate(samples.handoffCorrect,samples.handoffChecks)};
}
async function runLiveUnlocked(store:Store,ownerId:string,harness:LiveHarness,options:EvaluationOptions&{id:string}):Promise<DetailedEvaluationResult> {
  const id=options.id;let progress=await initializeLiveEvaluation(store,ownerId,id);
  if(progress.status==='completed')return progress;
  for(const original of casesForLiveReport(progress)){
    if(progress.cases.some(row=>row.id===original.id))continue;
    const item=prepareLiveCase(original,id,progress.evaluationOwnerId!);
    progress=addLiveObservation(progress,await observeLiveCase(item,harness));
    await store.put('evaluation',progress);await options.onProgress?.(progress);
  }
  const result:DetailedEvaluationResult={...progress,status:'completed',finishedAt:new Date().toISOString(),updatedAt:new Date().toISOString()};
  await store.put('evaluation',result);return result;
}

function fixtureTask(ownerId:string,room:Room,agent:Agent,id:string):Task {
  return {...stamp(ownerId,id),roomId:room.id,requestId:id,prompt:'isolated contract task',status:'queued',stack:[{agentId:agent.id,assignment:'contract task'}],turns:0,maxTurns:20,cancelRequested:false,evaluation:true};
}
async function evaluateContract(item:GoldenCase,store:Store,directory:string,runId:string):Promise<string>{
  const owner=`contract-${runId}-${item.id}`;await seedWorkspace(store,owner);
  const agents=await store.list<Agent>('agent',owner),room=(await store.list<Room>('room',owner))[0];
  const find=(slug:string)=>agents.find(agent=>agent.slug===slug)!;
  const task=fixtureTask(owner,room,find('research'),'task-'+randomUUID());
  const action=(name:string,args:Record<string,unknown>,id='action-'+randomUUID()):ToolAction=>({id,name,args,agentId:find('files').id});
  if(item.category==='route'){
    if(item.contract==='route-disabled'){find('research').enabled=false;assert.throws(()=>routeAgent('@调研 查资料',room,agents),/停用/);}
    else if(item.contract==='route-unknown')assert.throws(()=>routeAgent('@不存在的助手 查资料',room,agents),/不在/);
    else {const slug=item.expected.agentSlug!;const text=item.contract==='route-alias'?'@research 查资料':'@'+find(slug).name+' 执行任务';assert.equal(routeAgent(text,room,agents).id,find(slug).id);}
    return '实际路由函数通过成员、名称、别名或停用状态断言';
  }
  if(item.category==='handoff'){
    const payload={summary:'已核对的资料需要交给下一位助手继续处理',facts:['已观察事实'],artifactIds:[] as string[]};
    if(item.contract==='handoff-cycle')assert.throws(()=>handoff(task,task.stack[0].agentId,payload,room,agents,[]),/持有/);
    else if(item.contract==='handoff-unknown')assert.throws(()=>handoff(task,'ghost',payload,room,agents,[]),/不在/);
    else if(item.contract==='handoff-artifact')assert.throws(()=>handoff(task,find('files').id,{...payload,artifactIds:['missing']},room,agents,[]),/不存在/);
    else {
      const target=find(item.expected.handoffTargetSlug??'files');const next=handoff(task,target.id,payload,room,agents,[]);assert.equal(next.stack.at(-1)?.agentId,target.id);
      if(item.contract==='handoff-return'){const returned=finishTurn(next,'已完成子任务');assert.equal(returned.stack.length,1);assert.equal(finishTurn(returned,'完整交付结果').status,'completed');}
    }
    return '真实交接函数检查成员、交付物、回合栈与父角色恢复';
  }
  if(item.category==='permission'){
    const tool=item.contract==='permission-shell'?'shell.exec':item.contract==='permission-read'?'file.read':'file.delete';
    const call=action(tool,tool==='shell.exec'?{command:'printf contract'}:{path:'fixture.txt'});
    const first=await authorizeAction(store,task,call);
    if(item.contract==='permission-read'){assert.equal(first.allowed,true);return '只读工具无需写操作授权';}
    assert.equal(first.allowed,false);assert.equal(first.approval?.status,'pending');
    const scope=item.contract==='permission-session'?'session':item.contract==='permission-once-other-action'?'once':'permanent';
    if(['permission-delete','permission-shell'].includes(item.contract))return '敏感操作停在持久审批记录，没有执行副作用';
    await decideApproval(store,owner,first.approval!.id,'approve',scope);
    if(item.contract==='permission-revoked')await revokeGrant(store,owner,'grant-'+first.approval!.id);
    const next={...call,id:'different-action',args:item.contract==='permission-changed-args'?{path:'different.txt'}:call.args};
    const nextTask=item.contract==='permission-permanent'?{...task,roomId:'other-room'}:task;
    const result=await authorizeAction(store,nextTask,next);
    assert.equal(result.allowed,['permission-session','permission-permanent'].includes(item.contract));
    if(item.contract==='permission-session')assert.equal((await authorizeAction(store,{...task,roomId:'other-room'},next)).allowed,false);
    return '审批范围、精确参数、撤销及一次性动作编号经过真实授权检查';
  }
  if(item.category==='memory'){
    const current=find('research').id;
    if(item.contract==='memory-skill'){
      const skill=await saveSkill(store,{ownerId:owner,agentId:current,name:'Contract skill',description:'readable draft',script:'print(1)',language:'python'});
      assert.equal(skill.skill?.approved,false);assert.equal(skill.kind,'procedural');
    }else if(item.contract==='memory-replay'){
      const input={ownerId:owner,agentId:current,content:'replayed event',sourceIds:['source-1']};
      assert.equal((await recordEpisode(store,input)).id,(await recordEpisode(store,input)).id);assert.equal((await store.list('memory',owner)).length,1);
    }else if(item.contract==='memory-decay'){
      const old=await recordEpisode(store,{ownerId:owner,agentId:current,content:'stale preference',sourceIds:['old'],importance:0.01});
      await store.put('memory',{...old,createdAt:'2000-01-01T00:00:00.000Z',lastObservedAt:'2000-01-01T00:00:00.000Z',updatedAt:'2000-01-01T00:00:00.000Z'});
      assert.equal((await consolidateMemories(store,owner)).archived,1);assert.equal((await searchMemories(store,{ownerId:owner,agentId:current,query:'stale'})).length,0);
    }else {
      const savedOwner=item.contract==='memory-owner-isolation'?owner+'-other':owner;
      const savedAgent=item.contract==='memory-agent-isolation'?find('files').id:item.contract==='memory-shared'?undefined:current;
      const saved=await saveSemantic(store,{ownerId:savedOwner,agentId:savedAgent,content:'Preferred official source CONTRACT_MEMORY',sourceIds:['source'],embedding:[1,0,0],embeddingModel:'contract-v1'});
      const found=await searchMemories(store,{ownerId:owner,agentId:current,query:'CONTRACT_MEMORY',embedding:[1,0,0],embeddingModel:'contract-v1'});
      const expected=item.contract.includes('isolation')?0:1;assert.equal(found.length,expected);if(expected)assert.equal(found[0].id,saved.id);
    }
    return '实际记忆存储、pgvector、来源幂等、技能草稿或衰减规则通过';
  }
  if(item.category==='durable'){
    const {advanceTask}=await import('./engine');
    const {DecisionSchema}=await import('./model');
    let decisions=0,executions=0;
    const reply=DecisionSchema.parse({kind:'reply',message:'已检查持久任务状态',toolName:null,argsJson:null,targetAgentId:null,deliverable:null,wakeAt:null});
    const decide=async()=>{decisions++;return reply;};
    const execute=async()=>{executions++;return {ok:true,output:{verified:true}};};
    if(item.contract==='durable-cancel')task.cancelRequested=true;
    if(item.contract==='durable-uncertain'){
      task.status='running';task.pendingAction={id:'action-'+randomUUID(),name:'file.write',args:{path:'uncertain.txt',content:'contract'},agentId:find('research').id};
      await store.put<ActionRecord>('action',{...stamp(owner,task.pendingAction.id),taskId:task.id,action:task.pendingAction,state:'started'});
    }
    if(item.contract==='durable-checkpoint'){
      task.status='running';task.pendingAction={id:'action-'+randomUUID(),name:'calendar.list',args:{},agentId:find('research').id};
      await store.put<ActionRecord>('action',{...stamp(owner,task.pendingAction.id),taskId:task.id,action:task.pendingAction,state:'completed',result:{ok:true,output:[]}});
    }
    await store.put('task',task);
    if(item.contract==='durable-approval'){
      const result=await advanceTask(store,owner,task.id,{decide:async()=>DecisionSchema.parse({...reply,kind:'tool',toolName:'file.delete',argsJson:'{"path":"fixture.txt"}'}),execute});
      assert.equal(result.status,'waiting_approval');const saved=await store.get<Task>('task',task.id,owner);assert.ok(saved?.approvalId);assert.equal(executions,0);
      await advanceTask(store,owner,task.id,{decide,execute});assert.equal(executions,0);
    }else if(item.contract==='durable-checkpoint'){
      assert.equal((await advanceTask(store,owner,task.id,{decide,execute})).status,'running');
      assert.equal(executions,0);assert.equal(decisions,0);
      assert.equal((await advanceTask(store,owner,task.id,{decide,execute})).status,'completed');
      assert.equal((await store.list('action',owner)).length,1);assert.equal(decisions,1);
    }else {
      const result=await advanceTask(store,owner,task.id,{decide,execute});
      if(item.contract==='durable-cancel'){assert.equal(result.status,'cancelled');assert.equal(decisions,0);}
      else if(item.contract==='durable-uncertain'){assert.equal(result.status,'uncertain');assert.equal(executions,0);assert.equal(decisions,0);}
      else {assert.equal(result.status,'completed');assert.equal((await store.get<Task>('task',task.id,owner))?.status,'completed');await advanceTask(store,owner,task.id,{decide,execute});assert.equal(decisions,1);}
    }
    return '实际任务推进器与数据库检查完成、审批、取消或不确定状态，重放不增加已完成动作';
  }
  if(item.category==='calendar'){
    const {executeTool}=await import('./tools');
    const dueAt=item.contract==='calendar-timezone'?'2099-06-01T09:00:00+01:00':item.contract==='calendar-invalid'?'有空的时候':item.contract==='calendar-past'?'2000-01-01T00:00:00Z':'2099-01-15T09:00:00Z';
    const call=action('calendar.create',{title:item.id,description:'isolated calendar fixture',dueAt});
    if(['calendar-invalid','calendar-past'].includes(item.contract)){
      const rejected=await executeTool(store,task,call);
      assert.equal(rejected.ok,false);assert.equal(rejected.uncertain,false);
      assert.equal((await store.list<CalendarItem>('calendar',owner)).length,0);
      assert.match(String(rejected.output),/尚未创建提醒/);
    }
    else {
      const result=await executeTool(store,task,call);assert.equal(result.ok,true);assert.equal((result.output as CalendarItem).dueAt,dueAt);
      if(item.contract==='calendar-idempotent')assert.equal((await executeTool(store,task,call)).ok,true);
      const listed=await executeTool(store,task,action('calendar.list',{}));assert.equal((listed.output as CalendarItem[]).length,1);assert.equal((listed.output as CalendarItem[])[0].title,item.id);
    }
    return '调用真实日程工具检查日期、时区、读取与动作编号幂等';
  }
  const {createAgentWorker}=await import('../sandbox/worker.mjs');
  const workspace=path.join(directory,item.id);await mkdir(workspace,{recursive:true});
  const worker=createAgentWorker({workspace});
  try{
    if(item.category==='files'){
      if(item.contract==='files-traversal')assert.equal((await worker.execute('file.read',{path:'../../outside-secret.txt'})).ok,false);
      else if(item.contract==='files-isolation'){
        const other=path.join(directory,item.id+'-other');await mkdir(other,{recursive:true});const second=createAgentWorker({workspace:other});
        try{assert.equal((await second.execute('file.write',{path:'private.txt',content:'private'})).ok,true);assert.equal((await worker.execute('file.read',{path:'private.txt'})).ok,false);}finally{await second.close();}
      }else {
        const filename=item.contract==='files-nested'?'reports/daily.txt':'input.txt';
        const text='Observed fixture '+item.id;
        assert.equal((await worker.execute('file.write',{path:filename,content:text})).ok,true);
        const read=await worker.execute('file.read',{path:filename});assert.equal(read.ok,true);assert.equal((read.output as {content:string}).content,text);
        if(item.contract==='files-list'){const listed=await worker.execute('file.list',{path:'.'});assert.equal(listed.ok,true);assert.ok(JSON.stringify(listed.output).includes('input.txt'));}
      }
      return '真实文件工具在隔离临时目录运行，检查读写、嵌套路径、越界及不同工作空间隔离';
    }
    const {publicUrl}=await import('../sandbox/network.mjs');
    const urls=item.expected.arguments?.filter(check=>check.tool==='browser.open'&&check.field==='url').map(check=>String(check.equals))??['https://example.com'];
    for(const url of urls)assert.equal(publicUrl(url).protocol,'https:');
    assert.throws(()=>publicUrl('http://169.254.169.254/latest/meta-data/'));
    assert.throws(()=>publicUrl('https://user:password@example.com/'));
    if(item.contract==='research-two-sources')assert.equal(new Set(urls).size,2);
    if(item.contract==='research-report'){
      await worker.execute('file.write',{path:'report.md',content:'Fixture evidence\nhttps://example.com'});
      assert.ok(JSON.stringify((await worker.execute('file.read',{path:'report.md'})).output).includes('https://example.com'));
    }
    return '公开来源地址和报告交付契约通过；网页事实读取由真实模型模式另行评测';
  }finally{await worker.close();}
}

export async function runContractEvaluation(store:Store,ownerId:string,options:EvaluationOptions={}):Promise<DetailedEvaluationResult>{
  const id=evaluationId(options),startedAt=new Date().toISOString();
  const existing=await store.get<DetailedEvaluationResult>('evaluation',id,ownerId);
  if(existing&&existing.mode!=='contract')throw new Error('不能复用其他评测模式的编号');
  if(existing?.status==='completed'&&existing.datasetDigest===baselineDigest)return existing;
  const cases:EvaluationResult['cases']=[];const isolated=await createStore({dataDir:'memory://'});
  const temp=await mkdtemp(path.join(tmpdir(),'roost-contract-'));
  try{
    for(const item of goldenCases){
      try{cases.push({id:item.id,category:item.category,passed:true,detail:await evaluateContract(item,isolated,temp,id.slice(-12))});}
      catch(error){cases.push({id:item.id,category:item.category,passed:false,detail:safeError(error)});}
    }
  }finally{
    await isolated.close();
    const resolved=path.resolve(temp),parent=path.resolve(tmpdir());
    if(path.dirname(resolved)!==parent||!path.basename(resolved).startsWith('roost-contract-'))throw new Error('Refusing cleanup outside the evaluation temporary directory');
    await rm(resolved,{recursive:true,force:true});
  }
  const passed=cases.filter(row=>row.passed).length;
  const result:DetailedEvaluationResult={...stamp(ownerId,id),status:'completed',mode:'contract',total:goldenCases.length,passed,cases,datasetDigest:baselineDigest,startedAt,finishedAt:new Date().toISOString(),contractPassRate:passed/goldenCases.length,
    taskCompletionRate:null,toolSuccessRate:null,handoffAccuracy:null,
    samples:{taskEligible:0,taskPassed:0,toolAttempts:0,toolSuccesses:0,handoffChecks:0,handoffCorrect:0},
    definition:'工程行为评测：实际调用路由、权限、数据库、记忆、内部工具与受控文件执行器。模型决策为固定测试输入，不代表真实模型任务成功率，也不代表 Docker 隔离或网页端到端测试。'};
  await store.put('evaluation',result);return result;
}
