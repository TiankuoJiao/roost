import { afterEach,beforeEach,expect,it,vi } from 'vitest';
import { createStore } from '../lib/store';
import { stamp,type Store,type Task,type McpConnection } from '../lib/types';
import { prepareAction,executeTool } from '../lib/tools';
import { actionFingerprint } from '../lib/permissions';
import { finishTurn } from '../lib/router';
let store:Store;
const task={...stamp('u','t'),roomId:'r',stack:[{agentId:'a',assignment:'test'}]} as Task;
const connection:McpConnection={...stamp('u','service'),name:'test',url:'https://example.com/mcp',enabled:true,allowedTools:['send']};
beforeEach(async()=>{store=await createStore({dataDir:'memory://'});await store.put('mcp',connection);});
afterEach(async()=>store.close());
it('已批准的外部工具不能在修改连接地址后使用旧审批',async()=>{
  const action=await prepareAction(store,task,{id:'a1',agentId:'a',name:'mcp.service.send',args:{message:'test'}});
  await store.put('mcp',{...connection,url:'https://changed.example.com/mcp'});
  const result=await executeTool(store,task,action);expect(result.ok).toBe(false);expect(result.output).toContain('配置已变化');
  const fresh=await prepareAction(store,task,{...action,id:'a2'});expect(actionFingerprint(task,fresh)).not.toBe(actionFingerprint(task,action));
});
it('模型不能伪造连接绑定，服务端覆盖为真实配置',async()=>{
  const action=await prepareAction(store,task,{id:'a1',agentId:'a',name:'mcp.service.send',args:{__roostConnection:'forged'}});
  expect(action.args.__roostConnection).not.toBe('forged');expect(action.args.__roostEndpoint).toBe(connection.url);
});
it('子角色交回的真实文件加入父角色输入，后续任务不继承该访问权',()=>{
  const child={...task,stack:[{agentId:'a',assignment:'汇总'},{agentId:'b',assignment:'写文件'}]};
  const resumed=finishTurn(child,'文件已实际写入',['artifact-1']);
  expect(resumed.stack).toHaveLength(1);expect(resumed.stack[0].agentId).toBe('a');
  expect(resumed.stack[0].input?.artifactIds).toEqual(['artifact-1']);
  expect(task.stack[0].input).toBeUndefined();
});
