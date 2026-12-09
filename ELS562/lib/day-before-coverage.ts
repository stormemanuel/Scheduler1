import type {createSupabaseAdminClient} from './supabase-server';
export type ReminderHistory={id?:string;crew_id?:string|null;reminder_key?:string|null;status?:string|null;sent_at?:string|null;scheduled_for?:string|null;queued_by_name?:string|null;body?:string|null};
export function isDayBeforeForDate(row:ReminderHistory,date:string){const key=String(row.reminder_key||'').toLowerCase();return /(?:^|_)day_before(?:_|$)/.test(key)&&key.match(/\d{4}-\d{2}-\d{2}/g)?.at(-1)===date;}
export function dayBeforeState(crewId:string,date:string,history:ReminderHistory[]){
 const rows=history.filter(row=>row.crew_id===crewId&&isDayBeforeForDate(row,date)).sort((a,b)=>String(b.sent_at||b.scheduled_for||'').localeCompare(String(a.sent_at||a.scheduled_for||'')));
 const sent=rows.find(row=>row.status==='sent'||row.sent_at);if(sent)return {status:'sent',label:'Sent',row:sent,canQueue:false};
 const inFlight=rows.find(row=>['sending','needs_sender_review'].includes(String(row.status)));if(inFlight)return {status:'review',label:inFlight.status==='sending'?'Sending — do not resend':'Delivery needs review',row:inFlight,canQueue:false};
 const queued=rows.find(row=>['scheduled','queued','waiting','due_now','pending'].includes(String(row.status)));if(queued)return {status:'queued',label:'Queued — not yet sent',row:queued,canQueue:false};
 const latest=rows[0];if(latest&&!['cancelled','canceled','failed','schedule_outdated'].includes(String(latest.status)))return {status:'review',label:'Delivery status needs review',row:latest,canQueue:false};return {status:'missing',label:latest?`Not sent (${latest.status||'unknown'})`:'Not queued / not sent',row:latest,canQueue:true};
}

export async function loadDayBeforeHistory(admin:NonNullable<ReturnType<typeof createSupabaseAdminClient>>,showId:string,date:string){
 const rows:ReminderHistory[]=[];
 for(let offset=0;offset<20000;offset+=1000){
  const result=await admin.from('text_message_queue').select('id,crew_id,reminder_key,status,sent_at,scheduled_for,queued_by_name').eq('show_id',showId).eq('message_type','reminder').like('reminder_key','%day_before%').like('reminder_key',`%${date}%`).order('id',{ascending:true}).range(offset,offset+999);
  if(result.error)throw new Error(result.error.message);rows.push(...(result.data||[]));if((result.data||[]).length<1000)return rows;
 }
 throw new Error('Reminder history is too large to verify safely for this date.');
}
