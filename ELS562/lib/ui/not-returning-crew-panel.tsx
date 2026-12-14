"use client";
import {useEffect,useState} from 'react';
import {notReturningCrew,notReturningDocument,type NextDayCrewEntry} from '@/lib/not-returning-crew';
import type {ExportDocument} from '@/lib/export-documents';
export function NotReturningCrewPanel({event,dates,entries,limitedScope,onExport,onRefresh}:{event:string;dates:string[];entries:NextDayCrewEntry[];limitedScope:boolean;onExport:(document:ExportDocument,date:string)=>Promise<void>;onRefresh:()=>Promise<void>}){
 const [chosen,setChosen]=useState(''),[search,setSearch]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const sorted=[...new Set(dates)].sort();
 useEffect(()=>{if(chosen||!dates.length)return;const now=new Date(),today=`${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}`;const options=[...new Set(dates)].sort();setChosen(options.find(value=>value>=today)||options.at(-1)||'');},[chosen,dates]);
 const date=sorted.includes(chosen)?chosen:sorted[0]||'';
 const summary=date?notReturningCrew(entries,date):null;
 const rows=summary?.rows.filter(row=>`${row.name} ${row.areas.join(' ')} ${row.positions.join(' ')} ${row.locations.join(' ')}`.toLowerCase().includes(search.toLowerCase()))||[];
 async function run(action:()=>Promise<void>){setBusy(true);setError('');try{await action();}catch(e){setError(e instanceof Error?e.message:'Could not load this reference list.');}finally{setBusy(false);}}
 return <section className="card compact"><h3>Not back the next day</h3><p>Use this list as a reference when arranging overtime. It compares the selected day with the following calendar day on this event, across all booths.</p>
 <div className="grid" style={{gridTemplateColumns:'repeat(auto-fit,minmax(220px,1fr))',gap:12}}><label>Working date<select aria-label="Overtime reference working date" value={date} disabled={busy} onChange={e=>{setChosen(e.target.value);setSearch('');}}>{sorted.map(day=><option key={day} value={day}>{day}</option>)}</select></label><label>Find crew or booth<input aria-label="Search overtime reference" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Name, booth, position, or location"/></label></div>
 {summary?<><p><strong>{summary.rows.length} not scheduled back on {summary.nextDate}</strong> · {summary.returning} scheduled again · {summary.total} crew on {date}</p><p className="small muted">{limitedScope?'Only assignments visible to your login are included. ':''}Not scheduled on this event does not establish availability for overtime or rule out other work.</p></>:null}
 <div className="toolbar"><button type="button" className="primary" disabled={busy||!summary?.rows.length} onClick={()=>void run(()=>onExport(notReturningDocument(event,date,entries,limitedScope),date))}>{busy?'Working…':'Print / Save overtime reference'}</button><button type="button" className="ghost" disabled={busy} onClick={()=>void run(onRefresh)}>Refresh crew</button></div>
 {search?<p className="small muted">Showing {rows.length} matching crew. The printable reference includes the full list for the selected date.</p>:null}
 {error?<p role="alert" className="error">{error}</p>:null}
 <div style={{overflowX:'auto',marginTop:12}}><table style={{width:'100%',minWidth:700}}><thead><tr><th>Crew member A–Z</th><th>Booth / Area</th><th>Scheduled shift</th><th>Position</th><th>Phone</th><th>Work location</th></tr></thead><tbody>{rows.map(row=><tr key={row.crewId}><td>{row.name}</td><td style={{whiteSpace:'pre-line'}}>{row.areas.join('\n')}</td><td style={{whiteSpace:'pre-line'}}>{row.shifts.join('\n')}</td><td>{row.positions.join(' / ')}</td><td>{row.phone?<a href={`tel:${row.phone.replace(/[^\d+]/g,'')}`}>{row.phone}</a>:''}</td><td>{row.locations.join(' / ')}</td></tr>)}</tbody></table></div>
 {!rows.length?<p className="small muted">{summary?.total?'No crew match this list. Everyone may be scheduled again the next day, or the search has no matches.':'No scheduled crew for this date.'}</p>:null}
 </section>;
}
