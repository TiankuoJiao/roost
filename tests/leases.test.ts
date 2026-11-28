import { beforeEach,afterEach,it,expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createStore } from '../lib/store';
import { leaseIdentity,withLease,type LeaseHandle } from '../lib/coordination';
import { stamp,type Entity,type Store } from '../lib/types';
let store:Store;
beforeEach(async()=>{store=await createStore({dataDir:'memory://'});});
afterEach(async()=>store.close());
it('两个用户的同名队列租约独立，不能共用全局实体编号',async()=>{
  const result=await withLease(store,'u','outbox',async()=>withLease(store,'other','outbox',async()=>true));
  expect(result).toBe(true);
});
it('过期执行者的数据库视图不能更新接管后记录，旧释放不能释放新租约',async()=>{
  let first!:LeaseHandle,releaseFirst!:()=>void,releaseSecond!:()=>void;
  let firstReady!:()=>void,secondReady!:()=>void;
  const readyA=new Promise<void>(r=>{firstReady=r;}),readyB=new Promise<void>(r=>{secondReady=r;});
  const waitA=new Promise<void>(r=>{releaseFirst=r;}),waitB=new Promise<void>(r=>{releaseSecond=r;});
  const oldRun=withLease(store,'u','job',async handle=>{first=handle;firstReady();await waitA;});await readyA;
  await store.mutate<Entity&{expiresAt:number}>('settings',leaseIdentity('u','job'),'u',row=>row&&({...row,expiresAt:0}));
  let newFence=0;
  const newRun=withLease(store,'u','job',async handle=>{newFence=handle.fence;await handle.store.put('settings',{...stamp('u','result'),value:'new'});secondReady();await waitB;});await readyB;
  expect(newFence).toBeGreaterThan(first.fence);
  await expect(first.store.put('settings',{...stamp('u','result'),value:'old'})).rejects.toMatchObject({name:'LeaseLostError'});
  await expect(first.store.remove('settings','result','u')).rejects.toMatchObject({name:'LeaseLostError'});
  releaseFirst();await oldRun;
  expect(await withLease(store,'u','job',async()=>true)).toBeNull();
  expect((await store.get<Entity&{value:string}>('settings','result','u'))?.value).toBe('new');
  releaseSecond();await newRun;
});
it('租约只允许同一用户写入，释放后保留的视图不可再写',async()=>{
  let view!:Store;
  await withLease(store,'u','job',async handle=>{
    view=handle.store;
    await expect(view.put('settings',stamp('other','foreign'))).rejects.toMatchObject({name:'LeaseLostError'});
    await view.put('settings',stamp('u','own'));
  });
  await expect(view.mutate('settings','own','u',old=>old)).rejects.toMatchObject({name:'LeaseLostError'});
});
it.skipIf(!process.env.ROOST_TEST_DATABASE_URL)('两个独立 PostgreSQL 连接执行租约接管时旧写入被拒绝',async()=>{
  const a=await createStore({databaseUrl:process.env.ROOST_TEST_DATABASE_URL}),b=await createStore({databaseUrl:process.env.ROOST_TEST_DATABASE_URL});
  const owner='lease-test-'+randomUUID(),key=owner+'-job',resultId=owner+'-result';
  let releaseA!:()=>void,readyA!:()=>void,old!:LeaseHandle;
  const hold=new Promise<void>(resolve=>{releaseA=resolve;}),ready=new Promise<void>(resolve=>{readyA=resolve;});
  const running=withLease(a,owner,key,async handle=>{old=handle;readyA();await hold;});
  try{
    await ready;
    await b.mutate<Entity&{expiresAt:number}>('settings',leaseIdentity(owner,key),owner,row=>row&&({...row,expiresAt:0}));
    await withLease(b,owner,key,async handle=>{
      await handle.store.put('settings',{...stamp(owner,resultId),value:'new connection'});
      await expect(old.store.put('settings',{...stamp(owner,resultId),value:'stale connection'})).rejects.toMatchObject({name:'LeaseLostError'});
    });
    expect((await b.get<Entity&{value:string}>('settings',resultId,owner))?.value).toBe('new connection');
  }finally{
    releaseA();await running;
    await b.remove('settings',resultId,owner);await b.remove('settings',leaseIdentity(owner,key),owner);await a.close();await b.close();
  }
});
