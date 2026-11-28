import {generateText,Output} from 'ai';
import {z} from 'zod';
import {afterEach,expect,it,vi} from 'vitest';
import {chatModel} from '../lib/model-provider';

afterEach(()=>vi.unstubAllGlobals());
it.each([
  ['https://api.openai.com/v1','gpt-6.2-sol',true],
  ['https://api.openai.com/v1/','gpt-6.2-astra-2026-11-01',true],
  ['https://api.openai.com/v1','gpt-4.1',false],
  ['https://model.example.test/v1','gpt-6.2-sol',false],
])('sends structured chat requests using the configured host and model protocol',async(baseUrl,model,native)=>{
  const http=vi.fn(async(url,options)=>{
    expect(String(url)).toBe(baseUrl.replace(/\/$/,'')+'/chat/completions');
    const body=JSON.parse(options.body);
    expect(body.model).toBe(model);
    expect(body.response_format.type).toBe('json_schema');
    if(native){
      expect(body).toMatchObject({max_completion_tokens:2000,reasoning_effort:'low'});
      expect(body.max_tokens).toBeUndefined();
      expect(body.messages[0].role).toBe('developer');
    }else{
      expect(body.max_tokens).toBe(2000);
      expect(body.max_completion_tokens).toBeUndefined();
      expect(body.reasoning_effort).toBeUndefined();
    }
    return Response.json({id:'test',object:'chat.completion',created:1,model,choices:[
      {index:0,message:{role:'assistant',content:'{"ready":true}'},finish_reason:'stop'},
    ]});
  });
  vi.stubGlobal('fetch',http);
  const settings={baseUrl,model:'gpt-4.1',apiKey:'unit-test',embeddingModel:'embedding'};
  const reply=await generateText({model:chatModel(settings,model),system:'Return a decision',prompt:'Ready?',
    providerOptions:{openaiCompatible:{strictJsonSchema:true}},output:Output.object({schema:z.object({ready:z.boolean()})}),maxOutputTokens:2000,maxRetries:0});
  expect(reply.output).toEqual({ready:true});
  expect(http).toHaveBeenCalledTimes(1);
});
