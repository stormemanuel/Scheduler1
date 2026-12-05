import type {ExportDocument} from './export-documents';
export function crewCallMinutes(value:unknown){const match=/\b(\d{1,2}):(\d{2})\s*(AM|PM)\b/i.exec(String(value||''));if(!match)return null;const hour=Number(match[1]),minute=Number(match[2]);return hour>=1&&hour<=12&&minute<60?(hour%12+(match[3].toUpperCase()==='PM'?12:0))*60+minute:null;}
function color(index:number){const hue=(index*137.508+45)%360,s=.7,l=.88;const a=s*Math.min(l,1-l);const channel=(n:number)=>{const k=(n+hue/30)%12;return Math.round(255*(l-a*Math.max(-1,Math.min(k-3,9-k,1)))).toString(16).padStart(2,'0');};return `#${channel(0)}${channel(8)}${channel(4)}`;}
export function highlightCrewCallTimes(document:ExportDocument,mode:'color'|'monochrome'='color'):ExportDocument{
 const times=[...new Set(document.sections.flatMap(section=>{const index=section.columns?.findIndex(c=>/time/i.test(c))??-1;return (section.rows||[]).flatMap((row,i)=>{if(section.rowKinds?.[i]&&section.rowKinds[i]!=='data')return [];const minutes=crewCallMinutes(row[index]);return minutes!==null&&minutes>480?[minutes]:[];});}))].sort((a,b)=>a-b);
 const colors=new Map(times.map((time,i)=>[time,color(i)]));
 return {...document,sections:document.sections.map(section=>{const index=section.columns?.findIndex(c=>/time/i.test(c))??-1;return {...section,rowColors:(section.rows||[]).map((row,i)=>section.rowKinds?.[i]&&section.rowKinds[i]!=='data'?null:mode==='monochrome'?(colors.has(crewCallMinutes(row[index])??-1)?'#bfbfbf':'#ffffff'):colors.get(crewCallMinutes(row[index])??-1)||null)};})};
}
