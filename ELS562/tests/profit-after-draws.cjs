const fs = require('node:fs');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const ts = require('typescript');
const compile = source => ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
}).outputText;
function load(name) {
  const exports = {};
  vm.runInNewContext(compile(fs.readFileSync('lib/'+name+'.ts','utf8')), {
    exports, require: path => load(path.replace('@/lib/', ''))
  });
  return exports;
}
const source = fs.readFileSync('app/payroll/payroll-client.tsx','utf8');
const ast = ts.createSourceFile('payroll.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const selected = new Set(['profitAfterOwnerDraws','plForEvents','buildEventSummaries','coordinatorPaymentsForEvent',
  'coordinatorCostForEvent','updateLocalCoordinator','companyPLRows','exportOwnerPLCsv']);
const functions = [];
function visit(node) {
  if (ts.isFunctionDeclaration(node) && selected.has(node.name?.text)) functions.push(node.getText(ast));
  ts.forEachChild(node, visit);
}
visit(ast);
let rows = [{
  showId:'ash', showName:'ASH', showRevenueOverride:10000, showExpenses:500,
  crewName:'Crew', estimatedTotal:3000, showAssignedCoordinatorUserId:'owner',
  showAssignedCoordinatorName:'Storm Leigh', coordinatorOverrideAmount:750,
  calls:[{durationHours:10, coordinationOverrideAmount:750}]
}, {
  showId:'ash', crewName:'Storm Leigh', estimatedTotal:400, calls:[], paymentStatus:'paid'
}];
const ctx = {
  ...load('owner-draws'), ...load('coordinator-payments'),
  payable:r=>r.estimatedTotal, paymentStatusFor:r=>r.paymentStatus,
  setRows:fn=>{ rows=fn(rows); }, year:2026, reportView:'year', viewLabel:v=>v,
  downloadCsv:(_,data)=>{ctx.csv=data;}
};
vm.runInNewContext(compile(functions.join('\n')),ctx);
const after = ctx.profitAfterOwnerDraws;
const event = () => ctx.buildEventSummaries(rows)[0];
const before = event();
assert.equal(before.estimatedProfit,6500);
assert.equal(after(before),5350);
ctx.updateLocalCoordinator('ash',{coordinatorOverrideAmount:0,coordinatorPaid:true},'owner');
const waived = event();
assert.equal(waived.estimatedProfit,before.estimatedProfit);
assert.equal(after(waived),6100);
assert.equal(after(waived)-after(before),750);
assert.equal(waived.taxReserve,before.taxReserve);
assert.equal(after({estimatedProfit:100,ownerDrawTotal:125.55}),-25.55);
assert.equal(after({estimatedProfit:20}),20);
rows[0].showAssignedCoordinatorName='Other coordinator';
ctx.updateLocalCoordinator('ash',{coordinatorOverrideAmount:750},'owner');
assert.equal(event().estimatedProfit,5750);
assert.equal(after(event()),5350);
ctx.summaryEvents=[before,waived];
ctx.plTotals=ctx.plForEvents(ctx.summaryEvents);
assert.equal(after(ctx.plTotals),11450);
for (const reserves of [true,false]) {
  const [header,first,second]=ctx.companyPLRows(reserves);
  assert.equal(header.length,first.length);
  assert.equal(first[header.indexOf('Profit After Owner Draws')],5350);
  assert.equal(second[header.indexOf('Profit After Owner Draws')],6100);
}
ctx.exportOwnerPLCsv();
assert.equal(ctx.csv[3][ctx.csv[2].indexOf('Profit After Owner Draws')],11450);
assert.equal(ctx.csv[6][ctx.csv[5].indexOf('Profit After Owner Draws')],5350);
console.log('PASS owner waiver, paid crew draw, non-owner fee, losses, totals and P&L exports');
