import { z } from 'zod';
import { executeSandboxTool, SANDBOX_TOOLS } from './sandbox';
import { callMcpTool, listMcpTools } from './mcp';
import { searchMemories, saveSemantic, saveSkill } from './memory';
import { embedText } from './model';
import {decrypt,modelSettings} from './config';
import { digest } from './permissions';
import { usableLearnedSkill,validateSkillInput } from './learned-skills';
import { executeIsolatedSkill } from './skill-execution';
import {publicSearchTool,searchPublicWeb,supportsPublicSearch} from './web-search';
import { stamp, type Agent, type Artifact, type CalendarItem, type McpConnection, type Memory, type Store, type Task, type ToolAction, type ToolResult } from './types';

const INTERNAL_TOOLS=[
  {name:'memory.search',description:'检索当前角色或公共记忆。参数 query。返回真实记忆及来源。'},
  {name:'memory.save',description:'保存本次任务已明确的事实或用户偏好。参数 content；kind默认semantic。保存Skill草稿时kind=procedural，并给name/description/script/language(python或javascript或shell)。'},
  {name:'calendar.list',description:'列出用户日程与提醒，无参数。'},
  {name:'calendar.create',description:'创建真实日程提醒，参数title、description、dueAt(带时区ISO时间)。到时在当前群里提醒。'},
  {name:'skill.run',description:'运行已审核或自动验证通过的Skill，须操作审批。参数skillId；自动技能还须input对象，按可复用技能清单的parameters填写新数据。返回计算结果；保存文件需另用file.write。'},
  {name:'artifact.read',description:'读取交接给当前角色的文件，参数artifactId。'},
];
export async function toolCatalog(store:Store,agent:Agent){
  const all=[...SANDBOX_TOOLS,...INTERNAL_TOOLS];
  const tools=all.filter(t=>agent.tools.includes(t.name)||t.name==='artifact.read');
  if(agent.tools.includes('browser.open')&&supportsPublicSearch(await modelSettings(store,agent.ownerId)))tools.push(publicSearchTool);
  const connections=(await store.list<McpConnection>('mcp',agent.ownerId)).filter(c=>c.enabled);
  for(const connection of connections){
    if(!agent.tools.includes('mcp.*')&&!agent.tools.some(n=>n.startsWith('mcp.'+connection.id+'.')))continue;
    try{
      const list=await listMcpTools(await privateConnection(connection));
      for(const tool of list)if(connection.allowedTools.includes(tool.name)&&(agent.tools.includes('mcp.*')||agent.tools.includes(`mcp.${connection.id}.${tool.name}`)))tools.push({name:`mcp.${connection.id}.${tool.name}`,description:`${connection.name} / ${tool.description||tool.name} 参数JSON schema: ${JSON.stringify(tool.inputSchema)}`});
    }catch{tools.push({name:`mcp.${connection.id}.unavailable`,description:'该外部服务暂时无法连接，不可声称已调用成功。'});}
  }
  return tools;
}
export async function privateConnection(connection:McpConnection):Promise<McpConnection>{
  const encrypted=(connection as McpConnection&{encryptedHeaders?:string}).encryptedHeaders;
  return encrypted?{...connection,headers:JSON.parse(await decrypt(encrypted))}:connection;
}
export async function prepareAction(store:Store,task:Task,action:ToolAction):Promise<ToolAction>{
  if(action.name.startsWith('mcp.')){
    const [,id,...rest]=action.name.split('.');
    const connection=await store.get<McpConnection>('mcp',id,task.ownerId);
    if(!connection?.enabled||!connection.allowedTools.includes(rest.join('.')))throw new Error('MCP 工具未启用');
    return {...action,args:{...action.args,__roostConnection:mcpConfigurationHash(connection),__roostEndpoint:connection.url}};
  }
  if(action.name!=='skill.run')return action;
  const skill=await store.get<Memory>('memory',String(action.args.skillId),task.ownerId);
  if(!skill?.skill?.approved||skill.archived||skill.agentId&&skill.agentId!==action.agentId)throw new Error('Skill 未审阅或不属于当前角色');
  if(skill.skill.learned||skill.skill.runtime){
    if(!await usableLearnedSkill(store,skill))throw new Error('自动技能版本尚未通过验证或已变化');
    const input=validateSkillInput(skill.skill.parameters!,action.args.input);
    return {...action,args:{skillId:skill.id,name:skill.skill.name,script:skill.skill.script,language:'javascript',runtime:'isolated-json-v1',scriptHash:digest(skill.skill.script),versionHash:skill.skill.learned!.versionHash,input}};
  }
  return {...action,args:{skillId:skill.id,name:skill.skill.name,script:skill.skill.script,language:skill.skill.language,scriptHash:digest(skill.skill.script)}};
}
function mcpConfigurationHash(connection:McpConnection){
  return digest({url:connection.url,headers:connection.headers,encryptedHeaders:(connection as McpConnection&{encryptedHeaders?:string}).encryptedHeaders,allowedTools:connection.allowedTools});
}
export async function executeTool(store:Store,task:Task,action:ToolAction):Promise<ToolResult>{
  const a=action.args;
  if(action.name===publicSearchTool.name)return searchPublicWeb(store,task,action);
  if(action.name==='memory.search'){
    const input=z.object({query:z.string().min(1).max(4000)}).parse(a);
    let vector:{}={};try{vector=await embedText(store,task.ownerId,input.query);}catch{ /* Explicit lexical fallback still returns stored facts only. */ }
    return {ok:true,output:await searchMemories(store,{ownerId:task.ownerId,agentId:action.agentId,query:input.query,...vector,limit:12})};
  }
  if(action.name==='memory.save'){
    if(a.kind==='procedural'){
      const input=z.object({name:z.string(),description:z.string(),script:z.string(),language:z.enum(['python','javascript','shell'])}).parse(a);
      const memory=await saveSkill(store,{...input,ownerId:task.ownerId,agentId:action.agentId,roomId:task.roomId,approved:false,sourceIds:[task.id]});
      return {ok:true,output:{id:memory.id,approved:false,message:'Skill 草稿已保存，审阅后才能运行'}};
    }
    const input=z.object({content:z.string().min(1).max(4000)}).parse(a);
    const vector=await embedText(store,task.ownerId,input.content);
    const memory=await saveSemantic(store,{ownerId:task.ownerId,agentId:action.agentId,roomId:task.roomId,content:input.content,sourceIds:[task.id],...vector});
    return {ok:true,output:{id:memory.id,content:memory.content}};
  }
  if(action.name==='calendar.list')return {ok:true,output:(await store.list<CalendarItem>('calendar',task.ownerId)).filter(e=>e.status==='scheduled')};
  if(action.name==='calendar.create'){
    // These checks run before any database mutation. A malformed proposal is a
    // definite rejection, not evidence that the reminder might have been made.
    const parsed=z.object({title:z.string().trim().min(1).max(200),description:z.string().max(4000).default(''),dueAt:z.iso.datetime({offset:true})}).safeParse({...a,description:a.description===null?'':a.description});
    if(!parsed.success)return {ok:false,uncertain:false,output:'尚未创建提醒：请提供有效标题、文字说明和包含时区的 ISO 时间。无效字段：'+[...new Set(parsed.error.issues.map(issue=>issue.path.join('.')))].join('、')};
    const input=parsed.data,dueAt=new Date(input.dueAt).getTime();
    if(!Number.isFinite(dueAt)||dueAt<=Date.now())return {ok:false,uncertain:false,output:'尚未创建提醒：提醒时间必须在未来'};
    const id='calendar-'+digest(action.id).slice(0,32);
    const item:CalendarItem={...stamp(task.ownerId,id),...input,roomId:task.roomId,agentId:action.agentId,status:'scheduled',taskId:task.id};
    const saved=await store.mutate<CalendarItem>('calendar',id,task.ownerId,old=>old??item);
    return {ok:true,output:saved};
  }
  if(action.name==='artifact.read'){
    const artifact=await store.get<Artifact>('artifact',String(a.artifactId),task.ownerId);
    const ids=task.stack.at(-1)?.input?.artifactIds??[];
    if(!artifact||!ids.includes(artifact.id))throw new Error('该文件未交付给当前任务');
    return executeSandboxTool({ownerId:task.ownerId,agentId:artifact.agentId,taskId:task.id,actionId:action.id,name:'file.read',args:{path:artifact.path}});
  }
  if(action.name==='skill.run'){
    const memory=await store.get<Memory>('memory',String(a.skillId),task.ownerId);
    if(!memory?.skill?.approved||memory.archived||memory.agentId&&memory.agentId!==action.agentId||digest(memory.skill.script)!==a.scriptHash)throw new Error('Skill 内容或批准状态变化，请重新审批');
    if(memory.skill.learned||memory.skill.runtime){
      if(!await usableLearnedSkill(store,memory)||a.versionHash!==memory.skill.learned!.versionHash||a.runtime!=='isolated-json-v1')throw new Error('自动技能验证版本变化，请重新检查');
      const result=await executeIsolatedSkill(memory.skill.script,validateSkillInput(memory.skill.parameters!,a.input));
      if(result.ok)await store.mutate<Memory>('memory',memory.id,task.ownerId,current=>current?{...current,accessCount:current.accessCount+1,lastAccessedAt:new Date().toISOString()}:null);
      return {ok:result.ok,uncertain:false,output:result.ok?result.output:result.error??'技能执行失败'};
    }
    const ext={python:'py',javascript:'mjs',shell:'sh'}[memory.skill.language];
    const path=`.roost/skills/${digest(memory.id).slice(0,20)}.${ext}`;
    const written=await executeSandboxTool({ownerId:task.ownerId,agentId:action.agentId,taskId:task.id,actionId:action.id+'-write',name:'file.write',args:{path,content:memory.skill.script}});
    if(!written.ok)return written;
    const command={python:'python3',javascript:'node',shell:'sh'}[memory.skill.language]+' '+path;
    return executeSandboxTool({ownerId:task.ownerId,agentId:action.agentId,taskId:task.id,actionId:action.id+'-run',name:'shell.exec',args:{command,timeoutMs:60000}});
  }
  if(action.name.startsWith('mcp.')){
    const [,id,...rest]=action.name.split('.');const connection=await store.get<McpConnection>('mcp',id,task.ownerId);
    if(!connection?.enabled)throw new Error('MCP 连接未启用');
    if(a.__roostConnection!==mcpConfigurationHash(connection))return {ok:false,output:'MCP 连接配置已变化，此前审批不能用于新地址或凭据。请重新发起动作并审批。'};
    const {__roostConnection:binding,__roostEndpoint:endpoint,...toolArgs}=a;
    return callMcpTool(await privateConnection(connection),rest.join('.'),toolArgs);
  }
  if(!SANDBOX_TOOLS.some(t=>t.name===action.name))throw new Error('未知工具');
  const result=await executeSandboxTool({ownerId:task.ownerId,agentId:action.agentId,taskId:task.id,actionId:action.id,name:action.name,args:a});
  if(result.ok&&['file.write','browser.screenshot'].includes(action.name)){
    const output=result.output as Record<string,unknown>;
    if(typeof output?.path==='string'){
      const artifact:Artifact={...stamp(task.ownerId,'artifact-'+digest(action.id).slice(0,32)),agentId:action.agentId,taskId:task.id,path:output.path,
        name:String(output.name||output.path.split('/').at(-1)),mimeType:String(output.mimeType||'text/plain'),size:Number(output.size)||0};
      await store.put('artifact',artifact);result.artifactIds=[artifact.id];
    }
  }
  return result;
}
