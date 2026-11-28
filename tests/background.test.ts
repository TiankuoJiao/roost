import { beforeEach,afterEach,it,expect } from 'vitest';
import { createStore } from '../lib/store';
import { seedWorkspace } from '../lib/seed';
import { deliverReminder } from '../lib/background';
import { enqueue,dispatchOutbox,type Outbox } from '../lib/outbox';
import { stamp,type Store,type CalendarItem,type Message } from '../lib/types';
let store:Store;
beforeEach(async()=>{store=await createStore({dataDir:'memory://'});await seedWorkspace(store,'u');});
afterEach(async()=>store.close());
it('日程到期产生持久群消息，重复投递不重复提醒',async()=>{
  const item:CalendarItem={...stamp('u','meeting'),roomId:'u-welcome',agentId:'u-calendar',title:'开会',description:'准备资料',dueAt:'2020-01-01T00:00:00Z',status:'scheduled'};
  await store.put('calendar',item);expect((await deliverReminder(store,'u',item.id)).delivered).toBe(true);
  expect((await deliverReminder(store,'u',item.id)).delivered).toBe(false);
  expect((await store.list<Message>('message','u')).filter(m=>m.id==='meeting-reminder')).toHaveLength(1);
});
it('未到时间不会提前提醒，其他用户不能触发',async()=>{
  await store.put('calendar',{...stamp('u','later'),roomId:'u-welcome',agentId:'u-calendar',title:'开会',description:'',dueAt:'2099-01-01T00:00:00Z',status:'scheduled'});
  expect((await deliverReminder(store,'u','later')).delivered).toBe(false);expect((await deliverReminder(store,'other','later')).delivered).toBe(false);
});
it('事件发送失败保留并重试，同编号只保存一次',async()=>{
  await enqueue(store,'u','event1','test',{ok:true});await enqueue(store,'u','event1','test',{ok:true});
  await dispatchOutbox(store,'u',async()=>{throw new Error('disconnected');});expect((await store.get<Outbox>('outbox','event1','u'))?.state).toBe('pending');
  let count=0;await dispatchOutbox(store,'u',async()=>{count++;return {ids:['event1']};});await dispatchOutbox(store,'u',async()=>{count++;return {ids:['event1']};});
  expect(count).toBe(1);expect((await store.list<Outbox>('outbox','u'))).toHaveLength(1);
});
it('两个用户可并发发送各自队列，不会互相争用 outbox 租约',async()=>{
  await enqueue(store,'u','u-event','test',{owner:'u'});await enqueue(store,'other','other-event','test',{owner:'other'});
  const seen:string[]=[];
  const send=async(event:{id:string})=>{seen.push(event.id);return {ids:[event.id]};};
  expect(await Promise.all([dispatchOutbox(store,'u',send),dispatchOutbox(store,'other',send)])).toEqual([1,1]);
  expect(seen.sort()).toEqual(['other-event','u-event']);
});
