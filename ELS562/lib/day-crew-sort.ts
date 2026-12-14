import type {ExportCell,ExportSection} from './export-documents';
import {crewCallMinutes} from './crew-call-highlights';
// Keep the two replacement groups together after booked working positions.
export function onsiteReplacementRank(value:unknown){const role=String(value||'').toLowerCase().replace(/[-_]+/g,' ').replace(/\s+/g,' ').trim();return /^(?:on site|onsite) (?:replacement|standby)$/.test(role)?1:/^(?:call next replacement|on call replacement|on call standby|replacement standby)$/.test(role)?2:0;}
export function replacementSectionsLast(sections:ExportSection[]){
 const rank=(section:ExportSection)=>{const index=section.columns?.findIndex(column=>/position|role/i.test(column))??-1;const rows=(section.rows||[]).filter((row,i)=>(!section.rowKinds?.[i]||section.rowKinds[i]==='data')&&row.some(value=>String(value??'').trim()));return rows.length&&rows.every(row=>onsiteReplacementRank(row[index]))?Math.min(...rows.map(row=>onsiteReplacementRank(row[index]))):0;};
 return [...sections].sort((a,b)=>rank(a)-rank(b));
}
/** Put overnight end times after evening end times for the same call. */
export function crewShiftEndMinutes(value: unknown) {
 const start = crewCallMinutes(value);
 const match = String(value || '').match(/[-–—]\s*(\d{1,2}:\d{2}\s*(?:AM|PM))/i);
 const end = match ? crewCallMinutes(match[1]) : null;
 if (start === null || end === null) return Infinity;
 return end <= start ? end + 1440 : end;
}
/** Sort individual crew rows so assignment-specific call times control check-in order. */
export function sortDayCrewRowsByTime(rows:ExportCell[][]){
 return rows.filter(row=>row.some(value=>String(value??'').trim())).map((row,index)=>({row,index})).sort((a,b)=>{
  const time=(row:ExportCell[])=>crewCallMinutes(row[2])??Infinity;
  const left=time(a.row),right=time(b.row),endLeft=crewShiftEndMinutes(a.row[2]),endRight=crewShiftEndMinutes(b.row[2]);
  return (left===right?0:left-right)||onsiteReplacementRank(a.row[3])-onsiteReplacementRank(b.row[3])||(endLeft===endRight?0:endLeft-endRight)||String(a.row[1]??'').localeCompare(String(b.row[1]??''),undefined,{numeric:true,sensitivity:'base'})||String(a.row[0]??'').localeCompare(String(b.row[0]??''))||a.index-b.index;
 }).map(item=>item.row);
}

/** Alphabetical check-in order within each day/work-location section. */
export function sortDayCrewRowsByName(rows: ExportCell[][]) {
 return rows.filter(row=>row.some(value=>String(value??'').trim())).map((row,index)=>({row,index})).sort((a,b)=>
  Number(String(a.row[0])==='No crew assigned yet.')-Number(String(b.row[0])==='No crew assigned yet.')
  ||String(a.row[0]??'').localeCompare(String(b.row[0]??''),undefined,{sensitivity:'base',numeric:true})
  ||String(a.row[2]??'').localeCompare(String(b.row[2]??''))
  ||String(a.row[1]??'').localeCompare(String(b.row[1]??''),undefined,{sensitivity:'base',numeric:true})||a.index-b.index
 ).map(item=>item.row);
}
