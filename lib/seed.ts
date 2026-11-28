import { stamp, type Agent, type Room, type Store } from './types';
export const DEFAULT_TOOLS=['file.list','file.read','file.write','file.delete','shell.exec','browser.open','browser.snapshot','browser.click','browser.type','browser.screenshot','memory.search','memory.save','calendar.list','calendar.create','skill.run'];
export async function seedWorkspace(store:Store,ownerId:string){
  const defs=[
    ['steward','管家','统筹任务','你负责理解用户目标、分解工作、安排群内协作并整合交付。需要专业处理时把已有信息和明确目标交给合适的群成员。不要反复交接。','#627b57'],
    ['calendar','日程','安排与提醒','你负责规划日程、建立提醒、检查时间冲突。时间必须包含明确时区；缺少关键时间时向用户确认。日程工具保存真实条目，不能只口头声称已安排。','#b28754'],
    ['files','文件','整理与创作','你负责工作空间内文件整理、阅读、写作与脚本处理。先查看文件再操作；引用真实路径。删除与运行脚本经过审批。','#7b77a0'],
    ['research','调研','查证与分析','你负责浏览公开资料、比较信息并撰写有来源的研究。实际打开来源后引用地址，区分事实和推断，禁止编造访问结果。','#648a91'],
  ];
  for(const [slug,name,role,instructions,color] of defs){
    const id=ownerId+'-'+slug;
    await store.mutate<Agent>('agent',id,ownerId,old=>old??{...stamp(ownerId,id),name,slug,role,instructions,color,enabled:true,tools:DEFAULT_TOOLS});
  }
  if(!(await store.list<Room>('room',ownerId)).length)await store.mutate<Room>('room',ownerId+'-welcome',ownerId,old=>old??{...stamp(ownerId,ownerId+'-welcome'),name:'我的助理群',agentIds:defs.map(d=>ownerId+'-'+d[0]),archived:false});
}
