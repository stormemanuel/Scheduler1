import type { ImportedCrewRow, ImportedEventData } from "./event-import";

export function isNmrLaborDocument(text: string) {
  return /LABOR (?:POSITION SUMMARY|SUMMARY)/i.test(text) && /NMR REFERENCE NUMBER/i.test(text) && /DAILY TIME RANGE/i.test(text);
}

const clock = String.raw`\d{1,2}(?::\d{2}){0,2}\s*[AP]\.?M\.?`;
const range = new RegExp(`(${clock})\\s*(?:[-–—|]|to)\\s*(${clock})`, "i");
const datePattern = /\b(\d{1,2})\/(\d{1,2})\/(20\d{2}|\d{2})\b/;
function isoDate(text: string) {
  const m = text.match(datePattern);
  if (!m) {
    const longDate = text.match(/\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2}),?\s+(20\d{2})\b/i);
    if (!longDate) return "";
    const parsed = new Date(`${longDate[1]} ${longDate[2]}, ${longDate[3]} 12:00:00 GMT`);
    return Number.isNaN(parsed.getTime()) ? "" : parsed.toISOString().slice(0,10);
  }
  const year = m[3].length === 2 ? `20${m[3]}` : m[3];
  const value = `${year}-${m[1].padStart(2,"0")}-${m[2].padStart(2,"0")}`;
  return new Date(`${value}T12:00:00Z`).toISOString().slice(0,10) === value ? value : "";
}
function time(text: string) {
  const m = text.match(/(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*([AP])/i);
  if (!m || +m[1] < 1 || +m[1] > 12 || +(m[2] || 0) > 59) return "";
  return `${String(+m[1] % 12 + (/p/i.test(m[3]) ? 12 : 0)).padStart(2,"0")}:${m[2] || "00"}`;
}

// A numeric suffix is a seat number; L2 and other legitimate role levels survive.
export function nmrPositionName(value: string, normalizeRole: (value: string) => string) {
  return normalizeRole(value.replace(/\s+\d{2,3}$/, "").trim());
}

export function parseNmrLaborDocument(text: string, overrides: Partial<ImportedEventData["show"]>, normalizeRole: (value: string) => string): ImportedEventData {
  const rawLines = text.replace(/\r/g, "").split("\n").filter(line => line.trim());
  const lines = rawLines.map(line => line.replace(/\s+/g," ").trim()).filter(Boolean);
  const rows: ImportedCrewRow[] = [];
  const rejected: string[] = [];
  const seenSeats = new Set<string>();
  const review: string[] = [];
  let equipment = false, active = false, date = "", area = "", booth = "", po = "", ro = "", contact = "", contactPhone = "", planner = "";
  let eventName = "", eventReference = "", venue = "", address = "", city = "", state = "";
  const valueAfter = (line: string, pattern: RegExp, index: number) => {
    const m = line.match(pattern);
    if (!m) return "";
    return line.slice((m.index || 0) + m[0].length).replace(/^\s*[:|=-]\s*/, "").trim() || (/^[A-Z][A-Z /|]+$/.test(lines[index+1] || "") ? "" : lines[index+1] || "");
  };
  for (let i=0;i<lines.length;i++) {
    const line = lines[i];
    const title = line.match(/^([A-Z][A-Z0-9]*\d{2})\s*\|\s*(.*?)\s*\|\s*([^|]+),\s*([A-Z]{2})$/);
    if (title && !equipment) { eventReference = title[1]; eventName = `${title[1]} — ${title[2]}`; city = title[3].trim(); state = title[4]; }
    if (/\bPICK\s+SHEET\b/i.test(line)) { equipment = true; active = false; date = ""; continue; }
    // Equipment continuation pages stay excluded until an explicit labor heading.
    if (/\bLABOR (?:POSITION SUMMARY|SUMMARY)\b/i.test(line)) {
      const following = lines.slice(i + 1, i + 40).join("\n").split(/PICK\s+SHEET|LABOR (?:POSITION SUMMARY|SUMMARY)/i)[0];
      if (equipment && !(/NMR REFERENCE NUMBER/i.test(following) && /BOOTH DESCRIPTION/i.test(following) && /LABOR POSITION DESCRIPTION/i.test(following))) continue;
      equipment = false; active = true;
      // Continuation pages repeat the heading but contain the remaining seats
      // from the previous day. Only a new booth block resets the call context.
      if (/BOOTH DESCRIPTION/i.test(following)) { date = ""; area = booth = po = ro = contact = contactPhone = planner = ""; }
      continue;
    }
    if (equipment) continue;
    if (rawLines[i].includes("\t")) {
      const [left = "", middle = "", right = ""] = rawLines[i].split("\t").map(value => value.trim());
      if (/LOCATION:|BOOTH DESCRIPTION|BOOTH NUMBER|VENDOR INFORMATION|LABOR\/EXPENSES|^NAME:|^EMAIL:|NMR LABOR PLANNER/i.test(line)) continue;
      if (left && !/^\d/.test(left) && !/,\s*[A-Z]{2}$/.test(left)) venue = left;
      if (/^\d/.test(left)) address = left;
      const location = left.match(/^(.*?),\s*([A-Z]{2})(?:\s+\d{5})?$/);
      if (location) { city = location[1].trim(); state = location[2]; }
      if (middle && /^\d+[A-Za-z-]*$/.test(middle)) booth = middle;
      else if (!area && middle && !/^(?:LABOR\/EXPENSES|VENDOR|BOOTH|NAME:|EMAIL:)/i.test(middle)) area = middle;
      if (/\d{3}[-.) ]+\d{3}[-. ]+\d{4}/.test(right)) planner = right;
      continue;
    }
    let value = valueAfter(line, /\b(?:EVENT|SHOW)(?:\s+(?:NAME|TITLE)\b|\s*:)/i, i);
    if (value) eventName = value;
    value = valueAfter(line, /\b(?:EVENT|SHOW)\s+(?:REFERENCE(?: NUMBER)?|CODE)\b/i, i);
    if (value) eventReference = value;
    value = valueAfter(line, /\b(?:VENUE(?: NAME)?|FACILITY)\b/i, i);
    if (value && !/ADDRESS/i.test(line)) venue = value;
    value = valueAfter(line, /\b(?:VENUE ADDRESS|ADDRESS)\b/i, i); if (value) address = value;
    value = valueAfter(line, /BOOTH DESCRIPTION\s*\|\s*NAME/i, i);
    if (value) {
      const combined = /BOOTH NUMBER\s*\|\s*AREA/i.test(line);
      if (combined) { const next = lines[i+1] || ""; const pair = next.match(/^(.*?)\s+(\d+[A-Za-z-]*)$/); if (pair) {area=pair[1];booth=pair[2];} }
      else area = value;
    }
    value = valueAfter(line, /BOOTH NUMBER\s*\|\s*AREA/i, i);
    if (value && !/BOOTH DESCRIPTION/i.test(line)) booth = value;
    const reference = line.match(/\bRO\s*[-:#]?\s*(\d+)\b/i) || (/NMR REFERENCE NUMBER/i.test(line) ? (lines[i+1] || "").match(/(?:RO\s*)?(\d{5,})/i) : null);
    if (reference) ro = `RO${reference[1]}`;
    const purchaseOrder = line.match(/\bPO\s*[-:#]?\s*(\d+)\b/i) || (/PURCHASE ORDER|PO NUMBER/i.test(line) ? (lines[i+1] || "").match(/(?:PO\s*)?(\d{5,})/i) : null);
    if (purchaseOrder) po = `PO${purchaseOrder[1]}`;
    value = valueAfter(line, /ON[- ]SITE CONTACT(?: NAME)?/i, i);
    if (value && !/CONTACT\s*(?:PHONE|NUMBER)/i.test(line)) contact = value;
    value = valueAfter(line, /(?:ON[- ]SITE )?CONTACT (?:PHONE|NUMBER)/i, i);
    if (value) contactPhone = value;
    if (!active) continue;
    const foundDate = isoDate(line);
    if (foundDate) date = foundDate;
    const m = line.match(range);
    if (!m || /DAILY TIME RANGE|LABOR POSITION DESCRIPTION/i.test(line)) continue;
    let before = line.slice(0,m.index).replace(datePattern, "").replace(/^(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)[, ]*/i, "").trim();
    const after = line.slice((m.index || 0)+m[0].length).trim();
    // Header times do not supply individual position hours.
    if (!before || !/[a-z]/i.test(before) || /^(?:DAILY|DATE|TIME|TOTAL|LABOR SUMMARY)\b/i.test(before)) continue;
    const leadingQty = before.match(/^(\d+)\s+(.+)$/);
    let values: number[], quantity: number, roleRaw: string, seat: string;
    const numbersAfter = after.match(/\d+(?:\.\d+)?/g)?.map(Number) || [];
    if (leadingQty) {
      quantity = Number(leadingQty[1]);
      roleRaw = leadingQty[2];
      seat = roleRaw.match(/\s+(\d{2,3})$/)?.[1] || "";
      values = [quantity, ...numbersAfter];
    } else {
      // Also accept labor summaries with the quantity after the position name.
      const seatPattern = /(?<=[A-Za-z)])\s+(?:0\d{1,2}(?=\s|$)|\d{2,3}(?=\s+\d+(?:\.\d+)?(?:\s|$)))/;
      seat = before.match(seatPattern)?.[0]?.trim() || "";
      before = before.replace(seatPattern, "");
      const prefix = before.match(/^(.*?)\s+((?:\d+(?:\.\d+)?\s*)+)$/);
      roleRaw = prefix ? prefix[1] : before;
      const numbersBefore = prefix ? prefix[2].trim().split(/\s+/).map(Number) : [];
      values = [...numbersBefore, ...numbersAfter];
      quantity = values[0];
    }
    const position = nmrPositionName(roleRaw, normalizeRole);
    if (!date || !area || !position || !Number.isInteger(quantity) || quantity < 1 || !time(m[1]) || !time(m[2])) {rejected.push(line);continue;}
    const start = time(m[1]), end = time(m[2]);
    const seatKey = [area, booth, po, ro, date, position, start, end, seat].join("|");
    if (seat && seenSeats.has(seatKey)) continue;
    if (seat) seenSeats.add(seatKey);
    const hours = values.slice(1);
    const duration = ((+end.slice(0,2)*60 + +end.slice(3)) - (+start.slice(0,2)*60 + +start.slice(3)) + 1440) % 1440 / 60;
    const flags: string[] = [];
    const eventSuffix = eventReference ? new RegExp(`\\s*(?:@|[-–—|])?\\s*${eventReference}\\s*$`, "i") : null;
    const areaName = eventSuffix ? area.replace(eventSuffix, "").trim() : area;
    rows.push({area:areaName,boothNumber:booth,poNumber:po,roNumber:ro,date,name:"",phone:"",position,crewNeeded:quantity,startTime:start,endTime:end,timeRange:m[0],clientRate:null,
      dayType:duration <= 5 ? "half_day" : "full_day",
      sourceHours:{regular:hours[0] ?? null,overtime:hours[1] ?? null,doubleTime:hours[2] ?? null,total:hours[3] ?? null},
      reviewFlags:flags, notes:[contact || contactPhone ? `On-site contact: ${[contact,contactPhone].filter(Boolean).join(" · ")}` : "", planner ? `NMR labor planner: ${planner}` : ""].filter(Boolean).join("\n") || undefined});
  }
  if (!rows.length) throw new Error("NMR labor document detected, but no valid labor rows could be read. Review the PDF layout before importing.");
  if (rejected.length) review.push(`${rejected.length} NMR labor rows could not be read; review the source before importing.`);
  const eventMatch = (eventName || lines.filter(line => !/RO\s*\d|PO\s*\d|REFERENCE NUMBER/i.test(line)).join(" ")).match(/\b([A-Z][A-Z0-9]{1,15}(?:\d{2}|20\d{2}))\b/);
  eventReference = overrides.show_reference_number || eventReference.match(/\b(?!RO\d|PO\d)[A-Z][A-Z0-9]{1,15}\d{2}\b/i)?.[0] || eventMatch?.[1] || "";
  if (!eventName) review.push("Event name was not found. Enter it before importing.");
  if (!eventReference) review.push("Event reference was not found. Enter it before importing.");
  if (!venue || !address) review.push("Review the event venue and address before importing.");
  const cityMatch = address.match(/([^,]+),\s*([A-Z]{2})\b(?:\s+\d{5})?\s*$/);
  if (cityMatch) {city=cityMatch[1].trim();state=cityMatch[2];}
  const dates = [...new Set(rows.map(row=>row.date))].sort();
  return {sourceType:"pdf",importFormat:"estimate",formatSource:"nmr_labor",needsReview:review,rows,
    show:{source_format:"nmr_labor",name:overrides.name || eventName || eventReference || "NMR Labor Call",show_reference_number:eventReference,import_format:"estimate",client:overrides.client || "NMR Events",venue:overrides.venue || venue,event_location:overrides.event_location || [address, city && state && !address.includes(city) ? `${city}, ${state}` : ""].filter(Boolean).join(", "),rate_city:overrides.rate_city || [city,state].filter(Boolean).join(", ") || "Default",show_start:overrides.show_start || dates[0],show_end:overrides.show_end || dates[dates.length-1],notes:overrides.notes || "Imported NMR labor requirements. Source hours are for review; ELS payroll rules apply."},
    importDebug:{extractedRows:lines,reconstructedRows:rows.map(row=>`${row.date} ${row.area} ${row.position} ${row.crewNeeded} ${row.timeRange}`),detectedDates:dates,detectedCurrencyValues:[],detectedGroupingHeaders:[...new Set(rows.map(row=>row.area))],rejectedRows:rejected}};
}
