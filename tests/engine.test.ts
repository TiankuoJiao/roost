import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import { createStore } from '../lib/store';
import { advanceTask } from '../lib/engine';
import { leaseIdentity } from '../lib/coordination';
import { seedWorkspace } from '../lib/seed';
import { decideApproval } from '../lib/permissions';
import { stamp, type ActionRecord, type Agent, type Entity, type Memory, type Message, type Room, type Store, type Task } from '../lib/types';
import type { Decision } from '../lib/model';
let store:Store;
const response=(overrides:Partial<Decision>):Decision=>({kind:'reply',message:'已完成',toolName:null,argsJson:null,targetAgentId:null,deliverable:null,wakeAt:null,...overrides});
let task:Task;
beforeEach(async()=>{store=await createStore({dataDir:'memory://'});await seedWorkspace(store,'u');task={...stamp('u','t'),roomId:'u-welcome',requestId:'q',prompt:'整理资料',status:'queued',stack:[{agentId:'u-files',assignment:'整理资料'}],turns:0,maxTurns:12,cancelRequested:false,evaluation:true};await store.put('task',task);});
afterEach(async()=>store.close());
describe('持久执行边界',()=>{
  it('回复核验未通过且没有安全补查方法时保存失败，不能记作任务完成',async()=>{
    const progress=await advanceTask(store,'u','t',{decide:async()=>({...response({message:'目前还不能确认已完成：未取得读取回执'}),completionRejected:'未取得读取回执'})});
    expect(progress.status).toBe('failed');
    const saved=await store.get<Task>('task','t','u');
    expect(saved?.error).toContain('未取得读取回执');
    expect((await store.list<any>('trace','u')).some(event=>event.type==='completed')).toBe(false);
    expect((await store.list<Message>('message','u')).some(message=>message.content.includes('不能确认'))).toBe(true);
  });
  it('决策依据本任务按时间排列的真实动作记录，不借用同群其他任务的工具结果',async()=>{
    const make=(id:string,taskId:string,at:string,state:ActionRecord['state'],ok:boolean):ActionRecord=>({
      ...stamp('u',id),createdAt:at,updatedAt:at,taskId,state,
      action:{id,agentId:'u-files',name:'file.list',args:{path:'.'}},result:{ok,output:[]},
    });
    await store.put('action',make('read-after','t','2026-01-01T00:02:00Z','completed',true));
    await store.put('action',make('read-before','t','2026-01-01T00:01:00Z','completed',false));
    await store.put('action',make('old-group-task','other-task','2026-01-01T00:00:00Z','completed',true));
    let records:ActionRecord[]=[];
    await advanceTask(store,'u','t',{decide:async context=>{records=context.actions??[];return response({message:'根据当前任务实际结果回答'});}});
    expect(records?.map(record=>record.id)).toEqual(['read-before','read-after']);
    expect(records[0].result?.ok).toBe(false);
    expect(records[1].result?.ok).toBe(true);
  });
  it('删除先停在审批，批准后执行一次，完成动作重入不会重复',async()=>{
    let calls=0;
    const deps={decide:async()=>response({kind:'tool',message:'准备删除指定测试文件',toolName:'file.delete',argsJson:'{"path":"old.txt"}'}),execute:async()=>{calls++;return {ok:true,output:'deleted'};}};
    const waiting=await advanceTask(store,'u','t',deps);expect(waiting.status).toBe('waiting_approval');expect(calls).toBe(0);
    await decideApproval(store,'u',waiting.approvalId!,'approve','once');
    await advanceTask(store,'u','t',deps);expect(calls).toBe(1);
    const done=await store.get<Task>('task','t','u');
    const record=(await store.list<ActionRecord>('action','u'))[0];
    await store.put('task',{...done!,pendingAction:record.action});
    await advanceTask(store,'u','t',deps);expect(calls).toBe(1);
  });
  it('写操作已开始但无结果时不自动重放',async()=>{
    const action={id:'t-action-1',agentId:'u-files',name:'file.write',args:{path:'x.txt',content:'hello'}};
    await store.put('task',{...task,status:'running',pendingAction:action});
    await store.put('action',{...stamp('u',action.id),taskId:'t',action,state:'started'} as ActionRecord);
    let calls=0;const result=await advanceTask(store,'u','t',{execute:async()=>{calls++;return {ok:true,output:'bad'};}});
    expect(result.status).toBe('uncertain');expect(calls).toBe(0);
  });
  it('已完成任务重入不再次调用模型',async()=>{
    await store.put('task',{...task,status:'completed',result:'完成'});
    await advanceTask(store,'u','t',{decide:async()=>{throw new Error('不能调用');}});
    expect((await store.get<Task>('task','t','u'))?.result).toBe('完成');
  });
  it('取消后不再执行工具',async()=>{
    await store.put('task',{...task,cancelRequested:true});let calls=0;
    const result=await advanceTask(store,'u','t',{decide:async()=>{calls++;return response({});}});
    expect(result.status).toBe('cancelled');expect(calls).toBe(0);
  });
  it('定时唤醒后给模型明确的等待完成回执，避免再次等待过去的时间',async()=>{
    await store.put('task',{...task,status:'waiting_time',wakeAt:'2020-01-01T00:00:00.000Z',turns:1});
    let sawWakeReceipt=false;
    const result=await advanceTask(store,'u','t',{decide:async context=>{
      sawWakeReceipt=context.messages.some(message=>message.role==='tool'&&message.content.includes('等待已结束')&&message.content.includes('2020-01-01'));
      return response({message:'现在继续后续任务'});
    }});
    expect(sawWakeReceipt).toBe(true);expect(result.status).toBe('completed');
  });
  it('等待完成回执的崩溃恢复保持幂等',async()=>{
    const checkpoint={...task,status:'waiting_time' as const,wakeAt:'2020-01-01T00:00:00.000Z',turns:1};
    await store.put('task',checkpoint);
    await advanceTask(store,'u','t',{decide:async()=>response({message:'已继续'})});
    await store.put('task',checkpoint);
    await advanceTask(store,'u','t',{decide:async()=>response({message:'已继续'})});
    expect((await store.list<Message>('message','u')).filter(message=>message.content.includes('等待已结束'))).toHaveLength(1);
    expect((await store.list<Memory>('memory','u')).filter(memory=>memory.sourceIds.includes('t-wait-completed-1'))).toHaveLength(1);
  });
  it('模型再次提出过去时间时返回纠正反馈，下一轮可继续',async()=>{
    const progress=await advanceTask(store,'u','t',{decide:async()=>response({kind:'wait',wakeAt:'2020-01-01T00:00:00.000Z'})});
    expect(progress.status).toBe('running');
    let corrected=false;await advanceTask(store,'u','t',{decide:async context=>{corrected=context.messages.some(message=>message.role==='tool'&&message.content.includes('已过去'));return response({message:'按已到时间继续'});}});
    expect(corrected).toBe(true);expect((await store.get<Task>('task','t','u'))?.status).toBe('completed');
  });
  it('拒绝交给已持有回合的角色并保存可见原因',async()=>{
    const result=await advanceTask(store,'u','t',{decide:async()=>response({kind:'handoff',targetAgentId:'u-files',deliverable:{summary:'请继续处理当前文件整理任务',artifactIds:[],facts:[]}})});
    expect(result.status).toBe('running');
    const traces=await store.list<any>('trace','u');expect(traces.some(t=>t.type==='handoff'&&t.data.accepted===false)).toBe(true);
  });
  it('租约过期后接管将正在进行的写动作标为待核对，旧回执不能覆盖',async()=>{
    let started!:()=>void,finish!:(value:{ok:boolean;output:string})=>void;
    const entered=new Promise<void>(resolve=>{started=resolve;});
    const pending=new Promise<{ok:boolean;output:string}>(resolve=>{finish=resolve;});let calls=0;
    const first=advanceTask(store,'u','t',{decide:async()=>response({kind:'tool',toolName:'file.write',argsJson:'{"path":"x.txt","content":"hello"}'}),execute:async()=>{calls++;started();return pending;}});
    await entered;
    await store.mutate<Entity&{expiresAt:number}>('settings',leaseIdentity('u','task-t'),'u',old=>old&&({...old,expiresAt:0}));
    const next=await advanceTask(store,'u','t',{execute:async()=>{calls++;return {ok:true,output:'duplicate'};}});
    expect(next.status).toBe('uncertain');finish({ok:true,output:'late result'});await first;
    expect(calls).toBe(1);expect((await store.get<Task>('task','t','u'))?.status).toBe('uncertain');
    expect((await store.list<ActionRecord>('action','u'))[0].state).toBe('uncertain');
  });
  it('租约接管后旧模型输出不能覆盖新执行者的结果',async()=>{
    let started!:()=>void,finish!:(value:Decision)=>void;
    const entered=new Promise<void>(resolve=>{started=resolve;});const delayed=new Promise<Decision>(resolve=>{finish=resolve;});
    const first=advanceTask(store,'u','t',{decide:async()=>{started();return delayed;}});await entered;
    await store.mutate<Entity&{expiresAt:number}>('settings',leaseIdentity('u','task-t'),'u',old=>old&&({...old,expiresAt:0}));
    await advanceTask(store,'u','t',{decide:async()=>response({message:'接管后的有效结果'})});
    finish(response({message:'过期执行者的输出'}));await first;
    expect((await store.get<Task>('task','t','u'))?.result).toBe('接管后的有效结果');
  });
  it.each(['removed-tool','removed-member','archived-room'])('等待审批后配置变化 %s 不再执行',async change=>{
    const waiting=await advanceTask(store,'u','t',{decide:async()=>response({kind:'tool',toolName:'file.delete',argsJson:'{"path":"old.txt"}'})});
    await decideApproval(store,'u',waiting.approvalId!,'approve','once');
    if(change==='removed-tool')await store.mutate<Agent>('agent','u-files','u',old=>old&&({...old,tools:old.tools.filter(name=>name!=='file.delete')}));
    else await store.mutate<Room>('room','u-welcome','u',old=>old&&({...old,archived:change==='archived-room',agentIds:change==='removed-member'?old.agentIds.filter(id=>id!=='u-files'):old.agentIds}));
    let calls=0;await expect(advanceTask(store,'u','t',{execute:async()=>{calls++;return {ok:true,output:'deleted'};}})).rejects.toThrow();
    expect(calls).toBe(0);
  });
  it.each(['started','completed'] as const)('读取动作后并发出现 %s 记录，本执行者未取得 claim 时不调用工具',async state=>{
    const action={id:'t-action-1',agentId:'u-files',name:'file.write',args:{path:'x.txt',content:'hello'}};
    await store.put('task',{...task,status:'running',pendingAction:action});
    let read!:()=>void,resume!:()=>void;
    const afterRead=new Promise<void>(resolve=>{read=resolve;}),continueRead=new Promise<void>(resolve=>{resume=resolve;});
    const original=store.withGuard!.bind(store);let paused=false;
    store.withGuard=guard=>{
      const view=original(guard),get=view.get.bind(view);
      view.get=async <T extends Entity>(kind:Parameters<Store['get']>[0],id:string,owner:string):Promise<T|null>=>{
        const value=await get<T>(kind,id,owner);
        if(kind==='action'&&id===action.id&&!paused){paused=true;read();await continueRead;}
        return value;
      };
      return view;
    };
    let calls=0;const run=advanceTask(store,'u','t',{execute:async()=>{calls++;return {ok:true,output:'duplicate'};}});
    await afterRead;
    await store.put<ActionRecord>('action',{...stamp('u',action.id),taskId:'t',action,state,claimToken:'another-claim',result:state==='completed'?{ok:true,output:'already done'}:undefined});
    resume();const result=await run;
    expect(calls).toBe(0);expect(result.status).toBe(state==='started'?'uncertain':'running');
  });
});
