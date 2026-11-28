import { afterEach,beforeEach,expect,it } from 'vitest';
import { authenticate,issueSession,revokeSession,COOKIE,checkOrigin,publicError } from '../lib/auth';
import { createStore } from '../lib/store';
import { updateSettings } from '../lib/config';
import type { Store } from '../lib/types';
let store:Store;
beforeEach(async()=>{store=await createStore({dataDir:'memory://'});});
afterEach(async()=>store.close());
const request=(token:string)=>new Request('http://localhost/api/test',{headers:{cookie:COOKIE+'='+token}});
it('退出后即使复制旧 cookie 也不能继续使用',async()=>{
  const token=await issueSession(store);expect(await authenticate(request(token),store)).toBe('personal');
  await revokeSession(request(token),store);await expect(authenticate(request(token),store)).rejects.toMatchObject({status:401});
  const next=await issueSession(store);expect(await authenticate(request(next),store)).toBe('personal');
});
it('伪造签名和缺少 cookie 被拒绝',async()=>{
  const token=await issueSession(store);await expect(authenticate(request(token+'x'),store)).rejects.toMatchObject({status:401});
  await expect(authenticate(new Request('http://localhost'),store)).rejects.toMatchObject({status:401});
});
it('外站不能发起写请求',()=>{expect(()=>checkOrigin(new Request('http://localhost/api',{method:'POST',headers:{origin:'https://other.invalid'}}))).toThrow('来源');});
it('模型地址不接受可能泄漏到前端的凭据',async()=>{
  for(const baseUrl of ['https://user:secret@example.com/v1','https://example.com/v1?token=secret'])await expect(updateSettings(store,'personal',{baseUrl})).rejects.toThrow('专用字段');
});
it('错误消息保留任务编号，仍隐藏真实密钥',()=>{
  expect(publicError(new Error('task-123abc failed'))).toBe('task-123abc failed');
  expect(publicError(new Error('key sk-secret123 failed'))).toBe('key [已隐藏密钥] failed');
});
