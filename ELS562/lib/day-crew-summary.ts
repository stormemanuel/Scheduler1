import type {ExportSection} from './export-documents';
export type DayCrewSummaryEntry={crewId:string;start:string;block:string;onsiteReplacement?:boolean};
const clock=(value:string)=>{const m=/^(\d{1,2}):(\d{2})/.exec(value);return m&&+m[1]<24&&+m[2]<60?`${m[1].padStart(2,'0')}:${m[2]}`:'';};
export function summarizeDayCrew(entries:DayCrewSummaryEntry[]){
 const people=new Map<string,DayCrewSummaryEntry[]>();
 for(const entry of entries){if(!entry.crewId)continue;const person=people.get(entry.crewId)||[];person.push(entry);people.set(entry.crewId,person);}
 let total=0,full=0,half=0,other=0,mixed=0,onsite=0;const times=new Map<string,number>();
 for(const person of people.values()){
  const working=person.filter(entry=>!entry.onsiteReplacement);
  // A person with a regular assignment is counted there, not twice as standby.
  if(!working.length){onsite++;continue;}
  total++;
  const blocks=new Set(working.map(entry=>entry.block==='full_day'?'full':entry.block==='half_day'?'half':'other'));
  if(blocks.size>1)mixed++;else if(blocks.has('full'))full++;else if(blocks.has('half'))half++;else other++;
  const first=working.map(entry=>clock(entry.start)).filter(Boolean).sort()[0]||'TBD';times.set(first,(times.get(first)||0)+1);
 }
 return {total,full,half,other,mixed,onsite,times:[...times.entries()].sort(([a],[b])=>a.localeCompare(b))};
}
export function dayCrewDivider(event:string,date:string,entries:DayCrewSummaryEntry[]):ExportSection{
 const summary=summarizeDayCrew(entries),label=(time:string)=>{if(time==='TBD')return time;const [h,m]=time.split(':').map(Number);return `${h%12||12}:${String(m).padStart(2,'0')} ${h>=12?'PM':'AM'}`;};
 return {heading:event,subheading:`LABOR — ${date}`,dayDivider:true,onsiteReplacementCount:summary.onsite,pageBreakBefore:true,pageBreakAfter:true,paragraphs:[`Total crew: ${summary.total}`,`Full days: ${summary.full}    Half days: ${summary.half}`,`Hourly / custom: ${summary.other}    Mixed blocks: ${summary.mixed}`,'Call times and crew counts:',...summary.times.map(([time,count])=>`${count} @ ${label(time)}`),'Working crew totals and call times exclude onsite replacements. Each person is counted once at their earliest working call. Mixed blocks means multiple day types.'],columns:['Crew who did not show','Replacement'],rows:Array.from({length:6},()=>['________________________________','________________________________'])};
}
