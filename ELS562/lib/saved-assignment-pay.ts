import type { AssignmentRecord, SubCallRecord } from "./events-types";
import type { MasterRateRecord } from "./rates-types";
import type { CrewRecord } from "./crew-types";
import { estimateAssignmentPay } from "./payroll-calculations";
import { hourlyOutMatches, type HourlyOutChange } from "./hourly-out-changes";
import { overtimeMatches, type OvertimeChange } from "./overtime-changes";
import { PAID_CANCELLATION_LABEL, isPaidCancellation, type PaidCancellation } from "./paid-cancellation";

function safeText(value: unknown, fallback = "") {
  if (value === null || value === undefined) return fallback;
  return String(value).trim() || fallback;
}

function assignmentIsReplacementStandbyClosed(status: string | null | undefined) {
  return safeText(status).toLowerCase() === "called_in_replacement_used";
}

export function canonicalPayrollRole(value: unknown) {
  const original = safeText(value);
  const normalized = original.toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();
  if (/\bled\b/.test(normalized) && !/engineer/.test(normalized)) return /working/.test(normalized) ? "LED Stagehand (Working Crew Lead)" : "LED Stagehand";
  if (/^lighting (?:assist|assistant)(?: working (?:crew )?lead)?$/.test(normalized)) return /working/.test(normalized) ? "Lighting Stagehand (Working Crew Lead)" : "Lighting Stagehand";
  return original;
}

export function assignmentRateOverrideMap(rows: unknown[]) {
  const map = new Map<string, number>();
  for (const row of rows) {
    const typed = row as { assignment_id?: string | null; note_code?: string | null; custom_note?: string | null };
    if (safeText(typed.note_code) !== "assignment_rate_override") continue;
    const assignmentId = safeText(typed.assignment_id);
    const rate = Number(String(typed.custom_note || "").replace(/[^0-9.]/g, ""));
    if (assignmentId && !map.has(assignmentId) && Number.isFinite(rate) && rate > 0) map.set(assignmentId, rate);
  }
  return map;
}

// Shared by Events and Payroll so approved premiums replace forecast pay in both views.
export function savedAssignmentPay(options: {
  assignment: AssignmentRecord;
  call: SubCallRecord;
  crew?: CrewRecord;
  masterRates: MasterRateRecord[];
  linkedMasterRate?: MasterRateRecord | null;
  rateCity: string;
  fullDayRateOverride?: number;
  cancellationRecord?: PaidCancellation;
  hourlyChange?: HourlyOutChange;
  overtime?: OvertimeChange;
}) {
  const { assignment, call, crew, masterRates, linkedMasterRate, rateCity, fullDayRateOverride,
    cancellationRecord, hourlyChange, overtime } = options;
  const paidCancellation = isPaidCancellation(assignment.status, cancellationRecord);
  const subCallId = assignment.sub_call_id;
  const laborDayId = safeText(call.labor_day_id);
  const cleanCall: SubCallRecord = {
    id: safeText(call.id, subCallId),
    labor_day_id: laborDayId,
    area: safeText(call.area, "Imported Call"),
    po_number: safeText(call.po_number) || null,
    assigned_coordinator_user_id: safeText(call.assigned_coordinator_user_id) || null,
    // Preserve the role actually saved on the sub-call. A stale linked
    // master-rate row must not silently relabel custom work for Payroll.
    role_name: canonicalPayrollRole(safeText(call.role_name) || safeText(linkedMasterRate?.role_name, "General AV")),
    master_rate_id: (/\bled\b/.test(canonicalPayrollRole(call.role_name).toLowerCase()) && !/engineer/.test(canonicalPayrollRole(call.role_name).toLowerCase())) || /^lighting stagehand/i.test(canonicalPayrollRole(call.role_name)) ? null : safeText(call.master_rate_id) || null,
    start_time: safeText(assignment.start_time) || safeText(call.start_time),
    end_time: safeText(assignment.end_time) || safeText(call.end_time),
    crew_needed: Number.isFinite(Number(call.crew_needed)) ? Number(call.crew_needed) : 1,
    notes: safeText(call.notes),
    day_type: safeText(assignment.day_type) || safeText(call.day_type) || null,
    one_hour_walkaway: Boolean(call.one_hour_walkaway),
  };
  if(paidCancellation&&cancellationRecord)Object.assign(cleanCall,{area:cancellationRecord.area,role_name:cancellationRecord.role,start_time:cancellationRecord.start,end_time:cancellationRecord.end});
  let estimate = estimateAssignmentPay({ call: cleanCall, crew, masterRates, rateCity, fullDayRateOverride });
  if (assignmentIsReplacementStandbyClosed(assignment.status)) {
    estimate = {
      ...estimate,
      amount: 0,
      payLabel: "Called in — paid through replacement role",
      rateSource: "Standby closed",
    };
  }
  if(paidCancellation&&cancellationRecord)estimate={...estimate,amount:cancellationRecord.amount,durationHours:0,payLabel:`${PAID_CANCELLATION_LABEL} (${cancellationRecord.payBasis})`,rateSource:'Recorded agreed cancellation pay',fullDayRate:cancellationRecord.fullDayRate};
  const hourlyOut=!paidCancellation&&hourlyOutMatches(hourlyChange,cleanCall.start_time,cleanCall.end_time,cleanCall.day_type||'');
  const premiumPay=!paidCancellation&&(!hourlyOut||Boolean(overtime&&hourlyChange&&overtime.at>hourlyChange.at))&&overtimeMatches(overtime,cleanCall.start_time,cleanCall.end_time)?overtime:undefined;
  if(premiumPay)estimate={...estimate,amount:Math.round((premiumPay.baseAmount+premiumPay.otPay+premiumPay.dtPay)*100)/100,payLabel:`Approved extra time · ${premiumPay.otHours}h OT · ${premiumPay.dtHours}h DT`,rateSource:'Approved OT / DT in Changes',fullDayRate:premiumPay.fullDayRate};
  return { cleanCall, estimate, hourlyOut, premiumPay };
}
