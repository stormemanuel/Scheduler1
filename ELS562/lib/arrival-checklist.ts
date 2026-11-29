export type ArrivalMark = {assignment_id:string;crew_id:string;labor_date:string;start_time:string;present:boolean;marked_at:string;marked_by:string};
export type ArrivalRow = {assignment_id:string;crew_id:string;crew_name:string;phone:string;labor_date:string;start_time:string;end_time:string;start_at:string;end_at:string;area:string;meetup:string;present:boolean;marked_at:string;message_key:string};
const marker=/\[\[ELS_ARRIVALS:([^\]]*)\]\]/gi;
export function stripArrivals(notes?:string|null){return String(notes||'').replace(marker,'').replace(/\n{3,}/g,'\n\n').trim();}
export function readArrivals(notes?:string|null):ArrivalMark[]{
 const encoded=/\[\[ELS_ARRIVALS:([^\]]*)\]\]/i.exec(String(notes||''))?.[1];if(!encoded)return [];
 try{const rows:unknown=JSON.parse(decodeURIComponent(encoded));return Array.isArray(rows)?rows.filter((row):row is ArrivalMark=>row&&typeof row.assignment_id==='string'&&typeof row.crew_id==='string'&&typeof row.labor_date==='string'&&typeof row.start_time==='string'&&typeof row.present==='boolean'&&typeof row.marked_at==='string'&&typeof row.marked_by==='string'):[];}catch{return [];}
}
export function notesWithArrivals(notes:string|null|undefined,marks:ArrivalMark[]){return [stripArrivals(notes),marks.length?`[[ELS_ARRIVALS:${encodeURIComponent(JSON.stringify(marks))}]]`:''].filter(Boolean).join('\n');}
export function arrivalClock(value?:string|null){const m=/^(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec(String(value||'').trim());return m&&Number(m[1])<24&&Number(m[2])<60?`${m[1].padStart(2,'0')}:${m[2]}`:'';}
export function arrivalClockLabel(value:string){const time=arrivalClock(value);if(!time)return 'Time TBD';const [h,m]=time.split(':').map(Number);return `${h%12||12}:${String(m).padStart(2,'0')} ${h>=12?'PM':'AM'}`;}
export function arrivalZonedTime(date:string,time:string,timezone:string){
 if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!arrivalClock(time))return '';
 const [year,month,day]=date.split('-').map(Number),[hour,minute]=time.split(':').map(Number);
 const target=Date.UTC(year,month-1,day,hour,minute);if(new Date(Date.UTC(year,month-1,day)).toISOString().slice(0,10)!==date)return '';
 let utc=target;for(let i=0;i<3;i++){const parts=new Intl.DateTimeFormat('en-US',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(new Date(utc));const part=(type:string)=>Number(parts.find(p=>p.type===type)?.value||0);utc+=target-Date.UTC(part('year'),part('month')-1,part('day'),part('hour'),part('minute'),part('second'));}return new Date(utc).toISOString();
}
export function arrivalMessageKey(assignmentId:string,date:string,start:string){return `arrival_eta_${assignmentId}_${date}_${arrivalClock(start).replace(':','')}`;}
export function arrivalBlockReason(row:ArrivalRow,now=Date.now()){
 if(row.present)return 'Already checked in.';
 const start=Date.parse(row.start_at),end=Date.parse(row.end_at);
 if(!Number.isFinite(start)||!Number.isFinite(end)||end<=start)return 'A valid start and end time are required.';
 if(now>=end)return 'This shift has already ended.';
 if(!row.phone)return 'No phone number is saved.';
 return '';
}
export function arrivalMeetup(value?:string|null){
 const meetup=String(value||'').trim();
 return !meetup||/^(?:Confirm the meeting point at this work location with your coordinator|Confirm with coordinator|the meet-up location \(confirm with your coordinator\))\.?$/i.test(meetup)?'the meet-up location':meetup;
}
export function arrivalEtaMessage(row:ArrivalRow,showName:string,senderName:string,now=Date.now()){
 const first=row.crew_name.trim().split(/\s+/)[0]||'there';
 const timing=now<Date.parse(row.start_at)?"it's almost your":'it is your';
 return `Hello ${first}, ${timing} ${arrivalClockLabel(row.start_time)} call time for ${showName}, and you have not signed in at ${arrivalMeetup(row.meetup)}. What is your ETA?\n\nPlease respond ASAP. If we have not heard from you and you are more than 15 minutes late, you may be replaced.\n\nThank you.\n\nCoordinator: ${senderName||'Emanuel Labor Services'}\nEmanuel Labor Services`;
}
