const fs=require('fs'),vm=require('vm'),ts=require('typescript'),path=require('path'),assert=require('node:assert/strict'),root=path.resolve(__dirname,'..'),cache={};
function load(file,mocks={}){const full=path.resolve(root,file);if(!Object.keys(mocks).length&&cache[full])return cache[full];const exports={};if(!Object.keys(mocks).length)cache[full]=exports;const localRequire=n=>{if(n in mocks)return mocks[n];if(n.startsWith('next/'))return {};if(n.startsWith('@/'))return load(n.slice(2)+'.ts');if(n.startsWith('./')||n.startsWith('../')){const p=path.resolve(path.dirname(full),n);return load(path.relative(root,p+'.ts'))}return require(n)};vm.runInNewContext(ts.transpileModule(fs.readFileSync(full,'utf8').replaceAll('import.meta.url',JSON.stringify('file://'+full)),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,{exports,require:localRequire,process,console,Date,URL,Blob,Uint8Array,atob,btoa,setTimeout,clearTimeout});return exports}

const assignments = Array.from({length: 500}, (_, i) => ({
  id: 'a'+i, crew_id:'crew'+i, sub_call_id:'call', status:'confirmed'
}));
const crewId = 'crew499';
const queries = [];
let failNotes = false;
const admin = { from(table) {
  const filters = {};
  queries.push({table, filters});
  const query = {
    select(columns) { filters.columns = columns; return query; },
    eq(key,value) { filters[key] = value; return query; },
    in(key,values) { filters[key] = Array.from(values); return query; },
    order(){return query}, limit(){return query}, ilike(){return query}, range(){return query},
    then(resolve) {
      const data = {
        shows:[{id:'ash',name:'ASH',show_start:'2026-12-14'}],
        labor_days:[{id:'day', show_id:'ash',labor_date:'2026-12-14',sub_calls:[{
          id:'call',labor_day_id:'day',role_name:'LED Stagehand',start_time:'08:00',end_time:'18:00',
          assignments:assignments.filter(a=>a.crew_id===filters['sub_calls.assignments.crew_id'])
        }]}],
        crew:[{id:crewId,name:'Ty'}],
        assignment_notes:[{assignment_id:'a499', note_code:'assignment_rate_override',custom_note:'625'}],
      }[table] || [];
      resolve({data,error:failNotes && table==='assignment_notes' ? {message:'failed'} : null});
    }
  };
  return query;
}};
const payroll = load('lib/payroll-data.ts', {
  '@/lib/supabase-server':{createSupabaseAdminClient:()=>admin,createSupabaseServerClient:async()=>admin}
});
(async()=>{
  const options = {showId:'ash',poCrewId:crewId};
  const result = await payroll.getPayrollPageData(2026,options);
  assert.equal(result.error,null);
  assert.equal(result.crewRows.length,1);
  assert.equal(result.crewRows[0].estimatedTotal,625);
  assert.equal(result.eventSummaries.length,0);
  const filters = name => queries.find(q=>q.table===name).filters;
  assert.match(filters('labor_days').columns,/sub_calls!inner[\s\S]*assignments!inner/);
  assert.equal(filters('assignment_notes').crew_member_id,crewId);
  assert.deepEqual(filters('crew').id,[crewId]);
  const checks = queries.filter(q=>q.table==='show_payroll');
  assert.equal(checks.length,2);
  for (const {filters:f} of checks) {
    assert.equal(f.crew_id,crewId);
    assert.equal(String(f.show_id),'ash');
  }
  assert(!queries.some(q=>['profiles','show_financials','coordinator_compensation_settings'].includes(q.table)));
  failNotes=true;
  const failed = await payroll.getPayrollPageData(2026,options);
  assert(failed.error && !failed.crewRows.length);
  console.log('PASS 500 assignments, one contractor, scoped review and pay, override and failed note read');
})().catch(error=>{console.error(error);process.exit(1)});
