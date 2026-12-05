/** Presentation only: keep imported reference numbers intact for matching and search. */
export function areaDisplayLabel(area: string | null | undefined, booth?: string | string[] | null) {
  const original = String(area || "").trim();
  const inlineBooths = [...original.matchAll(/\bBooth\s*(?:Number|No\.?|#)?\s*:?\s*(TBD|[A-Z]*\d[A-Z0-9-]*)\b/gi)].map(match => match[1]);
  const name = original
    .replace(/\b(?:RO|PO)\s*[:#-]?\s*\d+[A-Z0-9]*(?:[.-][A-Z0-9]+)*\b/gi, " ")
    .replace(/\bBooth\s*(?:Number|No\.?|#)?\s*:?\s*(TBD|[A-Z]*\d[A-Z0-9-]*)\b/gi, " ")
    .replace(/\s+/g, " ").replace(/^[\s,;|/·–—-]+|[\s,;|/·–—-]+$/g, "").trim() || "Area TBD";
  const booths = [...new Set([...(Array.isArray(booth) ? booth : [booth]), ...inlineBooths]
    .map(value => String(value || "").replace(/^Booth\s*:?\s*/i, "").trim())
    .filter(value => value && !/^(TBD|N\/A|unknown)$/i.test(value)))];
  return booths.length ? `${name} · ${booths.length === 1 ? "Booth" : "Booths"} ${booths.join(" / ")}` : name;
}

/** One operational label per date; reference numbers remain internal. */
export function scheduleAreaSummary(rows: Array<{ dateLabel: string; area: string | null; booth?: string | null }>) {
  const labels = rows.map(row => ({ date: row.dateLabel, label: areaDisplayLabel(row.area, row.booth).replace(/ · Booths? /g, " Booth: ") }));
  const unique = [...new Set(labels.map(row => row.label))];
  return unique.length > 1 ? `Area:\n${[...new Set(labels.map(row => `${row.date}: ${row.label}`))].join("\n")}` : `Area: ${unique[0] || "Area TBD"}`;
}

/** Inherit only an unambiguous booth from the same area/site when a dated row lacks it. */
export function crewListAreaLabel(call:{area?:string|null;booth?:string|null;location:string;reference?:string|null},peers:Array<{area?:string|null;booth?:string|null;location:string;reference?:string|null}>){
 const own=areaDisplayLabel(call.area,call.booth);
 if(own.includes(' · Booth')||/^(?:Area TBD|Imported Call|Imported Area)$/i.test(own))return own;
 const key=(value:string)=>value.replace(/\s+/g,' ').trim().toLowerCase();
 const reference=(item:typeof call)=>key(String(item.reference||String(item.area||'').match(/\bRO\s*[:#-]?\s*\d+[A-Z0-9.-]*/i)?.[0]||'')).replace(/\s+/g,'');
 const labels=new Set<string>();
 for(const peer of peers){
  const name=areaDisplayLabel(peer.area).split(' · Booth')[0];
  if(key(name)!==key(own)||key(peer.location)!==key(call.location))continue;
  const ownReference=reference(call),peerReference=reference(peer);
  if(ownReference&&peerReference&&ownReference!==peerReference)continue;
  const label=areaDisplayLabel(peer.area,peer.booth);
  if(label.includes(' · Booth'))labels.add(label);
 }
 const values=[...labels];
 return values.length===1&&/ · Booth [A-Z0-9-]+$/i.test(values[0])?values[0]:own;
}
