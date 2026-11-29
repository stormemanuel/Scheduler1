import {NextResponse} from 'next/server';
import {createSupabaseAdminClient,createSupabaseServerClient} from '@/lib/supabase-server';
import {loadArrivalRoster,markArrival,ArrivalAccessError} from '@/lib/arrival-service';
import {arrivalBlockReason,arrivalEtaMessage} from '@/lib/arrival-checklist';
import {isArrivalEta,validateArrivalQueueRows,ARRIVAL_QUEUE_STATUSES,type ArrivalQueueRow} from '@/lib/arrival-queue';
export async function POST(request:Request){
 const session=await createSupabaseServerClient(),user=session?(await session.auth.getUser()).data.user:null;if(!user)return NextResponse.json({message:'Unauthorized.'},{status:401});
 const admin=createSupabaseAdminClient();if(!admin)return NextResponse.json({message:'Supabase is not configured.'},{status:500});
 try{
  const body=await request.json(),showId=String(body.show_id||''),action=String(body.action||'list');if(!showId||!['list','mark','preview','queue','validate_queue'].includes(action))throw Error('Choose an event and a valid arrival action.');
  let roster=await loadArrivalRoster(admin,showId,user.id);let call:{id:string;notes:string|null}|null=null;let cancelled:unknown[]=[];let warning="";
  if(action==='mark'){
   if(typeof body.present!=='boolean')throw Error('Choose checked in or not checked in.');
   const saved=await markArrival(admin,showId,user.id,String(body.assignment_id||''),body.present,roster);call=saved.call;
   try { if(body.present){const pending=await admin.from('text_message_queue').select('id, reminder_key').eq('show_id',showId).eq('crew_id',saved.row.crew_id).like('reminder_key','arrival_eta_%').in('status',ARRIVAL_QUEUE_STATUSES.filter(s=>s!=='sending'));if(pending.error)throw Error(pending.error.message);
    const ids=(pending.data||[]).filter(r=>isArrivalEta(r)&&String(r.reminder_key||'').endsWith(`_${saved.row.labor_date}_${saved.row.start_time.replace(':','')}`)).map(r=>r.id);
    if(ids.length){const removed=await admin.from('text_message_queue').update({status:'cancelled',error:'Crew member checked in before ETA delivery.'}).in('id',ids).in('status',ARRIVAL_QUEUE_STATUSES.filter(s=>s!=='sending')).is('sent_at',null).select('id, show_id, crew_id, crew_name, phone, message_type, reminder_key, scheduled_for, status, body, sent_at, error, created_at, queued_by_user_id, queued_by_name');if(removed.error)throw Error(removed.error.message);cancelled=removed.data||[];}}
   } catch { warning="Attendance was saved. Pending ETA texts will be rechecked before delivery; refresh the queue to verify cancellation."; }
   roster={...roster,rows:saved.rows};
  }
  if(action==='validate_queue'){
   const result=await admin.from('text_message_queue').select('*').eq('id',String(body.id||'')).eq('show_id',showId).eq('queued_by_user_id',user.id).maybeSingle();if(result.error)throw Error(result.error.message);if(!result.data||!isArrivalEta(result.data))throw Error('ETA message not found for your sender account.');
   const rows=await validateArrivalQueueRows(admin,[result.data as ArrivalQueueRow]);if(!rows.length)return NextResponse.json({message:'This ETA text is no longer eligible. Refresh the arrivals checklist.'},{status:409});return NextResponse.json({ok:true,queue:rows});
  }
  if(action==='list'||action==='mark')return NextResponse.json({ok:true,rows:roster.rows,timezone:roster.timezone,show_name:roster.showName,call,queue:cancelled,warning});
  const ids=new Set<string>((Array.isArray(body.assignment_ids)?body.assignment_ids:[]).map((id:unknown)=>String(id)));
  if(!ids.size)throw Error('Select at least one unchecked crew member.');
  const seen=new Set<string>();const planned=roster.rows.filter(row=>{
   const group=`${row.crew_id}|${row.labor_date}|${row.start_time}`;
   if(!ids.has(row.assignment_id)||arrivalBlockReason(row)||seen.has(group)||roster.rows.some(other=>other.crew_id===row.crew_id&&other.labor_date===row.labor_date&&other.start_time===row.start_time&&other.present))return false;seen.add(group);return true;
  });
  const previews=planned.map(row=>({...row,body:arrivalEtaMessage(row,roster.showName,roster.senderName)}));
  if(action==='preview')return NextResponse.json({ok:true,preview:previews,skipped:ids.size-previews.length});
  if(!previews.length)return NextResponse.json({ok:true,queue:[],message:'No ETA messages queued: crew may have checked in, have no saved phone number, or the shift has ended.'});
  const existing=await admin.from('text_message_queue').select('id, reminder_key, status, sent_at').eq('show_id',showId).eq('message_type','custom').in('reminder_key',previews.map(row=>row.message_key));if(existing.error)throw Error(existing.error.message);
  const existingByKey=new Map((existing.data||[]).map(row=>[row.reminder_key,row]));const savedRows:unknown[]=[];
  for(const row of previews){
   const previous=existingByKey.get(row.message_key);if(previous&&(previous.status!=='cancelled'||previous.sent_at))continue;
   const payload={show_id:showId,crew_id:row.crew_id,crew_name:row.crew_name,phone:row.phone,message_type:'custom',reminder_key:row.message_key,body:row.body,status:'scheduled',scheduled_for:new Date().toISOString(),sent_at:null,error:null,queued_by_user_id:user.id,queued_by_email:roster.senderEmail,queued_by_name:roster.senderName,delivery_mode:roster.deliveryMode};
   const result=previous?await admin.from('text_message_queue').update(payload).eq('id',previous.id).eq('status','cancelled').is('sent_at',null).select('*'):await admin.from('text_message_queue').upsert([payload],{onConflict:'show_id,crew_id,message_type,reminder_key',ignoreDuplicates:true}).select('*');if(result.error)throw Error(result.error.message);savedRows.push(...(result.data||[]));
  }
  const checked=await validateArrivalQueueRows(admin,savedRows as ArrivalQueueRow[]);
  return NextResponse.json({ok:true,queue:checked,message:`${checked.length} ETA text${checked.length===1?'':'s'} queued due now. ${ids.size-checked.length} skipped because already queued/sent or no longer eligible.`});
 }catch(error){return NextResponse.json({message:error instanceof Error?error.message:'Could not update arrivals.'},{status:error instanceof ArrivalAccessError?403:400});}
}
