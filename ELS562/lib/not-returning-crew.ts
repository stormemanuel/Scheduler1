import type {ExportDocument} from './export-documents';
export type NextDayCrewEntry={crewId:string;name:string;phone:string;date:string;area:string;position:string;location:string;start:string;end:string};
export function nextCrewCalendarDate(date:string){
 const parsed=new Date(`${date}T12:00:00Z`);
 if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(parsed.getTime())||parsed.toISOString().slice(0,10)!==date)throw new Error('Choose a valid labor date.');
 parsed.setUTCDate(parsed.getUTCDate()+1);return parsed.toISOString().slice(0,10);
}
function clock(value:string){const [h,m]=String(value).split(':').map(Number);return Number.isFinite(h)?`${h%12||12}:${String(m||0).padStart(2,'0')} ${h>=12?'PM':'AM'}`:'TBD';}
export function notReturningCrew(entries:NextDayCrewEntry[],date:string){
 const nextDate=nextCrewCalendarDate(date),back=new Set(entries.filter(row=>row.date===nextDate).map(row=>row.crewId));
 const current=new Map<string,NextDayCrewEntry[]>();
 for(const entry of entries){if(entry.date!==date||!entry.crewId)continue;const group=current.get(entry.crewId)||[];group.push(entry);current.set(entry.crewId,group);}
 const unique=(values:string[])=>[...new Set(values.filter(Boolean))];
 const rows=[...current.entries()].filter(([id])=>!back.has(id)).map(([crewId,shifts])=>{
  shifts=[...shifts].sort((a,b)=>a.start.localeCompare(b.start)||a.area.localeCompare(b.area));
  return {crewId,name:shifts[0].name,phone:shifts.find(row=>row.phone)?.phone||'',areas:unique(shifts.map(row=>row.area)),positions:unique(shifts.map(row=>row.position)),locations:unique(shifts.map(row=>row.location)),shifts:unique(shifts.map(row=>`${clock(row.start)}–${clock(row.end)}${row.end&&row.start&&row.end.slice(0,5)<=row.start.slice(0,5)?' (next day)':''}`))};
 }).sort((a,b)=>a.name.localeCompare(b.name,undefined,{sensitivity:'base',numeric:true})||a.crewId.localeCompare(b.crewId));
 return {nextDate,total:current.size,returning:current.size-rows.length,rows};
}
export function notReturningDocument(event:string,date:string,entries:NextDayCrewEntry[],limitedScope=false):ExportDocument{
 const summary=notReturningCrew(entries,date);
 return {title:`${event} — Not back the next day`,layout:'wide-table',pdfOrientation:'landscape',meta:[['Working date',date],['Following calendar day',summary.nextDate],['Not scheduled back',String(summary.rows.length)]],sections:[{
  heading:`Crew working ${date} — not scheduled ${summary.nextDate}`,
  paragraphs:[`Based on ${limitedScope?'your visible assignments on this event':'this event’s current assignments'}. Confirm availability and any other work before arranging overtime.`,...(summary.rows.length?[]:['No crew match this reference list.'])],
  columns:['Name','Booth / Area','Scheduled shift','Position','Phone','Work location'],
  rows:summary.rows.map(row=>[row.name,row.areas.join('\n'),row.shifts.join('\n'),row.positions.join('\n'),row.phone,row.locations.join('\n')]),
 }]};
}
