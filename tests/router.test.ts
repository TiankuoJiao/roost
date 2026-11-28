import { afterEach,beforeEach,expect,it } from 'vitest';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../lib/store';
import { seedWorkspace } from '../lib/seed';
import { createTask } from '../lib/tasks';
import { handoff } from '../lib/router';
import { stamp,type Agent,type Artifact,type Room,type Store,type Task } from '../lib/types';

let store:Store,task:Task,directory:string;
beforeEach(async()=>{
  directory=await mkdtemp(join(tmpdir(),'roost-handoff-'));
  store=await createStore({dataDir:directory});
  await seedWorkspace(store,'handoff-owner');
  task=(await createTask(store,'handoff-owner',{roomId:'handoff-owner-welcome',content:'@文件 整理已交付的文件',requestId:'handoff-test',evaluation:true,dispatch:false})).task;
});
afterEach(async()=>{await store.close();await rm(directory,{recursive:true,force:true});});

async function artifact(id:string,agentId:string,ownerId=task.ownerId){
  return store.put<Artifact>('artifact',{...stamp(ownerId,id),agentId,taskId:'prior-task',name:'private.txt',path:'private.txt',mimeType:'text/plain',size:12});
}
async function transfer(current:Task,ids:string[],extraArtifacts:Artifact[]=[]){
  const [room,agents,artifacts]=await Promise.all([
    store.get<Room>('room',current.roomId,current.ownerId),store.list<Agent>('agent',current.ownerId),store.list<Artifact>('artifact',current.ownerId),
  ]);
  return handoff(current,'handoff-owner-calendar',{summary:'请根据合法交付的文件继续处理',facts:[],artifactIds:ids},room!,agents,[...artifacts,...extraArtifacts]);
}

it('不能把同一用户另一角色的历史文件冒充为当前角色可交付的文件',async()=>{
  const privateFile=await artifact('unshared-research','handoff-owner-research');
  await store.close();store=await createStore({dataDir:directory});
  const persistedTask=(await store.get<Task>('task',task.id,task.ownerId))!;
  await expect(transfer(persistedTask,[privateFile.id])).rejects.toThrow(/未交付|无权/);
  expect((await store.get<Task>('task',task.id,task.ownerId))?.stack).toHaveLength(1);
});

it('当前角色自己创建的历史文件仍可明确交付',async()=>{
  const owned=await artifact('owned-history','handoff-owner-files');
  const next=await transfer(task,[owned.id]);
  expect(next.stack.at(-1)?.input?.artifactIds).toEqual([owned.id]);
  expect(task.stack).toHaveLength(1);
});

it('当前 frame 已合法收到的其他角色文件可以继续交付',async()=>{
  const received=await artifact('received-file','handoff-owner-research');
  const current=await store.put<Task>('task',{...task,stack:[{...task.stack[0],input:{summary:'已交付调研文件',facts:[],artifactIds:[received.id]}}]});
  const next=await transfer(current,[received.id]);
  expect(next.stack.at(-1)?.input?.artifactIds).toEqual([received.id]);
});

it('父 frame 持有的文件不会自动授权给未收到它的子角色',async()=>{
  const parentFile=await artifact('parent-only','handoff-owner-research');
  const current=await store.put<Task>('task',{...task,stack:[
    {agentId:'handoff-owner-steward',assignment:'汇总',input:{summary:'仅交付给管家',facts:[],artifactIds:[parentFile.id]}},
    {agentId:'handoff-owner-files',assignment:'处理自己工作区内的文件'},
  ]});
  await expect(transfer(current,[parentFile.id])).rejects.toThrow(/未交付|无权/);
});

it('继承列表里的不存在 ID 不能绕过真实交付物校验',async()=>{
  const current={...task,stack:[{...task.stack[0],input:{summary:'过期交付引用',facts:[],artifactIds:['missing-artifact']}}]};
  await expect(transfer(current,['missing-artifact'])).rejects.toThrow(/不存在/);
});

it('继承列表里的其他用户 ID 不能绕过归属校验',async()=>{
  const foreign=await artifact('foreign-artifact','handoff-owner-files','other-owner');
  const current={...task,stack:[{...task.stack[0],input:{summary:'非法跨用户引用',facts:[],artifactIds:[foreign.id]}}]};
  await expect(transfer(current,[foreign.id],[foreign])).rejects.toThrow(/不存在|不属于/);
});
