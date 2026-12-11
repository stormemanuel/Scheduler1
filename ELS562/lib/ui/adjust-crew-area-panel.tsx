"use client";
import { useState } from "react";

export type CrewAreaRow = {
  id: string; callId: string; dayId: string; date: string; name: string;
  area: string; location: string; position: string; start: string; end: string;
  customTime: boolean; readOnly: boolean;
};
function clock(value: string) {
  const [hour, minute] = value.split(":").map(Number);
  return Number.isFinite(hour) ? `${hour % 12 || 12}:${String(minute || 0).padStart(2,"0")} ${hour >= 12 ? "PM" : "AM"}` : value;
}
export function AdjustCrewAreaPanel({ rows, onSwap }: { rows: CrewAreaRow[]; onSwap: (first: CrewAreaRow, second: CrewAreaRow) => Promise<void> }) {
  const [chosenDay, setChosenDay] = useState("");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const days = [...new Map(rows.map(row => [row.dayId, row.date])).entries()].sort((a,b)=>a[1].localeCompare(b[1]));
  const day = days.some(([id])=>id===chosenDay) ? chosenDay : days[0]?.[0] || "";
  const first = rows.find(row=>row.id===selected[0] && row.dayId===day);
  const second = rows.find(row=>row.id===selected[1] && row.dayId===day);
  const visible = rows.filter(row=>row.dayId===day && `${row.name} ${row.area} ${row.location} ${row.position} ${clock(row.start)}`.toLowerCase().includes(query.toLowerCase())).sort((a,b)=>a.location.localeCompare(b.location)||a.start.localeCompare(b.start)||a.area.localeCompare(b.area,undefined,{numeric:true})||a.name.localeCompare(b.name));
  function choose(row: CrewAreaRow) {
    setMessage("");
    setSelected(current => current.includes(row.id) ? current.filter(id=>id!==row.id) : current.length<2 ? [...current,row.id] : [current[0],row.id]);
  }
  return <div className="card compact">
    <h3>Adjust crew area</h3>
    <p>Select two crew members on the same day to swap their booth assignments. Each person keeps their current shift times.</p>
    <div className="grid" style={{gridTemplateColumns:"repeat(auto-fit,minmax(220px,1fr))",gap:12}}>
      <label>Labor day<select value={day} disabled={busy} onChange={event=>{setChosenDay(event.target.value);setSelected([]);setMessage("");}}>{days.map(([id,date])=><option key={id} value={id}>{new Date(`${date}T12:00:00`).toLocaleDateString("en-US",{weekday:"long",month:"long",day:"numeric",year:"numeric"})}</option>)}</select></label>
      <label>Find crew or booth<input value={query} disabled={busy} onChange={event=>setQuery(event.target.value)} placeholder="Name, area, booth, or work location" /></label>
    </div>
    {first ? <div className="card compact" style={{marginTop:12,borderColor:"#d4a62a",background:"#fffdf2"}}>
      <strong>Review swap</strong>
      <p>{first.name}: {first.area} → {second?.area || "select another crew member"}<br/>Keeps {clock(first.start)}–{clock(first.end)}</p>
      {second ? <p>{second.name}: {second.area} → {first.area}<br/>Keeps {clock(second.start)}–{clock(second.end)}</p> : null}
      {second && (first.start.slice(0,5)!==second.start.slice(0,5) || first.end.slice(0,5)!==second.end.slice(0,5)) ? <p><strong>These shifts have different times. Each crew member keeps their own hours.</strong></p> : null}
      {second && first.callId===second.callId ? <p className="error">Choose someone from a different sub-call.</p> : null}
      {message && failed ? <p role="alert" className="error" style={{fontWeight:600}}>{message}</p> : null}
      <div className="toolbar"><button type="button" className="primary" disabled={busy || !second || first.callId===second.callId} onClick={async()=>{if(!second)return;setBusy(true);setMessage("");setFailed(false);try{await onSwap(first,second);setSelected([]);setMessage("Crew areas swapped. Shift times were kept. Send updated schedules when ready.");}catch(error){setFailed(true);setMessage(error instanceof Error?error.message:"Could not swap crew.");}finally{setBusy(false);}}}>{busy?"Swapping…":"Swap crew areas"}</button><button type="button" disabled={busy} onClick={()=>setSelected([])}>Clear selection</button></div>
    </div> : null}
    {message && !failed ? <p role="status">{message}</p> : null}
    <div style={{overflowX:"auto",marginTop:12}}><table style={{width:"100%",minWidth:620}}><thead><tr><th>Select</th><th>Crew member</th><th>Subgroup / Area</th><th>Shift</th><th>Position</th><th>Work location</th></tr></thead><tbody>{visible.map(row=><tr key={row.id} style={{background:selected.includes(row.id)?"#fff1b8":undefined}}><td><input type="checkbox" aria-label={`Select ${row.name} at ${row.area}`} checked={selected.includes(row.id)} disabled={busy||row.readOnly} onChange={()=>choose(row)}/></td><td>{row.name}{row.readOnly?<div className="small muted">View only</div>:null}</td><td>{row.area}</td><td>{clock(row.start)}–{clock(row.end)}{row.customTime?<div className="small"><strong>Individual times · kept when swapped</strong></div>:null}</td><td>{row.position}</td><td>{row.location}</td></tr>)}</tbody></table></div>
    {!visible.length ? <p className="small muted">No scheduled crew match this day and search.</p>:null}
  </div>;
}
