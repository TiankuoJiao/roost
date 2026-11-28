import { serve } from 'inngest/next';
import { inngest } from '../../../lib/inngest';
import { functions } from '../../../lib/workflows';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const {GET,POST,PUT}=serve({client:inngest,functions,servePath:(process.env.NEXT_PUBLIC_BASE_PATH||'')+'/api/inngest',streaming:true});
