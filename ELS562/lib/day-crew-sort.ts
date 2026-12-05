import type {ExportCell} from './export-documents';
import {crewCallMinutes} from './crew-call-highlights';
/** Sort individual crew rows so assignment-specific call times control check-in order. */
export function sortDayCrewRowsByTime(rows:ExportCell[][]){
 return rows.filter(row=>row.some(value=>String(value??'').trim())).map((row,index)=>({row,index})).sort((a,b)=>{
  const time=(row:ExportCell[])=>crewCallMinutes(row[2])??Infinity;
  const left=time(a.row),right=time(b.row);
  return (left===right?0:left-right)||String(a.row[1]??'').localeCompare(String(b.row[1]??''),undefined,{numeric:true,sensitivity:'base'})||String(a.row[0]??'').localeCompare(String(b.row[0]??''))||a.index-b.index;
 }).map(item=>item.row);
}
