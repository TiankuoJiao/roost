import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import { createStore } from '../lib/store';
import { authorizeAction, decideApproval, revokeGrant, actionRisk } from '../lib/permissions';
import { stamp, type Store, type Task, type ToolAction, type Grant } from '../lib/types';
let store:Store;
const task:Task={...stamp('u','t'),roomId:'r',requestId:'req',prompt:'整理文件',status:'running',stack:[{agentId:'a',assignment:'整理文件'}],turns:0,maxTurns:32,cancelRequested:false,evaluation:false};
const action:ToolAction={id:'action1',agentId:'a',name:'file.delete',args:{path:'/workspace/old.txt'}};
beforeEach(async()=>{store=await createStore({dataDir:'memory://'});});
afterEach(async()=>{await store.close();});
describe('动作授权',()=>{
  it('读取允许，删除/发送/shell/浏览器点击必须审批',()=>{
    expect(actionRisk('file.read',{})).toBeNull();
    for(const name of ['file.delete','message.send','shell.exec','browser.click','mcp.external.write'])expect(actionRisk(name,{})).toBeTruthy();
  });
  it('重复申请复用同一审批且不执行动作',async()=>{
    const first=await authorizeAction(store,task,action);
    const again=await authorizeAction(store,task,action);
    expect(first.allowed).toBe(false); expect(again.approval?.id).toBe(first.approval?.id);
  });
  it('一次授权只匹配同一个动作，重试相同动作允许但新动作不允许',async()=>{
    const x=await authorizeAction(store,task,action);
    await decideApproval(store,'u',x.approval!.id,'approve','once');
    expect((await authorizeAction(store,task,action)).allowed).toBe(true);
    expect((await authorizeAction(store,task,{...action,id:'another'})).allowed).toBe(false);
  });
  it('本会话授权不泄漏到另一会话或另一目标',async()=>{
    const x=await authorizeAction(store,task,action);
    await decideApproval(store,'u',x.approval!.id,'approve','session');
    expect((await authorizeAction(store,task,{...action,id:'next'})).allowed).toBe(true);
    expect((await authorizeAction(store,{...task,roomId:'other'},{...action,id:'other'})).allowed).toBe(false);
    expect((await authorizeAction(store,task,{...action,id:'different',args:{path:'/workspace/important.txt'}})).allowed).toBe(false);
  });
  it('永久授权跨会话有效且可以撤销',async()=>{
    const x=await authorizeAction(store,task,action);
    await decideApproval(store,'u',x.approval!.id,'approve','permanent');
    expect((await authorizeAction(store,{...task,roomId:'other'},{...action,id:'next'})).allowed).toBe(true);
    const grants=await store.list<Grant>('grant','u');
    await revokeGrant(store,'u',grants[0].id);
    expect((await authorizeAction(store,task,{...action,id:'again'})).allowed).toBe(false);
  });
  it('他人不能审批；拒绝后不能通过重复审批更改决定',async()=>{
    const x=await authorizeAction(store,task,action);
    await expect(decideApproval(store,'other',x.approval!.id,'approve','once')).rejects.toThrow();
    await decideApproval(store,'u',x.approval!.id,'deny','once');
    await expect(decideApproval(store,'u',x.approval!.id,'approve','once')).rejects.toThrow();
    expect((await authorizeAction(store,task,action)).allowed).toBe(false);
  });
});
