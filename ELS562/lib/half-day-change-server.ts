import type {SupabaseClient} from '@supabase/supabase-js';
import {effectiveDayTypeFromTimes} from './payroll-calculations';
import {findCrewAssignmentConflict,invalidateShowScheduleStatus} from './supabase-server';
import {areaDisplayLabel} from './area-display';
import {HALF_DAY_AVAILABILITY,HALF_DAY_EXTENSION,readHalfDayChange,shiftHours,type HalfDayExtension} from './half-day-changes';

export async function saveHalfDayChange(admin:SupabaseClient,id:string,actor:{id:string;name:string},body:Record<string,unknown>){
 const person=await admin.from('assignments').select('*').eq('id',id).single();if(person.error||!person.data)throw Error(person.error?.message||'Assignment not found.');
 const row=person.data;
 if(/^(cancelled|canceled|removed|declined|unavailable|no_show_replaced|called_in_replacement_used)$/i.test(row.status||''))throw Error('Only active crew assignments can be changed.');
 const callResult=await admin.from('sub_calls').select('*').eq('id',row.sub_call_id).single();if(callResult.error)throw Error(callResult.error.message);const call=callResult.data;
 const dayResult=await admin.from('labor_days').select('show_id,labor_date').eq('id',call.labor_day_id).single();if(dayResult.error)throw Error(dayResult.error.message);const day=dayResult.data;
 const start=String(row.start_time||call.start_time||''),end=String(row.end_time||call.end_time||'');
 if(body.expected_call!==row.sub_call_id||String(body.expected_start||'').slice(0,5)!==start.slice(0,5)||String(body.expected_end||'').slice(0,5)!==end.slice(0,5))throw Error('This shift changed. Refresh Changes before saving.');
 if(effectiveDayTypeFromTimes(row.day_type||call.day_type,start,end,{oneHourWalkaway:call.one_hour_walkaway})!=='half_day')throw Error('This assignment is no longer a half day. Refresh the list.');
 const at=new Date().toISOString(),note=String(body.note||'').trim().slice(0,2000);
 const noteBase={show_id:day.show_id,crew_member_id:row.crew_id,assignment_id:id,visibility:'admin_only'};
 if(body.action==='half_day_availability'){
  const canStay=String(body.can_stay||'unknown');if(!['unknown','yes','no'].includes(canStay))throw Error('Choose whether this person can stay.');
  const saved=await admin.from('assignment_notes').insert({...noteBase,note_code:HALF_DAY_AVAILABILITY,note_label:'Half-day stay availability',custom_note:JSON.stringify({kind:'availability',canStay,note,at,by:actor.name})}).select('*').single();if(saved.error)throw Error(saved.error.message);
  return {ok:true,notes:[saved.data],message:'Stay availability saved.'};
 }
 const requested=String(body.new_end||'').trim();if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(requested))throw Error('Choose a valid new end time.');
 const oldHours=shiftHours(start,end),newHours=shiftHours(start,requested);
 if(!Number.isFinite(oldHours)||!Number.isFinite(newHours)||newHours<=oldHours||effectiveDayTypeFromTimes('full_day',start,requested,{oneHourWalkaway:call.one_hour_walkaway})!=='full_day')throw Error('The new end time must extend this shift beyond a half day.');
 const availability=await admin.from('assignment_notes').select('*').eq('assignment_id',id).eq('note_code',HALF_DAY_AVAILABILITY).order('created_at',{ascending:false}).limit(1);if(availability.error)throw Error(availability.error.message);
 const latest=availability.data?.[0]&&readHalfDayChange(availability.data[0]);if(!latest||latest.kind!=='availability'||latest.canStay!=='yes')throw Error('Save “Can stay: Yes” before extending this crew member.');
 const conflict=await findCrewAssignmentConflict(admin,{crewId:row.crew_id,targetSubCallId:row.sub_call_id,targetStartTime:start,targetEndTime:requested,targetStatus:row.status,ignoreAssignmentIds:[id]});if(conflict)throw Error('The extended hours conflict with another booking. Resolve that booking first.');
 const crew=await admin.from('crew').select('name').eq('id',row.crew_id).maybeSingle();if(crew.error)throw Error(crew.error.message);
 const change:HalfDayExtension={kind:'extension',state:'pending',assignmentId:id,crewId:row.crew_id,date:day.labor_date.slice(0,10),name:crew.data?.name||'Crew member',area:areaDisplayLabel(call.area,call.booth_number||String(call.notes||'').match(/\[\[ELS_BOOTH_NUMBER:([^\]]+)\]\]/i)?.[1]),po:call.po_number||'',position:call.role_name||'',location:call.location||'',originalStart:start,originalEnd:end,newStart:start,newEnd:requested,at,by:actor.name,note};
 // Write the original shift first so an interrupted request cannot lose its
 // invoice review trail. Event-level records survive later assignment removal.
 // Pending records are reconciled against actual hours.
 const audit=await admin.from('assignment_notes').insert({...noteBase,assignment_id:null,note_code:HALF_DAY_EXTENSION,note_label:'Half-day extended — invoice review',custom_note:JSON.stringify(change)}).select('*').single();if(audit.error)throw Error(audit.error.message);
 let changed=false;
 try{
  await invalidateShowScheduleStatus(admin,[day.show_id],{reason:'A half-day shift was extended. Send updated schedules.',changedByUserId:actor.id});
  let update=admin.from('assignments').update({start_time:start,end_time:requested,day_type:'full_day'}).eq('id',id).eq('sub_call_id',row.sub_call_id).eq('status',row.status);
  for(const field of ['start_time','end_time','day_type'])update=row[field]==null?update.is(field,null):update.eq(field,row[field]);
  const saved=await update.select('*');if(saved.error)throw Error(saved.error.message);if(saved.data?.length!==1)throw Error('This shift changed while saving. Refresh before trying again.');changed=true;
  const completed=await admin.from('assignment_notes').update({custom_note:JSON.stringify({...change,state:'completed'})}).eq('id',audit.data.id).select('*').single();
  return {ok:true,row:saved.data[0],notes:[completed.error?audit.data:completed.data],message:completed.error?'Shift extended. The original hours are recorded; verify the extension log after refreshing.':'Half day extended to a full day. Added to the invoice review log. Send updated schedules when ready.'};
 }catch(error){if(!changed)await admin.from('assignment_notes').update({custom_note:JSON.stringify({...change,state:'failed'})}).eq('id',audit.data.id);throw error;}
}
