import {HOURLY_OUT_CHANGE,hourlyOutChangeMap} from './hourly-out-changes';
import type {SupabaseClient} from '@supabase/supabase-js';
import {estimateAssignmentPay} from './payroll-calculations';
import {findCrewAssignmentConflict,invalidateShowScheduleStatus} from './supabase-server';
import {areaDisplayLabel} from './area-display';
import {shiftHours} from './half-day-changes';
import {OVERTIME_CHANGE,overtimeChangeMap,overtimeMatches,addShiftHours,type OvertimeChange} from './overtime-changes';
export async function saveOvertimeChange(admin:SupabaseClient,id:string,actor:{id:string;name:string},body:Record<string,unknown>){
 const result=await admin.from('assignments').select('*').eq('id',id).single();if(result.error||!result.data)throw Error(result.error?.message||'Assignment not found.');const row=result.data;
 if(['cancelled','canceled','removed','declined','unavailable','no_show_replaced','called_in_replacement_used'].includes(row.status))throw Error('Only active crew can receive overtime.');
 const cr=await admin.from('sub_calls').select('*').eq('id',row.sub_call_id).single();if(cr.error)throw Error(cr.error.message);const call=cr.data;
 const dr=await admin.from('labor_days').select('show_id,labor_date').eq('id',call.labor_day_id).single();if(dr.error)throw Error(dr.error.message);const day=dr.data;
 const start=String(row.start_time||call.start_time),end=String(row.end_time||call.end_time);
 if(body.expected_call!==row.sub_call_id||String(body.expected_start||'').slice(0,5)!==start.slice(0,5)||String(body.expected_end||'').slice(0,5)!==end.slice(0,5))throw Error('This shift changed. Refresh Changes before applying more time.');
 const hours=Number(body.hours),premium=body.premium;
 if(!['ot','dt'].includes(String(premium))||!Number.isFinite(hours)||hours<=0||hours>12||Math.abs(hours*60-Math.round(hours*60))>0.00001)throw Error('Choose OT or DT and valid extra hours (up to 12, in whole minutes).');
 const oldHours=shiftHours(start,end);if(!Number.isFinite(oldHours)||oldHours+hours>=24)throw Error('The resulting shift must be less than 24 hours.');
 const newEnd=addShiftHours(end,hours);
 const conflict=await findCrewAssignmentConflict(admin,{crewId:row.crew_id,targetSubCallId:row.sub_call_id,targetStartTime:start,targetEndTime:newEnd,targetStatus:row.status,ignoreAssignmentIds:[id]});if(conflict)throw Error('The extra time conflicts with another booking.');
 const show=await admin.from('shows').select('rate_city').eq('id',day.show_id).single();if(show.error)throw Error(show.error.message);
 const crew=await admin.from('crew').select('*').eq('id',row.crew_id).single();if(crew.error)throw Error(crew.error.message);
 const positions=await admin.from('crew_positions').select('role_name,rate').eq('crew_id',row.crew_id);if(positions.error)throw Error(positions.error.message);
 const rates=await admin.from('master_rates').select('*').limit(5000);if(rates.error)throw Error(rates.error.message);
 const overrides=await admin.from('assignment_notes').select('custom_note').eq('assignment_id',id).eq('note_code','assignment_rate_override').order('created_at',{ascending:false}).limit(1);if(overrides.error)throw Error(overrides.error.message);
 const override=overrides.data?.length?Number(String(overrides.data[0].custom_note).replace(/[^0-9.]/g,'')):undefined;
 const estimate=estimateAssignmentPay({call:{...call,start_time:start,end_time:end,day_type:row.day_type||call.day_type},crew:{...crew.data,positions:positions.data||[]},masterRates:rates.data||[],rateCity:show.data.rate_city||'Default',fullDayRateOverride:override});
 const previous=await admin.from('assignment_notes').select('*').eq('show_id',day.show_id).in('note_code',[OVERTIME_CHANGE,HOURLY_OUT_CHANGE]).order('created_at',{ascending:true});if(previous.error)throw Error(previous.error.message);
 const prior=overtimeChangeMap(previous.data||[]).get(id),hourlyChange=hourlyOutChangeMap(previous.data||[]).get(id),matched=overtimeMatches(prior,start,end)&&(!hourlyChange||Boolean(prior&&prior.at>hourlyChange.at))?prior:undefined;
 const hourly=Number(estimate.fullDayRate)/10;if(!Number.isFinite(hourly)||hourly<=0)throw Error('Set a valid agreed pay rate before adding overtime.');
 const round=(n:number)=>Math.round(n*100)/100;
 const baselineOt=oldHours>10?oldHours-10:0;
 const base=matched?{baseAmount:matched.baseAmount,otHours:matched.otHours,otPay:matched.otPay,dtHours:matched.dtHours,dtPay:matched.dtPay}:{baseAmount:round(Math.max(0,estimate.amount-baselineOt*hourly*1.5)),otHours:baselineOt,otPay:round(baselineOt*hourly*1.5),dtHours:0,dtPay:0};
 const change:OvertimeChange={...base,kind:'overtime',state:'pending',assignmentId:id,crewId:row.crew_id,date:day.labor_date.slice(0,10),name:crew.data.name||'Crew member',area:areaDisplayLabel(call.area,call.booth_number||String(call.notes||'').match(/\[\[ELS_BOOTH_NUMBER:([^\]]+)\]\]/i)?.[1]),po:call.po_number||'',originalStart:start,originalEnd:end,newEnd,hours,premium:premium as 'ot'|'dt',fullDayRate:Number(estimate.fullDayRate),at:new Date().toISOString(),by:actor.name,note:String(body.note||'').trim().slice(0,2000)};
 if(premium==='ot'){change.otHours=round(change.otHours+hours);change.otPay=round(change.otPay+hours*hourly*1.5);}else{change.dtHours=round(change.dtHours+hours);change.dtPay=round(change.dtPay+hours*hourly*2);}
 const audit=await admin.from('assignment_notes').insert({show_id:day.show_id,crew_member_id:row.crew_id,assignment_id:null,note_code:OVERTIME_CHANGE,note_label:'Added OT / DT — invoice review',custom_note:JSON.stringify(change),visibility:'admin_only'}).select('*').single();if(audit.error)throw Error(audit.error.message);
 let changed=false;
 try{
  await invalidateShowScheduleStatus(admin,[day.show_id],{reason:'Individual shift extended with OT / DT. Review updated schedules.',changedByUserId:actor.id});
  const dayType=(row.day_type||call.day_type)==='hourly'?'hourly':oldHours+hours<=5?'half_day':'full_day';
  let query=admin.from('assignments').update({start_time:start,end_time:newEnd,day_type:dayType}).eq('id',id).eq('sub_call_id',row.sub_call_id).eq('status',row.status);
  for(const field of ['start_time','end_time','day_type'])query=row[field]==null?query.is(field,null):query.eq(field,row[field]);
  const saved=await query.select('*');if(saved.error)throw Error(saved.error.message);if(saved.data?.length!==1)throw Error('This shift changed while saving. Refresh before retrying.');changed=true;
  const done=await admin.from('assignment_notes').update({custom_note:JSON.stringify({...change,state:'completed'})}).eq('id',audit.data.id).select('*').single();
  return {ok:true,row:saved.data[0],notes:[done.error?audit.data:done.data],message:`Added ${hours} hour(s) ${premium==='ot'?'OT at 1.5×':'DT at 2×'}. New end: ${newEnd}. Create or revise the PO; review the invoice log.`};
 }catch(error){if(!changed)await admin.from('assignment_notes').update({custom_note:JSON.stringify({...change,state:'failed'})}).eq('id',audit.data.id);throw error;}
}
