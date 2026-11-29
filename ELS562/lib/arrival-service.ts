import type {createSupabaseAdminClient} from '@/lib/supabase-server';
import {areaDisplayLabel} from '@/lib/area-display';
import {workMeetup} from '@/lib/schedule-locations';
import {availabilityAssignmentActive} from '@/lib/availability-conflicts';
import {arrivalClock,arrivalZonedTime,arrivalMessageKey,readArrivals,notesWithArrivals,type ArrivalRow} from '@/lib/arrival-checklist';
export class ArrivalAccessError extends Error {}
type Admin=NonNullable<ReturnType<typeof createSupabaseAdminClient>>;
export async function loadArrivalRoster(admin:Admin,showId:string,actorId:string){
 let profile=await admin.from('profiles').select('role, full_name, email, messaging_mode').eq('id',actorId).maybeSingle();
 // Messaging preferences can live in auth metadata on databases without the optional profile column.
 if(profile.error&&/messaging_mode/i.test(profile.error.message)&&/does not exist|schema cache|could not find/i.test(profile.error.message)){
  const legacy=await admin.from('profiles').select('role, full_name, email').eq('id',actorId).maybeSingle();
  if(legacy.error)throw Error(legacy.error.message);
  profile={...legacy,data:legacy.data?{...legacy.data,messaging_mode:null}:null};
 }
 if(profile.error)throw Error(profile.error.message);
 const role=String(profile.data?.role||'').toLowerCase(),owner=['owner','admin'].includes(role);
 if(!owner&&role!=='coordinator')throw new ArrivalAccessError('Only event coordinators and admins can manage arrivals.');
 const show=await admin.from('shows').select('id, name, notes, venue, event_location, rate_city, created_by, assigned_coordinator_user_id').eq('id',showId).maybeSingle();if(show.error)throw Error(show.error.message);if(!show.data)throw Error('Event not found.');
 const event=show.data;
 const dayResult=await admin.from('labor_days').select('id, labor_date').eq('show_id',showId);if(dayResult.error)throw Error(dayResult.error.message);const days=dayResult.data||[];
 const callResult=days.length?await admin.from('sub_calls').select('id, labor_day_id, area, location, start_time, end_time, notes, assigned_coordinator_user_id').in('labor_day_id',days.map(d=>d.id)):{data:[],error:null};if(callResult.error)throw Error(callResult.error.message);const calls=callResult.data||[];
 let fullAccess=owner||event.created_by===actorId||event.assigned_coordinator_user_id===actorId;
 if(!fullAccess){let access=await admin.from('event_user_access').select('id').eq('show_id',showId).eq('user_id',actorId).limit(1);if(access.error?.message.includes('user_id'))access=await admin.from('event_user_access').select('id').eq('show_id',showId).eq('user_profile_id',actorId).limit(1);if(access.error)throw Error(access.error.message);fullAccess=Boolean(access.data?.length);}
 const allowedCalls=new Set(calls.filter(call=>fullAccess||call.assigned_coordinator_user_id===actorId).map(call=>call.id));
 if(!fullAccess&&!allowedCalls.size)throw new ArrivalAccessError('You do not have access to this event.');
 const assignmentResult=calls.length?await admin.from('assignments').select('id, crew_id, sub_call_id, status, start_time, end_time, coordination_owner_user_id').in('sub_call_id',calls.map(c=>c.id)):{data:[],error:null};if(assignmentResult.error)throw Error(assignmentResult.error.message);
 const assignments=(assignmentResult.data||[]).filter(a=>availabilityAssignmentActive(a.status)&&allowedCalls.has(a.sub_call_id)&&(owner||a.coordination_owner_user_id===actorId));
 const crewResult=assignments.length?await admin.from('crew').select('id, name, phone').in('id',[...new Set(assignments.map(a=>a.crew_id))]):{data:[],error:null};if(crewResult.error)throw Error(crewResult.error.message);
 const automation=await admin.from('show_text_automations').select('timezone, sending_method, shortcut_token').eq('show_id',showId).maybeSingle();if(automation.error)throw Error(automation.error.message);
 const city=[event.rate_city,event.event_location,event.venue].filter(Boolean).join(' ').toLowerCase();const fallback=/phoenix|arizona/.test(city)?'America/Phoenix':/boston|new york|atlanta|orlando|washington|miami/.test(city)?'America/New_York':/las vegas|los angeles|san diego|seattle|san francisco/.test(city)?'America/Los_Angeles':/denver/.test(city)?'America/Denver':'America/Chicago';
 const timezone=String(automation.data?.timezone||fallback);new Intl.DateTimeFormat('en-US',{timeZone:timezone}).format(new Date());
 const byDay=new Map(days.map(d=>[d.id,d])),byCall=new Map(calls.map(c=>[c.id,c])),byCrew=new Map((crewResult.data||[]).map(c=>[c.id,c]));
 const metaText=String(event.notes||'').match(/\[\[ELS_EVENT_MESSAGE_DETAILS\]\]([\s\S]*?)\[\[\/ELS_EVENT_MESSAGE_DETAILS\]\]/)?.[1];let meta:Record<string,string>={};try{meta=JSON.parse(metaText||'{}');}catch{}
 const rows:ArrivalRow[]=assignments.flatMap(assignment=>{
  const call=byCall.get(assignment.sub_call_id),day=call?byDay.get(call.labor_day_id):null,crew=byCrew.get(assignment.crew_id);if(!call||!day||!crew)return [];
  const date=String(day.labor_date||'').slice(0,10),start=arrivalClock(assignment.start_time||call.start_time),end=arrivalClock(assignment.end_time||call.end_time);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(`${date}T00:00:00Z`)))return [];
  let endDate=date;if(start&&end&&end<=start){const next=new Date(`${date}T12:00:00Z`);next.setUTCDate(next.getUTCDate()+1);endDate=next.toISOString().slice(0,10);}
  const booth=String(call.notes||'').match(/\[\[ELS_BOOTH_NUMBER:([^\]]+)\]\]/i)?.[1]?.trim()||String(call.area||'').match(/\bBooth\s*:?\s*([A-Z0-9-]+)/i)?.[1]||'';
  const boothMeetup=String(call.notes||'').includes('[[ELS_MEET_AT_BOOTH]]')?[String(call.area||'').replace(/\bRO\s*\d+(?:\.\d+)*\b/gi,'').trim(),booth&&!/^TBD$/i.test(booth)?`Booth ${booth}`:''].filter(Boolean).join(' '):'';
  const meetup=workMeetup(event,call,meta.meet_up_location||'the meet-up location (confirm with your coordinator)',boothMeetup);
  const mark=readArrivals(call.notes).find(m=>m.assignment_id===assignment.id&&m.crew_id===assignment.crew_id&&m.labor_date===date&&m.start_time===start);
  return [{assignment_id:assignment.id,crew_id:assignment.crew_id,crew_name:String(crew.name||'Crew member'),phone:String(crew.phone||''),labor_date:date,start_time:start,end_time:end,start_at:start?arrivalZonedTime(date,start,timezone):'',end_at:end?arrivalZonedTime(endDate,end,timezone):'',area:areaDisplayLabel(call.area,booth),meetup,present:Boolean(mark?.present),marked_at:mark?.marked_at||'',message_key:arrivalMessageKey(assignment.id,date,start)}];
 });
 rows.sort((a,b)=>a.labor_date.localeCompare(b.labor_date)||a.start_time.localeCompare(b.start_time)||a.area.localeCompare(b.area)||a.crew_name.localeCompare(b.crew_name));
 let messagingMode=String(profile.data?.messaging_mode||'');
 if(!messagingMode){const lookup=await admin.auth.admin.getUserById(actorId);if(lookup.error)throw Error(lookup.error.message);messagingMode=String(lookup.data.user?.user_metadata?.els_messaging_mode||'');}
 const mode=automation.data?.sending_method==='resend_email'||automation.data?.shortcut_token==='__resend_email__'?'resend_email':messagingMode==='android_messages'||automation.data?.sending_method==='android_messages'?'android_messages':'apple_shortcut';
 return {rows,timezone,showName:String(event.name||'this event'),senderName:String(profile.data?.full_name||profile.data?.email||'Emanuel Labor Services'),senderEmail:String(profile.data?.email||''),deliveryMode:mode as 'resend_email'|'android_messages'|'apple_shortcut',calls,assignments};
}
export async function markArrival(admin:Admin,showId:string,actorId:string,assignmentId:string,present:boolean,initial?:Awaited<ReturnType<typeof loadArrivalRoster>>){
 const roster=initial||await loadArrivalRoster(admin,showId,actorId),row=roster.rows.find(r=>r.assignment_id===assignmentId),assignment=roster.assignments.find(a=>a.id===assignmentId);if(!row||!assignment)throw new ArrivalAccessError('This assignment is no longer active or editable for your login.');
 for(let attempt=0;attempt<5;attempt++){
  const current=await admin.from('sub_calls').select('id, notes').eq('id',assignment.sub_call_id).maybeSingle();if(current.error)throw Error(current.error.message);const call=current.data;if(!call)throw Error('Shift not found.');
  const marks=readArrivals(call.notes).filter(m=>m.assignment_id!==assignmentId),markedAt=new Date().toISOString();marks.push({assignment_id:assignmentId,crew_id:row.crew_id,labor_date:row.labor_date,start_time:row.start_time,present,marked_at:markedAt,marked_by:actorId});
  let update=admin.from('sub_calls').update({notes:notesWithArrivals(call.notes,marks)}).eq('id',call.id);update=call.notes==null?update.is('notes',null):update.eq('notes',call.notes);
  const saved=await update.select('id, notes').maybeSingle();if(saved.error)throw Error(saved.error.message);if(saved.data)return {call:saved.data,row:{...row,present,marked_at:markedAt},rows:roster.rows.map(item=>item.assignment_id===assignmentId?{...item,present,marked_at:markedAt}:item)};
 }
 throw Error('This shift changed while saving attendance. Refresh arrivals and try again.');
}
