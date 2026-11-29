import type {createSupabaseAdminClient} from '@/lib/supabase-server';
import {loadArrivalRoster} from '@/lib/arrival-service';
import {arrivalBlockReason,arrivalEtaMessage,type ArrivalRow} from '@/lib/arrival-checklist';
type Admin=NonNullable<ReturnType<typeof createSupabaseAdminClient>>;
export const ARRIVAL_QUEUE_STATUSES=['scheduled','waiting','queued','due_now','pending','sending'];
export type ArrivalQueueRow={id:string;show_id:string;crew_id:string|null;reminder_key:string|null;body:string|null;phone?:string|null;status:string|null;sent_at?:string|null;queued_by_user_id?:string|null;queued_by_name?:string|null;[key:string]:unknown};
export function isArrivalEta(row:{reminder_key?:string|null}){return String(row.reminder_key||'').startsWith('arrival_eta_');}
export async function validateArrivalQueueRows<T extends ArrivalQueueRow>(admin:Admin,rows:T[]):Promise<T[]>{
 const cache=new Map<string,Awaited<ReturnType<typeof loadArrivalRoster>>>(),valid=new Map<string,T>();
 for(const row of rows){
  if(!isArrivalEta(row)){valid.set(row.id,row);continue;}
  let reason='',entry:ArrivalRow|undefined,showName='',senderName=String(row.queued_by_name||'');
  try{
   if(!row.queued_by_user_id)throw Error('ETA message has no verified sender.');
   const key=`${row.show_id}|${row.queued_by_user_id}`;if(!cache.has(key))cache.set(key,await loadArrivalRoster(admin,row.show_id,row.queued_by_user_id));const roster=cache.get(key)!;
   entry=roster.rows.find(r=>r.crew_id===row.crew_id&&r.message_key===row.reminder_key);showName=roster.showName;senderName=senderName||roster.senderName;
   reason=!entry?'The original active assignment, date, or call time has changed.':arrivalBlockReason(entry);
   if(!reason&&entry&&roster.rows.some(r=>r.crew_id===entry!.crew_id&&r.labor_date===entry!.labor_date&&r.start_time===entry!.start_time&&r.present))reason='Crew member is already checked in for this call time.';
   const latest=await admin.from('text_message_queue').select('id, status, sent_at').eq('id',row.id).maybeSingle();if(latest.error)throw Error(latest.error.message);
   if(!latest.data||!ARRIVAL_QUEUE_STATUSES.includes(String(latest.data.status))||latest.data.sent_at)reason='This ETA message is no longer pending delivery.';
  }catch(error){reason=error instanceof Error?error.message:'Current arrival status could not be verified.';}
  if(reason){const blocked=await admin.from('text_message_queue').update({status:'cancelled',error:`ETA blocked: ${reason}`}).eq('id',row.id).in('status',ARRIVAL_QUEUE_STATUSES).is('sent_at',null);if(blocked.error)throw Error(blocked.error.message);continue;}
  if(!entry)continue;
  const body=arrivalEtaMessage(entry,showName,senderName);
  if(body!==row.body||entry.phone!==row.phone){const update=await admin.from('text_message_queue').update({body,phone:entry.phone}).eq('id',row.id).in('status',ARRIVAL_QUEUE_STATUSES).is('sent_at',null);if(update.error)throw Error(update.error.message);}
  valid.set(row.id,{...row,body,phone:entry.phone});
 }
 return rows.flatMap(row=>valid.has(row.id)?[valid.get(row.id)!]:[]);
}
export async function revalidateArrivalQueue(admin:Admin,showIds:string[]=[],options:{senderUserId?:string;dueOnly?:boolean}={}){
 let query=admin.from('text_message_queue').select('id, show_id, crew_id, reminder_key, body, phone, status, sent_at, queued_by_user_id, queued_by_name').like('reminder_key','arrival_eta_%').in('status',ARRIVAL_QUEUE_STATUSES.filter(s=>s!=='sending')).limit(5000);
 if(showIds.length)query=query.in('show_id',showIds);if(options.senderUserId)query=query.eq('queued_by_user_id',options.senderUserId);if(options.dueOnly)query=query.lte('scheduled_for',new Date().toISOString());
 const result=await query;if(result.error)throw Error(result.error.message);return validateArrivalQueueRows(admin,(result.data||[]) as ArrivalQueueRow[]);
}
