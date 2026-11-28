import { z } from 'zod';
import type { Agent, Artifact, Deliverable, Room, Task } from './types';

export const DeliverableSchema=z.object({summary:z.string().trim().min(8).max(12000),artifactIds:z.array(z.string()).max(20),facts:z.array(z.string().max(2000)).max(30)});
export function routeAgent(content:string,room:Room,agents:Agent[]):Agent {
  const members=agents.filter(a=>a.ownerId===room.ownerId&&a.enabled&&room.agentIds.includes(a.id));
  if(!members.length)throw new Error('请先邀请一位可用的助手加入会话');
  const mentions=[...content.matchAll(/@([^\s@，。！？、:：]+)/gu)].map(x=>x[1].toLowerCase());
  const matched=mentions.map(name=>{
    const agent=members.find(a=>a.name.toLowerCase()===name||a.slug.toLowerCase()===name);
    if(!agent)throw new Error(`@${name} 不在本会话或已停用`);
    return agent;
  });
  return matched[0]??members[0];
}
export function handoff(task:Task,target:string,payload:Deliverable,room:Room,agents:Agent[],artifacts:Artifact[]):Task {
  const parsed=DeliverableSchema.safeParse(payload);
  if(!parsed.success)throw new Error('交付物需要完整摘要、事实列表和可核对的文件引用');
  if(room.id!==task.roomId||room.ownerId!==task.ownerId)throw new Error('会话归属不匹配');
  if(task.stack.some(f=>f.agentId===target))throw new Error('目标助手已持有本任务回合，不能重复交接');
  if(task.stack.length>=6)throw new Error('交接层数已达上限，请先返回结果');
  if(!room.agentIds.includes(target)||!agents.some(a=>a.id===target&&a.ownerId===task.ownerId&&a.enabled))throw new Error('目标助手不在群里或已停用');
  const current=task.stack.at(-1);
  for(const id of parsed.data.artifactIds){
    const artifact=artifacts.find(a=>a.id===id&&a.ownerId===task.ownerId);
    if(!artifact)throw new Error('交付物引用不存在或不属于本用户');
    if(artifact.agentId!==current?.agentId&&!current?.input?.artifactIds.includes(id))throw new Error('该文件未交付给当前角色，无权继续转交');
  }
  return {...task,stack:[...task.stack,{agentId:target,assignment:payload.summary,input:parsed.data}],updatedAt:new Date().toISOString()};
}
export function finishTurn(task:Task,result:string,returnedArtifactIds:string[]=[]):Task {
  if(!result.trim())throw new Error('不能用空结果结束回合');
  if(task.stack.length>1){
    const stack=task.stack.slice(0,-1),parent=stack.at(-1)!;
    stack[stack.length-1]={...parent,input:{summary:[parent.input?.summary,'子角色交回：'+result].filter(Boolean).join('\n').slice(-12000),facts:parent.input?.facts??[],artifactIds:[...new Set([...(parent.input?.artifactIds??[]),...returnedArtifactIds])].slice(-20)}};
    return {...task,stack,updatedAt:new Date().toISOString()};
  }
  return {...task,result,status:'completed',completedAt:new Date().toISOString(),updatedAt:new Date().toISOString()};
}
