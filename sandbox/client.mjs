// The broker writes a JSON request to docker exec stdin. No untrusted value is
// interpolated into shell commands or placed in process arguments.
import http from 'node:http';
import { readUtf8 } from './protocol.mjs';
const health=process.argv.includes('--health');
const raw=health?'':await readUtf8(process.stdin,1_700_000);
const response=await new Promise((resolve,reject)=>{
  const request=http.request({hostname:'127.0.0.1',port:7777,path:health?'/health':'/execute',method:health?'GET':'POST',headers:{'content-type':'application/json','content-length':Buffer.byteLength(raw)}},incoming=>{
    readUtf8(incoming,2_000_000).then(resolve,reject);
  });
  request.setTimeout(75000,()=>request.destroy(new Error('Worker timed out')));request.on('error',reject);request.end(raw);
});
process.stdout.write(response);
