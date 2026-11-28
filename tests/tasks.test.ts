import { beforeEach,afterEach,it,expect } from 'vitest';
import { createStore } from '../lib/store';
import { seedWorkspace } from '../lib/seed';
import { createTask,retryTask,reconcileTask } from '../lib/tasks';
import { stamp,type Store,type Task,type ActionRecord } from '../lib/types';
let store:Store;
beforeEach(async()=>{store=await createStore({dataDir:'memory://'});await seedWorkspace(store,'u');});
afterEach(async()=>store.close());
it('重复发送同requestId保持一个任务和一条用户消息',async()=>{
 const input={roomId:'u-welcome',content:'@文件 整理资料',requestId:'one'};
 const results=await Promise.all([createTask(store,'u',input),createTask(store,'u',input)]);
 expect(results[0].task.id).toBe(results[1].task.id);
 expect(await store.list('task','u')).toHaveLength(1);expect(await store.list('message','u')).toHaveLength(1);expect(await store.list('outbox','u')).toHaveLength(1);
 await expect(createTask(store,'u',{...input,content:'不同的请求'})).rejects.toThrow();
});
it('结果不明确不能通过普通重试重复执行',async()=>{
 const {task}=await createTask(store,'u',{roomId:'u-welcome',content:'写文件',requestId:'two'});
 const action={id:'a1',agentId:'u-files',name:'file.write',args:{path:'x',content:'y'}};
 await store.put('task',{...task,status:'uncertain',pendingAction:action});
 await store.put('action',{...stamp('u','a1'),taskId:task.id,action,state:'uncertain'} as ActionRecord);
 await expect(retryTask(store,'u',task.id)).rejects.toThrow(/核对/);
 await reconcileTask(store,'u',task.id,{ok:true,output:'我已确认文件写入成功'});
 const record=await store.get<ActionRecord>('action','a1','u');expect(record?.state).toBe('completed');expect(record?.result?.ok).toBe(true);
 expect((await store.get<Task>('task',task.id,'u'))?.status).toBe('queued');
});
