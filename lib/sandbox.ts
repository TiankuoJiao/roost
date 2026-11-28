import { randomUUID } from 'node:crypto';
import type { ToolResult } from './types';
import { validateAction,sandboxIdentity, type SandboxAction } from '../sandbox/policy.mjs';
export type { SandboxAction };

function settings(){
  const endpoint=process.env.ROOST_SANDBOX_URL,token=process.env.ROOST_SANDBOX_TOKEN;
  if(!endpoint||!token)throw new Error('尚未配置独立 Docker 执行服务。');
  const url=new URL(endpoint);if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw new Error('执行服务地址无效');
  return {endpoint:url.origin,token};
}
export async function sandboxStatus():Promise<{available:boolean;detail:string}>{
  try{const {endpoint,token}=settings();const response=await fetch(`${endpoint}/health`,{headers:{authorization:`Bearer ${token}`},signal:AbortSignal.timeout(5000),cache:'no-store',redirect:'error'});
    if(!response.ok)return {available:false,detail:'独立执行服务暂不可用'};
    const value=await response.json();return {available:value.available===true,detail:typeof value.detail==='string'?value.detail:'执行服务未返回有效状态'};
  }catch(error){return {available:false,detail:error instanceof Error&&error.message.includes('配置')?error.message:'无法连接独立 Docker 执行服务'};}
}
export async function executeSandboxTool(input:SandboxAction):Promise<ToolResult>{
  let cfg:ReturnType<typeof settings>;
  try{validateAction(input);cfg=settings();}catch(error){return {ok:false,output:error instanceof Error?error.message:'执行参数无效'};}
  try{
    const response=await fetch(`${cfg.endpoint}/execute`,{method:'POST',headers:{authorization:`Bearer ${cfg.token}`,'content-type':'application/json'},body:JSON.stringify(input),signal:AbortSignal.timeout(90000),redirect:'error'});
    const value=await response.json();
    if(typeof value.ok!=='boolean')return {ok:false,uncertain:response.ok,output:'执行服务返回了无法识别的结果'};
    return {ok:value.ok,output:value.output,uncertain:value.uncertain===true,artifactIds:Array.isArray(value.artifactIds)?value.artifactIds:undefined};
  }catch{return {ok:false,uncertain:true,output:'未收到执行服务的完整回执；请核对动作结果，不会自动再次执行。'};}
}
export async function listSandboxFiles(ownerId:string,agentId:string):Promise<ToolResult>{
  return executeSandboxTool({ownerId,agentId,taskId:'file-browser',actionId:randomUUID(),name:'file.list',args:{path:'.'}});
}
/** Backend lifecycle operation, deliberately absent from Agent tool catalogs. */
export async function stopOwnerSandboxes(ownerId:string):Promise<{stopped:number}>{
  sandboxIdentity(ownerId,'lifecycle');
  const {endpoint,token}=settings();
  const response=await fetch(`${endpoint}/lifecycle/stop-owner`,{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:JSON.stringify({ownerId}),signal:AbortSignal.timeout(90000),redirect:'error'});
  const value=await response.json();
  if(!response.ok||value.ok!==true||!Number.isInteger(value.stopped))throw new Error('暂未完成执行环境休眠');
  return {stopped:value.stopped};
}
export const SANDBOX_TOOLS = [
  {name:'file.list',description:'列出当前 Agent 工作区文件。参数 path 为相对路径，可省略。'},
  {name:'file.read',description:'读取工作区文本文件。参数 path。最多 1 MB。'},
  {name:'file.write',description:'保存工作区文件，自动创建缺失的父目录，无需先运行mkdir或shell命令。参数 path、content、encoding(utf8或base64，默认utf8)。'},
  {name:'file.delete',description:'删除工作区中的指定文件或文件夹，须审批。参数 path。'},
  {name:'shell.exec',description:'在当前 Agent 的隔离容器中运行 shell，须审批。参数 command、cwd(可选相对路径)、timeoutMs(100至60000)。'},
  {name:'browser.open',description:'打开公网网页并返回可见内容和当前元素编号。参数 url。英国岗位可从公开搜索 https://www.jobs.service.gov.uk/jobs/search?keywords=junior+developer 或雇主招聘页发现。雇主在 Greenhouse、Lever、Ashby 发布的 JSON 招聘列表支持 jobKeywords（英文职位词数组）、jobLocations（地点词数组），组内任一词匹配，两组同时筛选。每页最多10条，用 nextOffset 作为 jobOffset 翻页。列表格式示例：https://boards-api.greenhouse.io/v1/boards/fosphamarketing/jobs 和 https://api.lever.co/v0/postings/palantir?mode=json&location=London%2C%20United%20Kingdom。按用户需求选择雇主。列表只用于找线索，随后仅传 url 打开各岗位原页确认招聘状态和要求。'},
  {name:'browser.snapshot',description:'读取当前网页可见文字及可交互元素编号，无参数。'},
  {name:'browser.click',description:'点击最近一次页面观察中的 elementId，须审批。'},
  {name:'browser.type',description:'向最近一次观察中的 elementId 输入 text，须审批；不可填写密码。'},
  {name:'browser.screenshot',description:'将当前网页截图保存到工作区 artifacts 下。参数 path 可选。'},
];
