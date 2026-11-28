export async function readUtf8(stream,maxBytes){
  const chunks=[];let size=0;
  for await(const chunk of stream){const bytes=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);size+=bytes.length;if(size>maxBytes)throw new Error('Transport payload too large');chunks.push(bytes);}
  return new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks));
}
