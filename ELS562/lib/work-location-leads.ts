import {workLocation} from './schedule-locations';
export type LocationLead={name:string;phone:string};
export function readLocationLeads(value:unknown):Record<string,LocationLead>{
 try{const parsed=typeof value==='string'?JSON.parse(value||'{}'):value;if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))return {};return Object.fromEntries(Object.entries(parsed).filter(([,v])=>v&&typeof v==='object').map(([key,v])=>[key,{name:String((v as LocationLead).name||''),phone:String((v as LocationLead).phone||'')} ]));}catch{return {};}
}
export function locationLeadKey(location:string){return location.replace(/\s+/g,' ').trim().toLowerCase();}
export function locationCrewLead(show:Parameters<typeof workLocation>[0],call:Parameters<typeof workLocation>[1],meta:{location_crew_leads?:string;crew_lead_name?:string;crew_lead_phone?:string}){
 const location=locationLeadKey(workLocation(show,call)),lead=readLocationLeads(meta.location_crew_leads)[location];
 if(lead&&(lead.name.trim()||lead.phone.trim()))return lead;
 return location===locationLeadKey(workLocation(show,{}))?{name:meta.crew_lead_name||'',phone:meta.crew_lead_phone||''}:{name:'',phone:''};
}
export function locationCrewLeadSection(show:Parameters<typeof workLocation>[0],call:Parameters<typeof workLocation>[1],meta:Parameters<typeof locationCrewLead>[2]){
 const lead=locationCrewLead(show,call,meta);return [lead.name?`Crew Lead: ${lead.name}`:'',lead.phone?`Phone: ${lead.phone}`:''].filter(Boolean).join('\n');
}
export function locationCrewLeadSummary(show:Parameters<typeof workLocation>[0],locations:string[],meta:Parameters<typeof locationCrewLead>[2]){
 if(!Object.keys(readLocationLeads(meta.location_crew_leads)).length)return '';
 const unique=[...new Map(locations.map(location=>[locationLeadKey(location),location])).values()];
 return unique.map(location=>{const contact=locationCrewLeadSection(show,{location},meta);return contact?(unique.length>1?`${location}\n${contact}`:contact):'';}).filter(Boolean).join('\n\n');
}
