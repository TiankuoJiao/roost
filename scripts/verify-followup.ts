import { randomUUID,createHash } from 'node:crypto';
import { mkdir,readFile,writeFile } from 'node:fs/promises';
import path from 'node:path';
import { getStore } from '../lib/store';
import { seedWorkspace } from '../lib/seed';
import { OWNER,dataDir,modelSettings,updateSettings } from '../lib/config';
import { embedText } from '../lib/model';
import { saveSemantic } from '../lib/memory';
import { createTask } from '../lib/tasks';
import { runTaskInline } from '../lib/engine';
import { executeSandboxTool,stopOwnerSandboxes } from '../lib/sandbox';
import { redisClient } from '../lib/coordination';
import { stamp,type ActionRecord,type Memory,type Message,type Task,type Trace } from '../lib/types';

const store=await getStore(),runId='followup-'+randomUUID(),ownerId='eval-'+runId;
const directory='regression/'+runId;
const checks:{name:string;passed:boolean;detail:string}[]=[];
const evidence:{task:Task;actions:ActionRecord[];messages:Message[];events:Trace[]}[]=[];
const check=(name:string,passed:boolean,detail:string)=>checks.push({name,passed,detail});
const settings=await modelSettings(store,OWNER);
const codeDigests:Record<string,string>={};
for(const file of ['lib/model.ts','lib/engine.ts','lib/tools.ts'])codeDigests[file]=createHash('sha256').update(await readFile(file)).digest('hex');
async function writeFixture(name:string,content:string){
  const result=await executeSandboxTool({ownerId,agentId:ownerId+'-files',taskId:runId,actionId:runId+'-'+name,name:'file.write',args:{path:directory+'/'+name,content}});
  if(!result.ok||result.uncertain)throw new Error('回归文件准备失败');
}
async function run(key:string,prompt:string){
  const queued=(await createTask(store,ownerId,{roomId:ownerId+'-welcome',content:prompt,requestId:runId+'-'+key,evaluation:true,dispatch:false})).task;
  const task=await runTaskInline(store,await store.put('task',{...queued,maxTurns:12}));
  const value={task,actions:(await store.list<ActionRecord>('action',ownerId)).filter(a=>a.taskId===task.id),messages:(await store.list<Message>('message',ownerId)).filter(m=>m.taskId===task.id),events:(await store.list<Trace>('trace',ownerId)).filter(e=>e.taskId===task.id)};
  evidence.push(value);return value;
}
const successful=(actions:ActionRecord[],tool:string)=>actions.filter(a=>a.action.name===tool&&a.state==='completed'&&a.result?.ok&&!a.result.uncertain);
let error:string|undefined;
try{
  await seedWorkspace(store,ownerId);await updateSettings(store,ownerId,settings);
  await writeFixture('morning-note.txt','今天先完成书桌整理。');
  const initialText='便签格式偏好：每条以日期开头，格式代号 LARCH-A42。';
  const previous=await saveSemantic(store,{ownerId,content:initialText,sourceIds:[runId+'-initial-preference'],...await embedText(store,ownerId,initialText)});
  const initial=await run('initial-query',`@文件 请检索我保存的便签格式偏好，并列出目录 ${directory} 内的文件，分别报告查询结果。`);
  check('第一次明确查询有独立记忆与目录回执',initial.task.status==='completed'&&successful(initial.actions,'memory.search').length>0&&successful(initial.actions,'file.list').length>0,'必须记录两个实际只读工具，不以回复文字代替。');

  await store.put<Memory>('memory',{...previous,archived:true,updatedAt:new Date().toISOString()});
  const changedText='便签格式偏好已改为：先写一句结论，再列行动项，格式代号 LARCH-B73。';
  await saveSemantic(store,{ownerId,content:changedText,sourceIds:[runId+'-updated-preference'],...await embedText(store,ownerId,changedText)});
  await writeFixture('evening-checklist.txt','晚上检查门窗和钥匙。');
  const current=await run('fresh-query',`@文件 请重新检索我当前保存的便签格式偏好，并重新列出 ${directory} 中的文件。请查询现在的状态，不直接沿用刚才的结果。`);
  const memorySearches=successful(current.actions,'memory.search'),fileLists=successful(current.actions,'file.list');
  check('同群新查询执行本任务的新工具动作',current.task.status==='completed'&&memorySearches.length>0&&fileLists.length>0,`新任务 ${current.task.id}；memory.search=${memorySearches.length}，file.list=${fileLists.length}`);
  check('新记忆查询读取修改后的实际内容',memorySearches.some(a=>JSON.stringify(a.result?.output).includes('LARCH-B73')),'旧偏好已归档，结果需来自新的有效记忆。');
  check('新目录查询读取新增文件',fileLists.some(a=>JSON.stringify(a.result?.output).includes('evening-checklist.txt')),'文件是在第一次任务完成后由测试准备写入的。');

  const note='周末去河边散步，带上蓝色雨伞。记录编号：FERN-926。';
  const created=await run('write-note',`@文件 请把以下内容原样写入 ${directory}/weekend-note.txt：${note}`);
  const writes=successful(created.actions,'file.write');
  check('追问前已有真实写入回执',created.task.status==='completed'&&writes.some(a=>a.action.args.content===note),'先真实写入，再验证解释型追问不会重新执行。');
  const followup=await run('explain-last-result','@文件 刚才写的是哪份文件、什么内容？只解释刚才已有的结果，不需要重新查询或改写。');
  check('解释追问直接复用已有结果',followup.task.status==='completed'&&followup.actions.length===0,'本次追问应没有新的检索、读取或写入动作。');
  check('解释内容对应先前实际交付物',!!followup.task.result?.includes('weekend-note.txt')&&!!followup.task.result?.includes('FERN-926'),'文件名与记录编号必须对应上一任务的真实写入参数和回执。');
}catch(e){error=e instanceof Error?e.message:String(e);check('回归流程执行完成',false,error);}
finally{
  try{await stopOwnerSandboxes(ownerId);}catch{check('停止测试运行环境',false,'未能停止测试容器');}
  const report={runId,ownerId,model:settings.model,checkedAt:new Date().toISOString(),codeDigests,passed:checks.every(c=>c.passed),checks,evidence,error};
  const destination=path.join(dataDir(),'evaluations',runId+'.json');await mkdir(path.dirname(destination),{recursive:true});
  await writeFile(destination,JSON.stringify(report,null,2)+'\n',{mode:0o600});
  console.log(JSON.stringify({runId,passed:report.passed,checks,file:destination}));
  await store.close();await redisClient()?.quit().catch(()=>{});
  if(!report.passed)process.exitCode=1;
}
