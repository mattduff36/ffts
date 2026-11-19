import { describe,it,expect,vi } from 'vitest';
import { NextRequest } from 'next/server';
const persist=vi.hoisted(()=>vi.fn());
vi.mock('@/lib/supabase/server',()=>({createClient:async()=>({auth:{getUser:async()=>({data:{user:{id:'viewer'}},error:null})}})}));
vi.mock('@/lib/supabase/admin',()=>({createAdminClient:()=>({})}));
vi.mock('@/lib/server/sensitive-module-access',()=>({requireSensitiveModuleAccess:async()=>null}));
vi.mock('@/lib/server/quote-sage-access',()=>({canManageQuoteSage:async()=>false}));
vi.mock('@/lib/utils/rbac',()=>({canEffectiveRoleUseModuleLevel:async()=>false}));
vi.mock('@/lib/server/quote-invoice-entry',()=>({persistQuoteInvoice:persist}));
vi.mock('@/lib/server/quote-workflow',()=>({appendQuoteTimelineEvent:vi.fn(),createQuoteNotification:vi.fn(),fetchQuoteBundle:vi.fn(),getQuoteInvoiceNotificationRecipientIds:vi.fn()}));
import { POST } from '@/app/api/quotes/[id]/invoices/route';
describe('invoice write permission',()=>{
  it('does not allow a Quotes viewer with an unlocked PIN to use privileged invoice persistence',async()=>{
    const response=await POST(new NextRequest('http://localhost/api/quotes/q/invoices',{method:'POST',body:'{}'}),{params:Promise.resolve({id:'q'})});expect(response.status).toBe(403);expect(persist).not.toHaveBeenCalled();
  });
});
