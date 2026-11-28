import { describe, expect, it } from 'vitest';
import { routeAgent, handoff, finishTurn } from '../lib/router';
import { stamp, type Agent, type Room, type Task } from '../lib/types';
const agents: Agent[] = ['管家','日程','文件','调研'].map((name,i)=>({...stamp('u',`a${i}`),name,slug:`agent-${i}`,role:name,instructions:'help',color:'green',enabled:true,tools:[]}));
const room: Room = {...stamp('u','room'),name:'工作',agentIds:agents.map(a=>a.id),archived:false};
const task: Task = {...stamp('u','task'),roomId:'room',requestId:'req',prompt:'帮我调研',status:'running',stack:[{agentId:'a0',assignment:'帮我调研'}],turns:0,maxTurns:32,cancelRequested:false,evaluation:false};
describe('群聊回合协议',()=>{
  it('中文名字和 slug 都能路由到群成员',()=>{
    expect(routeAgent('@调研 帮我比较方案',room,agents).id).toBe('a3');
    expect(routeAgent('@agent-2 整理文件',room,agents).id).toBe('a2');
  });
  it('未知或不在群里的角色不能执行',()=>{
    expect(()=>routeAgent('@别的角色 看资料',room,agents)).toThrow();
    expect(()=>routeAgent('@调研 看资料',{...room,agentIds:['a0']},agents)).toThrow();
  });
  it('未点名交给第一位启用的群成员',()=>expect(routeAgent('你好',room,agents).id).toBe('a0'));
  it('允许结构有效的交付物交接',()=>{
    const next=handoff(task,'a3',{summary:'请依据这个明确的调研目标进行分析',artifactIds:[],facts:['预算约束']},room,agents,[]);
    expect(next.stack.map(f=>f.agentId)).toEqual(['a0','a3']);
    expect(task.stack).toHaveLength(1);
  });
  it('拒绝回到仍然持有回合的角色',()=>{
    const child={...task,stack:[...task.stack,{agentId:'a3',assignment:'调研'}]};
    expect(()=>handoff(child,'a0',{summary:'请你接着处理这个任务',artifactIds:[],facts:[]},room,agents,[])).toThrow(/持有/);
  });
  it('交付物引用必须存在且属于本用户',()=>{
    expect(()=>handoff(task,'a3',{summary:'请读取这个文件再进行调研',artifactIds:['missing'],facts:[]},room,agents,[])).toThrow(/交付物/);
  });
  it('结束子任务由调度器归还回合，结束根任务才完成',()=>{
    const child={...task,stack:[...task.stack,{agentId:'a3',assignment:'调研'}]};
    expect(finishTurn(child,'完成调研').stack.map(f=>f.agentId)).toEqual(['a0']);
    expect(finishTurn(task,'结果').status).toBe('completed');
  });
});
