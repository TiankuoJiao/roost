import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { getStore } from '../lib/store';
import { redisClient } from '../lib/coordination';
import { runContractEvaluation, type DetailedEvaluationResult } from '../lib/evaluation';

async function saveReport(result:DetailedEvaluationResult){
  const directory=path.resolve(process.env.ROOST_DATA_DIR||'.data','evaluations');
  await mkdir(directory,{recursive:true});const file=path.join(directory,result.id+'.json');
  await writeFile(file,JSON.stringify(result,null,2)+'\n',{encoding:'utf8',mode:0o600});return file;
}

async function liveViaApi():Promise<DetailedEvaluationResult> {
  const base=(process.env.ROOST_BASE_URL||'http://127.0.0.1:3100').replace(/\/$/,'');
  const url=new URL(base);
  if(!['https:','http:'].includes(url.protocol)||url.username||url.password)throw new Error('ROOST_BASE_URL 必须是无内嵌凭据的 HTTP(S) 地址');
  let cookie=process.env.ROOST_SESSION_COOKIE||'';
  if(!cookie&&process.env.ROOST_ACCESS_PASSWORD){
    const login=await fetch(base+'/api/auth',{method:'POST',headers:{'Content-Type':'application/json',Origin:url.origin},body:JSON.stringify({password:process.env.ROOST_ACCESS_PASSWORD}),signal:AbortSignal.timeout(15000),redirect:'error'});
    if(!login.ok)throw new Error('评测登录失败，请确认访问口令');
    cookie=login.headers.get('set-cookie')?.split(';')[0]??'';
  }
  if(!cookie&&process.env.ROOST_DEV_NO_AUTH!=='1')throw new Error('真实模型评测需要 ROOST_ACCESS_PASSWORD 或 ROOST_SESSION_COOKIE，也可以直接从网页评测页启动。');
  const headers:Record<string,string>={'Content-Type':'application/json',Origin:url.origin};if(cookie)headers.Cookie=cookie;
  const resumeIndex=process.argv.indexOf('--resume');const resumeId=resumeIndex>=0?process.argv[resumeIndex+1]:undefined;
  if(resumeIndex>=0&&(!resumeId||!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,150}$/.test(resumeId)))throw new Error('--resume 后需要已有评测编号');
  let value:any;
  if(resumeId)value={queued:true,id:resumeId};
  else {
    const response=await fetch(base+'/api/evaluations',{method:'POST',headers,body:JSON.stringify({mode:'live'}),signal:AbortSignal.timeout(180000),redirect:'error'});
    value=await response.json();if(!response.ok)throw new Error(typeof value.error==='string'?value.error:'无法启动真实模型评测');
  }
  if(value.mode==='live'&&Array.isArray(value.cases))return value as DetailedEvaluationResult;
  if(!value.queued||typeof value.id!=='string')throw new Error('服务器没有返回评测结果或持久任务编号');
  console.error(`正在跟进真实模型评测，编号 ${value.id}。${resumeId?'沿用已有任务，不重复提交。':'已提交后台执行。'}`);
  const timeout=Number(process.env.ROOST_EVAL_TIMEOUT_MS||1800000),end=Date.now()+timeout;
  let reported=-1;
  while(Date.now()<end){
    await new Promise(resolve=>setTimeout(resolve,2000));
    const current=await fetch(base+'/api/evaluations',{headers,signal:AbortSignal.timeout(15000),redirect:'error'});
    if(!current.ok)throw new Error('读取评测进度失败，后台任务可能仍在运行');
    const list=await current.json();
    const result=Array.isArray(list)?list.find(item=>item.id===value.id):null;
    if(result?.mode==='live'&&Array.isArray(result.cases)&&result.cases.length!==reported){
      reported=result.cases.length;await saveReport(result);
      const last=result.cases.at(-1);console.error(`实际进度 ${reported}/${result.total}，通过 ${result.passed}。${last?` ${last.id}: ${last.passed?'通过':last.detail}`:''}`);
    }
    if(result?.mode==='live'&&result.status!=='running'&&Array.isArray(result.cases)&&typeof result.total==='number'&&result.cases.length===result.total)return result;
  }
  throw new Error(`尚未取得完整评测结果，后台编号 ${value.id}；请在网页继续查看，不能把等待超时视作通过。`);
}

const live=process.argv.includes('--live');
let result:DetailedEvaluationResult;
if(live){result=await liveViaApi();}
else {
  const store=await getStore();
  try{result=await runContractEvaluation(store,process.env.ROOST_OWNER_ID||'personal');}
  finally{await store.close();await redisClient()?.quit().catch(()=>{});}
}
const file=await saveReport(result);
console.error(`${result.mode==='contract'?'工程行为评测，不是真实模型任务成绩':'真实模型任务评测'}：${result.passed}/${result.total}；记录 ${file}`);
console.log(JSON.stringify(result,null,2));
if(result.passed!==result.total)process.exitCode=1;
