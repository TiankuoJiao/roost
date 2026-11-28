import { getStore } from '../lib/store';
import { OWNER } from '../lib/config';
import { dispatchOutbox,enqueue } from '../lib/outbox';
import { queueSkillLearning } from '../lib/skill-learning';
import { syncWorkflows } from '../lib/workflow-sync';
import type { CalendarItem,Task } from '../lib/types';

const store=await getStore();let stopping=false,synced=false;
process.on('SIGTERM',()=>{stopping=true;});process.on('SIGINT',()=>{stopping=true;});
console.log('Roost durable event dispatcher started');
while(!stopping){
  try{
    if(!synced){await syncWorkflows();synced=true;console.log('Deployed workflow definitions registered');}
    const now=Date.now();
    for(const task of await store.list<Task>('task',OWNER))if(task.status==='queued'&&!task.cancelRequested)await enqueue(store,OWNER,task.id+'-requested','roost/task.requested',{ownerId:OWNER,taskId:task.id,roomId:task.roomId});
    for(const task of await store.list<Task>('task',OWNER))if(task.status==='completed'&&task.learnSkills===true&&!task.evaluation)await queueSkillLearning(store,task);
    for(const item of await store.list<CalendarItem>('calendar',OWNER))if(item.status==='scheduled'&&new Date(item.dueAt).getTime()<=now)await enqueue(store,OWNER,item.id+'-due','roost/calendar.due',{ownerId:OWNER,id:item.id});
    await dispatchOutbox(store,OWNER);
  }catch(error){console.error('Dispatcher retry:',error instanceof Error?error.name:'error');}
  await new Promise(resolve=>setTimeout(resolve,2000));
}
await store.close();process.exit(0);
