import type {SupabaseClient} from '@supabase/supabase-js';
import {estimateAssignmentPay} from './payroll-calculations';
import {invalidateShowScheduleStatus,recordRemovedAssignmentsAndCancelQueue} from './supabase-server';
import {areaDisplayLabel} from './area-display';
import {PAID_CANCELLATION_CODE,PAID_CANCELLATION_STATUSES,readPaidCancellation,type PaidCancellation} from './paid-cancellation';
export async function savePaidCancellation(admin:SupabaseClient,id:string,actor:{id:string;name:string},body:Record<string,unknown>){
 const read=await admin.from('assignments').select('*').eq('id',id).single();if(read.error)throw Error(read.error.message);const row=read.data;
 const callResult=await admin.from('sub_calls').select('*').eq('id',row.sub_call_id).single();if(callResult.error)throw Error(callResult.error.message);const call=callResult.data;
 const dayResult=await admin.from('labor_days').select('show_id,labor_date').eq('id',call.labor_day_id).single();if(dayResult.error)throw Error(dayResult.error.message);const day=dayResult.data;
 const previous=await admin.from('assignment_notes').select('*').eq('show_id',day.show_id).eq('crew_member_id',row.crew_id).eq('assignment_id',id).eq('note_code',PAID_CANCELLATION_CODE);if(previous.error)throw Error(previous.error.message);
 const records=(previous.data||[]).map(readPaidCancellation).filter((v):v is PaidCancellation=>Boolean(v&&v.state!=='failed'));
 if(PAID_CANCELLATION_STATUSES.includes(row.status)){const existing=records.find(v=>v.assignmentId===id);if(existing)return {ok:true,row,notes:previous.data,message:'This paid cancellation is already recorded.'};}
 if(['cancelled','canceled','removed','declined','unavailable','no_show_replaced','called_in_replacement_used'].includes(row.status))throw Error('Choose an active scheduled assignment.');
 const start=String(row.start_time||call.start_time),end=String(row.end_time||call.end_time);
 if(body.expected_call!==row.sub_call_id||String(body.expected_start||'').slice(0,5)!==start.slice(0,5)||String(body.expected_end||'').slice(0,5)!==end.slice(0,5))throw Error('This shift changed. Refresh Changes before canceling it.');
 const show=await admin.from('shows').select('rate_city').eq('id',day.show_id).single();if(show.error)throw Error(show.error.message);
 const crew=await admin.from('crew').select('*').eq('id',row.crew_id).single();if(crew.error)throw Error(crew.error.message);
 const positions=await admin.from('crew_positions').select('role_name,rate').eq('crew_id',row.crew_id);if(positions.error)throw Error(positions.error.message);
 const rates=await admin.from('master_rates').select('*').limit(5000);if(rates.error)throw Error(rates.error.message);
 const overrides=await admin.from('assignment_notes').select('custom_note').eq('assignment_id',id).eq('note_code','assignment_rate_override').order('created_at',{ascending:false}).limit(1);if(overrides.error)throw Error(overrides.error.message);
 const override=overrides.data?.length?Number(String(overrides.data[0].custom_note).replace(/[^0-9.]/g,'')):undefined;
 const estimate=estimateAssignmentPay({call:{...call,start_time:start,end_time:end,day_type:row.day_type||call.day_type},crew:{...crew.data,positions:positions.data||[]},masterRates:rates.data||[],rateCity:show.data.rate_city||'Default',fullDayRateOverride:override});
 const payBasis=estimate.payLabel.startsWith('Full day')?'Full day':estimate.payLabel;
 const agreedAmount=payBasis==='Full day'?estimate.fullDayRate:estimate.amount;
 const amount=Math.round(Number(agreedAmount)*100)/100;if(!Number.isFinite(amount)||amount<=0)throw Error('Set a valid agreed shift pay rate before recording paid cancellation.');
 const snapshot:PaidCancellation={kind:'paid_cancellation_24h',state:'pending',assignmentId:id,crewId:row.crew_id,showId:day.show_id,date:day.labor_date.slice(0,10),name:crew.data.name||'Crew member',area:areaDisplayLabel(call.area,call.booth_number||String(call.notes||'').match(/\[\[ELS_BOOTH_NUMBER:([^\]]+)\]\]/i)?.[1]),po:call.po_number||'',role:String(call.role_name||'General AV'),start,end,amount,fullDayRate:Number(estimate.fullDayRate)||0,payBasis,at:new Date().toISOString(),by:actor.name,note:String(body.note||'').trim().slice(0,2000)};
 if(body.action==='preview_paid_cancellation')return {ok:true,preview:snapshot};
 if(body.confirm_within_24h!==true)throw Error('Confirm that this selected day was canceled within 24 hours of its call time.');
 if(Number(body.expected_amount)!==amount)throw Error('The agreed shift pay changed. Preview the cancellation again.');
 const audit=await admin.from('assignment_notes').insert({show_id:day.show_id,crew_member_id:row.crew_id,assignment_id:id,note_code:PAID_CANCELLATION_CODE,note_label:'Canceled within 24 hours — paid shift',custom_note:JSON.stringify(snapshot),visibility:'admin_only'}).select('*').single();if(audit.error)throw Error(audit.error.message);
 let changed=false;
 try{
  await invalidateShowScheduleStatus(admin,[day.show_id],{reason:'Crew canceled within 24 hours. Replacement booking may change schedules.',changedByUserId:actor.id});
  const cancellation=await recordRemovedAssignmentsAndCancelQueue(admin,{assignmentIds:[id],removedByUserId:actor.id,removedByName:actor.name,reason:'Canceled within 24 hours — paid agreed shift; position reopened for replacement.'});
  const updateStatus=(status:string)=>{
    let query=admin.from('assignments').update({status}).eq('id',id).eq('sub_call_id',row.sub_call_id).eq('status',row.status);
    for(const field of ['start_time','end_time','day_type'])query=row[field]==null?query.is(field,null):query.eq(field,row[field]);
    return query.select('*');
  };
  // Older deployments constrain status to their original inactive values.
  // The protected audit snapshot identifies paid cancellation independently;
  // never fall back on a network, permission, or unrelated constraint error.
  let saved=await updateStatus('cancelled');
  for(const status of PAID_CANCELLATION_STATUSES.slice(1)){
   if(!saved.error||!/assignments_status_check|status/i.test(saved.error.message)||!['23514','22P02'].includes(saved.error.code||''))break;
   saved=await updateStatus(status);
  }
  if(saved.error)throw Error(saved.error.message);if(saved.data?.length!==1)throw Error('This assignment changed while saving. Refresh before trying again.');changed=true;
  const completed=await admin.from('assignment_notes').update({custom_note:JSON.stringify({...snapshot,state:'completed'})}).eq('id',audit.data.id).select('*').single();
  return {ok:true,row:saved.data[0],notes:[completed.error?audit.data:completed.data],cancellation,message:'Paid 24-hour cancellation recorded. The position is open for a replacement. Create or revise the worker’s PO to include the labeled cancellation payment.'};
 }catch(error){if(!changed)await admin.from('assignment_notes').update({custom_note:JSON.stringify({...snapshot,state:'failed'})}).eq('id',audit.data.id);throw error;}
}
