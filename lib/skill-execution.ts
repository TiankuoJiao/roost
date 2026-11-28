export interface SkillExecutionResult {ok:boolean;output:unknown;error?:string}
/** No agent workspace, browser session, credentials or expected test output is sent. */
export async function executeIsolatedSkill(script:string,input:Record<string,unknown>):Promise<SkillExecutionResult>{
  const endpoint=process.env.ROOST_SANDBOX_URL,token=process.env.ROOST_SANDBOX_TOKEN;
  if(!endpoint||!token)throw new Error('尚未配置技能验证执行服务');
  const url=new URL(endpoint);if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw new Error('技能执行服务地址无效');
  const response=await fetch(url.origin+'/skills/execute',{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:JSON.stringify({script,input,timeoutMs:10000}),signal:AbortSignal.timeout(30000),redirect:'error'});
  if([429,502,503,504].includes(response.status))throw new Error('技能验证执行服务暂不可用');
  const result=await response.json();
  if(!response.ok||typeof result.ok!=='boolean')throw new Error('技能执行服务未返回有效结果');
  return {ok:result.ok,output:result.output,error:typeof result.error==='string'?result.error:undefined};
}
