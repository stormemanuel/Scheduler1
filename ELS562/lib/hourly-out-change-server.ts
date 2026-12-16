import type {SupabaseClient} from '@supabase/supabase-js';
import {estimateAssignmentPay,effectiveDayTypeFromTimes} from './payroll-calculations';
import {findCrewAssignmentConflict,invalidateShowScheduleStatus} from './supabase-server';
import {areaDisplayLabel} from './area-display';
import {HOURLY_OUT_CHANGE,hourlyOutHours,type HourlyOutChange} from './hourly-out-changes';
export async function saveHourlyOutChange(admin:SupabaseClient,id:string,actor:{id:string;name:string},body:Record<string,unknown>){
 const result=await admin.from('assignments').select('*').eq('id',id).single();if(result.error||!result.data)throw Error(result.error?.message||'Assignment not found.');const row=result.data;
 if(['cancelled','canceled','removed','declined','unavailable','no_show_replaced','called_in_replacement_used'].includes(row.status))throw Error('Choose an active crew assignment.');
 const cr=await admin.from('sub_calls').select('*').eq('id',row.sub_call_id).single();if(cr.error)throw Error(cr.error.message);const call=cr.data;
 const dr=await admin.from('labor_days').select('show_id,labor_date').eq('id',call.labor_day_id).single();if(dr.error)throw Error(dr.error.message);const day=dr.data;
 const start=String(row.start_time||call.start_time),end=String(row.end_time||call.end_time),oldType=effectiveDayTypeFromTimes(row.day_type||call.day_type,start,end,{oneHourWalkaway:call.one_hour_walkaway});
 if(body.expected_call!==row.sub_call_id||String(body.expected_start||'').slice(0,5)!==start.slice(0,5)||String(body.expected_end||'').slice(0,5)!==end.slice(0,5)||body.expected_type!==oldType)throw Error('This shift changed. Refresh Changes before saving.');
 const requested=String(body.new_end||'');if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(requested)||typeof body.out_next_day!=='boolean')throw Error('Choose a valid hourly out time and day.');
 const hours=hourlyOutHours(start,requested,body.out_next_day);if(!Number.isFinite(hours)||hours<=0||hours>=24)throw Error('The out time must be after the start and less than 24 hours later. Check Same day / Next day.');
 if(oldType==='hourly'&&requested===end.slice(0,5))throw Error('This shift already has that hourly out time.');
 const conflict=await findCrewAssignmentConflict(admin,{crewId:row.crew_id,targetSubCallId:row.sub_call_id,targetStartTime:start,targetEndTime:requested,targetStatus:row.status,ignoreAssignmentIds:[id]});if(conflict)throw Error('The hourly end time conflicts with another booking.');
 const show=await admin.from('shows').select('rate_city').eq('id',day.show_id).single();if(show.error)throw Error(show.error.message);
 const crew=await admin.from('crew').select('*').eq('id',row.crew_id).single();if(crew.error)throw Error(crew.error.message);
 const positions=await admin.from('crew_positions').select('role_name,rate').eq('crew_id',row.crew_id);if(positions.error)throw Error(positions.error.message);
 const rates=await admin.from('master_rates').select('*').limit(5000);if(rates.error)throw Error(rates.error.message);
 const overrides=await admin.from('assignment_notes').select('custom_note').eq('assignment_id',id).eq('note_code','assignment_rate_override').order('created_at',{ascending:false}).limit(1);if(overrides.error)throw Error(overrides.error.message);
 const override=overrides.data?.length?Number(String(overrides.data[0].custom_note).replace(/[^0-9.]/g,'')):undefined;
 const estimate=estimateAssignmentPay({call:{...call,start_time:start,end_time:requested,day_type:'hourly'},crew:{...crew.data,positions:positions.data||[]},masterRates:rates.data||[],rateCity:show.data.rate_city||'Default',fullDayRateOverride:override});
 if(!estimate.payLabel.startsWith('Hourly')||!Number.isFinite(estimate.amount)||estimate.amount<=0||estimate.fullDayRate<=0)throw Error('Set a valid working position and hourly pay rate before saving.');
 const change:HourlyOutChange={kind:'hourly_out',state:'pending',assignmentId:id,crewId:row.crew_id,date:day.labor_date.slice(0,10),name:crew.data.name||'Crew member',area:areaDisplayLabel(call.area,call.booth_number||String(call.notes||'').match(/\[\[ELS_BOOTH_NUMBER:([^\]]+)\]\]/i)?.[1]),po:call.po_number||'',originalStart:start,originalEnd:end,originalType:oldType,newEnd:requested,hours:Number(estimate.durationHours),amount:estimate.amount,hourlyRate:estimate.fullDayRate/10,at:new Date().toISOString(),by:actor.name,note:String(body.note||'').trim().slice(0,2000)};
 const audit=await admin.from('assignment_notes').insert({show_id:day.show_id,crew_member_id:row.crew_id,assignment_id:null,note_code:HOURLY_OUT_CHANGE,note_label:'Hourly out time — invoice review',custom_note:JSON.stringify(change),visibility:'admin_only'}).select('*').single();if(audit.error)throw Error(audit.error.message);
 let changed=false;
 try{
  await invalidateShowScheduleStatus(admin,[day.show_id],{reason:'Individual hourly out time changed. Review updated schedules.',changedByUserId:actor.id});
  let query=admin.from('assignments').update({start_time:start,end_time:requested,day_type:'hourly'}).eq('id',id).eq('sub_call_id',row.sub_call_id).eq('status',row.status);
  for(const field of ['start_time','end_time','day_type'])query=row[field]==null?query.is(field,null):query.eq(field,row[field]);
  const saved=await query.select('*');if(saved.error)throw Error(saved.error.message);if(saved.data?.length!==1)throw Error('This shift changed while saving. Refresh before retrying.');changed=true;
  const done=await admin.from('assignment_notes').update({custom_note:JSON.stringify({...change,state:'completed'})}).eq('id',audit.data.id).select('*').single();
  return {ok:true,row:saved.data[0],notes:[done.error?audit.data:done.data],message:`Hourly out time saved: ${change.hours} pay hours; estimated crew pay $${estimate.amount.toFixed(2)}. Create or revise the PO and review the invoice log.`};
 }catch(error){if(!changed)await admin.from('assignment_notes').update({custom_note:JSON.stringify({...change,state:'failed'})}).eq('id',audit.data.id);throw error;}
}
