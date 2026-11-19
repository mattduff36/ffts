import { describe,it,expect,vi } from 'vitest';
const fixtures=vi.hoisted(()=>({
  query:async(sql:string)=>{
    const versions=[{quote_thread_id:'thread',base_quote_reference:'100-JC',quote_reference:'100-JC-REV1'},{quote_thread_id:'thread',base_quote_reference:'100-JC',quote_reference:'100-JC-REV2'}];
    if(sql.startsWith('SELECT q.*')) return {rows:[{...versions[1],id:'latest',total:1000,created_at:'2026-11-01'}]};
    if(sql.startsWith('SELECT quote_thread_id'))return {rows:versions};
    if(sql.includes(' AS entry')) return {rows:['split','old-version-only'].map(id=>({entry:{id,day_of_week:1,daily_total:8,timesheet:{id:'ts-'+id,status:'approved',week_ending:'2026-11-22',user_id:'employee',profile:{id:'employee',full_name:'Example employee',employee_id:'E1'}}}}))};
    if(sql.startsWith('SELECT timesheet_entry_id')) return {rows:[{timesheet_entry_id:'split',job_number:'100-JC',display_order:0},{timesheet_entry_id:'split',job_number:'100-JC-REV1',display_order:1},{timesheet_entry_id:'old-version-only',job_number:'100-JC-REV1',display_order:0}]};
    return {rows:[]};
  },
}));
vi.mock('@/lib/server/job-finance-db',()=>({withFinanceDb:async(work:(db:unknown)=>unknown)=>work({query:fixtures.query})}));
import { loadJobFinanceSources } from '@/lib/server/job-finance';
describe('job finance labour source mapping',()=>{
  it('retains older revision references and sums aliases of the same job without losing hours',async()=>{
    const sources=await loadJobFinanceSources();expect(sources.labour).toHaveLength(2);expect(sources.labour.reduce((sum,l)=>sum+l.hours,0)).toBe(16);expect(sources.labour.find(l=>l.split)?.hours).toBe(8);
  });
});
