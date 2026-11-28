import { Inngest } from 'inngest';
export const inngest=new Inngest({id:'roost',baseUrl:process.env.INNGEST_BASE_URL,eventKey:process.env.INNGEST_EVENT_KEY,isDev:process.env.INNGEST_DEV==='1'});
