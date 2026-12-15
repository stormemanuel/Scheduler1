export const PAID_CANCELLATION_STATUSES=['cancelled','canceled','removed','declined','no_show_replaced'];
export const PAID_CANCELLATION_CODE='els_paid_cancellation_24h';
export const PAID_CANCELLATION_LABEL='Canceled within 24 hours — agreed shift cancellation pay';
export type PaidCancellation={kind:'paid_cancellation_24h';state:'pending'|'completed'|'failed';assignmentId:string;crewId:string;showId:string;date:string;name:string;area:string;po:string;role:string;start:string;end:string;amount:number;fullDayRate:number;payBasis:string;at:string;by:string;note:string};
export function readPaidCancellation(note:{note_code?:string;custom_note?:string|null}):PaidCancellation|null{
 if(note.note_code!==PAID_CANCELLATION_CODE)return null;try{const v=JSON.parse(note.custom_note||'');if(v.kind==='paid_cancellation_24h'&&['pending','completed','failed'].includes(v.state)&&['assignmentId','crewId','showId','date','name','area','po','role','start','end','at','by','note','payBasis'].every(key=>typeof v[key]==='string')&&Number.isFinite(v.amount)&&v.amount>0&&Number.isFinite(v.fullDayRate))return v;}catch{}return null;
}
export function paidCancellationMap(notes:unknown[]){const map=new Map<string,PaidCancellation>();for(const note of (notes.filter(note=>note&&typeof note==='object') as Array<{note_code?:string;custom_note?:string|null;created_at?:string}>).sort((a,b)=>String(a.created_at||'').localeCompare(String(b.created_at||'')))){const v=readPaidCancellation(note);if(v&&v.state!=='failed')map.set(v.assignmentId,v);}return map;}
export function isPaidCancellation(status:string|undefined|null,record?:PaidCancellation){return Boolean(record&&PAID_CANCELLATION_STATUSES.includes(String(status).toLowerCase()));}
