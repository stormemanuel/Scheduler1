"use client";

import CoordinatorPurchaseOrders from "./coordinator-purchase-orders";

import { calculateCoordinatorPayments } from "@/lib/coordinator-payments";

import { isOwnerDrawPayee, isOwnerTechEvent, ownerNotesText, withOwnerTechEvent, applyOwnerPassThrough, ownerDrawTotalForEvent, paidOwnerDrawsForEvent } from "@/lib/owner-draws";

import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import type { PayrollCrewShowRow, PayrollEventSummary, PayrollYearTechSummary, PayrollPaymentStatus, PayrollCoordinatorPaymentSummary, PayrollPerformanceDiagnostics } from "@/lib/payroll-types";
import { payrollScheduledBy, mergePayrollPaymentState, addNetDays, lastPayrollWorkDate, validPayrollDate, type NetDays, type ScheduleMode } from "@/lib/payroll-scheduling";
import type { PurchaseOrderAdjustments } from "@/lib/payroll-calculations";
import type { ShowExpenseItemRecord } from "@/lib/financial-types";
import { estimateCoordinatorCompensation, formatPayrollDate, formatPayrollTime, money, purchaseOrderDisplayNumber } from "@/lib/payroll-calculations";
import { exportDocumentDocx, exportDocumentPdf, openDocumentInApp, type ExportDocument } from "@/lib/export-documents";

type Props = {
  initialRows: PayrollCrewShowRow[];
  initialEventSummaries: PayrollEventSummary[];
  availableYears: number[];
  initialYear: number;
  initialSummaryLoaded: boolean;
  initialError: string | null;
  initialDiagnostics?: PayrollPerformanceDiagnostics | null;
};

type SavePayload = {
  show_id: string;
  crew_id: string;
  paid: boolean;
  payment_status: PayrollPaymentStatus;
  payout_override: number | null;
  notes: string;
  scheduled_for: string | null;
  payment_terms_days?: NetDays;
  schedule_mode?: ScheduleMode;
};

type ReportView = "current" | "estimated";
type YearLoadProgress = { done: number; total: number; failed: number };
type ExpenseDraft = {
  category: string;
  description: string;
  amount: string;
  tax_treatment: string;
  receipt_status: string;
  expense_date: string;
  notes: string;
};

type EventFinancialPatch = {
  revenueOverride?: number | null;
  expenses?: number;
  financialNotes?: string;
  expenseItems?: ShowExpenseItemRecord[];
  taxReserveDone?: boolean;
  taxReserveDoneAt?: string | null;
  consecratedHandsDone?: boolean;
  consecratedHandsDoneAt?: string | null;
};

type PurchaseOrderDraft = {
  baseAmount: string;
  days: PurchaseOrderDayDraft[];
  overtimeHours: string; overtimeRate: string;
  doubleTimeHours: string; doubleTimeRate: string;
  mealPenaltyCount: string; mealPenaltyRate: string;
  shortTurnHours: string; shortTurnRate: string;
  otherDescription: string; otherAmount: string;
  lateHours: string; lateHourlyRate: string;
  negativeDescription: string; negativeAmount: string;
};

type PurchaseOrderDayDraft = {
  key: string;
  laborDate: string;
  description: string;
  note: string;
  calculatedDefaultAmount: string;
  calculatedOvertimeHours: string;
  calculatedOvertimeRate: string;
  defaultAmount: string;
  payMode: "day" | "hourly";
  regularHours: string;
  regularRate: string;
  scheduledHours: string;
  scheduledTime: string;
  overtimeHours: string;
  overtimeRate: string;
  doubleTimeHours: string;
  doubleTimeRate: string;
};

function purchaseOrderDraftFor(row: PayrollCrewShowRow): PurchaseOrderDraft {
  const po = row.purchaseOrder;
  const hasApprovedPremium=row.calls.some(call=>Boolean(call.premiumPay||call.hourlyOut));
  const hasPaidCancellation=row.calls.some(call=>/canceled within 24 hours/i.test(call.payLabel||''));
  const adjustments = po?.adjustments;
  const savedDaysByDate = new Map((po?.days ?? []).map((day) => [day.laborDate, day]));
  const callsByDate = new Map<string, typeof row.calls>();
  for (const call of row.calls) {
    const laborDate = String(call.laborDate || "").slice(0, 10);
    if (!laborDate) continue;
    callsByDate.set(laborDate, [...(callsByDate.get(laborDate) ?? []), call]);
  }
  const days: PurchaseOrderDayDraft[] = [...callsByDate.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([laborDate, calls]) => {
    const saved = savedDaysByDate.get(laborDate);
    const approvedPremium=calls.some(call=>Boolean(call.premiumPay||call.hourlyOut));
    const paidCancellation=calls.some(call=>/canceled within 24 hours/i.test(call.payLabel||''));
    const cancellationOnly=calls.every(call=>/canceled within 24 hours/i.test(call.payLabel||''));
    const description = [...new Set(calls.map((call) => [call.payLabel, call.roleName, call.area].filter(Boolean).join(" — ")).filter(Boolean))].join("; ");
    const defaults = calls.reduce((totals, call) => {
      const alternate = /alternate|standby|called in/i.test(String(call.payLabel || ""));
      const overtimeHours = call.premiumPay?.otHours ?? (!alternate && Number(call.durationHours || 0) > 10 ? Number(call.durationHours) - 10 : 0);
      const overtimeRate = Number(call.fullDayRate || 0) > 0 ? Number(call.fullDayRate) / 10 * 1.5 : 0;
      const overtimePay = call.premiumPay?.otPay ?? overtimeHours * overtimeRate;
      const doubleTimeHours=call.premiumPay?.dtHours ?? 0, doubleTimePay=call.premiumPay?.dtPay ?? 0;
      return {
        base: totals.base + Math.max(0, Number(call.amount || 0) - overtimePay - doubleTimePay),
        overtimeHours: totals.overtimeHours + overtimeHours,
        overtimePay: totals.overtimePay + overtimePay,
        doubleTimeHours:totals.doubleTimeHours+doubleTimeHours,doubleTimePay:totals.doubleTimePay+doubleTimePay,
      };
    }, { base: 0, overtimeHours: 0, overtimePay: 0, doubleTimeHours:0, doubleTimePay:0 });
    const allHourly=calls.every(call=>call.hourlyOut&&!call.premiumPay)&&calls.every(call=>Number(call.fullDayRate)===Number(calls[0].fullDayRate));
    const hourlyHours=calls.reduce((sum,call)=>sum+Math.min(10,Number(call.durationHours||0)),0),hourlyRate=Number(calls[0]?.fullDayRate||0)/10;
    const calculatedDefaultAmount = Math.round(defaults.base * 100) / 100;
    const calculatedOvertimeRate = defaults.overtimeHours > 0 ? Math.round(defaults.overtimePay / defaults.overtimeHours * 100) / 100 : 0;
    return {
      key: saved?.key || laborDate,
      laborDate,
      description: description || saved?.description || "Scheduled labor day",
      note: saved?.note || "",
      calculatedDefaultAmount: currencyText(calculatedDefaultAmount),
      calculatedOvertimeHours: defaults.overtimeHours ? String(Math.round(defaults.overtimeHours * 100) / 100) : "",
      calculatedOvertimeRate: calculatedOvertimeRate ? currencyText(calculatedOvertimeRate) : "",
      // Base pay is always regenerated from Events. Any assignment-specific
      // rate saved in Events is already reflected in call.amount. Do not carry
      // a stale/manual PO base rate forward into a new revision.
      defaultAmount: !paidCancellation && !approvedPremium && saved?.payMode === "hourly" ? currencyText(saved.defaultAmount) : currencyText(calculatedDefaultAmount),
      payMode: allHourly?"hourly":!paidCancellation && !approvedPremium && saved?.payMode === "hourly" ? "hourly" : "day",
      regularHours: allHourly?String(hourlyHours):paidCancellation||approvedPremium?"":String(saved?.regularHours ?? ""),
      regularRate: allHourly?currencyText(hourlyRate):!paidCancellation&&!approvedPremium&&saved?.regularRate ? currencyText(saved.regularRate) : "",
      scheduledHours: String(calls.reduce((sum, call) => sum + Math.max(0, Number(call.durationHours || 0)), 0)),
      scheduledTime: calls.map((call) => `${call.startTime || "?"}–${call.endTime || "?"}`).join("; "),
      overtimeHours: cancellationOnly?"":saved&&!approvedPremium ? (saved.overtimeHours ? String(saved.overtimeHours) : "") : defaults.overtimeHours ? String(Math.round(defaults.overtimeHours * 100) / 100) : "",
      overtimeRate: cancellationOnly?"":saved&&!approvedPremium ? (saved.overtimeRate ? currencyText(saved.overtimeRate) : "") : calculatedOvertimeRate ? currencyText(calculatedOvertimeRate) : "",
      doubleTimeHours: cancellationOnly?"":approvedPremium?String(defaults.doubleTimeHours||''):saved?.doubleTimeHours ? String(saved.doubleTimeHours) : "",
      doubleTimeRate: cancellationOnly?"":approvedPremium&&defaults.doubleTimeHours?currencyText(defaults.doubleTimePay/defaults.doubleTimeHours):saved?.doubleTimeRate ? currencyText(saved.doubleTimeRate) : "",
    };
  });
  if (!days.length && po?.days?.length) {
    days.push(...po.days.map((day): PurchaseOrderDayDraft => ({
      key: day.key,
      laborDate: day.laborDate,
      description: day.description,
      note: day.note || "",
      calculatedDefaultAmount: currencyText(day.defaultAmount),
      calculatedOvertimeHours: day.overtimeHours ? String(day.overtimeHours) : "",
      calculatedOvertimeRate: day.overtimeRate ? currencyText(day.overtimeRate) : "",
      defaultAmount: currencyText(day.defaultAmount),
      payMode: day.payMode === "hourly" ? "hourly" : "day",
      regularHours: String(day.regularHours ?? ""),
      regularRate: day.regularRate ? currencyText(day.regularRate) : "",
      scheduledHours: String(day.scheduledHours ?? ""),
      scheduledTime: day.scheduledTime || "",
      overtimeHours: day.overtimeHours ? String(day.overtimeHours) : "",
      overtimeRate: day.overtimeRate ? currencyText(day.overtimeRate) : "",
      doubleTimeHours: day.doubleTimeHours ? String(day.doubleTimeHours) : "",
      doubleTimeRate: day.doubleTimeRate ? currencyText(day.doubleTimeRate) : "",
    })));
  }
  const legacyPremiumDay=days.findIndex(day=>(callsByDate.get(day.laborDate)||[]).some(call=>!/canceled within 24 hours/i.test(call.payLabel||'')));
  if (days.length && !hasApprovedPremium && !po?.days?.length && legacyPremiumDay>=0) {
    days[legacyPremiumDay] = {
      ...days[legacyPremiumDay],
      overtimeHours: adjustments?.overtimeHours ? String(adjustments.overtimeHours) : "",
      overtimeRate: adjustments?.overtimeRate ? currencyText(adjustments.overtimeRate) : "",
      doubleTimeHours: adjustments?.doubleTimeHours ? String(adjustments.doubleTimeHours) : "",
      doubleTimeRate: adjustments?.doubleTimeRate ? currencyText(adjustments.doubleTimeRate) : "",
    };
  }
  const dayBaseAmount = days.reduce((sum, day) => sum + poDraftNumber(day.defaultAmount), 0);
  const savedDayBaseAmount = (po?.days ?? []).reduce((sum, day) => sum + Number(day.defaultAmount || 0), 0);
  const calculatedDayTotal = days.reduce((sum, day) => sum + poDraftNumber(day.calculatedDefaultAmount) + poDraftNumber(day.calculatedOvertimeHours) * poDraftNumber(day.calculatedOvertimeRate), 0);
  const savedDaysHaveSeparatePremiums = Boolean(po?.days?.some((day) => Number(day.overtimeHours || 0) > 0 || Number(day.doubleTimeHours || 0) > 0));
  const legacyOverrideTarget = !po && row.overrideAmount !== null ? Number(row.overrideAmount) : null;
  const legacyBaseDifference = hasPaidCancellation||hasApprovedPremium ? 0 : po?.days?.length && !savedDaysHaveSeparatePremiums
    ? Math.round((savedDayBaseAmount - calculatedDayTotal) * 100) / 100
    : legacyOverrideTarget !== null
      ? Math.round((legacyOverrideTarget - row.estimatedTotal) * 100) / 100
      : 0;
  const migratedAdditionalPay = !adjustments?.otherAmount && legacyBaseDifference > 0 ? legacyBaseDifference : 0;
  const legacyAutomaticDeduction = String(adjustments?.negativeDescription || "").trim().toLowerCase() === "payout override adjustment";
  const draft: PurchaseOrderDraft = {
    baseAmount: currencyText(days.length ? dayBaseAmount : po?.baseAmount ?? row.overrideAmount ?? row.estimatedTotal),
    days,
    overtimeHours: days.length ? "" : adjustments?.overtimeHours ? String(adjustments.overtimeHours) : "",
    overtimeRate: days.length ? "" : adjustments?.overtimeRate ? currencyText(adjustments.overtimeRate) : "",
    doubleTimeHours: days.length ? "" : adjustments?.doubleTimeHours ? String(adjustments.doubleTimeHours) : "",
    doubleTimeRate: days.length ? "" : adjustments?.doubleTimeRate ? currencyText(adjustments.doubleTimeRate) : "",
    mealPenaltyCount: adjustments?.mealPenaltyCount ? String(adjustments.mealPenaltyCount) : "",
    mealPenaltyRate: adjustments?.mealPenaltyRate ? currencyText(adjustments.mealPenaltyRate) : "",
    shortTurnHours: adjustments?.shortTurnHours ? String(adjustments.shortTurnHours) : "",
    shortTurnRate: adjustments?.shortTurnRate ? currencyText(adjustments.shortTurnRate) : "",
    otherDescription: adjustments?.otherDescription || (migratedAdditionalPay ? "Additional / OT Pay" : ""),
    otherAmount: adjustments?.otherAmount ? currencyText(adjustments.otherAmount) : migratedAdditionalPay ? currencyText(migratedAdditionalPay) : "",
    lateHours: adjustments?.lateHours ? String(adjustments.lateHours) : "",
    lateHourlyRate: adjustments?.lateHourlyRate ? currencyText(adjustments.lateHourlyRate) : "",
    // A lower total on an older PO is not proof that payroll intended a
    // deduction. Never invent negative pay while merely opening a PO.
    negativeDescription: legacyAutomaticDeduction ? "" : adjustments?.negativeDescription || "",
    negativeAmount: legacyAutomaticDeduction ? "" : adjustments?.negativeAmount ? currencyText(adjustments.negativeAmount) : "",
  };
  const savedPurchaseOrderTotal = po ? Number(po.total || 0) : null;
  if (!hasPaidCancellation && !hasApprovedPremium && row.overrideAmount !== null && savedPurchaseOrderTotal !== null && Math.abs(Number(row.overrideAmount) - savedPurchaseOrderTotal) >= 0.01) {
    return purchaseOrderDraftWithTargetTotal(draft, Number(row.overrideAmount));
  }
  return draft;
}

function poDraftNumber(value: string) {
  const parsed = Number(value || 0);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed * 100) / 100 : 0;
}

function purchaseOrderSourceKey(row: PayrollCrewShowRow) {
  return JSON.stringify(row.calls.map(call=>({id:call.assignmentId,date:call.laborDate,start:call.startTime,end:call.endTime,amount:call.amount,rate:call.fullDayRate,label:call.payLabel,area:call.area,role:call.roleName,premium:call.premiumPay,hourly:call.hourlyOut})).sort((a,b)=>a.id.localeCompare(b.id)));
}

function purchaseOrderDraftFromEvents(row: PayrollCrewShowRow, edits?: PurchaseOrderDraft): PurchaseOrderDraft {
  const fresh=purchaseOrderDraftFor(row);
  if(!edits)return fresh;
  // Preserve explicit fees/deductions and day notes, while Events supplies
  // the current shifts, base pay and OT / DT rather than a cached old draft.
  return {...edits,baseAmount:fresh.baseAmount,days:fresh.days.map(day=>({...day,note:edits.days.find(old=>old.laborDate===day.laborDate)?.note??day.note})),overtimeHours:fresh.overtimeHours,overtimeRate:fresh.overtimeRate,doubleTimeHours:fresh.doubleTimeHours,doubleTimeRate:fresh.doubleTimeRate};
}

function purchaseOrderAdjustmentsFromDraft(draft: PurchaseOrderDraft): PurchaseOrderAdjustments {
  return {
    overtimeHours: poDraftNumber(draft.overtimeHours), overtimeRate: poDraftNumber(draft.overtimeRate),
    doubleTimeHours: poDraftNumber(draft.doubleTimeHours), doubleTimeRate: poDraftNumber(draft.doubleTimeRate),
    mealPenaltyCount: Math.floor(poDraftNumber(draft.mealPenaltyCount)), mealPenaltyRate: poDraftNumber(draft.mealPenaltyRate),
    shortTurnHours: poDraftNumber(draft.shortTurnHours), shortTurnRate: poDraftNumber(draft.shortTurnRate),
    otherDescription: draft.otherDescription.trim(), otherAmount: poDraftNumber(draft.otherAmount),
    lateHours: poDraftNumber(draft.lateHours), lateHourlyRate: poDraftNumber(draft.lateHourlyRate),
    negativeDescription: draft.negativeDescription.trim(), negativeAmount: poDraftNumber(draft.negativeAmount),
  };
}

function purchaseOrderDaysFromDraft(draft: PurchaseOrderDraft) {
  return draft.days.map((day) => ({
    key: day.key,
    laborDate: day.laborDate,
    description: day.description.trim(),
    note: day.note.trim(),
    defaultAmount: day.payMode === "hourly" ? Math.round(poDraftNumber(day.regularHours) * poDraftNumber(day.regularRate) * 100) / 100 : poDraftNumber(day.defaultAmount),
    payMode: day.payMode,
    regularHours: poDraftNumber(day.regularHours),
    regularRate: poDraftNumber(day.regularRate),
    scheduledHours: poDraftNumber(day.scheduledHours),
    scheduledTime: day.scheduledTime,
    overtimeHours: poDraftNumber(day.overtimeHours),
    overtimeRate: poDraftNumber(day.overtimeRate),
    doubleTimeHours: poDraftNumber(day.doubleTimeHours),
    doubleTimeRate: poDraftNumber(day.doubleTimeRate),
  }));
}

function purchaseOrderDraftTotal(draft: PurchaseOrderDraft) {
  const a = purchaseOrderAdjustmentsFromDraft(draft);
  const days = purchaseOrderDaysFromDraft(draft);
  const dayTotal = days.reduce((sum, day) => sum + day.defaultAmount + day.overtimeHours * day.overtimeRate + day.doubleTimeHours * day.doubleTimeRate, 0);
  const baseAndPremiums = days.length ? dayTotal : poDraftNumber(draft.baseAmount) + a.overtimeHours * a.overtimeRate + a.doubleTimeHours * a.doubleTimeRate;
  return Math.max(0, Math.round((baseAndPremiums + a.mealPenaltyCount * a.mealPenaltyRate + a.shortTurnHours * a.shortTurnRate + a.otherAmount - a.lateHours * a.lateHourlyRate - a.negativeAmount) * 100) / 100);
}

function purchaseOrderDraftWithTargetTotal(draft: PurchaseOrderDraft, targetTotal: number) {
  const normalizedTarget = Math.max(0, Math.round(Number(targetTotal || 0) * 100) / 100);
  const withoutTotalOverride: PurchaseOrderDraft = {
    ...draft,
    otherDescription: "",
    otherAmount: "",
    negativeDescription: "",
    negativeAmount: "",
  };
  const calculatedTotal = purchaseOrderDraftTotal(withoutTotalOverride);
  const difference = Math.round((normalizedTarget - calculatedTotal) * 100) / 100;
  if (difference > 0) {
    return {
      ...withoutTotalOverride,
      otherDescription: "Additional / OT Pay",
      otherAmount: currencyText(difference),
    };
  }
  if (difference < 0) {
    return {
      ...withoutTotalOverride,
      negativeDescription: "Payout override adjustment",
      negativeAmount: currencyText(Math.abs(difference)),
    };
  }
  return withoutTotalOverride;
}

function purchaseOrderPreviewLines(draft: PurchaseOrderDraft) {
  const adjustments = purchaseOrderAdjustmentsFromDraft(draft);
  const days = purchaseOrderDaysFromDraft(draft);
  const lines: Array<{ label: string; detail: string; amount: number }> = [];
  if (days.length) {
    for (const day of days) {
      const date = formatPayrollDate(day.laborDate) || "Scheduled day";
      lines.push({ label: `${date} — ${day.payMode === "hourly" ? "Regular hours" : "Day pay"}`, detail: [day.scheduledTime ? `Scheduled ${day.scheduledTime} (${day.scheduledHours} hr)` : `Scheduled ${day.scheduledHours} hr`, day.payMode === "hourly" ? `${day.regularHours} regular hr × ${money(day.regularRate)}` : "", day.description, day.note ? `Day note: ${day.note}` : ""].filter(Boolean).join(" · "), amount: day.defaultAmount });
      const overtime = Math.round(day.overtimeHours * day.overtimeRate * 100) / 100;
      const doubleTime = Math.round(day.doubleTimeHours * day.doubleTimeRate * 100) / 100;
      if (overtime > 0) lines.push({ label: `${date} — Overtime`, detail: `${day.overtimeHours} hr × ${money(day.overtimeRate)}`, amount: overtime });
      if (doubleTime > 0) lines.push({ label: `${date} — Double time`, detail: `${day.doubleTimeHours} hr × ${money(day.doubleTimeRate)}`, amount: doubleTime });
    }
  } else {
    lines.push({ label: "Base show pay", detail: "", amount: poDraftNumber(draft.baseAmount) });
    const overtime = Math.round(adjustments.overtimeHours * adjustments.overtimeRate * 100) / 100;
    const doubleTime = Math.round(adjustments.doubleTimeHours * adjustments.doubleTimeRate * 100) / 100;
    if (overtime > 0) lines.push({ label: "Overtime", detail: `${adjustments.overtimeHours} hr × ${money(adjustments.overtimeRate)}`, amount: overtime });
    if (doubleTime > 0) lines.push({ label: "Double time", detail: `${adjustments.doubleTimeHours} hr × ${money(adjustments.doubleTimeRate)}`, amount: doubleTime });
  }
  const mealPenalty = adjustments.mealPenaltyCount * adjustments.mealPenaltyRate;
  const shortTurn = adjustments.shortTurnHours * adjustments.shortTurnRate;
  const lateDeduction = adjustments.lateHours * adjustments.lateHourlyRate;
  if (mealPenalty > 0) lines.push({ label: "Meal penalty", detail: `${adjustments.mealPenaltyCount} occurrence${adjustments.mealPenaltyCount === 1 ? "" : "s"} × ${money(adjustments.mealPenaltyRate)}`, amount: mealPenalty });
  if (shortTurn > 0) lines.push({ label: "Under-8-hour turnaround", detail: `${adjustments.shortTurnHours} hr × ${money(adjustments.shortTurnRate)}`, amount: shortTurn });
  if (adjustments.otherAmount > 0) lines.push({ label: adjustments.otherDescription || "Additional / OT Pay", detail: "", amount: adjustments.otherAmount });
  if (lateDeduction > 0) lines.push({ label: "Late arrival deduction", detail: `${adjustments.lateHours} hr × ${money(adjustments.lateHourlyRate)}`, amount: -lateDeduction });
  if (adjustments.negativeAmount > 0) lines.push({ label: adjustments.negativeDescription || "Negative adjustment", detail: "Deduction", amount: -adjustments.negativeAmount });
  return lines;
}

function purchaseOrderPreviewNumber(row: PayrollCrewShowRow, draft: PurchaseOrderDraft) {
  const purchaseOrder = row.purchaseOrder;
  if (!purchaseOrder?.referenceNumber) return "Reference assigned when saved";
  const days = purchaseOrderDaysFromDraft(draft);
  const adjustments = purchaseOrderAdjustmentsFromDraft(draft);
  const baseAmount = days.length ? Math.round(days.reduce((sum, day) => sum + day.defaultAmount, 0) * 100) / 100 : poDraftNumber(draft.baseAmount);
  const changed = purchaseOrder.baseAmount !== baseAmount || JSON.stringify(purchaseOrder.days) !== JSON.stringify(days) || JSON.stringify(purchaseOrder.adjustments) !== JSON.stringify(adjustments);
  const locked = !["draft", "ready", "revised", "delivery_failed"].includes(purchaseOrder.status);
  return `${purchaseOrder.referenceNumber}-R${changed && locked ? purchaseOrder.revision + 1 : purchaseOrder.revision}`;
}

function purchaseOrderStatusLabel(status: string | null | undefined) {
  return ({ draft: "Draft", ready: "Ready", revised: "Revised — reapproval required", sent_awaiting_delivery: "Sent — awaiting delivery", delivered: "Delivered — awaiting approval", approved: "Approved", auto_approved: "Automatically approved — no response", changes_requested: "Changes requested", delivery_failed: "Delivery failed" } as Record<string, string>)[String(status || "")] || "Not prepared";
}

function purchaseOrderChangeRequestIsUnread(purchaseOrder: PayrollCrewShowRow["purchaseOrder"]) {
  if (!purchaseOrder || purchaseOrder.status !== "changes_requested" || !String(purchaseOrder.changeRequest || "").trim()) return false;
  if (!purchaseOrder.changeRequestViewedAt) return true;
  if (!purchaseOrder.changeRequestedAt) return false;
  return new Date(purchaseOrder.changeRequestViewedAt).getTime() < new Date(purchaseOrder.changeRequestedAt).getTime();
}

type TaxProfileDraft = {
  taxLegalName: string;
  businessName: string;
  federalTaxClassification: string;
  llcTaxClassification: string;
  otherClassification: string;
  taxAddressLine1: string;
  taxCityStateZip: string;
  tinType: "ssn" | "ein";
  tin: string;
  retainExistingTin: boolean;
  signerName: string;
  signatureVerified: boolean;
  certificationVerified: boolean;
};

type TaxEditorState = {
  summary: PayrollYearTechSummary;
  step: number;
  draft: TaxProfileDraft;
  errors: Record<string, string>;
};

const FEDERAL_1099_NEC_THRESHOLD_2026 = 2000;
const FEDERAL_1099_NEC_THRESHOLD_PRE_2026 = 600;
const TAX_ENTRY_STEP_COUNT = 4;

function reportingThresholdForYear(year: number) {
  return year <= 2025 ? FEDERAL_1099_NEC_THRESHOLD_PRE_2026 : FEDERAL_1099_NEC_THRESHOLD_2026;
}

function thresholdIsVerified(year: number) {
  return year <= 2026;
}

function sanitizeCurrencyInput(value: string) {
  const raw = value.replace(/[^0-9.]/g, "");
  const dotIndex = raw.indexOf(".");
  if (dotIndex < 0) return raw;
  const whole = raw.slice(0, dotIndex) || "0";
  const decimal = raw.slice(dotIndex + 1).replace(/\./g, "").slice(0, 2);
  return `${whole}.${decimal}`;
}

function parseCurrencyInput(value: string) {
  const clean = value.trim();
  if (!clean) return null;
  if (!/^\d+(?:\.\d{0,2})?$/.test(clean)) return undefined;
  const number = Number(clean);
  if (!Number.isFinite(number) || number < 0) return undefined;
  return Math.round(number * 100) / 100;
}

function currencyText(value: number | null | undefined) {
  return value === null || value === undefined ? "" : Number(value).toFixed(2);
}

function currencyEnterToBlur(event: KeyboardEvent<HTMLInputElement>) {
  if (event.key !== "Enter") return;
  event.preventDefault();
  event.currentTarget.blur();
}

const commonExpenseOptions = [
  { category: "Parking", tax: "Likely deductible if ordinary and necessary", help: "Garage, lot, valet, meter, or venue parking for show work." },
  { category: "Mileage / vehicle", tax: "Needs mileage log / CPA review", help: "Business miles, gas, tolls, rental vehicle, or vehicle costs tied to the show." },
  { category: "Rideshare / taxi", tax: "Likely deductible if ordinary and necessary", help: "Uber, Lyft, taxi, shuttle, or local transportation for the event." },
  { category: "Airfare / baggage", tax: "Likely deductible if ordinary and necessary", help: "Flights, baggage, seat fees, and business travel charges." },
  { category: "Lodging", tax: "Likely deductible if ordinary and necessary", help: "Hotel or short-term lodging for show travel." },
  { category: "Meals / per diem", tax: "Meals are generally limited to 50%", help: "Business meals, travel meals, or per diem amounts. Keep receipts/notes." },
  { category: "Supplies / consumables", tax: "Likely deductible if ordinary and necessary", help: "Tape, batteries, labels, zip ties, tools consumed, PPE, or show supplies." },
  { category: "Tools / equipment rental", tax: "Likely deductible if ordinary and necessary", help: "Small tools, rental equipment, carts, radios, scanners, or job-specific gear." },
  { category: "Printing / office", tax: "Likely deductible if ordinary and necessary", help: "Badges, show books, signage, paper, ink, binders, office supplies." },
  { category: "Shipping / postage", tax: "Likely deductible if ordinary and necessary", help: "Courier, FedEx/UPS, postage, or document delivery for the show." },
  { category: "Software / app fee", tax: "Likely deductible if ordinary and necessary", help: "Scheduling, communication, storage, e-signature, or show-management software." },
  { category: "Phone / internet", tax: "Business portion only", help: "Hotspot, temporary internet, business phone usage, or data tied to the event." },
  { category: "Insurance / COI", tax: "Likely deductible if ordinary and necessary", help: "Event-specific certificates, insurance fees, or compliance costs." },
  { category: "Client reimbursable", tax: "Track separately / reimbursable", help: "Expenses expected to be reimbursed by the client; keep receipts and invoice backup." },
  { category: "Other", tax: "Needs review", help: "Use for anything unusual and describe it clearly." },
];

function blankExpenseDraft(): ExpenseDraft {
  const first = commonExpenseOptions[0];
  return {
    category: first.category,
    description: "",
    amount: "",
    tax_treatment: first.tax,
    receipt_status: "Receipt needed",
    expense_date: todayKey(),
    notes: "",
  };
}

function expenseTotal(items: ShowExpenseItemRecord[]) {
  return Math.round(items.reduce((sum, item) => sum + Number(item.amount || 0), 0) * 100) / 100;
}

function cleanText(value: unknown, fallback = "") {
  if (value === null || value === undefined) return fallback;
  const text = String(value).trim();
  return text || fallback;
}

function taxStatusLabel(value: string | null | undefined) {
  const normalized = cleanText(value, "missing").toLowerCase();
  if (normalized === "requested") return "Requested";
  if (normalized === "uploaded") return "Uploaded";
  if (normalized === "needs_review") return "Needs review";
  if (normalized === "approved") return "Approved";
  if (normalized === "rejected") return "Correction needed";
  return "Missing";
}

function w9Ready(summary: Pick<PayrollYearTechSummary, "w9Status" | "taxProfileStatus" | "w9DocumentUrl">) {
  const w9 = cleanText(summary.w9Status, "missing").toLowerCase();
  const tax = cleanText(summary.taxProfileStatus, "missing").toLowerCase();
  return w9 === "approved" || tax === "approved";
}

function w9NeedsReview(summary: Pick<PayrollYearTechSummary, "w9Status" | "taxProfileStatus" | "w9DocumentUrl">) {
  if (w9Ready(summary)) return false;
  const w9 = cleanText(summary.w9Status, "missing").toLowerCase();
  const tax = cleanText(summary.taxProfileStatus, "missing").toLowerCase();
  return Boolean(summary.w9DocumentUrl) || w9 === "uploaded" || w9 === "needs_review" || tax === "needs_review";
}

function w9RequestAlreadyOpen(summary: Pick<PayrollYearTechSummary, "w9Status" | "taxProfileStatus">) {
  const w9 = cleanText(summary.w9Status, "missing").toLowerCase();
  const tax = cleanText(summary.taxProfileStatus, "missing").toLowerCase();
  return w9 === "requested" || tax === "requested";
}

function shouldQueueW9Request(summary: PayrollYearTechSummary, threshold: number) {
  return summary.paidTotal >= threshold && !w9Ready(summary) && !w9NeedsReview(summary) && !w9RequestAlreadyOpen(summary);
}

function approvedTaxWithoutSourceW9(summary: Pick<PayrollYearTechSummary, "taxProfileStatus" | "w9DocumentUrl">) {
  return cleanText(summary.taxProfileStatus).toLowerCase() === "approved" && !cleanText(summary.w9DocumentUrl);
}

function w9PrepLabel(summary: PayrollYearTechSummary, threshold: number) {
  if (summary.paidTotal < threshold) return `Below ${money(threshold)}`;
  if (approvedTaxWithoutSourceW9(summary)) return "Tax info approved — source W-9 missing";
  if (w9Ready(summary)) return "Ready";
  if (w9NeedsReview(summary)) return "Review W-9";
  if (w9RequestAlreadyOpen(summary)) return "Requested";
  return "Need W-9";
}

function filingReadinessBlockers(summary: PayrollYearTechSummary, threshold: number) {
  const blockers: string[] = [];
  const profile = summary.taxProfile;
  if (summary.paidTotal < threshold) blockers.push(`Paid total is below ${money(threshold)}.`);
  if (!profile || !cleanText(profile.taxLegalName)) blockers.push("Approved legal name is missing.");
  if (!profile || !cleanText(profile.taxAddressLine1) || !cleanText(profile.taxCityStateZip)) blockers.push("Complete mailing address is missing.");
  if (cleanText(summary.taxProfileStatus).toLowerCase() !== "approved") blockers.push("Tax profile is not approved.");
  if (!profile?.hasEncryptedTin) blockers.push("Full TIN is not stored securely.");
  if (summary.unpaidTotal > 0) blockers.push(`Open compensation remains (${money(summary.unpaidTotal)}); finalize the paid amount.`);
  if (["needs_review", "rejected", "needs_correction"].includes(cleanText(summary.w9Status).toLowerCase()) || ["needs_review", "rejected", "needs_correction"].includes(cleanText(summary.taxProfileStatus).toLowerCase())) blockers.push("An unresolved tax review issue remains.");
  return [...new Set(blockers)];
}

function taxProfileDataReady(summary: PayrollYearTechSummary) {
  const profile = summary.taxProfile;
  return Boolean(
    profile &&
    cleanText(profile.taxLegalName) &&
    cleanText(profile.taxAddressLine1) &&
    cleanText(profile.taxCityStateZip) &&
    cleanText(profile.tinLast4).length === 4 &&
    profile.hasEncryptedTin &&
    cleanText(profile.signerName) &&
    profile.certificationConfirmed
  );
}

function taxProfileSourceLabel(source: string | null | undefined) {
  const value = cleanText(source).toLowerCase();
  if (value.includes("owner_tax_center")) return "Owner entered from uploaded W-9";
  if (value.includes("public_onboarding")) return "Crew completed in app";
  return value || "Not saved";
}

function taxClassificationLabel(summary: PayrollYearTechSummary) {
  const profile = summary.taxProfile;
  if (!profile) return "";
  return [profile.federalTaxClassification, profile.llcTaxClassification || profile.otherClassification].map((value) => cleanText(value)).filter(Boolean).join(" / ");
}

function taxAddressParts(summary: PayrollYearTechSummary) {
  const profile = summary.taxProfile;
  if (!profile) return { line1: "", line2: "", city: "", state: "", zip: "" };
  const cityStateZip = cleanText(profile.taxCityStateZip);
  const zipMatch = cityStateZip.match(/(\d{5}(?:-\d{4})?)\s*$/);
  const zip = zipMatch?.[1] ?? "";
  const beforeZip = zip ? cityStateZip.slice(0, cityStateZip.lastIndexOf(zip)).trim().replace(/,$/, "") : cityStateZip;
  const parts = beforeZip.split(",").map((part) => part.trim()).filter(Boolean);
  const city = parts.length > 1 ? parts.slice(0, -1).join(", ") : beforeZip;
  const state = parts.length > 1 ? parts[parts.length - 1] : "";
  return { line1: cleanText(profile.taxAddressLine1), line2: "", city, state, zip };
}

function TaxProfilePreview({ summary }: { summary: PayrollYearTechSummary }) {
  const profile = summary.taxProfile;
  if (!profile) {
    return (
      <div className="card compact" style={{ minWidth: 260, borderColor: "#f2c94c" }}>
        <strong>No saved tax data yet</strong>
        <div className="muted small">The PDF may be saved, but filing preparation needs typed tax fields. Use “Enter/confirm tax data” after opening the W-9.</div>
      </div>
    );
  }
  return (
    <div className="card compact" style={{ minWidth: 280 }}>
      <div className="muted small">Saved tax data for filing preparation</div>
      <strong>{profile.taxLegalName || "Missing legal name"}</strong>
      {profile.businessName ? <div className="small">Business: {profile.businessName}</div> : null}
      <div className="small">Class: {taxClassificationLabel(summary) || "Missing"}</div>
      <div className="small">Address: {[profile.taxAddressLine1, profile.taxCityStateZip].filter(Boolean).join(", ") || "Missing"}</div>
      <div className="small">TIN: {profile.tinType ? profile.tinType.toUpperCase() : "TIN"} ending {profile.tinLast4 || "----"}</div>
      <div className="small">Signed by: {profile.signerName || "Missing"}</div>
      <div className="muted small">Source: {taxProfileSourceLabel(profile.source)} · Cert: {profile.certificationConfirmed ? "yes" : "missing"}</div>
      {!taxProfileDataReady(summary) ? <div className="muted small" style={{ color: "#b42318", marginTop: 4 }}>Missing data — do not approve as filing-ready yet.</div> : null}
    </div>
  );
}

function paymentStatusFor(row: Pick<PayrollCrewShowRow, "paid" | "paymentStatus" | "scheduledFor">): PayrollPaymentStatus {
  if (row.paymentStatus === "paid" || row.paymentStatus === "scheduled" || row.paymentStatus === "unpaid") return row.paymentStatus;
  if (row.paid) return "paid";
  if (row.scheduledFor) return "scheduled";
  return "unpaid";
}

function paymentStatusLabel(status: PayrollPaymentStatus) {
  if (status === "paid") return "Paid";
  if (status === "scheduled") return "Scheduled";
  return "Unpaid";
}

function paymentStatusStyle(status: PayrollPaymentStatus): CSSProperties {
  if (status === "paid") {
    return {
      background: "#dcfce7",
      borderColor: "#86efac",
      color: "#166534",
      fontWeight: 900,
    };
  }
  if (status === "scheduled") {
    return {
      background: "#fef3c7",
      borderColor: "#facc15",
      color: "#854d0e",
      fontWeight: 900,
    };
  }
  return {
    background: "#fee2e2",
    borderColor: "#fca5a5",
    color: "#991b1b",
    fontWeight: 900,
  };
}

function paymentStatusBadge(status: PayrollPaymentStatus) {
  return <span className="badge" style={paymentStatusStyle(status)}>{paymentStatusLabel(status)}</span>;
}

function derivePaymentStatus(status: PayrollPaymentStatus, scheduledFor: string | null): PayrollPaymentStatus {
  if (status === "paid") return "paid";
  if (status === "scheduled") return "scheduled";
  return scheduledFor ? "scheduled" : "unpaid";
}

function effectivePayoutOverride(row: PayrollCrewShowRow, draft?: PurchaseOrderDraft) {
  if (row.overrideAmount === null || row.overrideAmount === undefined) return null;
  const po = row.purchaseOrder;
  if (!po) return row.overrideAmount;
  const savedTotal = Number(po.total || 0);
  const override = Number(row.overrideAmount);
  // Older saves copied the PO total into payout_override. If Events now
  // recalculates that PO to a different amount, the copied value is stale —
  // it must not silently become a manual override.
  if (Math.abs(override - savedTotal) < 0.01) {
    const currentTotal = purchaseOrderDraftTotal(draft ?? purchaseOrderDraftFor(row));
    if (Math.abs(currentTotal - savedTotal) >= 0.01) return null;
  }
  return override;
}

function payable(row: PayrollCrewShowRow, draft?: PurchaseOrderDraft) {
  return row.ownerPassThroughAmount ?? effectivePayoutOverride(row, draft) ?? row.estimatedTotal;
}

function coordinatorPaymentsForEvent(event: PayrollEventSummary): PayrollCoordinatorPaymentSummary[] {
  return calculateCoordinatorPayments(event);
}

function coordinatorPaymentForEvent(event: PayrollEventSummary): PayrollCoordinatorPaymentSummary | null {
  return coordinatorPaymentsForEvent(event)[0] ?? null;
}

function coordinatorCostForEvent(event: Pick<PayrollEventSummary, "coordinatorPayment" | "coordinatorPayments">) {
  const payments = event.coordinatorPayments?.length ? event.coordinatorPayments : event.coordinatorPayment ? [event.coordinatorPayment] : [];
  return Math.round(payments.reduce((sum, payment) => sum + Number(payment.payableAmount || 0), 0) * 100) / 100;
}

function buildEventSummaries(rows: PayrollCrewShowRow[]) {
  rows = applyOwnerPassThrough(rows);
  const events = new Map<string, PayrollEventSummary>();
  for (const row of rows) {
    if (!events.has(row.showId)) {
      events.set(row.showId, {
        showId: row.showId,
        showName: row.showName,
        showClient: row.showClient,
        showVenue: row.showVenue,
        showStart: row.showStart,
        showEnd: row.showEnd,
        showYear: row.showYear,
        rows: [],
        coordinatorPayment: null,
        coordinatorPayments: [],
        estimatedRevenue: 0,
        estimatedProfit: 0,
        consecratedHandsDonation: 0,
        taxReserve: 0,
        combinedReserve: 0,
        pureProfit: 0,
        expenses: row.showExpenses ?? 0,
        revenueOverride: row.showRevenueOverride ?? null,
        financialNotes: row.showFinancialNotes ?? "",
        expenseItems: row.showExpenseItems ?? [],
        taxReserveDone: Boolean(row.taxReserveDone),
        taxReserveDoneAt: row.taxReserveDoneAt ?? null,
        consecratedHandsDone: Boolean(row.consecratedHandsDone),
        consecratedHandsDoneAt: row.consecratedHandsDoneAt ?? null,
        estimatedTotal: 0,
        payableTotal: 0,
        paidTotal: 0,
        unpaidTotal: 0,
      });
    }
    const event = events.get(row.showId)!;
    const amount = payable(row);
    event.rows.push(row);
    event.estimatedTotal += row.estimatedTotal;
    event.estimatedRevenue += row.calls.reduce((sum, call) => sum + (call.clientRevenueAmount ?? 0), 0);
    event.payableTotal += amount;
    if (paymentStatusFor(row) === "paid") event.paidTotal += amount;
    else event.unpaidTotal += amount;
  }

  return [...events.values()]
    .map((event) => {
      const sortedEvent = { ...event, rows: event.rows.sort((a, b) => a.crewName.localeCompare(b.crewName)) };
      const coordinatorPayments = coordinatorPaymentsForEvent(sortedEvent);
      const coordinatorPayment = coordinatorPayments[0] ?? null;
      const coordinatorCost = coordinatorCostForEvent({ coordinatorPayment, coordinatorPayments });
      const expenses = event.expenseItems.length ? expenseTotal(event.expenseItems) : Math.round(Number(event.expenses || 0) * 100) / 100;
      const revenue = Math.round(((event.revenueOverride ?? event.estimatedRevenue) || 0) * 100) / 100;
      const ownerDrawTotal = ownerDrawTotalForEvent({ ...sortedEvent, coordinatorPayment, coordinatorPayments }, payable);
      const profit = Math.round((revenue - event.payableTotal - coordinatorCost + ownerDrawTotal - expenses) * 100) / 100;
      const positiveProfit = Math.max(0, profit);
      return {
      ...sortedEvent,
      ownerDrawTotal,
      coordinatorPayment,
      coordinatorPayments,
      estimatedRevenue: revenue,
      expenses,
      estimatedProfit: profit,
      consecratedHandsDonation: Math.round(positiveProfit * 0.10 * 100) / 100,
      taxReserve: Math.round(positiveProfit * 0.25 * 100) / 100,
      combinedReserve: Math.round(positiveProfit * 0.35 * 100) / 100,
      pureProfit: Math.round(positiveProfit * 0.65 * 100) / 100,
      estimatedTotal: Math.round(event.estimatedTotal * 100) / 100,
      payableTotal: Math.round(event.payableTotal * 100) / 100,
      paidTotal: Math.round(event.paidTotal * 100) / 100,
      unpaidTotal: Math.round(event.unpaidTotal * 100) / 100,
      };
    })
    .sort((a, b) => `${b.showStart} ${b.showName}`.localeCompare(`${a.showStart} ${a.showName}`));
}

function buildYearSummary(rows: PayrollCrewShowRow[]) {
  const byCrew = new Map<string, PayrollYearTechSummary>();
  for (const row of rows) {
    if (isOwnerDrawPayee(row.crewName)) continue;
    if (!byCrew.has(row.crewId)) {
      byCrew.set(row.crewId, {
        crewId: row.crewId,
        crewName: row.crewName,
        crewEmail: row.crewEmail,
        crewPhone: row.crewPhone,
        w9Status: cleanText(row.w9Status, "missing"),
        taxProfileStatus: cleanText(row.taxProfileStatus, "missing"),
        w9DocumentUrl: cleanText(row.w9DocumentUrl),
        taxProfileNotes: cleanText(row.taxProfileNotes),
        taxProfile: row.taxProfile ?? null,
        paidTotal: 0,
        unpaidTotal: 0,
        eventCountPaid: 0,
        eventCountUnpaid: 0,
      });
    }
    const summary = byCrew.get(row.crewId)!;
    const amount = payable(row);
    if (paymentStatusFor(row) === "paid") {
      summary.paidTotal += amount;
      summary.eventCountPaid += 1;
    } else {
      summary.unpaidTotal += amount;
      summary.eventCountUnpaid += 1;
    }
  }
  return [...byCrew.values()]
    .map((summary) => ({
      ...summary,
      paidTotal: Math.round(summary.paidTotal * 100) / 100,
      unpaidTotal: Math.round(summary.unpaidTotal * 100) / 100,
    }))
    .sort((a, b) => b.paidTotal - a.paidTotal || a.crewName.localeCompare(b.crewName));
}

function csvCell(value: string | number | null | undefined) {
  const text = String(value ?? "");
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function downloadCsv(filename: string, rows: Array<Array<string | number | null | undefined>>) {
  const csv = rows.map((row) => row.map(csvCell).join(",")).join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

function todayKey() {
  return new Date().toISOString().slice(0, 10);
}

function isUpcomingShowDate(showStart: string, today = todayKey()) {
  return Boolean(showStart) && showStart > today;
}

function viewLabel(view: ReportView) {
  return view === "current" ? "Current view" : "Estimated view";
}

function eventDefaultScheduledFor(event: PayrollEventSummary) {
  const savedDates = [...new Set(event.rows.map((row) => row.scheduledFor || "").filter(Boolean))];
  if (savedDates.length === 1) return savedDates[0];
  return event.rows.map((row) => payrollScheduledBy(row)).filter((date): date is string => Boolean(date)).sort().at(-1) || addNetDays(event.showEnd || event.showStart || null, 30) || "";
}

function eventPayrollIsFullyPaid(event: PayrollEventSummary) {
  if (event.rows.length) {
    if (!event.rows.every((row) => paymentStatusFor(row) === "paid")) return false;
  } else if (event.payableTotal <= 0 || event.paidTotal < event.payableTotal) {
    return false;
  }
  const coordinator = event.coordinatorPayment;
  if (!coordinator || Number(coordinator.payableAmount || 0) <= 0) return true;
  return coordinator.paymentStatus === "paid";
}

// Include both paid and outstanding allocations. A waived draw contributes zero.
function profitAfterOwnerDraws(summary: { estimatedProfit: number; ownerDrawTotal?: number | null }) {
  return Math.round((summary.estimatedProfit - (summary.ownerDrawTotal ?? 0)) * 100) / 100;
}

function plForEvents(events: PayrollEventSummary[]) {
  const totals = events.reduce((acc, event) => {
    acc.estimatedRevenue += event.estimatedRevenue;
    acc.contractLabor += (event.payableTotal + coordinatorCostForEvent(event) - (event.ownerDrawTotal || 0));
    acc.expenses += event.expenses;
    acc.estimatedProfit += event.estimatedProfit;
    acc.ownerDrawTotal += event.ownerDrawTotal ?? 0;
    acc.consecratedHandsDonation += event.consecratedHandsDonation;
    acc.taxReserve += event.taxReserve;
    acc.combinedReserve += event.combinedReserve;
    acc.pureProfit += event.pureProfit;
    return acc;
  }, { estimatedRevenue: 0, contractLabor: 0, expenses: 0, estimatedProfit: 0, ownerDrawTotal: 0, consecratedHandsDonation: 0, taxReserve: 0, combinedReserve: 0, pureProfit: 0 });
  return Object.fromEntries(Object.entries(totals).map(([key, value]) => [key, Math.round(Number(value) * 100) / 100])) as typeof totals;
}

async function fetchPayrollRequest(url: string) {
  // Do not attach an AbortController to Payroll reads. The yearly summary can legitimately
  // take longer than a few seconds on a large year, and aborting the browser request also
  // cancels the in-flight server/Supabase work (surfacing as "signal is aborted without reason").
  return fetch(url, { cache: "no-store", headers: { Accept: "application/json" } });
}

async function readPayrollResponse<T>(response: Response): Promise<T> {
  const raw = await response.text();
  if (!raw) {
    throw new Error(`Payroll returned an empty response (HTTP ${response.status}).`);
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    const preview = raw.replace(/\s+/g, " ").trim().slice(0, 220);
    throw new Error(`Payroll returned a non-JSON response (HTTP ${response.status})${preview ? `: ${preview}` : "."}`);
  }
}

type ForecastBasis = "last-worked" | "scheduled";
type ForecastEntry = { key: string; showName: string; payee: string; kind: "Technician" | "Coordinator" | "Owner draw"; amount: number; date: string | null };

function forecastDatePlus30(value: string | null | undefined): string | null {
  const date = String(value || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const parsed = new Date(`${date}T12:00:00Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) return null;
  parsed.setUTCDate(parsed.getUTCDate() + 30);
  return parsed.toISOString().slice(0, 10);
}

function lastWorkedDateForRow(row: PayrollCrewShowRow): string | null {
  const dates = row.calls.map((call) => String(call.laborDate || "").slice(0, 10)).filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date)).sort();
  return dates.at(-1) ?? null;
}

function forecastEntriesForEvents(events: PayrollEventSummary[], basis: ForecastBasis): ForecastEntry[] {
  const result: ForecastEntry[] = [];
  for (const event of events) {
    for (const row of event.rows) {
      if (paymentStatusFor(row) === "paid") continue;
      const amount = payable(row);
      if (!Number.isFinite(amount) || amount <= 0) continue;
      result.push({ key: `crew:${row.key}`, showName: event.showName, payee: row.crewName, kind: isOwnerDrawPayee(row.crewName) ? "Owner draw" : "Technician", amount,
        date: basis === "scheduled" ? payrollScheduledBy(row) : addNetDays(lastPayrollWorkDate(row), row.paymentTermsDays || 30) });
    }
    const coordinators = event.coordinatorPayments?.length ? event.coordinatorPayments : event.coordinatorPayment ? [event.coordinatorPayment] : [];
    const seen = new Set<string>();
    for (const coordinator of coordinators) {
      const id = coordinator.coordinatorUserId || coordinator.coordinatorName;
      if (seen.has(id)) continue;
      seen.add(id);
      if (coordinator.paymentStatus === "paid" || coordinator.paid) continue;
      const amount = Number(coordinator.payableAmount);
      if (!Number.isFinite(amount) || amount <= 0) continue;
      const lastDate = event.rows.flatMap((row) => row.calls.map((call) => String(call.laborDate || "").slice(0, 10))).filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date)).sort().at(-1) || event.showEnd;
      result.push({ key: `coordinator:${event.showId}:${id}`, showName: event.showName, payee: coordinator.coordinatorName, kind: isOwnerDrawPayee(coordinator.coordinatorName) ? "Owner draw" : "Coordinator", amount,
        date: basis === "scheduled" ? coordinator.scheduledFor || null : forecastDatePlus30(lastDate) });
    }
  }
  return result;
}

function dateOffset(start: string, days: number) {
  const date = new Date(`${start}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export default function PayrollClient({ initialRows, initialEventSummaries, availableYears, initialYear, initialSummaryLoaded, initialError, initialDiagnostics = null }: Props) {
  const [forecastBasis, setForecastBasis] = useState<ForecastBasis>("last-worked");
  const [forecastDueBy, setForecastDueBy] = useState("");
  const [forecastLoading, setForecastLoading] = useState(false);
  const [forecastFailures, setForecastFailures] = useState<string[]>([]);
  const [rows, setRows] = useState(initialRows);
  const [eventSummaries, setEventSummaries] = useState<PayrollEventSummary[]>(initialEventSummaries);
  const [year, setYear] = useState(initialYear);
  const yearRequest = useRef(0);
  const savedRows = useRef(new Map<string, PayrollCrewShowRow>());
  const rowSaveQueues = useRef(new Map<string, Promise<boolean>>());
  const [savingRowKeys, setSavingRowKeys] = useState<Set<string>>(new Set());
  const [eventDateDrafts, setEventDateDrafts] = useState<Record<string, string>>({});
  const [rowDateDrafts, setRowDateDrafts] = useState<Record<string, string>>({});
  const [loadedYears, setLoadedYears] = useState<Set<number>>(() => initialSummaryLoaded ? new Set([initialYear]) : new Set<number>());
  const [attemptedYears, setAttemptedYears] = useState<Set<number>>(() => initialError ? new Set([initialYear]) : new Set<number>());
  const [yearErrors, setYearErrors] = useState<Record<number, string>>(() => initialError ? { [initialYear]: initialError } : {});
  const [loadedDetailShowIds, setLoadedDetailShowIds] = useState<Set<string>>(() => new Set(initialRows.map((row) => row.showId)));
  const [loadingDetailShowId, setLoadingDetailShowId] = useState<string | null>(null);
  const [yearOptions, setYearOptions] = useState<number[]>(availableYears);
  const [loadingYear, setLoadingYear] = useState<number | null>(null);
  const [yearLoadProgress, setYearLoadProgress] = useState<Record<number, YearLoadProgress>>({});
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [reportView, setReportView] = useState<ReportView>("current");
  const [openRows, setOpenRows] = useState<Set<string>>(new Set());
  const [expandedPaidEventIds, setExpandedPaidEventIds] = useState<Set<string>>(new Set());
  const [paidShowsOpen, setPaidShowsOpen] = useState(true);
  const [paidShowsVisible, setPaidShowsVisible] = useState(25);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [savingScheduledShowId, setSavingScheduledShowId] = useState<string | null>(null);
  const [savingFinancialShowId, setSavingFinancialShowId] = useState<string | null>(null);
  const [showTechTotals, setShowTechTotals] = useState(false);
  const [taxCenterOpen, setTaxCenterOpen] = useState(false);
  const [taxDataYears, setTaxDataYears] = useState<Set<number>>(() => new Set(initialRows.map((row) => row.showYear)));
  const [loadingTaxYear, setLoadingTaxYear] = useState<number | null>(null);
  const [openExpenseEvents, setOpenExpenseEvents] = useState<Set<string>>(new Set());
  const [loadedExpenseEventIds, setLoadedExpenseEventIds] = useState<Set<string>>(new Set());
  const [loadingExpenseShowId, setLoadingExpenseShowId] = useState<string | null>(null);
  const [expenseDrafts, setExpenseDrafts] = useState<Record<string, ExpenseDraft>>({});
  const [savingExpenseShowId, setSavingExpenseShowId] = useState<string | null>(null);
  const [queueingW9CrewId, setQueueingW9CrewId] = useState<string | null>(null);
  const [queueingBulkW9, setQueueingBulkW9] = useState(false);
  const [reviewingW9CrewId, setReviewingW9CrewId] = useState<string | null>(null);
  const [uploadingW9CrewId, setUploadingW9CrewId] = useState<string | null>(null);
  const [savingTaxProfileCrewId, setSavingTaxProfileCrewId] = useState<string | null>(null);
  const [taxEditor, setTaxEditor] = useState<TaxEditorState | null>(null);
  const [moneyDrafts, setMoneyDrafts] = useState<Record<string, string>>({});
  const [purchaseOrderDrafts, setPurchaseOrderDrafts] = useState<Record<string, PurchaseOrderDraft>>({});
  const [selectedPurchaseOrderKeys, setSelectedPurchaseOrderKeys] = useState<Set<string>>(new Set());
  const [previewPurchaseOrderKey, setPreviewPurchaseOrderKey] = useState<string | null>(null);
  const [savingPurchaseOrderKey, setSavingPurchaseOrderKey] = useState<string | null>(null);
  const [sendingPurchaseOrderShowId, setSendingPurchaseOrderShowId] = useState<string | null>(null);
  const [savingDirectDeposit, setSavingDirectDeposit] = useState(false);
  const [message, setMessage] = useState(initialError || "");
  const [diagnostics, setDiagnostics] = useState<PayrollPerformanceDiagnostics | null>(initialDiagnostics);

  const yearRows = useMemo(() => applyOwnerPassThrough(rows.filter((row) => row.showYear === year)), [rows, year]);
  const yearEventSummaries = useMemo(() => eventSummaries.filter((event) => event.showYear === year), [eventSummaries, year]);
  const detailedEventById = useMemo(() => new Map(buildEventSummaries(yearRows).map((event) => [event.showId, event])), [yearRows]);
  const viewYearRows = useMemo(() => {
    const today = todayKey();
    return reportView === "current" ? yearRows.filter((row) => !isUpcomingShowDate(row.showStart, today)) : yearRows;
  }, [yearRows, reportView]);
  const viewYearEventSummaries = useMemo(() => {
    const today = todayKey();
    return reportView === "current" ? yearEventSummaries.filter((event) => !isUpcomingShowDate(event.showStart, today)) : yearEventSummaries;
  }, [yearEventSummaries, reportView]);
  const excludedFutureShowCount = useMemo(() => new Set(yearEventSummaries.filter((event) => isUpcomingShowDate(event.showStart)).map((event) => event.showId)).size, [yearEventSummaries]);
  const filteredRows = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return viewYearRows.filter((row) => {
      const rowStatus = paymentStatusFor(row);
      const statusOk = statusFilter === "all" || rowStatus === statusFilter;
      if (!statusOk) return false;
      if (!needle) return true;
      return [row.crewName, row.showName, row.showClient, row.showVenue, row.roles.join(" ")].join(" ").toLowerCase().includes(needle);
    });
  }, [viewYearRows, search, statusFilter]);

  const summaryEvents = useMemo(() => viewYearEventSummaries.map((event) => detailedEventById.get(event.showId) ?? event), [viewYearEventSummaries, detailedEventById]);
  const events = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const detailEventsById = new Map(buildEventSummaries(filteredRows).map((event) => [event.showId, event]));
    return summaryEvents
      .filter((event) => {
        if (statusFilter !== "all" && !loadedDetailShowIds.has(event.showId)) return false;
        if (!needle) return true;
        return [event.showName, event.showClient, event.showVenue].join(" ").toLowerCase().includes(needle) || detailEventsById.has(event.showId);
      })
      .map((event) => detailEventsById.get(event.showId) ?? event);
  }, [summaryEvents, filteredRows, search, statusFilter, loadedDetailShowIds]);
  const fullyPaidEventIds = useMemo(() => new Set(summaryEvents.filter(eventPayrollIsFullyPaid).map((event) => event.showId)), [summaryEvents]);
  const detailedEvents = useMemo(() => events.filter((event) => !fullyPaidEventIds.has(event.showId) || expandedPaidEventIds.has(event.showId)), [events, fullyPaidEventIds, expandedPaidEventIds]);
  const collapsedPaidEvents = useMemo(() => events.filter((event) => fullyPaidEventIds.has(event.showId) && !expandedPaidEventIds.has(event.showId)), [events, fullyPaidEventIds, expandedPaidEventIds]);
  const yearSummary = useMemo(() => buildYearSummary(viewYearRows), [viewYearRows]);
  const taxYearSummary = useMemo(() => buildYearSummary(yearRows), [yearRows]);
  const allContractorSummaries = useMemo(() => taxYearSummary.filter((row) => row.paidTotal > 0 || row.unpaidTotal > 0), [taxYearSummary]);
  const plTotals = useMemo(() => plForEvents(summaryEvents), [summaryEvents]);
  const paidTotal = useMemo(() => Math.round(summaryEvents.reduce((sum, event) => sum + Number(event.paidTotal || 0), 0) * 100) / 100, [summaryEvents]);
  const unpaidTotal = useMemo(() => Math.round(summaryEvents.reduce((sum, event) => sum + Number(event.unpaidTotal || 0), 0) * 100) / 100, [summaryEvents]);
  const payableTotal = Math.round((paidTotal + unpaidTotal) * 100) / 100;
  const loadedEventCount = useMemo(() => summaryEvents.filter((event) => loadedDetailShowIds.has(event.showId)).length, [summaryEvents, loadedDetailShowIds]);
  const savedSnapshotCount = useMemo(() => summaryEvents.filter((event) => event.payrollSnapshotStatus === "saved").length, [summaryEvents]);
  const forecastEvents = useMemo(() => summaryEvents.filter((event) => loadedDetailShowIds.has(event.showId)), [summaryEvents, loadedDetailShowIds]);
  const forecastEntries = useMemo(() => forecastEntriesForEvents(forecastEvents, forecastBasis), [forecastEvents, forecastBasis]);
  const forecastToday = todayKey();
  const forecastTotals = useMemo(() => {
    const eligible = forecastEntries.filter((entry) => entry.date);
    const sum = (list: ForecastEntry[]) => Math.round(list.reduce((total, entry) => total + entry.amount, 0) * 100) / 100;
    return {
      overdue: sum(eligible.filter((entry) => entry.date! < forecastToday)),
      seven: sum(eligible.filter((entry) => entry.date! >= forecastToday && entry.date! <= dateOffset(forecastToday, 7))),
      fourteen: sum(eligible.filter((entry) => entry.date! >= forecastToday && entry.date! <= dateOffset(forecastToday, 14))),
      thirty: sum(eligible.filter((entry) => entry.date! >= forecastToday && entry.date! <= dateOffset(forecastToday, 30))),
      outstanding: sum(forecastEntries),
      undated: sum(forecastEntries.filter((entry) => !entry.date)),
      dueBy: forecastDueBy ? sum(eligible.filter((entry) => entry.date! <= forecastDueBy)) : null,
    };
  }, [forecastEntries, forecastToday, forecastDueBy]);
  const forecastComplete = loadedYears.has(year) && summaryEvents.every((event) => loadedDetailShowIds.has(event.showId)) && forecastFailures.length === 0;

  async function loadForecastDetails() {
    if (forecastLoading) return;
    const missing = summaryEvents.filter((event) => !loadedDetailShowIds.has(event.showId));
    if (!missing.length) { setForecastFailures([]); return; }
    setForecastLoading(true);
    const failures: string[] = [];
    const queue = [...missing];
    try {
      await Promise.all(Array.from({ length: Math.min(3, queue.length) }, async () => {
        while (queue.length) {
          const event = queue.shift();
          if (!event) return;
          try { await fetchAndStorePayrollEventDetails(event.showId, year, { suppressMessage: true }); }
          catch (error) { failures.push(`${event.showName}: ${error instanceof Error ? error.message : "Load failed"}`); }
        }
      }));
      setForecastFailures(failures);
      setMessage(failures.length ? `Forecast detail incomplete: ${failures.slice(0, 3).join(" | ")}` : "Payment forecast details loaded.");
    } finally { setForecastLoading(false); }
  }
  const summaryRequestCompleted = loadedYears.has(year);
  const currentYearError = yearErrors[year] || "";
  const currentLoadProgress = yearLoadProgress[year] || null;
  const summaryFailed = Boolean(currentYearError) && summaryEvents.length === 0 && yearRows.length === 0;
  const partialSummary = Boolean(currentYearError) && summaryEvents.length > 0;
  const totalScopeLabel = summaryFailed
    ? "Payroll show index could not load. Open diagnostics below, then retry."
    : partialSummary
      ? `Partial payroll calculation: ${Math.max(0, (currentLoadProgress?.done ?? 0) - (currentLoadProgress?.failed ?? 0))}/${currentLoadProgress?.total ?? summaryEvents.length} shows calculated · ${currentLoadProgress?.failed ?? 0} failed. ${currentYearError}`
      : summaryRequestCompleted
        ? `${savedSnapshotCount}/${summaryEvents.length} paid-show snapshots · ${loadedEventCount} open show detail${loadedEventCount === 1 ? "" : "s"} loaded`
        : currentLoadProgress?.total
          ? `Loading open Payroll details: ${currentLoadProgress.done}/${currentLoadProgress.total}`
          : "Loading Payroll dashboard";
  const summaryMoney = (value: number) => summaryFailed ? "Could not load" : summaryEvents.length || summaryRequestCompleted || (currentLoadProgress?.done ?? 0) > 0 ? money(value) : "Loading...";
  const reportingThreshold = reportingThresholdForYear(year);
  const required1099Summaries = taxYearSummary.filter((row) => row.paidTotal >= reportingThreshold);
  const ready1099Summaries = required1099Summaries.filter((row) => filingReadinessBlockers(row, reportingThreshold).length === 0);
  const review1099Summaries = required1099Summaries.filter((row) => w9NeedsReview(row));
  const requested1099Summaries = required1099Summaries.filter((row) => !w9Ready(row) && !w9NeedsReview(row) && w9RequestAlreadyOpen(row));
  const missing1099Summaries = required1099Summaries.filter((row) => shouldQueueW9Request(row, reportingThreshold));
  const taxCenterRows = useMemo(() => [...required1099Summaries].sort((a, b) => {
    const rank = (row: PayrollYearTechSummary) => w9NeedsReview(row) ? 0 : shouldQueueW9Request(row, reportingThreshold) ? 1 : w9RequestAlreadyOpen(row) ? 2 : filingReadinessBlockers(row, reportingThreshold).length === 0 ? 3 : 4;
    return rank(a) - rank(b) || b.paidTotal - a.paidTotal || a.crewName.localeCompare(b.crewName);
  }), [required1099Summaries, reportingThreshold]);

  async function selectPayrollYear(nextYear: number, force = false) {
    const requestId = ++yearRequest.current;
    setYear(nextYear);
    setYearOptions((current) => [...new Set([...current, nextYear])].sort((a, b) => b - a));
    try {
      window.localStorage.setItem("els-payroll-year", String(nextYear));
      const url = new URL(window.location.href);
      url.searchParams.set("year", String(nextYear));
      window.history.replaceState(null, "", url);
    } catch { /* Browsers may restrict local storage. The selected year still works. */ }
    setExpandedPaidEventIds(new Set());
    setPaidShowsOpen(true);
    setPaidShowsVisible(25);
    setTaxCenterOpen(false);
    setOpenRows(new Set());
    if (loadedYears.has(nextYear) && !force) { setLoadingYear(null); return; }

    setLoadingYear(nextYear);
    setMessage(`Loading ${nextYear} Payroll dashboard…`);
    setAttemptedYears((current) => new Set([...current, nextYear]));
    setYearLoadProgress((current) => ({ ...current, [nextYear]: { done: 0, total: 0, failed: 0 } }));

    try {
      const indexResponse = await fetchPayrollRequest(`/api/payroll?mode=index&year=${encodeURIComponent(String(nextYear))}`);
      const indexResult = await readPayrollResponse<{
        eventSummaries?: PayrollEventSummary[];
        availableYears?: number[];
        loadedYear?: number;
        error?: string | null;
        message?: string;
        diagnostics?: PayrollPerformanceDiagnostics;
      }>(indexResponse);
      if (requestId !== yearRequest.current) return;
      if (!indexResponse.ok) throw new Error(indexResult.message || indexResult.error || `Unable to load ${nextYear} payroll show list (HTTP ${indexResponse.status}).`);
      if (indexResult.error) throw new Error(indexResult.error);

      const returnedYear = Number(indexResult.loadedYear ?? nextYear);
      if (returnedYear !== nextYear) throw new Error("Payroll returned a different year. Please retry the selected year.");
      const showIndex = Array.isArray(indexResult.eventSummaries) ? indexResult.eventSummaries : [];
      setRows((current) => current.filter((row) => row.showYear !== returnedYear));
      setEventSummaries((current) => [...current.filter((event) => event.showYear !== returnedYear), ...showIndex]);
      setYearOptions((current) => [...new Set([...current, ...(indexResult.availableYears ?? []), returnedYear])].sort((a, b) => b - a));
      setDiagnostics(indexResult.diagnostics ?? null);
      const showsNeedingLiveDetails = showIndex.filter((event) => !eventPayrollIsFullyPaid(event));
      setYearLoadProgress((current) => ({ ...current, [returnedYear]: { done: 0, total: showsNeedingLiveDetails.length, failed: 0 } }));

      if (!showIndex.length) {
        setLoadedYears((current) => new Set([...current, returnedYear]));
        setYearErrors((current) => {
          const next = { ...current };
          delete next[returnedYear];
          return next;
        });
        setMessage(`No ${returnedYear} shows were found for Payroll.`);
        return;
      }

      if (!showsNeedingLiveDetails.length) {
        setYearLoadProgress((current) => ({ ...current, [returnedYear]: { done: 0, total: 0, failed: 0 } }));
        setLoadedYears((current) => new Set([...current, returnedYear]));
        setAttemptedYears((current) => new Set([...current, returnedYear]));
        setYearErrors((current) => {
          const next = { ...current };
          delete next[returnedYear];
          return next;
        });
        setMessage(`Payroll loaded from paid-show snapshots for ${showIndex.length} ${returnedYear} show${showIndex.length === 1 ? "" : "s"}.`);
        return;
      }

      setMessage(`Loaded paid-show snapshots. Loading ${showsNeedingLiveDetails.length} open or unpaid ${returnedYear} show${showsNeedingLiveDetails.length === 1 ? "" : "s"} with full Payroll rows…`);
      const failedShows: string[] = [];
      let completed = 0;
      const queue = [...showsNeedingLiveDetails];
      const workerCount = Math.min(3, queue.length);
      await Promise.all(Array.from({ length: workerCount }, async () => {
        while (queue.length) {
          const event = queue.shift();
          if (!event) return;
          try {
            await fetchAndStorePayrollEventDetails(event.showId, returnedYear, { suppressMessage: true });
          } catch (error) {
            failedShows.push(`${event.showName}: ${error instanceof Error ? error.message : "Unable to load show payroll."}`);
          } finally {
            completed += 1;
            const failed = failedShows.length;
            setYearLoadProgress((current) => ({ ...current, [returnedYear]: { done: completed, total: showsNeedingLiveDetails.length, failed } }));
          }
        }
      }));

      if (requestId !== yearRequest.current) return;
      setLoadedYears((current) => new Set([...current, returnedYear]));
      setAttemptedYears((current) => new Set([...current, returnedYear]));
      setYearErrors((current) => {
        const next = { ...current };
        if (failedShows.length) next[returnedYear] = `Some open payroll rows failed to load: ${failedShows.slice(0, 3).join(" | ")}${failedShows.length > 3 ? ` (+${failedShows.length - 3} more)` : ""}`;
        else delete next[returnedYear];
        return next;
      });
      setMessage(failedShows.length
        ? `Payroll loaded with ${failedShows.length} open show${failedShows.length === 1 ? "" : "s"} needing retry. Paid shows are shown from saved snapshots.`
        : `Payroll loaded. Paid shows are shown from snapshots; unpaid and partially paid shows are open with full Payroll rows.`);
    } catch (error) {
      if (requestId !== yearRequest.current) return;
      const nextMessage = error instanceof Error ? error.message : `Unable to load ${nextYear} Payroll show list.`;
      setYearErrors((current) => ({ ...current, [nextYear]: nextMessage }));
      setMessage(nextMessage);
    } finally {
      if (requestId === yearRequest.current) setLoadingYear(null);
    }
  }

  async function openTaxCenterForYear() {
    const targetYear = year;
    setTaxCenterOpen(true);
    if (loadingTaxYear === targetYear) return;

    const eventsForYear = summaryEvents.filter((event) => event.showYear === targetYear);
    if (!eventsForYear.length && !loadedYears.has(targetYear)) {
      setMessage(`Tax Center opened. Payroll is still loading the ${targetYear} show list; 1099 candidates will appear once the show list is ready.`);
      return;
    }
    const showsMissingTaxRows = eventsForYear.filter((event) => !loadedDetailShowIds.has(event.showId));

    if (taxDataYears.has(targetYear) || showsMissingTaxRows.length === 0) {
      setTaxDataYears((current) => new Set([...current, targetYear]));
      setMessage("");
      return;
    }

    setLoadingTaxYear(targetYear);
    setMessage(`Tax Center opened. Loading ${showsMissingTaxRows.length} paid or archived show${showsMissingTaxRows.length === 1 ? "" : "s"} for 1099 detail…`);
    const failedShows: string[] = [];
    let completed = 0;
    const queue = [...showsMissingTaxRows];
    const workerCount = Math.min(3, queue.length);
    try {
      await Promise.all(Array.from({ length: workerCount }, async () => {
        while (queue.length) {
          const event = queue.shift();
          if (!event) return;
          try {
            await fetchAndStorePayrollEventDetails(event.showId, targetYear, { suppressMessage: true });
          } catch (error) {
            failedShows.push(`${event.showName}: ${error instanceof Error ? error.message : "Unable to load show payroll."}`);
          } finally {
            completed += 1;
            setMessage(`Tax Center open. Loading 1099 detail: ${completed}/${showsMissingTaxRows.length} show${showsMissingTaxRows.length === 1 ? "" : "s"} checked.`);
          }
        }
      }));
      setTaxDataYears((current) => new Set([...current, targetYear]));
      setMessage(failedShows.length
        ? `Tax Center opened, but ${failedShows.length} show${failedShows.length === 1 ? "" : "s"} could not load for 1099 detail: ${failedShows.slice(0, 3).join(" | ")}${failedShows.length > 3 ? ` (+${failedShows.length - 3} more)` : ""}`
        : "Tax Center loaded.");
    } finally {
      setLoadingTaxYear(null);
    }
  }

  async function fetchAndStorePayrollEventDetails(showId: string, targetYear: number, options: { suppressMessage?: boolean } = {}) {
    const response = await fetchPayrollRequest(`/api/payroll?mode=event&year=${encodeURIComponent(String(targetYear))}&show_id=${encodeURIComponent(showId)}`);
    const result = await readPayrollResponse<{
      crewRows?: PayrollCrewShowRow[];
      eventSummaries?: PayrollEventSummary[];
      loadedYear?: number;
      error?: string | null;
      message?: string;
      diagnostics?: PayrollPerformanceDiagnostics;
    }>(response);
    if (!response.ok) throw new Error(result.message || result.error || "Unable to load this show's payroll.");
    const nextRows = (Array.isArray(result.crewRows) ? result.crewRows : []).map((row) => {
      const saved = savedRows.current.get(row.key);
      return mergePayrollPaymentState(row, saved);
    });
    const nextEvents = Array.isArray(result.eventSummaries) ? result.eventSummaries : [];
    if (result.error && !nextRows.length) throw new Error(result.error);
    if (!nextRows.length && !nextEvents.some((event) => event.showId === showId)) {
      throw new Error("No payroll details loaded for this show yet. Check that the event still exists, then try opening payroll details again.");
    }
    setPurchaseOrderDrafts(current=>{
      const next={...current};let changed=false;
      for(const fresh of nextRows){const old=rows.find(row=>row.key===fresh.key);if(current[fresh.key]&&old&&purchaseOrderSourceKey(old)!==purchaseOrderSourceKey(fresh)){next[fresh.key]=purchaseOrderDraftFromEvents(fresh,current[fresh.key]);changed=true;}}
      return changed?next:current;
    });
    setRows((current) => [...current.filter((row) => row.showId !== showId), ...nextRows]);
    if (nextEvents.length) setEventSummaries((current) => [...current.filter((event) => event.showId !== showId), ...nextEvents]);
    setLoadedDetailShowIds((current) => new Set([...current, showId]));
    setDiagnostics(result.diagnostics ?? null);
    if (!options.suppressMessage) setMessage(result.error || "");
    return { nextRows, nextEvents, loadedYear: Number(result.loadedYear ?? targetYear), error: result.error || null };
  }

  async function loadPayrollEventDetails(showId: string) {
    if (!showId || loadingDetailShowId === showId || loadedDetailShowIds.has(showId)) return;
    setLoadingDetailShowId(showId);
    setMessage("");
    try {
      const result = await fetchAndStorePayrollEventDetails(showId, year);
      setLoadedYears((current) => new Set([...current, result.loadedYear]));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to load this show's payroll.");
    } finally {
      setLoadingDetailShowId(null);
    }
  }

  useEffect(() => {
    let cancelled = false;

    let restoredYear = initialYear;
    try {
      const chosen = new URL(window.location.href).searchParams.get("year") || window.localStorage.getItem("els-payroll-year");
      const parsed = Number(chosen);
      if (chosen && Number.isInteger(parsed) && parsed >= 1900 && parsed <= 2199) restoredYear = parsed;
    } catch { /* The initial year remains usable. */ }
    if (!loadedYears.has(restoredYear) || restoredYear !== initialYear) void selectPayrollYear(restoredYear);

    void (async () => {
      try {
        const response = await fetch("/api/payroll?mode=years", { cache: "no-store" });
        const result = (await response.json()) as { availableYears?: number[] };
        if (!cancelled && response.ok && Array.isArray(result.availableYears)) {
          setYearOptions((current) => [...new Set([...current, ...result.availableYears!])].sort((a, b) => b - a));
        }
      } catch {
        // Year discovery is non-blocking; the current year remains available.
      }
    })();

    return () => { cancelled = true; };
    // Initial load only. Additional years are loaded from the selector.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function retryPayrollTotals() {
    setAttemptedYears((current) => {
      const next = new Set(current);
      next.delete(year);
      return next;
    });
    await selectPayrollYear(year, true);
  }

  async function openSecureW9Document(summary: PayrollYearTechSummary, download = false) {
    if (!summary.w9DocumentUrl) {
      setMessage(`No W-9 file is attached to ${summary.crewName}.`);
      return;
    }
    setReviewingW9CrewId(summary.crewId);
    setMessage("");
    try {
      const response = await fetch("/api/onboarding", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "create_signed_document_url", crew_id: summary.crewId, document_type: "w9", storage_path: summary.w9DocumentUrl, download }),
      });
      const result = (await response.json()) as { ok?: boolean; signed_url?: string; message?: string };
      if (!response.ok || !result.ok || !result.signed_url) throw new Error(result.message || "Unable to create a secure W-9 link.");
      if (download) {
        const anchor = document.createElement("a");
        anchor.href = result.signed_url;
        anchor.rel = "noopener noreferrer";
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        setMessage(`Secure W-9 download started for ${summary.crewName}. Link expires in 10 minutes.`);
      } else {
        const returnPath = `${window.location.pathname}${window.location.search}`;
        openDocumentInApp(result.signed_url, `${summary.crewName} W-9`, returnPath);
        return;
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to open W-9.");
    } finally {
      setReviewingW9CrewId(null);
    }
  }

  async function uploadW9ForSummary(summary: PayrollYearTechSummary, fileList: FileList | null) {
    const file = fileList?.[0];
    if (!file) return;
    setUploadingW9CrewId(summary.crewId);
    setMessage("");
    try {
      const formData = new FormData();
      formData.append("action", "admin_upload_document");
      formData.append("crew_id", summary.crewId);
      formData.append("document_type", "w9");
      formData.append("file", file, file.name);

      const response = await fetch("/api/onboarding", { method: "POST", body: formData });
      const result = (await response.json()) as { ok?: boolean; message?: string; path?: string; crew_patch?: { w9_document_url?: string; w9_status?: string; tax_profile_status?: string } };
      if (!response.ok || !result.ok) throw new Error(result.message || "Unable to upload W-9.");

      const uploadedPath = result.path || result.crew_patch?.w9_document_url || "";
      setRows((current) => current.map((row) => row.crewId === summary.crewId ? {
        ...row,
        w9DocumentUrl: uploadedPath || row.w9DocumentUrl,
        w9Status: result.crew_patch?.w9_status || "uploaded",
        taxProfileStatus: result.crew_patch?.tax_profile_status || "needs_review",
      } : row));
      setMessage(`W-9 uploaded for ${summary.crewName}. It is now attached to their Crew profile and queued for review.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to upload W-9.");
    } finally {
      setUploadingW9CrewId(null);
    }
  }

  function openTaxProfileEditor(summary: PayrollYearTechSummary) {
    const current = summary.taxProfile;
    setTaxEditor({
      summary,
      step: 1,
      errors: {},
      draft: {
        taxLegalName: current?.taxLegalName || summary.crewName,
        businessName: current?.businessName || "",
        federalTaxClassification: current?.federalTaxClassification || "individual",
        llcTaxClassification: current?.llcTaxClassification || "",
        otherClassification: current?.otherClassification || "",
        taxAddressLine1: current?.taxAddressLine1 || "",
        taxCityStateZip: current?.taxCityStateZip || "",
        tinType: current?.tinType === "ein" ? "ein" : "ssn",
        tin: "",
        retainExistingTin: Boolean(current?.hasEncryptedTin),
        signerName: current?.signerName || current?.taxLegalName || summary.crewName,
        signatureVerified: Boolean(current?.signatureCaptured),
        certificationVerified: Boolean(current?.certificationConfirmed),
      },
    });
  }

  function taxStepErrors(step: number, draft: TaxProfileDraft) {
    const errors: Record<string, string> = {};
    if (step === 1) {
      if (!draft.taxLegalName.trim()) errors.taxLegalName = "Legal tax name is required.";
      if (!draft.federalTaxClassification.trim()) errors.federalTaxClassification = "Choose a federal tax classification.";
      if (draft.federalTaxClassification === "llc" && !/^[CSP]$/i.test(draft.llcTaxClassification.trim())) errors.llcTaxClassification = "LLC classification must be C, S, or P.";
      if (draft.federalTaxClassification === "other" && !draft.otherClassification.trim()) errors.otherClassification = "Describe the other classification.";
    }
    if (step === 2) {
      if (!draft.taxAddressLine1.trim()) errors.taxAddressLine1 = "Mailing address is required.";
      if (!draft.taxCityStateZip.trim()) errors.taxCityStateZip = "City, state, and ZIP are required.";
      else if (!/\b[A-Z]{2}\s+\d{5}(?:-\d{4})?\b/i.test(draft.taxCityStateZip.trim())) errors.taxCityStateZip = "Use a city, two-letter state, and ZIP format.";
    }
    if (step === 3) {
      const digits = draft.tin.replace(/\D/g, "");
      if (!draft.retainExistingTin && digits.length !== 9) errors.tin = "Enter the full 9-digit SSN or EIN.";
      if (draft.tin && digits.length !== 9) errors.tin = "TIN must contain exactly 9 digits.";
    }
    if (step === 4) {
      if (!draft.signerName.trim()) errors.signerName = "Signer name is required.";
      if (!draft.signatureVerified) errors.signatureVerified = "Confirm the signature was verified from the W-9.";
      if (!draft.certificationVerified) errors.certificationVerified = "Confirm the W-9 certification was verified.";
    }
    return errors;
  }

  function updateTaxDraft(patch: Partial<TaxProfileDraft>) {
    setTaxEditor((current) => current ? { ...current, draft: { ...current.draft, ...patch }, errors: {} } : current);
  }

  function moveTaxEditorNext() {
    setTaxEditor((current) => {
      if (!current) return current;
      const errors = taxStepErrors(current.step, current.draft);
      if (Object.keys(errors).length) return { ...current, errors };
      return { ...current, step: Math.min(TAX_ENTRY_STEP_COUNT + 1, current.step + 1), errors: {} };
    });
  }

  function moveTaxEditorBack() {
    setTaxEditor((current) => current ? { ...current, step: Math.max(1, current.step - 1), errors: {} } : current);
  }

  async function submitTaxProfileReview() {
    if (!taxEditor) return;
    const stepErrors = [1, 2, 3, 4].map((step) => taxStepErrors(step, taxEditor.draft));
    const allErrors = Object.assign({}, ...stepErrors) as Record<string, string>;
    if (Object.keys(allErrors).length) {
      const firstErrorStep = stepErrors.findIndex((errors) => Object.keys(errors).length) + 1;
      setTaxEditor((current) => current ? { ...current, step: firstErrorStep || 1, errors: allErrors } : current);
      return;
    }

    const { summary, draft } = taxEditor;
    setSavingTaxProfileCrewId(summary.crewId);
    setMessage("");
    try {
      const response = await fetch("/api/onboarding", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save_owner_tax_profile",
          crew_id: summary.crewId,
          tax_profile: {
            tax_legal_name: draft.taxLegalName,
            business_name: draft.businessName,
            federal_tax_classification: draft.federalTaxClassification,
            llc_tax_classification: draft.llcTaxClassification,
            other_classification: draft.otherClassification,
            exempt_payee_code: "",
            fatca_code: "",
            tax_address_line_1: draft.taxAddressLine1,
            tax_city_state_zip: draft.taxCityStateZip,
            account_numbers: "",
            tin_type: draft.tinType,
            tin: draft.tin,
            retain_existing_tin: draft.retainExistingTin && !draft.tin,
            signer_name: draft.signerName,
            signature_verified_from_w9: draft.signatureVerified,
            certification_verified_from_w9: draft.certificationVerified,
          },
        }),
      });
      const result = (await response.json()) as { ok?: boolean; message?: string; crew_patch?: { w9_status?: string; tax_profile_status?: string; tax_profile_notes?: string }; tax_profile?: PayrollYearTechSummary["taxProfile"] };
      if (!response.ok || !result.ok) throw new Error(result.message || "Unable to save tax profile.");
      setRows((currentRows) => currentRows.map((row) => row.crewId === summary.crewId ? {
        ...row,
        w9Status: result.crew_patch?.w9_status ?? row.w9Status,
        taxProfileStatus: result.crew_patch?.tax_profile_status ?? row.taxProfileStatus,
        taxProfileNotes: result.crew_patch?.tax_profile_notes ?? row.taxProfileNotes,
        taxProfile: result.tax_profile ?? row.taxProfile,
      } : row));
      setTaxEditor(null);
      setMessage(result.message || `Tax profile approved for ${summary.crewName}.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to save tax profile.");
    } finally {
      setSavingTaxProfileCrewId(null);
    }
  }

  async function updateW9Review
(summary: PayrollYearTechSummary, reviewAction: "approve_w9" | "request_correction" | "mark_needs_review") {
    if (reviewAction === "approve_w9" && !taxProfileDataReady(summary)) {
      setMessage(`Save/confirm the typed tax data for ${summary.crewName} before approving. The IRS export uses the saved text fields, not the PDF by itself.`);
      return;
    }
    const defaultNote = reviewAction === "approve_w9" ? "Reviewed the W-9 file and confirmed the saved tax data is ready for 2026 1099 prep." : reviewAction === "request_correction" ? "Please upload a corrected signed W-9." : "Needs owner review.";
    const note = window.prompt("Add a W-9 review note:", defaultNote);
    if (note === null) return;
    setReviewingW9CrewId(summary.crewId);
    setMessage("");
    try {
      const response = await fetch("/api/onboarding", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "update_tax_document_review", crew_id: summary.crewId, review_action: reviewAction, notes: note }),
      });
      const result = (await response.json()) as { ok?: boolean; message?: string; crew_patch?: { w9_status?: string; tax_profile_status?: string; tax_profile_notes?: string } };
      if (!response.ok || !result.ok) throw new Error(result.message || "Unable to update W-9 review status.");
      setRows((current) => current.map((row) => row.crewId === summary.crewId ? {
        ...row,
        w9Status: result.crew_patch?.w9_status ?? row.w9Status,
        taxProfileStatus: result.crew_patch?.tax_profile_status ?? row.taxProfileStatus,
        taxProfileNotes: result.crew_patch?.tax_profile_notes ?? row.taxProfileNotes,
      } : row));
      setMessage(result.message || `Updated W-9 status for ${summary.crewName}.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to update W-9 review status.");
    } finally {
      setReviewingW9CrewId(null);
    }
  }

  async function queueW9RequestForSummary(summary: PayrollYearTechSummary, options?: { silent?: boolean }) {
    setQueueingW9CrewId(summary.crewId);
    if (!options?.silent) setMessage("");
    try {
      const response = await fetch("/api/onboarding", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "create_request", crew_id: summary.crewId, request_type: "w9_only", queue_text: true }),
      });
      const result = (await response.json()) as { ok?: boolean; message?: string };
      if (!response.ok || !result.ok) throw new Error(result.message || "W-9 request failed.");
      setRows((current) => current.map((row) => row.crewId === summary.crewId ? { ...row, w9Status: "requested", taxProfileStatus: "requested" } : row));
      if (!options?.silent) setMessage(result.message || `W-9 request queued for ${summary.crewName}.`);
      return true;
    } catch (error) {
      if (!options?.silent) setMessage(error instanceof Error ? error.message : "W-9 request failed.");
      return false;
    } finally {
      setQueueingW9CrewId(null);
    }
  }

  async function queueMissingW9Requests() {
    if (!missing1099Summaries.length) {
      setMessage("No missing W-9 requests to queue for the selected year/view.");
      return;
    }
    setQueueingBulkW9(true);
    setMessage("");
    let queued = 0;
    let failed = 0;
    for (const summary of missing1099Summaries) {
      const ok = await queueW9RequestForSummary(summary, { silent: true });
      if (ok) queued += 1;
      else failed += 1;
    }
    setQueueingBulkW9(false);
    setMessage(failed ? `Queued ${queued} W-9 request${queued === 1 ? "" : "s"}; ${failed} failed.` : `Queued ${queued} W-9 request${queued === 1 ? "" : "s"} for 1099 contractors missing tax docs.`);
  }

  function moneyDraftValue(key: string, currentValue: number | null | undefined) {
    return moneyDrafts[key] ?? currencyText(currentValue);
  }

  function changeMoneyDraft(key: string, value: string) {
    setMoneyDrafts((current) => ({ ...current, [key]: sanitizeCurrencyInput(value) }));
  }

  function commitMoneyDraft(
    key: string,
    currentValue: number | null | undefined,
    onCommit: (value: number | null) => void,
    emptyValue: number | null = null,
  ) {
    const raw = moneyDrafts[key] ?? currencyText(currentValue);
    const parsed = parseCurrencyInput(raw);
    if (parsed === undefined) {
      setMessage("Enter a valid non-negative amount with no more than two decimal places.");
      setMoneyDrafts((current) => ({ ...current, [key]: currencyText(currentValue) }));
      return;
    }
    const normalized = parsed === null ? emptyValue : parsed;
    setMoneyDrafts((current) => ({ ...current, [key]: normalized === null ? "" : normalized.toFixed(2) }));
    onCommit(normalized);
  }

  function currentPurchaseOrderDraft(row: PayrollCrewShowRow) {
    return purchaseOrderDrafts[row.key] ?? purchaseOrderDraftFor(row);
  }

  function updatePurchaseOrderDraft(row: PayrollCrewShowRow, patch: Partial<PurchaseOrderDraft>) {
    setPurchaseOrderDrafts((current) => ({ ...current, [row.key]: { ...(current[row.key] ?? purchaseOrderDraftFor(row)), ...patch } }));
  }

  function updatePurchaseOrderDayDraft(row: PayrollCrewShowRow, dayKey: string, patch: Partial<PurchaseOrderDayDraft>) {
    const current = currentPurchaseOrderDraft(row);
    updatePurchaseOrderDraft(row, { days: current.days.map((day) => day.key === dayKey ? { ...day, ...patch } : day) });
  }

  function togglePurchaseOrderSelection(rowKey: string, checked: boolean) {
    setSelectedPurchaseOrderKeys((current) => {
      const next = new Set(current);
      if (checked) next.add(rowKey); else next.delete(rowKey);
      return next;
    });
  }

  function selectedPayrollRows(event: PayrollEventSummary) {
    return event.rows.filter((row) => !isOwnerDrawPayee(row.crewName) && selectedPurchaseOrderKeys.has(row.key));
  }

  function exportCapitalOneVendorsFromPayroll(event: PayrollEventSummary) {
    const unique = Array.from(new Map(selectedPayrollRows(event).map((row) => [row.crewId, row])).values());
    if (!unique.length) return setMessage("Select at least one contractor in this show first.");
    downloadCsv(`capital-one-vendors-${new Date().toISOString().slice(0, 10)}.csv`, [
      ["Vendor Business name", "Contact name", "Email", "Phone NO."],
      ...unique.map((row) => [row.crewName, row.crewName, row.crewEmail || "", row.crewPhone || ""]),
    ]);
    setMessage(`Created Capital One vendor spreadsheet for ${unique.length} selected contractor${unique.length === 1 ? "" : "s"}.`);
  }

  async function setDirectDepositReady(crewIds: string[], ready: boolean) {
    const uniqueIds = [...new Set(crewIds.filter(Boolean))];
    if (!uniqueIds.length) return setMessage("Select at least one contractor first.");
    setSavingDirectDeposit(true);
    setMessage("");
    try {
      const response = await fetch("/api/payroll", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "set_direct_deposit_ready", crew_ids: uniqueIds, ready }) });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.ok) throw new Error(result.message || "Unable to update direct deposit readiness.");
      setRows((current) => current.map((row) => uniqueIds.includes(row.crewId) ? { ...row, directDepositReady: ready } : row));
      setMessage(`${result.updated || uniqueIds.length} crew contact${Number(result.updated || uniqueIds.length) === 1 ? "" : "s"} marked Direct Deposit Ready: ${ready ? "Yes" : "No"}. Future shows will use this saved status.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to update direct deposit readiness.");
    } finally {
      setSavingDirectDeposit(false);
    }
  }

  async function fetchPurchaseOrderSource(row: PayrollCrewShowRow) {
    const response = await fetchPayrollRequest(`/api/payroll?mode=po-source&year=${row.showYear}&show_id=${encodeURIComponent(row.showId)}&crew_id=${encodeURIComponent(row.crewId)}`);
    const result = await readPayrollResponse<{ crewRows?: PayrollCrewShowRow[]; error?: string; message?: string }>(response);
    if (!response.ok || result.error) throw new Error(result.error || result.message || "Could not verify current Events hours.");
    const source = result.crewRows?.find(item => item.key === row.key);
    if (!source) throw new Error("This contractor is no longer in the current event payroll. Nothing was saved or sent.");
    // Preserve event-wide financials and coordinator settings from the full load.
    return mergePayrollPaymentState({ ...row, calls: source.calls, estimatedTotal: source.estimatedTotal,
      roles: source.roles, purchaseOrder: source.purchaseOrder, overrideAmount: source.overrideAmount,
      crewName: source.crewName }, savedRows.current.get(row.key));
  }

  async function refreshPurchaseOrderFromEvents(row: PayrollCrewShowRow, force = true) {
    setSavingPurchaseOrderKey(row.key);setMessage("");
    try {
      const pending=rowSaveQueues.current.get(row.key);
      if(pending&&!await pending)throw new Error("Save the payroll terms/date successfully before refreshing the Purchase Order.");
      const fresh = await fetchPurchaseOrderSource(row);
      setRows(current => current.map(item => item.key === row.key ? fresh : item));
      const draft=force||purchaseOrderSourceKey(row)!==purchaseOrderSourceKey(fresh)?purchaseOrderDraftFromEvents(fresh,purchaseOrderDrafts[row.key]):currentPurchaseOrderDraft(fresh);
      setPurchaseOrderDrafts(current=>({...current,[row.key]:draft}));
      setMessage(`Loaded current Events hours, OT / DT and rates for ${row.crewName}. Review and save the PO revision, then send it to the contractor.`);
      return {row:fresh,draft};
    } catch(error){setMessage(error instanceof Error?error.message:"Could not refresh from Events.");return null;}
    finally{setSavingPurchaseOrderKey(null);}
  }

  async function savePurchaseOrder(row: PayrollCrewShowRow, quiet = false, latestSource?: PayrollCrewShowRow) {
    setSavingPurchaseOrderKey(row.key);
    if (!quiet) setMessage("");
    try {
      const pending = rowSaveQueues.current.get(row.key);
      if (pending && !await pending) throw new Error("Save the payroll terms/date successfully before preparing the Purchase Order.");
      const fresh = latestSource ?? await fetchPurchaseOrderSource(row);
      const draft=purchaseOrderSourceKey(row)!==purchaseOrderSourceKey(fresh)?purchaseOrderDraftFromEvents(fresh,purchaseOrderDrafts[row.key]):currentPurchaseOrderDraft(fresh);
      setPurchaseOrderDrafts(current=>({...current,[row.key]:draft}));
      if (isOwnerDrawPayee(row.crewName)) throw new Error("Storm Leigh is paid as an owner draw, not a contractor Purchase Order.");
      if (poDraftNumber(draft.negativeAmount) > 0 && !draft.negativeDescription.trim()) {
        throw new Error("Enter a reason for the negative adjustment.");
      }
      const response = await fetch("/api/payroll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "save_purchase_order", show_id: row.showId, crew_id: row.crewId, base_amount: poDraftNumber(draft.baseAmount), days: purchaseOrderDaysFromDraft(draft), adjustments: purchaseOrderAdjustmentsFromDraft(draft) }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.ok) throw new Error(result.message || "Unable to save Purchase Order.");
      const updated = { ...fresh, purchaseOrder: result.purchase_order, overrideAmount: result.row?.payout_override ?? result.purchase_order?.total ?? row.overrideAmount };
      savedRows.current.set(row.key, updated);
      setRows((current) => current.map((item) => item.key === row.key ? { ...item, calls: fresh.calls, roles: fresh.roles, estimatedTotal: fresh.estimatedTotal, purchaseOrder: updated.purchaseOrder, overrideAmount: updated.overrideAmount } : item));
      if (!quiet) setMessage(result.message || `Purchase Order saved for ${row.crewName}.`);
      return result.purchase_order;
    } catch (error) {
      if (quiet) throw error;
      setMessage(error instanceof Error ? error.message : "Unable to save Purchase Order.");
      return null;
    } finally {
      setSavingPurchaseOrderKey(null);
    }
  }

  async function sendPurchaseOrders(event: PayrollEventSummary, selectedOnly: boolean) {
    const targets = event.rows.filter((row) => !isOwnerDrawPayee(row.crewName) && (!selectedOnly || selectedPurchaseOrderKeys.has(row.key)));
    if (!targets.length) {
      setMessage(selectedOnly ? "Select at least one contractor for this show." : "This show does not have any contractor payroll rows.");
      return;
    }
    setSendingPurchaseOrderShowId(event.showId);
    setMessage(`Preparing ${targets.length} Purchase Order${targets.length === 1 ? "" : "s"}…`);
    try {
      const latest=await fetchAndStorePayrollEventDetails(event.showId,event.rows[0]?.showYear??year,{suppressMessage:true});
      const latestByKey=new Map(latest.nextRows.map(row=>[row.key,row]));
      if(targets.some(row=>!latestByKey.has(row.key)))throw new Error("The event crew changed. Refresh and review the selected contractors before sending. Nothing was sent.");
      const savedVersions: Array<{ crew_id: string; revision: number; updated_at: string }> = [];
      for (const row of targets) {
        const saved = await savePurchaseOrder(row, true, latestByKey.get(row.key));
        if (!saved || !Number.isInteger(saved.revision) || !saved.updatedAt) {
          throw new Error(`${row.crewName}: latest Purchase Order revision could not be saved and verified. Nothing was sent.`);
        }
        savedVersions.push({ crew_id: row.crewId, revision: saved.revision, updated_at: saved.updatedAt });
      }
      const response = await fetch("/api/payroll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "send_purchase_orders", show_id: event.showId, crew_ids: targets.map((row) => row.crewId), expected_versions: savedVersions }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok && !result.results) throw new Error(result.message || "Unable to send Purchase Orders.");
      const byCrewId = new Map((Array.isArray(result.results) ? result.results : []).filter((item: { purchase_order?: unknown }) => item.purchase_order).map((item: { crew_id: string; purchase_order: unknown }) => [item.crew_id, item.purchase_order]));
      setRows((current) => current.map((row) => row.showId === event.showId && byCrewId.has(row.crewId) ? { ...row, purchaseOrder: byCrewId.get(row.crewId) as PayrollCrewShowRow["purchaseOrder"] } : row));
      setSelectedPurchaseOrderKeys((current) => new Set([...current].filter((key) => !targets.some((row) => row.key === key))));
      const failures = (Array.isArray(result.results) ? result.results : []).filter((item: { ok?: boolean }) => !item.ok).map((item: { crew_id: string; message: string }) => `${event.rows.find((row) => row.crewId === item.crew_id)?.crewName || "Contractor"}: ${item.message}`);
      setMessage(`${result.message || "Purchase Orders processed."}${failures.length ? ` ${failures.join(" ")}` : ""}`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to send Purchase Orders.");
    } finally {
      setSendingPurchaseOrderShowId(null);
    }
  }

  function saveStatus(row: PayrollCrewShowRow, changes: Partial<SavePayload>): Promise<boolean> {
    // Date, terms, notes and status edits for a person must reach the server in
    // order. A slow response must not overwrite a newer edit with stale fields.
    const previous = rowSaveQueues.current.get(row.key) || Promise.resolve(true);
    const task = previous.catch(() => false).then(() => saveStatusNow(mergePayrollPaymentState(row, savedRows.current.get(row.key)), changes));
    rowSaveQueues.current.set(row.key, task);
    return task;
  }

  async function saveStatusNow(row: PayrollCrewShowRow, changes: Partial<SavePayload>): Promise<boolean> {
    const nextPayload: SavePayload = {
      show_id: row.showId,
      crew_id: row.crewId,
      paid: changes.paid ?? row.paid,
      payment_status: changes.payment_status ?? paymentStatusFor(row),
      payout_override: changes.payout_override === undefined ? row.overrideAmount : changes.payout_override,
      notes: changes.notes ?? row.notes,
      scheduled_for: changes.scheduled_for === undefined ? payrollScheduledBy(row) : changes.scheduled_for,
      payment_terms_days: changes.payment_terms_days ?? row.paymentTermsDays ?? 30,
      schedule_mode: changes.schedule_mode ?? row.scheduleMode ?? (row.scheduledFor ? "manual" : "automatic"),
    };

    setSavingRowKeys((current) => new Set([...current, row.key]));
    setMessage("");
    try {
      const response = await fetch("/api/payroll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(nextPayload),
      });
      const result = (await response.json()) as { ok?: boolean; message?: string; row?: { id?: string; paid?: boolean; payment_status?: PayrollPaymentStatus; payout_override?: number | null; notes?: string | null; scheduled_for?: string | null; payment_terms_days?: NetDays; schedule_mode?: ScheduleMode } };
      if (!response.ok || !result.ok) throw new Error(result.message || "Payroll update failed.");

      const updated: PayrollCrewShowRow = {
        ...row, paid: Boolean(result.row?.paid),
        paymentStatus: result.row?.payment_status ?? derivePaymentStatus(Boolean(result.row?.paid) ? "paid" : "unpaid", result.row?.scheduled_for ?? null),
        overrideAmount: result.row?.payout_override ?? null, notes: result.row?.notes ?? "",
        scheduledFor: result.row?.scheduled_for ?? null, statusId: result.row?.id ?? row.statusId,
        paymentTermsDays: result.row?.payment_terms_days ?? nextPayload.payment_terms_days,
        scheduleMode: result.row?.schedule_mode ?? nextPayload.schedule_mode,
      };
      savedRows.current.set(row.key, updated);
      setRows((current) => current.map((item) => item.key === row.key ? mergePayrollPaymentState(item, updated) : item));
      setMessage(`Updated ${row.crewName} on ${row.showName}.`);
      return true;
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Payroll update failed.");
      setRows((current) => current.map((item) => item.key === row.key ? mergePayrollPaymentState(item, row) : item));
      return false;
    } finally {
      setSavingRowKeys((current) => { const next = new Set(current); next.delete(row.key); return next; });
    }
  }

  async function markEvent(event: PayrollEventSummary, paymentStatus: PayrollPaymentStatus) {
    const cleanStatus = paymentStatus;
    for (const row of event.rows) {
      const override = eventDateDrafts[event.showId];
      const date = override !== undefined ? override : payrollScheduledBy(row);
      if (cleanStatus === "scheduled" && !validPayrollDate(date)) { setMessage("Choose a valid complete date first."); return; }
      if (!await saveStatus(row, { payment_status: cleanStatus, paid: cleanStatus === "paid", scheduled_for: date || null, ...(override !== undefined ? { schedule_mode: "manual" as const } : {}) })) return;
    }
  }

  async function applyScheduledForToEvent(event: PayrollEventSummary, scheduledFor: string) {
    const cleanDate = scheduledFor.trim();
    if (!validPayrollDate(cleanDate)) {
      setMessage("Choose a valid scheduled-by date with a complete year first.");
      return;
    }
    setSavingScheduledShowId(event.showId);
    setMessage("");
    try {
      for (const row of event.rows) {
        const nextStatus = paymentStatusFor(row) === "paid" ? "paid" : "scheduled";
        if (!await saveStatus(row, { scheduled_for: cleanDate, schedule_mode: "manual", payment_status: nextStatus, paid: nextStatus === "paid" })) return;
        setRowDateDrafts((current) => { const next = { ...current }; delete next[row.key]; return next; });
      }
      if (event.coordinatorPayment?.coordinatorUserId) {
        const status = event.coordinatorPayment.paymentStatus === "paid" ? "paid" : "scheduled";
        if (!await saveCoordinatorPayment(event, { scheduled_for: cleanDate, payment_status: status, paid: status === "paid" })) return;
      }
      setMessage(`Scheduled-by date applied to ${event.rows.length} tech${event.rows.length === 1 ? "" : "s"}${event.coordinatorPayment?.coordinatorUserId ? " and the coordinator" : ""} on ${event.showName}.`);
    } finally {
      setSavingScheduledShowId(null);
    }
  }

  function updateLocal(rowKey: string, patch: Partial<PayrollCrewShowRow>) {
    setRows((current) => current.map((row) => (row.key === rowKey ? { ...row, ...patch } : row)));
  }

  function updateLocalCoordinator(showId: string, patch: Partial<PayrollCrewShowRow>, coordinatorUserId?: string) {
    setRows((current) => current.map((row) => {
      if (row.showId !== showId) return row;
      const ownerId = coordinatorUserId || row.showAssignedCoordinatorUserId;
      return {
        ...row,
        ...(!coordinatorUserId || row.showAssignedCoordinatorUserId === coordinatorUserId ? patch : {}),
        calls: row.calls.map((call) => (call.coordinationOwnerUserId || row.showAssignedCoordinatorUserId) !== ownerId ? call : {
          ...call,
          ...(patch.coordinatorOverrideAmount !== undefined ? { coordinationOverrideAmount: patch.coordinatorOverrideAmount } : {}),
          ...(patch.coordinatorPaymentStatus !== undefined ? { coordinationPaymentStatus: patch.coordinatorPaymentStatus } : {}),
          ...(patch.coordinatorPaid !== undefined ? { coordinationPaid: patch.coordinatorPaid } : {}),
          ...(patch.coordinatorScheduledFor !== undefined ? { coordinationScheduledFor: patch.coordinatorScheduledFor } : {}),
          ...(patch.coordinatorNotes !== undefined ? { coordinationNotes: patch.coordinatorNotes } : {}),
          ...(patch.coordinatorPaymentStatusId !== undefined ? { coordinationPaymentStatusId: patch.coordinatorPaymentStatusId } : {}),
        }),
      };
    }));
  }

  async function saveCoordinatorPayment(event: PayrollEventSummary, changes: Partial<{ payment_status: PayrollPaymentStatus; paid: boolean; scheduled_for: string | null; payout_override: number | null; notes: string }>) {
    const current = event.coordinatorPayment;
    if (!current?.coordinatorUserId) {
      setMessage("Assign a coordinator to this show before saving coordinator payroll.");
      return false;
    }
    const scheduledFor = changes.scheduled_for === undefined ? current.scheduledFor : changes.scheduled_for;
    const status = changes.payment_status ?? current.paymentStatus;
    const paymentStatus = status === "paid" ? "paid" : status === "scheduled" ? "scheduled" : scheduledFor ? "scheduled" : "unpaid";
    setSavingKey(`coordinator:${event.showId}:${current.coordinatorUserId}`);
    setMessage("");
    try {
      const response = await fetch("/api/payroll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          record_type: "coordinator",
          show_id: event.showId,
          coordinator_user_id: current.coordinatorUserId,
          paid: paymentStatus === "paid",
          payment_status: paymentStatus,
          payout_override: changes.payout_override === undefined ? current.overrideAmount : changes.payout_override,
          notes: changes.notes ?? current.notes,
          scheduled_for: scheduledFor,
        }),
      });
      const rawText = await response.text();
      let result: { ok?: boolean; message?: string; row?: { id?: string; paid?: boolean; payment_status?: PayrollPaymentStatus; payout_override?: number | null; notes?: string | null; scheduled_for?: string | null } } = {};
      try { result = rawText ? JSON.parse(rawText) : {}; } catch { result = { message: rawText || "Coordinator payroll update failed." }; }
      if (!response.ok || !result.ok) throw new Error(result.message || "Coordinator payroll update failed.");
      updateLocalCoordinator(event.showId, {
        coordinatorPaymentStatus: result.row?.payment_status ?? paymentStatus,
        coordinatorPaid: Boolean(result.row?.paid),
        coordinatorScheduledFor: result.row?.scheduled_for ?? null,
        coordinatorOverrideAmount: result.row?.payout_override ?? null,
        coordinatorNotes: result.row?.notes ?? "",
        coordinatorPaymentStatusId: result.row?.id ?? current.statusId,
      }, current.coordinatorUserId);
      setMessage(`Updated coordinator payment for ${event.showName}.`);
      return true;
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Coordinator payroll update failed.");
      return false;
    } finally {
      setSavingKey(null);
    }
  }

  function coordinatorFeeWaived(payment: PayrollCoordinatorPaymentSummary | null | undefined) {
    return Boolean(payment && payment.projectedAmount > 0 && Number(payment.overrideAmount ?? payment.payableAmount) === 0);
  }

  function addWaiverNote(notes: string | null | undefined) {
    const clean = String(notes || "").trim();
    const waiverText = "Coordinator fee waived by admin.";
    if (clean.toLowerCase().includes("coordinator fee waived")) return clean;
    return clean ? `${clean} ${waiverText}` : waiverText;
  }

  function removeWaiverNote(notes: string | null | undefined) {
    return String(notes || "")
      .replace(/\s*Coordinator fee waived by admin\.?\s*/gi, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  async function waiveCoordinatorPayment(event: PayrollEventSummary) {
    if (!event.coordinatorPayment) return;
    const nextNotes = addWaiverNote(event.coordinatorPayment.notes);
    await saveCoordinatorPayment(event, {
      payout_override: 0,
      payment_status: "paid",
      paid: true,
      scheduled_for: null,
      notes: nextNotes,
    });
  }

  async function unwaiveCoordinatorPayment(event: PayrollEventSummary) {
    if (!event.coordinatorPayment) return;
    const nextNotes = removeWaiverNote(event.coordinatorPayment.notes);
    await saveCoordinatorPayment(event, {
      payout_override: null,
      payment_status: "unpaid",
      paid: false,
      scheduled_for: null,
      notes: nextNotes,
    });
  }

  async function markPurchaseOrderChangeViewed(row: PayrollCrewShowRow) {
    try {
      const response = await fetch("/api/payroll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "mark_purchase_order_change_viewed", show_id: row.showId, crew_id: row.crewId }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.ok) throw new Error(result.message || "Unable to mark the change request viewed.");
      setRows((current) => current.map((item) => item.key === row.key ? { ...item, purchaseOrder: result.purchase_order } : item));
      window.dispatchEvent(new CustomEvent("els:payroll-change-request-count", { detail: Math.max(0, Number(result.unread_count || 0)) }));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to mark the change request viewed.");
    }
  }

  function toggleDetails(row: PayrollCrewShowRow) {
    setOpenRows((current) => {
      const next = new Set(current);
      if (next.has(row.key)) next.delete(row.key);
      else next.add(row.key);
      return next;
    });
    if (!openRows.has(row.key) && purchaseOrderChangeRequestIsUnread(row.purchaseOrder)) void markPurchaseOrderChangeViewed(row);
  }

  function setPaidEventExpanded(showId: string, expanded: boolean) {
    setExpandedPaidEventIds((current) => {
      const next = new Set(current);
      if (expanded) next.add(showId);
      else next.delete(showId);
      return next;
    });
  }

  function updateEventFinancials(showId: string, patch: EventFinancialPatch) {
    const now = new Date().toISOString();
    setRows((current) => current.map((row) => row.showId === showId ? {
      ...row,
      showRevenueOverride: patch.revenueOverride === undefined ? row.showRevenueOverride : patch.revenueOverride,
      showExpenses: patch.expenses === undefined ? row.showExpenses : patch.expenses,
      showFinancialNotes: patch.financialNotes === undefined ? row.showFinancialNotes : patch.financialNotes,
      showExpenseItems: patch.expenseItems === undefined ? row.showExpenseItems : patch.expenseItems,
      taxReserveDone: patch.taxReserveDone === undefined ? row.taxReserveDone : patch.taxReserveDone,
      taxReserveDoneAt: patch.taxReserveDoneAt !== undefined ? patch.taxReserveDoneAt : patch.taxReserveDone === undefined ? row.taxReserveDoneAt : (patch.taxReserveDone ? (row.taxReserveDoneAt ?? now) : null),
      consecratedHandsDone: patch.consecratedHandsDone === undefined ? row.consecratedHandsDone : patch.consecratedHandsDone,
      consecratedHandsDoneAt: patch.consecratedHandsDoneAt !== undefined ? patch.consecratedHandsDoneAt : patch.consecratedHandsDone === undefined ? row.consecratedHandsDoneAt : (patch.consecratedHandsDone ? (row.consecratedHandsDoneAt ?? now) : null),
    } : row));
    setEventSummaries((current) => current.map((event) => event.showId === showId ? {
      ...event,
      revenueOverride: patch.revenueOverride === undefined ? event.revenueOverride : patch.revenueOverride,
      expenses: patch.expenses === undefined ? event.expenses : patch.expenses,
      financialNotes: patch.financialNotes === undefined ? event.financialNotes : patch.financialNotes,
      expenseItems: patch.expenseItems === undefined ? event.expenseItems : patch.expenseItems,
      taxReserveDone: patch.taxReserveDone === undefined ? event.taxReserveDone : patch.taxReserveDone,
      taxReserveDoneAt: patch.taxReserveDoneAt !== undefined ? patch.taxReserveDoneAt : patch.taxReserveDone === undefined ? event.taxReserveDoneAt : (patch.taxReserveDone ? (event.taxReserveDoneAt ?? now) : null),
      consecratedHandsDone: patch.consecratedHandsDone === undefined ? event.consecratedHandsDone : patch.consecratedHandsDone,
      consecratedHandsDoneAt: patch.consecratedHandsDoneAt !== undefined ? patch.consecratedHandsDoneAt : patch.consecratedHandsDone === undefined ? event.consecratedHandsDoneAt : (patch.consecratedHandsDone ? (event.consecratedHandsDoneAt ?? now) : null),
    } : event));
  }

  function financialSnapshot(event: PayrollEventSummary, patch: EventFinancialPatch = {}) {
    const now = new Date().toISOString();
    const taxReserveDone = patch.taxReserveDone === undefined ? event.taxReserveDone : patch.taxReserveDone;
    const consecratedHandsDone = patch.consecratedHandsDone === undefined ? event.consecratedHandsDone : patch.consecratedHandsDone;
    return {
      revenueOverride: patch.revenueOverride === undefined ? event.revenueOverride : patch.revenueOverride,
      expenses: patch.expenses === undefined ? event.expenses : patch.expenses,
      financialNotes: patch.financialNotes === undefined ? event.financialNotes : patch.financialNotes,
      taxReserveDone,
      taxReserveDoneAt: patch.taxReserveDoneAt !== undefined ? patch.taxReserveDoneAt : patch.taxReserveDone === undefined ? event.taxReserveDoneAt : (taxReserveDone ? (event.taxReserveDoneAt ?? now) : null),
      consecratedHandsDone,
      consecratedHandsDoneAt: patch.consecratedHandsDoneAt !== undefined ? patch.consecratedHandsDoneAt : patch.consecratedHandsDone === undefined ? event.consecratedHandsDoneAt : (consecratedHandsDone ? (event.consecratedHandsDoneAt ?? now) : null),
    };
  }

  async function updateAndSaveEventFinancials(event: PayrollEventSummary, patch: EventFinancialPatch) {
    const next = financialSnapshot(event, patch);
    updateEventFinancials(event.showId, next);
    await saveEventFinancials(event, patch);
  }

  async function toggleExpenseDropdown(showId: string) {
    const isOpen = openExpenseEvents.has(showId);
    setOpenExpenseEvents((current) => {
      const next = new Set(current);
      if (next.has(showId)) next.delete(showId);
      else next.add(showId);
      return next;
    });
    setExpenseDrafts((current) => current[showId] ? current : { ...current, [showId]: blankExpenseDraft() });

    if (isOpen || loadedExpenseEventIds.has(showId)) return;
    setLoadingExpenseShowId(showId);
    try {
      const response = await fetch(`/api/show-expense-items?show_id=${encodeURIComponent(showId)}`, { cache: "no-store" });
      const result = (await response.json()) as { ok?: boolean; items?: ShowExpenseItemRecord[]; total_expenses?: number; message?: string };
      if (!response.ok || !result.ok) throw new Error(result.message || "Unable to load itemized expenses.");
      const items = Array.isArray(result.items) ? result.items : [];
      const existingEvent = summaryEvents.find((event) => event.showId === showId);
      const loadedExpenseTotal = items.length ? (result.total_expenses ?? expenseTotal(items)) : (existingEvent?.expenses ?? 0);
      updateEventFinancials(showId, { expenseItems: items, expenses: loadedExpenseTotal });
      setLoadedExpenseEventIds((current) => new Set([...current, showId]));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to load itemized expenses.");
    } finally {
      setLoadingExpenseShowId(null);
    }
  }

  function updateExpenseDraft(showId: string, patch: Partial<ExpenseDraft>) {
    setExpenseDrafts((current) => {
      const existing = current[showId] ?? blankExpenseDraft();
      const next = { ...existing, ...patch };
      if (patch.category) {
        const option = commonExpenseOptions.find((item) => item.category === patch.category);
        if (option && (!patch.tax_treatment || patch.tax_treatment === existing.tax_treatment)) next.tax_treatment = option.tax;
      }
      return { ...current, [showId]: next };
    });
  }

  async function saveExpenseItem(event: PayrollEventSummary) {
    const draft = expenseDrafts[event.showId] ?? blankExpenseDraft();
    setSavingExpenseShowId(event.showId);
    setMessage("");
    try {
      const response = await fetch("/api/show-expense-items", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ show_id: event.showId, ...draft }),
      });
      const result = (await response.json()) as { ok?: boolean; message?: string; item?: ShowExpenseItemRecord; total_expenses?: number };
      if (!response.ok || !result.ok || !result.item) throw new Error(result.message || "Expense save failed.");
      const nextItems = [result.item, ...event.expenseItems];
      updateEventFinancials(event.showId, { expenseItems: nextItems, expenses: result.total_expenses ?? expenseTotal(nextItems) });
      setExpenseDrafts((current) => ({ ...current, [event.showId]: blankExpenseDraft() }));
      setMessage(result.message || "Expense added.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Expense save failed.");
    } finally {
      setSavingExpenseShowId(null);
    }
  }

  async function deleteExpenseItem(event: PayrollEventSummary, item: ShowExpenseItemRecord) {
    setSavingExpenseShowId(event.showId);
    setMessage("");
    try {
      const response = await fetch("/api/show-expense-items", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: item.id, show_id: event.showId }),
      });
      const result = (await response.json()) as { ok?: boolean; message?: string; total_expenses?: number };
      if (!response.ok || !result.ok) throw new Error(result.message || "Expense delete failed.");
      const nextItems = event.expenseItems.filter((expense) => expense.id !== item.id);
      updateEventFinancials(event.showId, { expenseItems: nextItems, expenses: result.total_expenses ?? expenseTotal(nextItems) });
      setMessage(result.message || "Expense removed.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Expense delete failed.");
    } finally {
      setSavingExpenseShowId(null);
    }
  }

  async function saveEventFinancials(event: PayrollEventSummary, patch: EventFinancialPatch = {}) {
    const next = financialSnapshot(event, patch);
    setSavingFinancialShowId(event.showId);
    setMessage("Saving P&L...");
    try {
      const body: Record<string, unknown> = { show_id: event.showId };
      const includeAllFinancialFields = Object.keys(patch).length === 0;
      if (includeAllFinancialFields || patch.revenueOverride !== undefined) body.estimated_revenue_override = next.revenueOverride;
      if (includeAllFinancialFields || patch.expenses !== undefined) body.expenses = next.expenses;
      if (includeAllFinancialFields || patch.financialNotes !== undefined) body.notes = next.financialNotes;
      if (patch.taxReserveDone !== undefined || patch.taxReserveDoneAt !== undefined) {
        body.tax_reserve_done = next.taxReserveDone;
        body.tax_reserve_done_at = next.taxReserveDoneAt;
      }
      if (patch.consecratedHandsDone !== undefined || patch.consecratedHandsDoneAt !== undefined) {
        body.consecrated_hands_done = next.consecratedHandsDone;
        body.consecrated_hands_done_at = next.consecratedHandsDoneAt;
      }
      const response = await fetch("/api/show-financials", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const result = (await response.json()) as { ok?: boolean; message?: string; row?: { estimated_revenue_override?: number | null; expenses?: number | null; notes?: string | null; tax_reserve_done?: boolean | null; tax_reserve_done_at?: string | null; consecrated_hands_done?: boolean | null; consecrated_hands_done_at?: string | null } };
      if (!response.ok || !result.ok) {
        const fallback = patch.consecratedHandsDone !== undefined
          ? "Could not save The Emanuel Initiative payment status."
          : patch.taxReserveDone !== undefined
            ? "Could not save tax reserve status."
            : "Financial update failed.";
        throw new Error(result.message || fallback);
      }
      if (result.row) {
        updateEventFinancials(event.showId, {
          revenueOverride: result.row.estimated_revenue_override ?? null,
          expenses: Number(result.row.expenses ?? 0),
          financialNotes: result.row.notes ?? "",
          taxReserveDone: Boolean(result.row.tax_reserve_done),
          taxReserveDoneAt: result.row.tax_reserve_done_at ?? null,
          consecratedHandsDone: Boolean(result.row.consecrated_hands_done),
          consecratedHandsDoneAt: result.row.consecrated_hands_done_at ?? null,
        });
      }
      if (patch.consecratedHandsDone !== undefined) {
        setMessage(patch.consecratedHandsDone ? "The Emanuel Initiative marked paid." : "The Emanuel Initiative marked unpaid.");
      } else if (patch.taxReserveDone !== undefined) {
        setMessage(patch.taxReserveDone ? "Tax reserve marked set aside." : "Tax reserve marked open.");
      } else {
        setMessage(`${event.showName} P&L saved.`);
      }
      return true;
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Financial update failed.");
      if (patch.consecratedHandsDone !== undefined || patch.taxReserveDone !== undefined) {
        updateEventFinancials(event.showId, {
          taxReserveDone: event.taxReserveDone,
          taxReserveDoneAt: event.taxReserveDoneAt,
          consecratedHandsDone: event.consecratedHandsDone,
          consecratedHandsDoneAt: event.consecratedHandsDoneAt,
        });
      }
      return false;
    } finally {
      setSavingFinancialShowId(null);
    }
  }

  function openPdf(document: ExportDocument, filename: string) {
    exportDocumentPdf(document, filename);
    setMessage("PDF export opened. Choose Save as PDF in the print window.");
  }

  function companyPLRows(includeReserves: boolean): Array<Array<string | number | null | undefined>> {
    const header = includeReserves
      ? ["Show", "Client", "Venue", "Dates", "Estimated Revenue", "Contract Labor", "Expenses", "Net Profit", "Profit After Owner Draws", "Tax Reserve", "Tax Reserve Set Aside", "The Emanuel Initiative", "The Emanuel Initiative Done", "Tax + The Emanuel Initiative", "Pure Profit", "Financial Notes"]
      : ["Show", "Client", "Venue", "Dates", "Estimated Revenue", "Contract Labor", "Expenses", "Net Profit", "Profit After Owner Draws", "Tax Reserve Set Aside", "The Emanuel Initiative Done", "Financial Notes"];
    const rows = summaryEvents.map((event) => includeReserves ? [
      event.showName,
      event.showClient,
      event.showVenue,
      `${event.showStart} to ${event.showEnd}`,
      event.estimatedRevenue,
      (event.payableTotal + coordinatorCostForEvent(event) - (event.ownerDrawTotal || 0)),
      event.expenses,
      event.estimatedProfit,
      profitAfterOwnerDraws(event),
      event.taxReserve,
      event.taxReserveDone ? "YES" : "NO",
      event.consecratedHandsDonation,
      event.consecratedHandsDone ? "YES" : "NO",
      event.combinedReserve,
      event.pureProfit,
      ownerNotesText(event.financialNotes),
    ] : [
      event.showName,
      event.showClient,
      event.showVenue,
      `${event.showStart} to ${event.showEnd}`,
      event.estimatedRevenue,
      (event.payableTotal + coordinatorCostForEvent(event) - (event.ownerDrawTotal || 0)),
      event.expenses,
      event.estimatedProfit,
      profitAfterOwnerDraws(event),
      event.taxReserveDone ? "YES" : "NO",
      event.consecratedHandsDone ? "YES" : "NO",
      ownerNotesText(event.financialNotes),
    ]);
    return [header, ...rows];
  }

  function companyPLDocument(includeReserves: boolean): ExportDocument {
    return {
      title: includeReserves ? "Emanuel Labor Services Owner P&L with Optional Reserves" : "Emanuel Labor Services Company P&L",
      subtitle: `${year} • ${viewLabel(reportView)} • Internal payroll preparation — not an IRS filing file`,
      meta: includeReserves ? [
        ["Estimated Revenue", money(plTotals.estimatedRevenue)],
        ["Contract Labor", money(plTotals.contractLabor)],
        ["Expenses", money(plTotals.expenses)],
        ["Net Profit", money(plTotals.estimatedProfit)],
        ["Profit After Owner Draws", money(profitAfterOwnerDraws(plTotals))],
        ["Tax Reserve", money(plTotals.taxReserve)],
        ["The Emanuel Initiative", money(plTotals.consecratedHandsDonation)],
        ["Pure Profit", money(plTotals.pureProfit)],
      ] : [
        ["Estimated Revenue", money(plTotals.estimatedRevenue)],
        ["Contract Labor", money(plTotals.contractLabor)],
        ["Expenses", money(plTotals.expenses)],
        ["Net Profit", money(plTotals.estimatedProfit)],
        ["Profit After Owner Draws", money(profitAfterOwnerDraws(plTotals))],
      ],
      sections: [{
        heading: "Show summary",
        columns: companyPLRows(includeReserves)[0].map(String),
        rows: companyPLRows(includeReserves).slice(1),
      }],
    };
  }

  function allContractorsRows(): Array<Array<string | number | null | undefined>> {
    return [
      ["Tax Year", "Contractor Name", "Legal Name", "TIN", "Address Line 1", "City / State / ZIP", "Email", "Phone", "Paid Total", "Unpaid/Open", "Threshold", "Candidate", "W-9 Status", "Tax Profile Status", "Source W-9", "Paid Events", "Unpaid Events", "Readiness"],
      ...allContractorSummaries.map((row) => [
        year,
        row.crewName,
        row.taxProfile?.taxLegalName || "",
        row.taxProfile?.tinLast4 ? `${String(row.taxProfile.tinType || "TIN").toUpperCase()} ending ${row.taxProfile.tinLast4}` : "",
        taxAddressParts(row).line1,
        row.taxProfile?.taxCityStateZip || "",
        row.crewEmail,
        row.crewPhone,
        row.paidTotal,
        row.unpaidTotal,
        reportingThreshold,
        row.paidTotal >= reportingThreshold ? "YES" : "NO",
        taxStatusLabel(row.w9Status),
        taxStatusLabel(row.taxProfileStatus),
        row.w9DocumentUrl ? "Saved" : "Missing",
        row.eventCountPaid,
        row.eventCountUnpaid,
        w9PrepLabel(row, reportingThreshold),
      ]),
    ];
  }

  function filingCandidateRows(): Array<Array<string | number | null | undefined>> {
    return [
      ["Tax Year", "Contractor", "Legal Name", "Masked TIN", "Mailing Address", "Paid Reportable Compensation", "Open Compensation", "W-9 / Tax Status", "Readiness"],
      ...required1099Summaries.map((row) => [
        year,
        row.crewName,
        row.taxProfile?.taxLegalName || "",
        row.taxProfile?.tinLast4 ? `${String(row.taxProfile.tinType || "TIN").toUpperCase()} ending ${row.taxProfile.tinLast4}` : "",
        [row.taxProfile?.taxAddressLine1, row.taxProfile?.taxCityStateZip].filter(Boolean).join(", "),
        row.paidTotal,
        row.unpaidTotal,
        w9PrepLabel(row, reportingThreshold),
        filingReadinessBlockers(row, reportingThreshold).length ? "BLOCKED" : "READY",
      ]),
    ];
  }

  function filingReadinessRows(): Array<Array<string | number | null | undefined>> {
    return [
      ["Tax Year", "Contractor", "Paid Total", "Status", "Blockers"],
      ...required1099Summaries.map((row) => {
        const blockers = filingReadinessBlockers(row, reportingThreshold);
        return [year, row.crewName, row.paidTotal, blockers.length ? "NOT READY" : "READY", blockers.join(" | ") || "None"];
      }),
    ];
  }

  function allContractorsDocument(): ExportDocument {
    const rows = allContractorsRows();
    return {
      title: "Emanuel Labor Services All Contractors Report",
      subtitle: `${year} • Internal preparation and reconciliation report — not an IRS filing file`,
      meta: [["Tax Year", year], ["Contractors", allContractorSummaries.length], ["Verified reporting threshold", thresholdIsVerified(year) ? money(reportingThreshold) : "Not verified"]],
      sections: [{ heading: "All contractors with paid or open compensation", columns: rows[0].map(String), rows: rows.slice(1) }],
    };
  }

  function filingCandidatesDocument(): ExportDocument {
    const rows = filingCandidateRows();
    return {
      title: "Emanuel Labor Services 1099 Filing Candidates",
      subtitle: `${year} • Paid compensation only • ${money(reportingThreshold)} threshold`,
      meta: [["Tax Year", year], ["Candidates", required1099Summaries.length], ["Ready", ready1099Summaries.length], ["Internal use", "Not an IRS filing file"]],
      sections: [{ heading: "Paid filing candidates", columns: rows[0].map(String), rows: rows.slice(1) }],
    };
  }

  function filingReadinessDocument(): ExportDocument {
    const rows = filingReadinessRows();
    return {
      title: "Emanuel Labor Services Filing Readiness Report",
      subtitle: `${year} • Internal blocker review — no full tax identifiers shown`,
      meta: [["Candidates", required1099Summaries.length], ["Ready", ready1099Summaries.length], ["Blocked", required1099Summaries.length - ready1099Summaries.length]],
      sections: [{ heading: "1099 candidate readiness", columns: rows[0].map(String), rows: rows.slice(1) }],
    };
  }

  function yearSummaryRows
(): Array<Array<string | number | null | undefined>> {
    return [
      ["Tax Year", "Contractor", "Email", "Phone", "Paid Total", "Unpaid/Open", "1099-NEC Needed", "W-9 Status", "Tax Profile Status", "W-9 Readiness", "Paid Events", "Unpaid Events"],
      ...yearSummary.map((row) => [year, row.crewName, row.crewEmail, row.crewPhone, row.paidTotal, row.unpaidTotal, row.paidTotal >= reportingThreshold ? "YES" : "NO", taxStatusLabel(row.w9Status), taxStatusLabel(row.taxProfileStatus), w9PrepLabel(row, reportingThreshold), row.eventCountPaid, row.eventCountUnpaid]),
    ];
  }

  function yearSummaryDocument(): ExportDocument {
    const rows = yearSummaryRows();
    return {
      title: "Emanuel Labor Services Payroll Summary",
      subtitle: `${year} • ${viewLabel(reportView)}`,
      meta: [["Estimated Revenue", money(plTotals.estimatedRevenue)], ["Contract Labor", money(plTotals.contractLabor)], ["Expenses", money(plTotals.expenses)], ["Net Profit", money(plTotals.estimatedProfit)], ["Profit After Owner Draws", money(profitAfterOwnerDraws(plTotals))]],
      sections: [{ heading: "Contractor summary", columns: rows[0].map(String), rows: rows.slice(1) }],
    };
  }

  function eventPayrollRows(event: PayrollEventSummary): Array<Array<string | number | null | undefined>> {
    const coordinators = event.coordinatorPayments?.length ? event.coordinatorPayments : event.coordinatorPayment ? [event.coordinatorPayment] : [];
    return [
      ["Show", "Crew", "Roles", "Estimated", "Override", "Payable", "Scheduled For", "Status", "Phone", "Email", "Notes"],
      ...event.rows.map((row) => [row.showName, row.crewName, row.roles.join(" / "), row.estimatedTotal, row.overrideAmount ?? "", payable(row), row.scheduledFor || "", paymentStatusLabel(paymentStatusFor(row)), row.crewPhone, row.crewEmail, row.notes]),
      ...coordinators.map((coordinator) => [event.showName, coordinator.coordinatorName, "Labor Coordinator", coordinator.projectedAmount, coordinator.overrideAmount ?? "", coordinator.payableAmount, coordinator.scheduledFor || "", paymentStatusLabel(coordinator.paymentStatus), "", "", coordinator.notes]),
    ];
  }

  function eventPayrollDocument(event: PayrollEventSummary): ExportDocument {
    const rows = eventPayrollRows(event);
    return {
      title: `${event.showName} Payroll`,
      subtitle: `${event.showClient || "No client"} • ${event.showVenue || "No venue"}`,
      meta: [
        ["Dates", `${formatPayrollDate(event.showStart)} to ${formatPayrollDate(event.showEnd)}`],
        ["Estimated Revenue", money(event.estimatedRevenue)],
        ["Contract Labor", money((event.payableTotal + coordinatorCostForEvent(event) - (event.ownerDrawTotal || 0)))],
        ["Expenses", money(event.expenses)],
        ["Net Profit", money(event.estimatedProfit)],
        ["Profit After Owner Draws", money(profitAfterOwnerDraws(event))],
        ["Tax Reserve Set Aside", event.taxReserveDone ? "YES" : "NO"],
        ["The Emanuel Initiative Done", event.consecratedHandsDone ? "YES" : "NO"],
      ],
      sections: [{ heading: "Crew payout detail", columns: rows[0].map(String), rows: rows.slice(1) }],
    };
  }

  function exportOwnerPLCsv() {
    downloadCsv(`ELS_${year}_${reportView}_company_PL.csv`, [
      ["View", viewLabel(reportView)],
      ["Year", year],
      ["Estimated Revenue", "Contract Labor", "Expenses", "Net Profit", "Profit After Owner Draws"],
      [plTotals.estimatedRevenue, plTotals.contractLabor, plTotals.expenses, plTotals.estimatedProfit, profitAfterOwnerDraws(plTotals)],
      [],
      ["Show", "Client", "Venue", "Dates", "Estimated Revenue", "Contract Labor", "Expenses", "Net Profit", "Profit After Owner Draws", "Tax Reserve Set Aside", "The Emanuel Initiative Done", "Financial Notes"],
      ...summaryEvents.map((event) => [event.showName, event.showClient, event.showVenue, `${event.showStart} to ${event.showEnd}`, event.estimatedRevenue, (event.payableTotal + coordinatorCostForEvent(event) - (event.ownerDrawTotal || 0)), event.expenses, event.estimatedProfit, profitAfterOwnerDraws(event), event.taxReserveDone ? "YES" : "NO", event.consecratedHandsDone ? "YES" : "NO", ownerNotesText(event.financialNotes)]),
    ]);
  }

  function exportOwnerPLWithReservesCsv() {
    downloadCsv(`ELS_${year}_${reportView}_owner_PL_with_reserves.csv`, [
      ["View", viewLabel(reportView)],
      ["Year", "Estimated Revenue", "Contract Labor", "Expenses", "Net Profit", "Profit After Owner Draws", "Tax Reserve", "The Emanuel Initiative", "Tax + The Emanuel Initiative", "Pure Profit"],
      [year, plTotals.estimatedRevenue, plTotals.contractLabor, plTotals.expenses, plTotals.estimatedProfit, profitAfterOwnerDraws(plTotals), plTotals.taxReserve, plTotals.consecratedHandsDonation, plTotals.combinedReserve, plTotals.pureProfit],
      [],
      ["Show", "Client", "Venue", "Dates", "Estimated Revenue", "Contract Labor", "Expenses", "Net Profit", "Profit After Owner Draws", "Tax Reserve", "Tax Reserve Set Aside", "The Emanuel Initiative", "The Emanuel Initiative Done", "Tax + The Emanuel Initiative", "Pure Profit", "Financial Notes"],
      ...summaryEvents.map((event) => [
        event.showName,
        event.showClient,
        event.showVenue,
        `${event.showStart} to ${event.showEnd}`,
        event.estimatedRevenue,
        (event.payableTotal + coordinatorCostForEvent(event) - (event.ownerDrawTotal || 0)),
        event.expenses,
        event.estimatedProfit,
        profitAfterOwnerDraws(event),
        event.taxReserve,
        event.taxReserveDone ? "YES" : "NO",
        event.consecratedHandsDonation,
        event.consecratedHandsDone ? "YES" : "NO",
        event.combinedReserve,
        event.pureProfit,
        ownerNotesText(event.financialNotes),
      ]),
    ]);
  }

  function exportAllContractorsCsv() {
    downloadCsv(`ELS_${year}_all_contractors_internal_report.csv`, allContractorsRows());
  }

  function exportFilingCandidatesCsv() {
    downloadCsv(`ELS_${year}_1099_filing_candidates_internal.csv`, filingCandidateRows());
  }

  function exportFilingReadinessCsv() {
    downloadCsv(`ELS_${year}_1099_filing_readiness.csv`, filingReadinessRows());
  }

  function exportYearSummaryCsv() {
    downloadCsv(`ELS_${year}_${reportView}_payroll_and_1099_summary.csv`, [
      ["Company P&L", viewLabel(reportView)],
      ["Report purpose", "Internal payroll preparation and reconciliation — not an IRS filing file"],
      ["Year", year],
      ["Estimated Revenue", "Contract Labor", "Expenses", "Net Profit", "Profit After Owner Draws"],
      [plTotals.estimatedRevenue, plTotals.contractLabor, plTotals.expenses, plTotals.estimatedProfit, profitAfterOwnerDraws(plTotals)],
      [],
      ["Tax Year", "Contractor", "Email", "Phone", "Paid Total", "Unpaid/Open", "1099-NEC Needed", "W-9 Status", "Tax Profile Status", "W-9 Readiness", "Paid Events", "Unpaid Events"],
      ...yearSummary.map((row) => [year, row.crewName, row.crewEmail, row.crewPhone, row.paidTotal, row.unpaidTotal, row.paidTotal >= reportingThreshold ? "YES" : "NO", taxStatusLabel(row.w9Status), taxStatusLabel(row.taxProfileStatus), w9PrepLabel(row, reportingThreshold), row.eventCountPaid, row.eventCountUnpaid]),
    ]);
  }

  function exportEventCsv(event: PayrollEventSummary) {
    downloadCsv(`${event.showName.replace(/[^a-z0-9]+/gi, "_")}_payroll.csv`, [
      ["Show P&L", "Estimated Revenue", "Contract Labor", "Expenses", "Net Profit", "Profit After Owner Draws", "Tax Reserve", "Tax Reserve Set Aside", "The Emanuel Initiative", "The Emanuel Initiative Done"],
      [event.showName, event.estimatedRevenue, (event.payableTotal + coordinatorCostForEvent(event) - (event.ownerDrawTotal || 0)), event.expenses, event.estimatedProfit, profitAfterOwnerDraws(event), event.taxReserve, event.taxReserveDone ? "YES" : "NO", event.consecratedHandsDonation, event.consecratedHandsDone ? "YES" : "NO"],
      [],
      ["Show", "Crew", "Roles", "Estimated", "Override", "Payable", "Scheduled For", "Status", "Phone", "Email", "Notes"],
      ...event.rows.map((row) => [row.showName, row.crewName, row.roles.join(" / "), row.estimatedTotal, row.overrideAmount ?? "", payable(row), row.scheduledFor || "", paymentStatusLabel(paymentStatusFor(row)), row.crewPhone, row.crewEmail, row.notes]),
      ...((event.coordinatorPayments?.length ? event.coordinatorPayments : event.coordinatorPayment ? [event.coordinatorPayment] : []).map((payment) => [event.showName, payment.coordinatorName, "Labor Coordinator", payment.projectedAmount, payment.overrideAmount ?? "", payment.payableAmount, payment.scheduledFor || "", paymentStatusLabel(payment.paymentStatus), "", "", payment.notes])),
    ]);
  }

  function exportOwnerPLPdf() { openPdf(companyPLDocument(false), `ELS_${year}_${reportView}_company_PL`); }
  function exportOwnerPLDocx() { exportDocumentDocx(companyPLDocument(false), `ELS_${year}_${reportView}_company_PL`); }
  function exportOwnerPLWithReservesPdf() { openPdf(companyPLDocument(true), `ELS_${year}_${reportView}_owner_PL_with_reserves`); }
  function exportOwnerPLWithReservesDocx() { exportDocumentDocx(companyPLDocument(true), `ELS_${year}_${reportView}_owner_PL_with_reserves`); }
  function exportAllContractorsPdf() { openPdf(allContractorsDocument(), `ELS_${year}_all_contractors_internal_report`); }
  function exportFilingCandidatesPdf() { openPdf(filingCandidatesDocument(), `ELS_${year}_1099_filing_candidates_internal`); }
  function exportFilingReadinessPdf() { openPdf(filingReadinessDocument(), `ELS_${year}_1099_filing_readiness`); }
  function exportYearSummaryPdf() { openPdf(yearSummaryDocument(), `ELS_${year}_${reportView}_payroll_and_1099_summary`); }
  function exportYearSummaryDocx() { exportDocumentDocx(yearSummaryDocument(), `ELS_${year}_${reportView}_payroll_and_1099_summary`); }
  function exportEventPdf(event: PayrollEventSummary) { openPdf(eventPayrollDocument(event), `${event.showName.replace(/[^a-z0-9]+/gi, "_")}_payroll`); }
  function exportEventDocx(event: PayrollEventSummary) { exportDocumentDocx(eventPayrollDocument(event), `${event.showName.replace(/[^a-z0-9]+/gi, "_")}_payroll`); }

  const taxEditorModal = taxEditor ? (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Enter or confirm tax information for ${taxEditor.summary.crewName}`}
      style={{ position: "fixed", inset: 0, zIndex: 1000, background: "rgba(15, 23, 42, 0.62)", display: "grid", placeItems: "center", padding: 18 }}
      onMouseDown={(event) => { if (event.target === event.currentTarget) setTaxEditor(null); }}
    >
      <section className="card" style={{ width: "min(760px, 100%)", maxHeight: "92vh", overflowY: "auto", boxShadow: "0 24px 70px rgba(0,0,0,.28)" }}>
        <div className="row" style={{ alignItems: "flex-start" }}>
          <div>
            <h2 style={{ marginBottom: 4 }}>{taxEditor.step <= TAX_ENTRY_STEP_COUNT ? "Enter / Confirm Tax Information" : "Review Tax Information"}</h2>
            <p className="muted" style={{ margin: 0 }}>{taxEditor.summary.crewName} · {taxEditor.step <= TAX_ENTRY_STEP_COUNT ? `Step ${taxEditor.step} of ${TAX_ENTRY_STEP_COUNT}` : "Final review before approval"}</p>
          </div>
          <button className="ghost" type="button" onClick={() => setTaxEditor(null)}>Close</button>
        </div>
        <div style={{ height: 8, background: "var(--line)", borderRadius: 999, overflow: "hidden", margin: "16px 0" }}>
          <div style={{ height: "100%", width: `${Math.min(taxEditor.step, TAX_ENTRY_STEP_COUNT) / TAX_ENTRY_STEP_COUNT * 100}%`, background: "var(--brand)" }} />
        </div>
        {taxEditor.step === 1 ? (
          <div className="grid grid-2">
            <label className="field">Legal name
              <input value={taxEditor.draft.taxLegalName} onChange={(event) => updateTaxDraft({ taxLegalName: event.target.value })} />
              {taxEditor.errors.taxLegalName ? <span className="error small">{taxEditor.errors.taxLegalName}</span> : null}
            </label>
            <label className="field">Business name, if different
              <input value={taxEditor.draft.businessName} onChange={(event) => updateTaxDraft({ businessName: event.target.value })} />
            </label>
            <label className="field">Federal tax classification
              <select value={taxEditor.draft.federalTaxClassification} onChange={(event) => updateTaxDraft({ federalTaxClassification: event.target.value })}>
                <option value="individual">Individual / sole proprietor</option>
                <option value="c_corporation">C corporation</option>
                <option value="s_corporation">S corporation</option>
                <option value="partnership">Partnership</option>
                <option value="trust_estate">Trust / estate</option>
                <option value="llc">Limited liability company</option>
                <option value="other">Other</option>
              </select>
              {taxEditor.errors.federalTaxClassification ? <span className="error small">{taxEditor.errors.federalTaxClassification}</span> : null}
            </label>
            {taxEditor.draft.federalTaxClassification === "llc" ? <label className="field">LLC tax classification
              <input maxLength={1} value={taxEditor.draft.llcTaxClassification} placeholder="C, S, or P" onChange={(event) => updateTaxDraft({ llcTaxClassification: event.target.value.toUpperCase().slice(0, 1) })} />
              {taxEditor.errors.llcTaxClassification ? <span className="error small">{taxEditor.errors.llcTaxClassification}</span> : null}
            </label> : null}
            {taxEditor.draft.federalTaxClassification === "other" ? <label className="field">Other classification
              <input value={taxEditor.draft.otherClassification} onChange={(event) => updateTaxDraft({ otherClassification: event.target.value })} />
              {taxEditor.errors.otherClassification ? <span className="error small">{taxEditor.errors.otherClassification}</span> : null}
            </label> : null}
          </div>
        ) : null}
        {taxEditor.step === 2 ? (
          <div className="grid">
            <label className="field">Mailing address
              <input value={taxEditor.draft.taxAddressLine1} onChange={(event) => updateTaxDraft({ taxAddressLine1: event.target.value })} />
              {taxEditor.errors.taxAddressLine1 ? <span className="error small">{taxEditor.errors.taxAddressLine1}</span> : null}
            </label>
            <label className="field">City, state, and ZIP
              <input value={taxEditor.draft.taxCityStateZip} placeholder="New Orleans, LA 70112" onChange={(event) => updateTaxDraft({ taxCityStateZip: event.target.value })} />
              {taxEditor.errors.taxCityStateZip ? <span className="error small">{taxEditor.errors.taxCityStateZip}</span> : null}
            </label>
          </div>
        ) : null}
        {taxEditor.step === 3 ? (
          <div className="grid grid-2">
            <label className="field">TIN type
              <select value={taxEditor.draft.tinType} onChange={(event) => updateTaxDraft({ tinType: event.target.value === "ein" ? "ein" : "ssn" })}>
                <option value="ssn">SSN</option>
                <option value="ein">EIN</option>
              </select>
            </label>
            <label className="field">Full 9-digit TIN
              <input type="password" inputMode="numeric" autoComplete="off" value={taxEditor.draft.tin} placeholder={taxEditor.draft.retainExistingTin ? "Encrypted TIN already stored" : "9 digits"} onChange={(event) => updateTaxDraft({ tin: event.target.value.replace(/\D/g, "").slice(0, 9), retainExistingTin: event.target.value.replace(/\D/g, "").length ? false : taxEditor.draft.retainExistingTin })} />
              {taxEditor.draft.retainExistingTin && !taxEditor.draft.tin ? <span className="muted small">Existing encrypted TIN ending {taxEditor.summary.taxProfile?.tinLast4 || "••••"} will be retained.</span> : <span className="muted small">The full TIN is encrypted and is not shown in ordinary screens or reports.</span>}
              {taxEditor.errors.tin ? <span className="error small">{taxEditor.errors.tin}</span> : null}
            </label>
          </div>
        ) : null}
        {taxEditor.step === 4 ? (
          <div className="grid">
            <label className="field">Signer name
              <input value={taxEditor.draft.signerName} onChange={(event) => updateTaxDraft({ signerName: event.target.value })} />
              {taxEditor.errors.signerName ? <span className="error small">{taxEditor.errors.signerName}</span> : null}
            </label>
            <label style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
              <input type="checkbox" checked={taxEditor.draft.signatureVerified} onChange={(event) => updateTaxDraft({ signatureVerified: event.target.checked })} />
              <span>I verified the signature from the W-9.{taxEditor.errors.signatureVerified ? <span className="error small" style={{ display: "block" }}>{taxEditor.errors.signatureVerified}</span> : null}</span>
            </label>
            <label style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
              <input type="checkbox" checked={taxEditor.draft.certificationVerified} onChange={(event) => updateTaxDraft({ certificationVerified: event.target.checked })} />
              <span>I verified the W-9 certification.{taxEditor.errors.certificationVerified ? <span className="error small" style={{ display: "block" }}>{taxEditor.errors.certificationVerified}</span> : null}</span>
            </label>
          </div>
        ) : null}
        {taxEditor.step === TAX_ENTRY_STEP_COUNT + 1 ? (
          <div className="list">
            <div className="card compact" style={{ boxShadow: "none" }}><div className="row"><div><strong>Identity and classification</strong><div className="muted small">{taxEditor.draft.taxLegalName}{taxEditor.draft.businessName ? ` · ${taxEditor.draft.businessName}` : ""}</div><div className="muted small">{taxEditor.draft.federalTaxClassification}{taxEditor.draft.llcTaxClassification ? ` / ${taxEditor.draft.llcTaxClassification}` : ""}{taxEditor.draft.otherClassification ? ` / ${taxEditor.draft.otherClassification}` : ""}</div></div><button className="ghost" type="button" onClick={() => setTaxEditor((current) => current ? { ...current, step: 1, errors: {} } : current)}>Edit</button></div></div>
            <div className="card compact" style={{ boxShadow: "none" }}><div className="row"><div><strong>Mailing address</strong><div className="muted small">{taxEditor.draft.taxAddressLine1}</div><div className="muted small">{taxEditor.draft.taxCityStateZip}</div></div><button className="ghost" type="button" onClick={() => setTaxEditor((current) => current ? { ...current, step: 2, errors: {} } : current)}>Edit</button></div></div>
            <div className="card compact" style={{ boxShadow: "none" }}><div className="row"><div><strong>Taxpayer identification</strong><div className="muted small">{taxEditor.draft.tinType.toUpperCase()} · {taxEditor.draft.tin ? "New full TIN entered securely" : `Existing encrypted TIN ending ${taxEditor.summary.taxProfile?.tinLast4 || "••••"}`}</div></div><button className="ghost" type="button" onClick={() => setTaxEditor((current) => current ? { ...current, step: 3, errors: {} } : current)}>Edit</button></div></div>
            <div className="card compact" style={{ boxShadow: "none" }}><div className="row"><div><strong>Signature and certification</strong><div className="muted small">Signer: {taxEditor.draft.signerName}</div><div className="muted small">Signature verified: {taxEditor.draft.signatureVerified ? "Yes" : "No"} · Certification verified: {taxEditor.draft.certificationVerified ? "Yes" : "No"}</div></div><button className="ghost" type="button" onClick={() => setTaxEditor((current) => current ? { ...current, step: 4, errors: {} } : current)}>Edit</button></div></div>
            <p className="muted small" style={{ margin: 0 }}>Final confirmation will save the tax profile as Approved and record the approval in the review notes. A missing source W-9 will remain clearly identified.</p>
          </div>
        ) : null}
        <div className="toolbar" style={{ marginTop: 18, justifyContent: "space-between" }}>
          <button className="ghost" type="button" disabled={taxEditor.step === 1 || savingTaxProfileCrewId === taxEditor.summary.crewId} onClick={moveTaxEditorBack}>Back</button>
          <div className="toolbar">
            {taxEditor.step <= TAX_ENTRY_STEP_COUNT ? <button className="primary" type="button" onClick={moveTaxEditorNext}>Next</button> : <button className="primary" type="button" disabled={savingTaxProfileCrewId === taxEditor.summary.crewId} onClick={() => void submitTaxProfileReview()}>{savingTaxProfileCrewId === taxEditor.summary.crewId ? "Approving..." : "Confirm and approve tax information"}</button>}
          </div>
        </div>
      </section>
    </div>
  ) : null;

  if (rows.length === 0 && yearEventSummaries.length === 0 && !loadedYears.has(year) && loadingYear === year) {
    return (
      <section className="card" aria-busy="true">
        <div className="row" style={{ alignItems: "center" }}>
          <div>
            <h2 style={{ marginBottom: 6 }}>Loading {year} payroll…</h2>
            <p className="muted" style={{ margin: 0 }}>The Payroll screen is open. Current-year records are loading without blocking the rest of the app.</p>
          </div>
          <span className="badge">Please wait</span>
        </div>
      </section>
    );
  }

  return (
    <>
      {taxEditorModal}
      <div className="grid" style={{ gap: 16 }}>
      {message ? (
        <div className={["failed", "run supabase", "safe mode", "could not", "unable", "abort", "signal", "error", "non-json", "empty response"].some((term) => message.toLowerCase().includes(term)) ? "error" : "success"}>
          <span>{message}</span>
          {currentYearError ? <button className="ghost" type="button" style={{ marginLeft: 12 }} disabled={loadingYear === year} onClick={() => void retryPayrollTotals()}>{loadingYear === year ? "Retrying..." : "Retry Totals"}</button> : null}
        </div>
      ) : null}
      {diagnostics ? (
        <details className="card compact">
          <summary><strong>Payroll diagnostics</strong> <span className="muted small">({diagnostics.mode}, {diagnostics.totalMs} ms)</span></summary>
          <div className="small muted" style={{ marginTop: 8 }}>
            {diagnostics.showCount} show{diagnostics.showCount === 1 ? "" : "s"} · {diagnostics.rowCount} payroll row{diagnostics.rowCount === 1 ? "" : "s"} · {new Date(diagnostics.generatedAt).toLocaleString()}
          </div>
          {diagnostics.summaryRequest ? (
            <div className="card compact" style={{ marginTop: 10, boxShadow: "none" }}>
              <strong>Summary request: {diagnostics.summaryRequest.status === "ok" ? "Succeeded" : "Failed"}</strong>
              <div className="small muted">Request: {diagnostics.summaryRequest.request}</div>
              <div className="small muted">HTTP: {diagnostics.summaryRequest.httpStatus} · Supabase reached: {diagnostics.summaryRequest.reachedSupabase ? "Yes" : "No"} · Rows: {diagnostics.summaryRequest.returnedRows ?? "Unknown"}</div>
              <div className="small muted">Response: {diagnostics.summaryRequest.responseShape}</div>
              {diagnostics.summaryRequest.supabaseCode || diagnostics.summaryRequest.supabaseMessage ? (
                <div className="small muted">Supabase: {diagnostics.summaryRequest.supabaseCode ? `${diagnostics.summaryRequest.supabaseCode} · ` : ""}{diagnostics.summaryRequest.supabaseMessage}</div>
              ) : null}
              {diagnostics.summaryRequest.supabaseDetails ? <div className="small muted">Details: {diagnostics.summaryRequest.supabaseDetails}</div> : null}
              {diagnostics.summaryRequest.supabaseHint ? <div className="small muted">Hint: {diagnostics.summaryRequest.supabaseHint}</div> : null}
            </div>
          ) : null}
          <div className="grid grid-3" style={{ marginTop: 10 }}>
            {diagnostics.timings.map((timing) => (
              <div className="badge" key={`${timing.label}-${timing.ms}`}>{timing.label}: {timing.ms} ms</div>
            ))}
          </div>
        </details>
      ) : null}

      <section className="grid grid-3">
        <div className="card compact">
          <div className="muted small">{viewLabel(reportView)} payable</div>
          <div style={{ fontSize: 30, fontWeight: 850 }}>{summaryMoney(payableTotal)}</div>
          <div className="muted small">{totalScopeLabel}</div>
        </div>
        <div className="card compact">
          <div className="muted small">Marked paid</div>
          <div style={{ fontSize: 30, fontWeight: 850, color: "#067647" }}>{summaryMoney(paidTotal)}</div>
          <div className="muted small">{totalScopeLabel}</div>
        </div>
        <div className="card compact">
          <div className="muted small">Still unpaid</div>
          <div style={{ fontSize: 30, fontWeight: 850, color: "#b42318" }}>{summaryMoney(unpaidTotal)}</div>
          <div className="muted small">{totalScopeLabel}</div>
        </div>
      </section>

      <section className="card" aria-label="Payroll payment forecast">
        <div className="row" style={{ alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
          <div><h2 style={{ marginBottom: 4 }}>Payroll Payment Forecast</h2><p className="muted small" style={{ margin: 0 }}>Unpaid technicians and coordinators · {year} · projected cash obligations</p></div>
          <div className="toolbar">
            <button type="button" className={forecastBasis === "last-worked" ? "primary" : "ghost"} onClick={() => setForecastBasis("last-worked")}>30 Days After Last Work</button>
            <button type="button" className={forecastBasis === "scheduled" ? "primary" : "ghost"} onClick={() => setForecastBasis("scheduled")}>Scheduled Pay Date</button>
          </div>
        </div>
        {!forecastComplete ? <div className="card compact" style={{ marginTop: 12, border: "1px solid #d97706" }}>
          <strong>Partial forecast — do not rely on these totals yet.</strong>
          <p className="muted small">Details loaded for {forecastEvents.length} of {summaryEvents.length} shows. Missing records are excluded, not treated as $0. {forecastFailures.length ? `${forecastFailures.length} show(s) failed to load.` : ""}</p>
          <button className="ghost" type="button" disabled={forecastLoading || !summaryRequestCompleted} onClick={() => void loadForecastDetails()}>{forecastLoading ? "Loading details…" : "Load Forecast Details"}</button>
        </div> : <p className="muted small" style={{ color: "#067647" }}>All {summaryEvents.length} shows loaded for this year.</p>}
        <div className="grid grid-3" style={{ marginTop: 12 }}>
          {([{ name: "Overdue", value: forecastTotals.overdue }, { name: "Next 7 days", value: forecastTotals.seven }, { name: "Next 14 days", value: forecastTotals.fourteen }, { name: "Next 30 days", value: forecastTotals.thirty }, { name: "Total outstanding", value: forecastTotals.outstanding }, { name: "Needs payment date", value: forecastTotals.undated }]).map((item) => (
            <div className="card compact" key={item.name}><div className="muted small">{item.name}</div><div style={{ fontWeight: 800, fontSize: 23 }}>{money(item.value)}</div></div>
          ))}
        </div>
        <div className="row" style={{ marginTop: 12, alignItems: "end", gap: 12 }}>
          <label className="field">Total due by date<input type="date" value={forecastDueBy} onChange={(event) => setForecastDueBy(event.target.value)} /></label>
          {forecastDueBy ? <div><div className="muted small">Including overdue through {formatPayrollDate(forecastDueBy)}</div><strong>{money(forecastTotals.dueBy ?? 0)}</strong></div> : null}
        </div>
        <div className="mobile-table" style={{ overflowX: "auto", maxHeight: 440, marginTop: 12 }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}><thead><tr><th>Due date</th><th>Event</th><th>Payee</th><th>Type</th><th style={{ textAlign: "right" }}>Outstanding</th></tr></thead>
            <tbody>{[...forecastEntries].sort((a, b) => (a.date || "9999").localeCompare(b.date || "9999") || a.showName.localeCompare(b.showName)).map((entry) => (
              <tr key={entry.key}><td>{entry.date ? formatPayrollDate(entry.date) : "Needs date"}</td><td>{entry.showName}</td><td>{entry.payee}</td><td>{entry.kind}</td><td style={{ textAlign: "right" }}>{money(entry.amount)}</td></tr>
            ))}</tbody>
          </table>
        </div>
        <p className="muted small">The 7/14/30-day ranges are cumulative from today, excluding overdue amounts shown separately. The 30-day view is a projection only and never changes saved scheduled payment dates. If a coordinator or contractor has a separate payment agreement, that agreement controls.</p>
      </section>
      {taxCenterOpen ? (
        <>
          <section className="card">
            <div className="row" style={{ alignItems: "center" }}>
              <div>
                <h2 style={{ marginBottom: 4 }}>{year} Tax Center / 1099 readiness</h2>
                <p className="muted" style={{ margin: 0 }}>Contractors marked paid at {money(reportingThreshold)} or more are flagged for 1099 prep. Review uploaded W-9s, confirm tax profiles, or request corrections without reopening the full onboarding packet.</p>
              </div>
              <div className="toolbar" style={{ justifyContent: "flex-end" }}>
                {loadingTaxYear === year ? <span className="badge event-badge-upcoming">Loading 1099 detail…</span> : null}
                <button className="ghost" type="button" disabled={queueingBulkW9 || missing1099Summaries.length === 0 || loadingTaxYear === year} onClick={() => void queueMissingW9Requests()}>
                  {queueingBulkW9 ? "Queueing..." : `Queue missing W-9s (${missing1099Summaries.length})`}
                </button>
                <button className="ghost" type="button" disabled={loadingTaxYear === year} onClick={() => setShowTechTotals(true)}>Open tech totals</button>
                <button className="ghost" type="button" onClick={() => setTaxCenterOpen(false)}>Close Tax Center</button>
              </div>
            </div>
            <div className="pl-grid" style={{ marginTop: 14 }}>
              <div className="card compact"><div className="muted small">1099 candidates</div><strong>{required1099Summaries.length}</strong><div className="muted small">Paid {money(reportingThreshold)}+</div></div>
              <div className="card compact"><div className="muted small">W-9 approved</div><strong>{ready1099Summaries.length}</strong><div className="muted small">Ready for filing prep</div></div>
              <div className="card compact"><div className="muted small">Needs owner review</div><strong>{review1099Summaries.length}</strong><div className="muted small">Uploaded or notes submitted</div></div>
              <div className="card compact"><div className="muted small">Request open</div><strong>{requested1099Summaries.length}</strong><div className="muted small">Already queued/requested</div></div>
              <div className="card compact"><div className="muted small">Missing W-9</div><strong>{missing1099Summaries.length}</strong><div className="muted small">Ready to queue</div></div>
            </div>
          </section>

          <section className="card">
            <div className="row" style={{ alignItems: "center" }}>
              <div>
                <h2 style={{ marginBottom: 4 }}>Tax Center review queue</h2>
                <p className="muted" style={{ margin: 0 }}>Owner workflow for everyone paid {money(reportingThreshold)} or more in {year}. Open private W-9 files, approve ready records, request corrections, or queue a W-9-only link.</p>
              </div>
              <span className="badge">{taxCenterRows.length} required</span>
            </div>
            <div className="mobile-table" style={{ overflowX: "auto", marginTop: 14 }}>
              <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <thead>
                  <tr style={{ textAlign: "left", borderBottom: "1px solid var(--line)" }}>
                    <th style={{ padding: "10px 8px" }}>Contractor</th>
                    <th style={{ padding: "10px 8px" }}>Paid</th>
                    <th style={{ padding: "10px 8px" }}>Readiness</th>
                    <th style={{ padding: "10px 8px" }}>Tax data saved</th>
                    <th style={{ padding: "10px 8px" }}>W-9 file</th>
                    <th style={{ padding: "10px 8px" }}>Review actions</th>
                  </tr>
                </thead>
                <tbody>
                  {taxCenterRows.map((summary) => (
                    <tr key={summary.crewId} style={{ borderBottom: "1px solid var(--line)" }}>
                      <td style={{ padding: "10px 8px" }}>
                        <strong>{summary.crewName}</strong>
                        <div className="muted small">{summary.crewEmail || "No email"} · {summary.crewPhone || "No phone"}</div>
                        {summary.taxProfileNotes ? <div className="muted small" style={{ marginTop: 4, whiteSpace: "pre-wrap" }}>{summary.taxProfileNotes}</div> : null}
                      </td>
                      <td style={{ padding: "10px 8px", fontWeight: 850 }}>{money(summary.paidTotal)}<div className="muted small">Open: {money(summary.unpaidTotal)}</div></td>
                      <td style={{ padding: "10px 8px" }}>
                        <span className={w9Ready(summary) ? "badge event-badge-current" : w9NeedsReview(summary) ? "badge event-badge-upcoming" : "badge"}>{w9PrepLabel(summary, reportingThreshold)}</span>
                        <div className="muted small">W-9: {taxStatusLabel(summary.w9Status)} · Tax: {taxStatusLabel(summary.taxProfileStatus)}</div>
                      </td>
                      <td style={{ padding: "10px 8px" }}>
                        <TaxProfilePreview summary={summary} />
                      </td>
                      <td style={{ padding: "10px 8px" }}>
                        {summary.w9DocumentUrl ? (
                          <div className="toolbar" style={{ gap: 8 }}>
                            <button className="ghost" type="button" disabled={reviewingW9CrewId === summary.crewId} onClick={() => void openSecureW9Document(summary, false)}>Open</button>
                            <button className="ghost" type="button" disabled={reviewingW9CrewId === summary.crewId} onClick={() => void openSecureW9Document(summary, true)}>Download</button>
                          </div>
                        ) : <span className="muted small">No W-9 uploaded</span>}
                        <label className="field" style={{ marginTop: 8, maxWidth: 220 }}>
                          <span>{summary.w9DocumentUrl ? "Replace / add W-9" : "Add W-9 now"}</span>
                          <input type="file" accept="application/pdf,image/*" disabled={uploadingW9CrewId === summary.crewId} onChange={(event) => { void uploadW9ForSummary(summary, event.target.files); event.currentTarget.value = ""; }} />
                          <span className="muted small">{uploadingW9CrewId === summary.crewId ? "Uploading..." : "Saves to this crew profile."}</span>
                        </label>
                      </td>
                      <td style={{ padding: "10px 8px" }}>
                        <div className="toolbar" style={{ gap: 8 }}>
                          <button className="ghost" type="button" disabled={savingTaxProfileCrewId === summary.crewId} onClick={() => openTaxProfileEditor(summary)}>{savingTaxProfileCrewId === summary.crewId ? "Saving tax data..." : summary.taxProfile ? "Edit tax data" : "Enter/confirm tax data"}</button>
                          {summary.w9DocumentUrl && !w9Ready(summary) ? <button className="ghost" type="button" disabled={reviewingW9CrewId === summary.crewId} onClick={() => void updateW9Review(summary, "request_correction")}>Needs correction</button> : null}
                          {summary.paidTotal >= reportingThreshold && !w9Ready(summary) && !w9NeedsReview(summary) ? (
                            <button className="ghost" type="button" disabled={queueingW9CrewId === summary.crewId} onClick={() => void queueW9RequestForSummary(summary)}>{queueingW9CrewId === summary.crewId ? "Queueing..." : w9RequestAlreadyOpen(summary) ? "Send again" : "Queue W-9"}</button>
                          ) : null}
                          {w9Ready(summary) ? <button className="ghost" type="button" disabled={reviewingW9CrewId === summary.crewId} onClick={() => void updateW9Review(summary, "mark_needs_review")}>Reopen review</button> : null}
                        </div>
                      </td>
                    </tr>
                  ))}
                  {taxCenterRows.length === 0 ? <tr><td colSpan={6} className="muted" style={{ padding: 16 }}>{loadingTaxYear === year ? "Tax Center is loading paid-show detail. Candidates will appear here as the rows finish loading." : `No contractors have reached the ${year} ${money(reportingThreshold)} paid threshold in this view.`}</td></tr> : null}
                </tbody>
              </table>
            </div>
          </section>
        </>
      ) : (
        <section className="card">
          <div className="row" style={{ alignItems: "center" }}>
            <div>
              <h2 style={{ marginBottom: 4 }}>{year} Tax Center / 1099 readiness</h2>
              <p className="muted" style={{ margin: 0 }}>Closed by default so Payroll loads clean. Open it only when you are reviewing W-9s, tax data, or 1099 readiness.</p>
            </div>
            <div className="toolbar" style={{ justifyContent: "flex-end" }}>
              <span className="badge">{required1099Summaries.length} paid {money(reportingThreshold)}+</span>
              {review1099Summaries.length ? <span className="badge event-badge-upcoming">{review1099Summaries.length} need review</span> : null}
              {missing1099Summaries.length ? <span className="badge">{missing1099Summaries.length} missing W-9</span> : null}
              <button className="primary" type="button" disabled={loadingTaxYear === year} onClick={() => void openTaxCenterForYear()}>{loadingTaxYear === year ? "Loading Tax Center…" : "Open Tax Center"}</button>
            </div>
          </div>
        </section>
      )}

      <section className="card">
        <div className="row" style={{ alignItems: "flex-start" }}>
          <div>
            <h2 style={{ marginBottom: 4 }}>{year} 1099 reports and filing controls</h2>
            <p className="muted" style={{ margin: 0 }}>Preparation reports are separate from IRS filing. Ordinary PDFs and CSV files use masked identifiers only. Candidates are based on paid compensation, not unpaid or open amounts.</p>
          </div>
          <span className={thresholdIsVerified(year) ? "badge event-badge-current" : "badge event-badge-upcoming"}>{thresholdIsVerified(year) ? `${money(reportingThreshold)} threshold verified` : "Tax-year threshold not verified"}</span>
        </div>
        <div className="grid grid-3" style={{ marginTop: 14 }}>
          <div className="card compact" style={{ boxShadow: "none" }}>
            <strong>All Contractors Report</strong>
            <p className="muted small">Internal preparation and reconciliation report for every contractor with paid or open compensation.</p>
            <div className="toolbar"><button className="ghost" type="button" onClick={exportAllContractorsPdf}>PDF</button><button className="ghost" type="button" onClick={exportAllContractorsCsv}>CSV</button></div>
          </div>
          <div className="card compact" style={{ boxShadow: "none" }}>
            <strong>1099 Filing Candidates</strong>
            <p className="muted small">Only contractors whose paid reportable compensation reaches the selected tax-year threshold. Open compensation does not qualify a contractor.</p>
            <div className="toolbar"><button className="ghost" type="button" disabled={!thresholdIsVerified(year)} onClick={exportFilingCandidatesPdf}>PDF</button><button className="ghost" type="button" disabled={!thresholdIsVerified(year)} onClick={exportFilingCandidatesCsv}>CSV</button></div>
          </div>
          <div className="card compact" style={{ boxShadow: "none" }}>
            <strong>Filing Readiness Report</strong>
            <p className="muted small">Shows each candidate’s blockers: approved identity/address, approved tax profile, encrypted full TIN, final paid amount, and unresolved review issues.</p>
            <div className="toolbar"><button className="ghost" type="button" disabled={!thresholdIsVerified(year)} onClick={exportFilingReadinessPdf}>PDF</button><button className="ghost" type="button" disabled={!thresholdIsVerified(year)} onClick={exportFilingReadinessCsv}>CSV</button></div>
          </div>
        </div>
        <div className="card compact" style={{ marginTop: 14, boxShadow: "none", background: "#fffdf2", borderLeft: "4px solid #d4a62a" }}>
          <strong>IRIS CSV filing export unavailable</strong>
          <p className="muted small" style={{ marginBottom: 0 }}>The exact IRS IRIS CSV schema for the selected tax year has not been imported and verified in this build. A generic spreadsheet is not labeled IRS-ready. Full TINs remain encrypted and are excluded from all ordinary screens, PDFs, and CSV reports. No separate backup-withholding exception field exists in the current ELS data model, so no exception-only candidates are added.</p>
          <button className="ghost" type="button" disabled style={{ marginTop: 10 }}>Protected IRIS export unavailable</button>
        </div>
      </section>

      <section className="card accent-card">
        <div className="row" style={{ alignItems: "center" }}>
          <div>
            <h2 style={{ marginBottom: 4 }}>{year} owner P&L</h2>
            <p className="muted" style={{ margin: 0 }}>{viewLabel(reportView)}. Totals load from paid-show snapshots plus live open-show payroll rows. Paid shows stay archived at the bottom; unpaid and partially paid shows stay open with controls visible. Current view excludes future shows from payable, unpaid, and P&L totals. Estimated view includes all scheduled shows for planning. Contract labor includes contractor tech payouts and non-waived coordinator pay; owner draws are shown separately.</p>
            {reportView === "current" && excludedFutureShowCount ? <p className="muted small" style={{ margin: "8px 0 0" }}>{excludedFutureShowCount} future show{excludedFutureShowCount === 1 ? "" : "s"} excluded from the current view.</p> : null}
            <p className="muted small" style={{ margin: "8px 0 0" }}>{totalScopeLabel}</p>
          </div>
          <div className="toolbar" style={{ justifyContent: "flex-end" }}>
            <label className="field" style={{ minWidth: 170 }}>
              P&L view
              <select value={reportView} onChange={(event) => setReportView(event.target.value as ReportView)}>
                <option value="current">Current: active/past only</option>
                <option value="estimated">Estimated: include future</option>
              </select>
            </label>
            <button className="ghost" type="button" onClick={exportOwnerPLPdf}>PDF Company P&L</button><button className="ghost" type="button" onClick={exportOwnerPLDocx}>DOCX</button><button className="ghost" type="button" onClick={exportOwnerPLCsv}>CSV</button><button className="ghost" type="button" onClick={exportOwnerPLWithReservesPdf}>PDF reserves</button><button className="ghost" type="button" onClick={exportOwnerPLWithReservesDocx}>Reserve DOCX</button></div>
        </div>
        <div className="pl-grid" style={{ marginTop: 14 }}>
          <div className="card compact"><div className="muted small">Estimated revenue</div><strong>{summaryMoney(plTotals.estimatedRevenue)}</strong></div>
          <div className="card compact"><div className="muted small">Contract labor</div><strong>{summaryMoney(plTotals.contractLabor)}</strong><div className="muted small">Contractor payouts + non-owner coordinator pay</div></div>
          <div className="card compact"><div className="muted small">Expenses</div><strong>{summaryMoney(plTotals.expenses)}</strong></div>
          <div className="card compact"><div className="muted small">Net profit</div><strong>{summaryMoney(plTotals.estimatedProfit)}</strong></div>
          <div className="card compact">
            <div className="muted small">Profit After Owner Draws</div>
            <strong>{summaryMoney(profitAfterOwnerDraws(plTotals))}</strong>
            <div className="muted small">Net profit less paid and open owner draws</div>
          </div>
        </div>
      </section>

      <section className="card">
        <div className="row" style={{ alignItems: "center" }}>
          <div>
            <h2 style={{ marginBottom: 4 }}>Payroll by event</h2>
            <p className="muted" style={{ margin: 0 }}>Unpaid and partially paid shows stay open with every assigned tech visible. Fully paid shows move to the Paid shows archive at the bottom and load from saved snapshots.</p>
          </div>
          <div className="toolbar" style={{ justifyContent: "flex-end" }}><button className="ghost" type="button" onClick={exportYearSummaryPdf}>PDF Payroll Summary</button><button className="ghost" type="button" onClick={exportYearSummaryDocx}>DOCX</button><button className="ghost" type="button" onClick={exportYearSummaryCsv}>CSV</button></div>
        </div>

        <div className="toolbar" style={{ marginTop: 16 }}>
          <label className="field" style={{ minWidth: 150 }}>
            Year {loadingYear !== null ? <span className="muted small">Loading…</span> : null}
            <select value={year} disabled={loadingYear !== null} onChange={(event) => void selectPayrollYear(Number(event.target.value))}>
              {yearOptions.map((item) => <option key={item} value={item}>{item}</option>)}
            </select>
          </label>
          <label className="field" style={{ minWidth: 210, flex: 1 }}>
            Search
            <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Show, crew, role, client..." />
          </label>
          <label className="field" style={{ minWidth: 170 }}>
            Status
            <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
              <option value="all">All payroll</option>
              <option value="unpaid">Unpaid only</option>
              <option value="scheduled">Scheduled only</option>
              <option value="paid">Paid only</option>
            </select>
          </label>
          <label className="field" style={{ minWidth: 210 }}>
            View
            <select value={reportView} onChange={(event) => setReportView(event.target.value as ReportView)}>
              <option value="current">Current: active/past only</option>
              <option value="estimated">Estimated: include future</option>
            </select>
          </label>
          <button className="ghost" type="button" onClick={() => setShowTechTotals((value) => !value)}>
            {showTechTotals ? "Hide total techs" : "Show total techs"}
          </button>
        </div>
      </section>

      <CoordinatorPurchaseOrders key={year} year={year} events={summaryEvents} />

      <section className="card">
        <div className="row"><div><h3>Owner draws — Storm Leigh</h3><p className="muted small">Owner draws are distributions, separate from contractor labor and 1099 totals.</p></div>
          <button type="button" className="ghost" onClick={() => downloadCsv(`ELS_${year}_owner_draws.csv`, [
            ["Year", "Event", "Owner", "Allocated owner draws", "Paid owner draws", "Open owner draws"],
            ...summaryEvents.filter((event) => (event.ownerDrawTotal || 0) > 0).map((event) => [year, event.showName, "Storm Leigh", event.ownerDrawTotal || 0, paidOwnerDrawsForEvent(event, payable), Math.max(0, (event.ownerDrawTotal || 0) - paidOwnerDrawsForEvent(event, payable))]),
          ])}>Export owner draws</button>
        </div>
        <div className="toolbar"><span className="badge">Paid: {money(summaryEvents.reduce((sum, event) => sum + paidOwnerDrawsForEvent(event, payable), 0))}</span><span className="badge">Open: {money(summaryEvents.reduce((sum, event) => sum + Math.max(0, (event.ownerDrawTotal || 0) - paidOwnerDrawsForEvent(event, payable)), 0))}</span></div>
      </section>

      {showTechTotals ? (
      <section className="card">
        <div className="row" style={{ alignItems: "center" }}>
          <div>
            <h2 style={{ marginBottom: 4 }}>{year} tech totals</h2>
            <p className="muted" style={{ margin: 0 }}>This is the {viewLabel(reportView).toLowerCase()} paid total per contractor. Anyone paid {money(reportingThreshold)} or more is flagged, with W-9 readiness pulled from the crew Onboarding tab.</p>
          </div>
          <span className="badge">{yearSummary.length} techs</span>
        </div>
        <div className="mobile-table" style={{ overflowX: "auto", marginTop: 14 }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr style={{ textAlign: "left", borderBottom: "1px solid var(--line)" }}>
                <th style={{ padding: "10px 8px" }}>Tech</th>
                <th style={{ padding: "10px 8px" }}>Phone</th>
                <th style={{ padding: "10px 8px" }}>Paid total</th>
                <th style={{ padding: "10px 8px" }}>Unpaid/open</th>
                <th style={{ padding: "10px 8px" }}>1099</th>
                <th style={{ padding: "10px 8px" }}>W-9 / tax</th>
                <th style={{ padding: "10px 8px" }}>Events</th>
                <th style={{ padding: "10px 8px" }}>Action</th>
              </tr>
            </thead>
            <tbody>
              {yearSummary.map((summary) => (
                <tr key={summary.crewId} style={{ borderBottom: "1px solid var(--line)" }}>
                  <td style={{ padding: "10px 8px" }}><strong>{summary.crewName}</strong><div className="muted small">{summary.crewEmail}</div></td>
                  <td style={{ padding: "10px 8px" }}>{summary.crewPhone || "—"}</td>
                  <td style={{ padding: "10px 8px", fontWeight: 800 }}>{money(summary.paidTotal)}</td>
                  <td style={{ padding: "10px 8px" }}>{money(summary.unpaidTotal)}</td>
                  <td style={{ padding: "10px 8px" }}><span className={summary.paidTotal >= reportingThreshold ? "badge event-badge-current" : "badge"}>{summary.paidTotal >= reportingThreshold ? "Required" : `Below ${money(reportingThreshold)}`}</span></td>
                  <td style={{ padding: "10px 8px" }}>
                    <span className={w9Ready(summary) ? "badge event-badge-current" : "badge"}>{w9PrepLabel(summary, reportingThreshold)}</span>
                    <div className="muted small">W-9: {taxStatusLabel(summary.w9Status)} · Tax: {taxStatusLabel(summary.taxProfileStatus)}</div>
                  </td>
                  <td style={{ padding: "10px 8px" }}>{summary.eventCountPaid} paid / {summary.eventCountUnpaid} unpaid</td>
                  <td style={{ padding: "10px 8px" }}>
                    {summary.paidTotal >= reportingThreshold && !w9Ready(summary) ? (
                      <button className="ghost" type="button" disabled={queueingW9CrewId === summary.crewId || w9NeedsReview(summary)} onClick={() => void queueW9RequestForSummary(summary)}>
                        {queueingW9CrewId === summary.crewId ? "Queueing..." : w9NeedsReview(summary) ? "Review uploaded" : w9RequestAlreadyOpen(summary) ? "Send again" : "Queue W-9"}
                      </button>
                    ) : <span className="muted small">—</span>}
                  </td>
                </tr>
              ))}
              {yearSummary.length === 0 ? (
                <tr><td colSpan={8} className="muted" style={{ padding: 16 }}>No assigned crew found for {year}.</td></tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </section>
      ) : null}

      <div className="list">
        {detailedEvents.map((event) => {
          const eventDetailsLoaded = loadedDetailShowIds.has(event.showId);
          return (
          <section key={event.showId} className="card" style={{ borderTop: "4px solid var(--brand)" }}>
            <div className="row" style={{ alignItems: "flex-start" }}>
              <div>
                <h2 style={{ marginBottom: 4 }}>{event.showName}</h2>
                <p className="muted" style={{ margin: 0 }}>{event.showClient || "No client"} • {event.showVenue || "No venue"} • {formatPayrollDate(event.showStart)} to {formatPayrollDate(event.showEnd)}</p>
                <div className="toolbar" style={{ marginTop: 10 }}>
                  <span className="badge">{eventDetailsLoaded ? `${event.rows.length} techs` : "Details not loaded"}</span>
                  <span className={event.payrollSnapshotStatus === "saved" ? "badge event-badge-current" : "badge"}>
                    {event.payrollSnapshotStatus === "saved" ? "Paid snapshot" : eventDetailsLoaded ? "Live payroll" : "Loading live payroll"}
                  </span>
                  <span className="badge">Tech payable {money(event.payableTotal)}</span>
                  <span className="badge">Paid {money(event.paidTotal)}</span>
                  <span className="badge">Unpaid {money(event.unpaidTotal)}</span>
                </div>
                <div className="pl-grid" style={{ marginTop: 12 }}>
                  <span className="badge">Revenue {money(event.estimatedRevenue)}</span>
                  <span className="badge">Labor {money((event.payableTotal + coordinatorCostForEvent(event) - (event.ownerDrawTotal || 0)))}</span>
                  <span className="badge">Expenses {money(event.expenses)}</span>
                  <span className="badge">Net profit {money(event.estimatedProfit)}</span>
                  <span className="badge">Profit After Owner Draws {money(profitAfterOwnerDraws(event))}</span>
                  <span className={event.taxReserveDone ? "badge event-badge-current" : "badge"}>Taxes {event.taxReserveDone ? "set aside" : "open"}</span>
                  <span className={event.consecratedHandsDone ? "badge event-badge-current" : "badge"}>The Emanuel Initiative {event.consecratedHandsDone ? "done" : "open"}</span>
                </div>
              </div>
              <div className="toolbar" style={{ justifyContent: "flex-end" }}>
                {!eventDetailsLoaded ? (
                  <button className="primary" type="button" disabled={loadingDetailShowId === event.showId} onClick={() => void loadPayrollEventDetails(event.showId)}>
                    {loadingDetailShowId === event.showId ? "Loading payroll..." : "Open payroll details"}
                  </button>
                ) : (
                  <>
                    <button className="ghost" type="button" onClick={() => exportEventPdf(event)}>PDF event</button>
                    <button className="ghost" type="button" onClick={() => exportEventDocx(event)}>DOCX</button>
                    <button className="ghost" type="button" onClick={() => exportEventCsv(event)}>CSV</button>
                    <button className="ghost" type="button" onClick={() => void markEvent(event, "paid")}>Mark event paid</button>
                    <button className="ghost" type="button" onClick={() => void markEvent(event, "unpaid")}>Mark event unpaid</button>
                    {fullyPaidEventIds.has(event.showId) ? <button className="ghost" type="button" onClick={() => setPaidEventExpanded(event.showId, false)}>Collapse paid show</button> : null}
                  </>
                )}
              </div>
            </div>

            {!eventDetailsLoaded ? (
              <div className="card compact" style={{ marginTop: 14, background: "#fbfcfd", boxShadow: "none" }}>
                <strong>Payroll details are not loaded yet.</strong>
                <p className="muted small" style={{ marginBottom: 0 }}>This unpaid or partially paid show is queued to load its tech rows, coordinator pay, P&amp;L controls, and tax details automatically. Use the button if you need to force it now.</p>
              </div>
            ) : (
              <>
            {(event.coordinatorPayments?.length ? event.coordinatorPayments : event.coordinatorPayment ? [event.coordinatorPayment] : []).map((payment) => {
              const coordinatorUserId = payment.coordinatorUserId;
              if (!coordinatorUserId) return null;
              const coordinatorKey = `coordinator:${event.showId}:${coordinatorUserId}`;
              const coordinatorEvent = { ...event, coordinatorPayment: payment };
              return (
              <div key={payment.coordinatorUserId} className="card compact" style={{ marginTop: 14, background: "#fbfcfd", boxShadow: "none" }}>
                <div className="row" style={{ alignItems: "flex-end" }}>
                  <div>
                    <strong>Coordinator payment</strong>
                    <div className="small muted">
                      {payment.coordinatorName} · {payment.fullDayTechDays} full-day tech-days · {payment.halfDayTechs} half-day techs{payment.alternateUnusedDays ? ` · ${payment.alternateUnusedDays} unused alternate day${payment.alternateUnusedDays === 1 ? "" : "s"} at $10` : ""}
                    </div>
                    <div className="small" style={{ marginTop: 4 }}>
                      {payment.rateSchedule ? "Saved coordinator agreement" : "No saved agreement found — default rates"} · Agreement estimate: {money(payment.projectedAmount)}
                      {payment.overrideAmount !== null ? ` · Manual event override: ${money(payment.overrideAmount)}` : ""}
                    </div>
                    {coordinatorFeeWaived(payment) ? (
                      <div className="small" style={{ marginTop: 4 }}>
                        <strong>Waived:</strong> this coordinator fee is not deducted from contract labor or P&amp;L expenses.
                      </div>
                    ) : null}
                    <div className="toolbar" style={{ marginTop: 8 }}>
                      <span className="badge">Projected {money(payment.projectedAmount)}</span>
                      <span className="badge">Payable {money(payment.payableAmount)}</span>
                      {coordinatorFeeWaived(payment) ? <span className="badge event-badge-current">Waived</span> : paymentStatusBadge(payment.paymentStatus)}
                    </div>
                  </div>
                  <div className="toolbar">
                    {coordinatorFeeWaived(payment) ? (
                      <button type="button" className="ghost" disabled={savingKey === coordinatorKey} onClick={() => void unwaiveCoordinatorPayment(coordinatorEvent)}>
                        Unwaive fee
                      </button>
                    ) : (
                      <button type="button" className="ghost" disabled={savingKey === coordinatorKey} onClick={() => void waiveCoordinatorPayment(coordinatorEvent)}>
                        Waive coordinator fee
                      </button>
                    )}
                  </div>
                  <label className="field" style={{ minWidth: 170 }}>
                    Event payout override
                    <input
                      inputMode="decimal"
                      value={moneyDraftValue(coordinatorKey, payment.overrideAmount)}
                      placeholder="Use negotiated rates"
                      onChange={(inputEvent) => changeMoneyDraft(coordinatorKey, inputEvent.target.value)}
                      onKeyDown={currencyEnterToBlur}
                      onBlur={() => commitMoneyDraft(coordinatorKey, payment?.overrideAmount, (value) => {
                        updateLocalCoordinator(event.showId, { coordinatorOverrideAmount: value }, coordinatorUserId);
                        void saveCoordinatorPayment(coordinatorEvent, { payout_override: value });
                      })}
                    />
                  </label>
                  {payment.overrideAmount !== null ? <button className="ghost" type="button" disabled={savingKey === coordinatorKey} onClick={async () => {
                    const wasWaived = coordinatorFeeWaived(payment);
                    const ok = await saveCoordinatorPayment(coordinatorEvent, { payout_override: null, ...(wasWaived ? { payment_status: "unpaid" as const, paid: false, scheduled_for: null, notes: removeWaiverNote(payment?.notes) } : {}) });
                    if (ok) setMoneyDrafts((current) => { const next = { ...current }; delete next[coordinatorKey]; return next; });
                  }}>Use agreement rates</button> : null}
                  <label className="field" style={{ minWidth: 160 }}>
                    Scheduled for
                    <input
                      type="date"
                      disabled={savingKey === coordinatorKey}
                      value={rowDateDrafts[coordinatorKey] ?? payment.scheduledFor ?? ""}
                      onChange={(inputEvent) => setRowDateDrafts((current) => ({ ...current, [coordinatorKey]: inputEvent.target.value }))}
                      onKeyDown={(inputEvent) => { if (inputEvent.key === "Enter") inputEvent.currentTarget.blur(); }}
                      onBlur={(inputEvent) => {
                        const nextDate = inputEvent.currentTarget.value || null;
                        if (!inputEvent.currentTarget.validity.valid || (nextDate && !validPayrollDate(nextDate))) { setMessage("Enter a valid coordinator date with a complete year."); return; }
                        const nextStatus: PayrollPaymentStatus = payment?.paymentStatus === "paid" ? "paid" : nextDate ? "scheduled" : "unpaid";
                        void saveCoordinatorPayment(coordinatorEvent, { scheduled_for: nextDate, payment_status: nextStatus, paid: nextStatus === "paid" }).then((ok) => {
                          if (ok) setRowDateDrafts((current) => { const next = { ...current }; delete next[coordinatorKey]; return next; });
                        });
                      }}
                    />
                  </label>
                  <label className="field" style={{ minWidth: 150 }}>
                    Status
                    <select
                      value={payment.paymentStatus}
                      disabled={savingKey === coordinatorKey || rowDateDrafts[coordinatorKey] !== undefined}
                      style={{ ...paymentStatusStyle(payment.paymentStatus), minWidth: 130, padding: "8px 10px", border: "1px solid", borderRadius: 10 }}
                      onChange={(selectEvent) => {
                        const nextStatus = selectEvent.target.value as PayrollPaymentStatus;
                        const nextScheduledFor = nextStatus === "scheduled" ? (eventDateDrafts[event.showId] ?? payment?.scheduledFor ?? eventDefaultScheduledFor(event)) : nextStatus === "unpaid" ? null : payment?.scheduledFor || null;
                        if (nextStatus === "scheduled" && !validPayrollDate(nextScheduledFor)) { setMessage("Choose a valid scheduled-by date first."); return; }
                        updateLocalCoordinator(event.showId, { coordinatorPaymentStatus: nextStatus, coordinatorPaid: nextStatus === "paid", coordinatorScheduledFor: nextScheduledFor }, coordinatorUserId);
                        void saveCoordinatorPayment(coordinatorEvent, { payment_status: nextStatus, paid: nextStatus === "paid", scheduled_for: nextScheduledFor });
                      }}
                    >
                      <option value="unpaid">Unpaid</option>
                      <option value="scheduled">Scheduled</option>
                      <option value="paid">Paid</option>
                    </select>
                  </label>
                  <label className="field" style={{ minWidth: 220, flex: 1 }}>
                    Notes
                    <input
                      value={payment.notes}
                      placeholder="Invoice, confirmation, or payment note..."
                      onChange={(inputEvent) => updateLocalCoordinator(event.showId, { coordinatorNotes: inputEvent.target.value }, coordinatorUserId)}
                      onBlur={(inputEvent) => void saveCoordinatorPayment(coordinatorEvent, { notes: inputEvent.currentTarget.value })}
                    />
                  </label>
                </div>
              </div>
              );
            })}


            <div className="card compact" style={{ marginTop: 14 }}>
              <label className="checkbox-card"><input type="checkbox" checked={isOwnerTechEvent(event.financialNotes)} disabled={savingFinancialShowId === event.showId || event.rows.filter((row) => isOwnerDrawPayee(row.crewName)).length !== 1} onChange={async (inputEvent) => {
                const previous = event.financialNotes;
                const next = withOwnerTechEvent(previous, inputEvent.target.checked);
                updateEventFinancials(event.showId, { financialNotes: next });
                const ok = await saveEventFinancials(event, { financialNotes: next });
                if (!ok) updateEventFinancials(event.showId, { financialNotes: previous });
              }} /><span><strong>Owner tech work — full revenue passes through to Storm Leigh</strong><small>Allocates this event’s full revenue as an owner draw. Add Storm Leigh as a technician to enable. Other crew payouts and expenses remain recorded separately.</small></span></label>
              <div className="small">Owner draw allocations: <strong>{money(event.ownerDrawTotal || 0)}</strong> · separate from contractor labor and 1099 compensation.</div>
            </div>

            <div className="card compact" style={{ marginTop: 14, background: "#f3f8f5", boxShadow: "none", borderLeft: "4px solid #0f5f3d" }}>
              <div className="row" style={{ alignItems: "center" }}>
                <div>
                  <strong>Independent contractor Purchase Orders</strong>
                  <div className="small muted">Open a contractor’s Details to add overtime, double time, meal penalties, under-8-hour turnaround pay, or another adjustment. Empty items stay off the Purchase Order.</div>
                </div>
                <div className="toolbar" style={{ justifyContent: "flex-end" }}>
                  <span className="badge">{event.rows.filter((row) => selectedPurchaseOrderKeys.has(row.key)).length} selected</span>
                  <button className="ghost" type="button" disabled={!selectedPayrollRows(event).length} onClick={() => exportCapitalOneVendorsFromPayroll(event)}>Create Capital One vendor spreadsheet</button>
                  <button className="primary" type="button" disabled={savingDirectDeposit || !selectedPayrollRows(event).length} onClick={() => void setDirectDepositReady(selectedPayrollRows(event).map((row) => row.crewId), true)}>{savingDirectDeposit ? "Saving…" : "Mark selected Direct Deposit Ready"}</button>
                  <button className="ghost" type="button" disabled={savingDirectDeposit || !selectedPayrollRows(event).length} onClick={() => void setDirectDepositReady(selectedPayrollRows(event).map((row) => row.crewId), false)}>Mark selected not ready</button>
                  <button className="ghost" type="button" disabled={sendingPurchaseOrderShowId === event.showId || !event.rows.some((row) => selectedPurchaseOrderKeys.has(row.key))} onClick={() => void sendPurchaseOrders(event, true)}>Send selected</button>
                  <button className="primary" type="button" disabled={sendingPurchaseOrderShowId === event.showId || !event.rows.length} onClick={() => void sendPurchaseOrders(event, false)}>{sendingPurchaseOrderShowId === event.showId ? "Preparing and sending…" : "Send to all in payroll"}</button>
                </div>
              </div>
            </div>

            <div className="card compact" style={{ marginTop: 14, background: "#fbfcfd", boxShadow: "none" }}>
              <div className="row" style={{ alignItems: "flex-end" }}>
                <div>
                  <strong>Payment scheduled-by date</strong>
                  <div className="small muted">Set one default date for every tech on this show, then adjust individual techs below only if needed.</div>
                </div>
                <label className="field" style={{ minWidth: 220 }}>
                  Event default date
                  <input
                    type="date"
                    value={eventDateDrafts[event.showId] ?? eventDefaultScheduledFor(event)}
                    onChange={(inputEvent) => setEventDateDrafts((current) => ({ ...current, [event.showId]: inputEvent.target.value }))}
                    id={`scheduled-for-${event.showId}`}
                  />
                </label>
                <button
                  className="primary"
                  type="button"
                  disabled={savingScheduledShowId === event.showId}
                  onClick={() => {
                    void applyScheduledForToEvent(event, eventDateDrafts[event.showId] ?? eventDefaultScheduledFor(event));
                  }}
                >
                  {savingScheduledShowId === event.showId ? "Saving..." : "Apply to everyone"}
                </button>
              </div>
            </div>

            <div className="card compact" style={{ marginTop: 14 }}>
              <div className="row" style={{ alignItems: "flex-end" }}>
                <label className="field" style={{ minWidth: 180 }}>
                  Revenue override
                  <input
                    inputMode="decimal"
                    value={moneyDraftValue(`revenue:${event.showId}`, event.revenueOverride)}
                    placeholder={money(event.estimatedRevenue)}
                    onChange={(e) => changeMoneyDraft(`revenue:${event.showId}`, e.target.value)}
                    onKeyDown={currencyEnterToBlur}
                    onBlur={() => commitMoneyDraft(`revenue:${event.showId}`, event.revenueOverride, (value) => void updateAndSaveEventFinancials(event, { revenueOverride: value }))}
                  />
                </label>
                <label className="field" style={{ minWidth: 180 }}>
                  {event.expenseItems.length ? "Expense total" : "Manual expenses"}
                  <input
                    inputMode="decimal"
                    value={event.expenseItems.length ? currencyText(event.expenses) : moneyDraftValue(`expenses:${event.showId}`, event.expenses)}
                    placeholder="0.00"
                    readOnly={Boolean(event.expenseItems.length)}
                    title={event.expenseItems.length ? "Detailed expense items are controlling this total." : "Use this for a simple total, or open the expense dropdown for itemized expenses."}
                    onChange={(e) => { if (!event.expenseItems.length) changeMoneyDraft(`expenses:${event.showId}`, e.target.value); }}
                    onKeyDown={currencyEnterToBlur}
                    onBlur={() => {
                      if (!event.expenseItems.length) commitMoneyDraft(`expenses:${event.showId}`, event.expenses, (value) => void updateAndSaveEventFinancials(event, { expenses: value ?? 0 }), 0);
                    }}
                  />
                  <span className="small muted">{event.expenseItems.length ? "Controlled by itemized expenses below." : "Use dropdown below to itemize by category."}</span>
                </label>
                <label className="field" style={{ minWidth: 210 }}>
                  Reserve checkoff
                  <span className="small" style={{ display: "grid", gap: 8 }}>
                    <label style={{ display: "flex", alignItems: "center", gap: 8 }}><input type="checkbox" checked={event.taxReserveDone} disabled={savingFinancialShowId === event.showId} onChange={(e) => void updateAndSaveEventFinancials(event, { taxReserveDone: e.target.checked })} /> Taxes set aside ({money(event.taxReserve)})</label>
                    <label style={{ display: "flex", alignItems: "center", gap: 8 }}><input type="checkbox" checked={event.consecratedHandsDone} disabled={savingFinancialShowId === event.showId} onChange={(e) => void updateAndSaveEventFinancials(event, { consecratedHandsDone: e.target.checked })} /> The Emanuel Initiative ({money(event.consecratedHandsDonation)})</label>
                  </span>
                </label>
                <label className="field" style={{ minWidth: 260, flex: 1 }}>
                  P&L notes
                  <input
                    value={ownerNotesText(event.financialNotes)}
                    placeholder="Invoice number, reimbursables, expense notes..."
                    onChange={(e) => updateEventFinancials(event.showId, { financialNotes: withOwnerTechEvent(e.target.value, isOwnerTechEvent(event.financialNotes)) })}
                    onBlur={(e) => void updateAndSaveEventFinancials(event, { financialNotes: withOwnerTechEvent(e.currentTarget.value, isOwnerTechEvent(event.financialNotes)) })}
                  />
                </label>
                <button className="ghost" type="button" disabled={savingFinancialShowId === event.showId} onClick={() => void saveEventFinancials(event)}>
                  {savingFinancialShowId === event.showId ? "Saving..." : "Save P&L"}
                </button>
              </div>
              <div style={{ marginTop: 12 }}>
                <button className="ghost" type="button" onClick={() => void toggleExpenseDropdown(event.showId)}>
                  {loadingExpenseShowId === event.showId ? "Loading expenses…" : openExpenseEvents.has(event.showId) ? "Hide expense dropdown" : "Open expense dropdown"}
                </button>
                <span className="small muted" style={{ marginLeft: 10 }}>Add tax-category expense items only when you need them. Keep receipts and confirm tax treatment with your CPA.</span>
              </div>
              {openExpenseEvents.has(event.showId) ? (() => {
                const draft = expenseDrafts[event.showId] ?? blankExpenseDraft();
                const selectedExpenseOption = commonExpenseOptions.find((option) => option.category === draft.category) || commonExpenseOptions[0];
                return (
                  <div className="card compact" style={{ marginTop: 12, background: "#fbfcfd", boxShadow: "none" }}>
                    <div className="row" style={{ alignItems: "flex-start" }}>
                      <div>
                        <strong>Event expense details</strong>
                        <div className="small muted">Common show-related expense categories are preloaded. A business expense still has to be ordinary and necessary, and meals may be limited.</div>
                      </div>
                      <span className="badge">Itemized {money(expenseTotal(event.expenseItems))}</span>
                    </div>
                    <div className="grid grid-3" style={{ marginTop: 12 }}>
                      <label className="field">
                        Category
                        <select value={draft.category} onChange={(e) => updateExpenseDraft(event.showId, { category: e.target.value })}>
                          {commonExpenseOptions.map((option) => <option key={option.category} value={option.category}>{option.category}</option>)}
                        </select>
                      </label>
                      <label className="field">
                        Amount
                        <input
                          inputMode="decimal"
                          value={draft.amount}
                          placeholder="0.00"
                          onChange={(e) => updateExpenseDraft(event.showId, { amount: sanitizeCurrencyInput(e.target.value) })}
                          onKeyDown={currencyEnterToBlur}
                          onBlur={() => {
                            const parsed = parseCurrencyInput(draft.amount);
                            if (parsed === undefined) setMessage("Enter a valid expense amount with no more than two decimal places.");
                            else updateExpenseDraft(event.showId, { amount: parsed === null ? "" : parsed.toFixed(2) });
                          }}
                        />
                      </label>
                      <label className="field">
                        Expense date
                        <input type="date" value={draft.expense_date} onChange={(e) => updateExpenseDraft(event.showId, { expense_date: e.target.value })} />
                      </label>
                      <label className="field">
                        What it was for
                        <input value={draft.description} placeholder={selectedExpenseOption.help} onChange={(e) => updateExpenseDraft(event.showId, { description: e.target.value })} />
                      </label>
                      <label className="field">
                        Tax treatment
                        <select value={draft.tax_treatment} onChange={(e) => updateExpenseDraft(event.showId, { tax_treatment: e.target.value })}>
                          <option>Likely deductible if ordinary and necessary</option>
                          <option>Meals are generally limited to 50%</option>
                          <option>Business portion only</option>
                          <option>Needs mileage log / CPA review</option>
                          <option>Track separately / reimbursable</option>
                          <option>Needs review</option>
                        </select>
                      </label>
                      <label className="field">
                        Receipt status
                        <select value={draft.receipt_status} onChange={(e) => updateExpenseDraft(event.showId, { receipt_status: e.target.value })}>
                          <option>Receipt needed</option>
                          <option>Receipt saved</option>
                          <option>Receipt attached to invoice</option>
                          <option>Client reimbursed</option>
                          <option>No receipt / explain in notes</option>
                        </select>
                      </label>
                    </div>
                    <label className="field" style={{ marginTop: 10 }}>
                      Notes
                      <input value={draft.notes} placeholder="Receipt location, client reimbursable note, mileage detail, or CPA note..." onChange={(e) => updateExpenseDraft(event.showId, { notes: e.target.value })} />
                    </label>
                    <div className="toolbar" style={{ marginTop: 10 }}>
                      <button type="button" className="primary" disabled={savingExpenseShowId === event.showId || !draft.amount.trim()} onClick={() => void saveExpenseItem(event)}>{savingExpenseShowId === event.showId ? "Saving..." : "Add expense item"}</button>
                    </div>
                    <div className="list" style={{ marginTop: 12 }}>
                      {event.expenseItems.map((item) => (
                        <div key={item.id} className="card compact" style={{ boxShadow: "none" }}>
                          <div className="row" style={{ alignItems: "flex-start" }}>
                            <div>
                              <strong>{item.category} · {money(Number(item.amount || 0))}</strong>
                              <div className="muted small">{item.description || "No description"}</div>
                              <div className="small">{item.tax_treatment || "Needs review"} · {item.receipt_status || "Receipt needed"}{item.expense_date ? ` · ${item.expense_date}` : ""}</div>
                              {item.notes ? <div className="muted small">{item.notes}</div> : null}
                            </div>
                            <button type="button" className="ghost" disabled={savingExpenseShowId === event.showId} onClick={() => void deleteExpenseItem(event, item)}>Remove</button>
                          </div>
                        </div>
                      ))}
                      {event.expenseItems.length === 0 ? <p className="muted small" style={{ margin: 0 }}>No itemized expenses saved yet. Manual expense total is still available above.</p> : null}
                    </div>
                  </div>
                );
              })() : null}
            </div>

            <div className="mobile-table" style={{ overflowX: "auto", marginTop: 16 }}>
              <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <thead>
                  <tr style={{ textAlign: "left", borderBottom: "1px solid var(--line)" }}>
                    <th style={{ padding: "10px 8px" }}>Tech</th>
                    <th style={{ padding: "10px 8px" }}>Roles</th>
                    <th style={{ padding: "10px 8px" }}>Calls</th>
                    <th style={{ padding: "10px 8px" }}>Estimated</th>
                    <th style={{ padding: "10px 8px" }}>PO total override</th>
                    <th style={{ padding: "10px 8px" }}>Payable</th>
                    <th style={{ padding: "10px 8px" }}>Payment terms</th>
                    <th style={{ padding: "10px 8px" }}>Scheduled by</th>
                    <th style={{ padding: "10px 8px" }}>Status</th>
                    <th style={{ padding: "10px 8px" }}>Direct deposit ready</th>
                    <th style={{ padding: "10px 8px" }}>Details</th>
                  </tr>
                </thead>
                <tbody>
                  {event.rows.map((row) => {
                    const isSaving = savingRowKeys.has(row.key);
                    const isOpen = openRows.has(row.key);
                    const poDraft = currentPurchaseOrderDraft(row);
                    const payoutOverride = effectivePayoutOverride(row, poDraft);
                    return (
                      <tr key={row.key} style={{ borderBottom: "1px solid var(--line)", verticalAlign: "top" }}>
                        <td style={{ padding: "12px 8px", minWidth: 190 }}>
                          <label style={{ display: "flex", alignItems: "center", gap: 8 }}><input type="checkbox" disabled={isOwnerDrawPayee(row.crewName)} checked={!isOwnerDrawPayee(row.crewName) && selectedPurchaseOrderKeys.has(row.key)} onChange={(event) => togglePurchaseOrderSelection(row.key, event.target.checked)} /><strong>{row.crewName}</strong></label>{isOwnerDrawPayee(row.crewName) ? <span className="badge">Owner draw · excluded from 1099</span> : null}
                          <div className="muted small">{row.crewPhone || row.crewEmail || "No contact"}</div>
                          <div style={{ marginTop: 6 }}><span className="badge" style={{ background: row.purchaseOrder?.status === "changes_requested" || row.purchaseOrder?.status === "delivery_failed" ? "#fee2e2" : row.purchaseOrder?.status === "approved" || row.purchaseOrder?.status === "auto_approved" ? "#dcfce7" : "#fff7d6", fontWeight: 800 }}>{isOwnerDrawPayee(row.crewName) ? "Owner draw" : purchaseOrderStatusLabel(row.purchaseOrder?.status)}</span></div>
                          {purchaseOrderChangeRequestIsUnread(row.purchaseOrder) ? <div style={{ marginTop: 6 }}><span className="nav-notification-badge">New request</span></div> : null}
                        </td>
                        <td style={{ padding: "12px 8px", minWidth: 160 }}>{row.roles.join(" / ") || "—"}</td>
                        <td style={{ padding: "12px 8px" }}>{row.calls.length}</td>
                        <td style={{ padding: "12px 8px" }}>{money(row.estimatedTotal)}</td>
                        <td style={{ padding: "12px 8px", minWidth: 130 }}>
                          <input
                            disabled={row.ownerPassThroughAmount !== undefined}
                            value={row.ownerPassThroughAmount !== undefined ? currencyText(row.ownerPassThroughAmount) : moneyDraftValue(`crew:${row.key}`, payoutOverride)}
                            placeholder="auto"
                            inputMode="decimal"
                            onChange={(event) => changeMoneyDraft(`crew:${row.key}`, event.target.value)}
                            onKeyDown={currencyEnterToBlur}
                            onBlur={() => commitMoneyDraft(`crew:${row.key}`, payoutOverride, (value) => {
                              const nextRow = { ...row, overrideAmount: value };
                              updateLocal(row.key, { overrideAmount: value });
                              if (value !== null) {
                                setPurchaseOrderDrafts((current) => ({
                                  ...current,
                                  [row.key]: purchaseOrderDraftWithTargetTotal(current[row.key] ?? purchaseOrderDraftFor(nextRow), value),
                                }));
                              }
                              void saveStatus(row, { payout_override: value });
                            })}
                            style={{ width: 100, padding: "8px 10px", border: "1px solid var(--line)", borderRadius: 10 }}
                          />
                          <div className="small muted" style={{ marginTop: 4 }}>Sets the final Purchase Order total.</div>
                        </td>
                        <td style={{ padding: "12px 8px", fontWeight: 800 }}>{money(payable(row, poDraft))}</td>
                        <td style={{ padding: "12px 8px", minWidth: 120 }}>
                          <select aria-label={`Payment terms for ${row.crewName}`} value={row.paymentTermsDays || 30} disabled={isSaving} onChange={(inputEvent) => {
                            const days = Number(inputEvent.target.value) as NetDays;
                            const next = { ...row, paymentTermsDays: days };
                            const date = payrollScheduledBy(next);
                            void saveStatus(row, { payment_terms_days: days, scheduled_for: date });
                          }}><option value={15}>Net 15</option><option value={30}>Net 30</option></select>
                          <div className="small muted">Last worked: {lastPayrollWorkDate(row) || "No work date"}</div>
                        </td>
                        <td style={{ padding: "12px 8px", minWidth: 150 }}>
                          <input
                            type="date"
                            disabled={isSaving}
                            value={rowDateDrafts[row.key] ?? payrollScheduledBy(row) ?? ""}
                            onChange={(inputEvent) => setRowDateDrafts((current) => ({ ...current, [row.key]: inputEvent.target.value }))}
                            onKeyDown={(inputEvent) => { if (inputEvent.key === "Enter") inputEvent.currentTarget.blur(); }}
                            onBlur={(inputEvent) => {
                              if (!inputEvent.currentTarget.validity.valid) { setMessage("Finish entering the full date before saving."); return; }
                              const date = inputEvent.currentTarget.value;
                              if (date && !validPayrollDate(date)) { setMessage("Enter a valid date with the complete year before saving."); return; }
                              if (date === (payrollScheduledBy(row) || "")) return;
                              const status = paymentStatusFor(row) === "paid" ? "paid" : date ? "scheduled" : "unpaid";
                              void saveStatus(row, { scheduled_for: date || null, schedule_mode: "manual", payment_status: status, paid: status === "paid" }).then((ok) => {
                                if (ok) setRowDateDrafts((current) => { const next = { ...current }; delete next[row.key]; return next; });
                              });
                            }}
                            style={{ width: 135, padding: "8px 10px", border: "1px solid var(--line)", borderRadius: 10 }}
                          />
                          <div className="small muted">{row.scheduleMode === "manual" || (!row.scheduleMode && row.scheduledFor) ? "Manual override" : `Last worked + ${row.paymentTermsDays || 30} days`}</div>
                          {row.scheduleMode === "manual" || (!row.scheduleMode && row.scheduledFor) ? <button type="button" className="ghost small" disabled={isSaving} onClick={() => {
                            const date = addNetDays(lastPayrollWorkDate(row), row.paymentTermsDays || 30);
                            void saveStatus(row, { schedule_mode: "automatic", scheduled_for: date });
                            setRowDateDrafts((current) => { const next = { ...current }; delete next[row.key]; return next; });
                          }}>Use Net {row.paymentTermsDays || 30} date</button> : null}
                        </td>
                        <td style={{ padding: "12px 8px", minWidth: 140 }}>
                          <select
                            value={paymentStatusFor(row)}
                            disabled={isSaving}
                            style={{ ...paymentStatusStyle(paymentStatusFor(row)), minWidth: 130, padding: "8px 10px", border: "1px solid", borderRadius: 10 }}
                            onChange={(selectEvent) => {
                              const nextStatus = selectEvent.target.value as PayrollPaymentStatus;
                              const eventOverride = eventDateDrafts[event.showId];
                              const individualDate = rowDateDrafts[row.key] !== undefined ? rowDateDrafts[row.key] || null : payrollScheduledBy(row);
                              const nextScheduledFor = nextStatus === "scheduled" ? (eventOverride ?? individualDate) : individualDate;
                              if (nextStatus === "scheduled" && !validPayrollDate(nextScheduledFor)) { setMessage("Choose a valid scheduled-by date first."); return; }
                              updateLocal(row.key, { paymentStatus: nextStatus, paid: nextStatus === "paid", scheduledFor: nextScheduledFor });
                              void saveStatus(row, { payment_status: nextStatus, paid: nextStatus === "paid", scheduled_for: nextScheduledFor, ...((nextStatus === "scheduled" && eventOverride !== undefined) || rowDateDrafts[row.key] !== undefined ? { schedule_mode: "manual" as const } : {}) });
                            }}
                          >
                            <option value="unpaid">Unpaid</option>
                            <option value="scheduled">Scheduled</option>
                            <option value="paid">Paid</option>
                          </select>
                          <div style={{ marginTop: 6 }}>{paymentStatusBadge(paymentStatusFor(row))}</div>
                          {isSaving ? <div className="small muted" style={{ marginTop: 4 }}>Saving...</div> : null}
                        </td>
                        <td style={{ padding: "12px 8px", minWidth: 150 }}>
                          <select value={row.directDepositReady ? "yes" : "no"} disabled={savingDirectDeposit} onChange={(event) => void setDirectDepositReady([row.crewId], event.target.value === "yes")} style={{ minWidth: 110, padding: "8px 10px", border: "1px solid var(--line)", borderRadius: 10, background: row.directDepositReady ? "#dcfce7" : "#fee2e2" }}>
                            <option value="yes">Yes</option>
                            <option value="no">No</option>
                          </select>
                        </td>
                        <td style={{ padding: "12px 8px" }}>
                          <button className="ghost" type="button" onClick={() => toggleDetails(row)}>{isOpen ? "Hide" : row.purchaseOrder?.status === "changes_requested" ? "Open change request" : "View"}</button>
                          {isOpen ? (
                            <div className="card compact" style={{ marginTop: 10, minWidth: 360 }}>
                              {isOwnerDrawPayee(row.crewName) ? <div className="card compact"><strong>Owner draw</strong><p>{money(payable(row))} allocated to Storm Leigh. This payment is excluded from contractor labor and 1099 compensation.</p></div> : <div style={{ borderBottom: "1px solid var(--line)", paddingBottom: 14, marginBottom: 14 }}>
                                <div className="row" style={{ alignItems: "center" }}><strong>Purchase Order pay</strong><span className="badge">Total {money(purchaseOrderDraftTotal(poDraft))}</span></div>
                                {row.purchaseOrder&&Math.abs(purchaseOrderDraftTotal(poDraft)-Number(row.purchaseOrder.total))>=0.01?<p className="small" role="status" style={{padding:10,background:'#fff8df',border:'1px solid #d8b454',borderRadius:8}}>Saved PO: {money(row.purchaseOrder.total)}. Current draft: {money(purchaseOrderDraftTotal(poDraft))}. Save the revision and send it so the contractor receives the update.</p>:null}
                                {row.purchaseOrder?.changeRequest ? <p className="error" style={{ margin: "8px 0" }}><strong>Contractor requested:</strong> {row.purchaseOrder.changeRequest}</p> : null}
                                <div className="grid grid-2" style={{ marginTop: 10 }}>
                                  <div className="field"><span>Current status</span><strong>{purchaseOrderStatusLabel(row.purchaseOrder?.status)}</strong>{row.purchaseOrder ? <span className="small muted">{purchaseOrderDisplayNumber(row.purchaseOrder) || "Reference assigned when saved"}</span> : <span className="small muted">Reference assigned when saved</span>}{row.purchaseOrder?.approvalDueAt ? <span className="small muted">Due {new Date(row.purchaseOrder.approvalDueAt).toLocaleString()}</span> : null}</div>
                                  <div className="field"><span>Regular / day pay</span><strong>{money(poDraft.days.reduce((sum, day) => sum + (day.payMode === "hourly" ? poDraftNumber(day.regularHours) * poDraftNumber(day.regularRate) : poDraftNumber(day.defaultAmount)), 0))}</strong><span className="small muted">The sum of the scheduled day lines below.</span></div>
                                  {poDraft.days.length ? <div style={{ gridColumn: "1 / -1", display: "grid", gap: 10 }}>
                                    {poDraft.days.map((day) => <div key={day.key} style={{ border: "1px solid var(--line)", borderRadius: 12, padding: 12, background: "#f8fafc" }}>
                                      <div className="row" style={{ alignItems: "flex-start", marginBottom: 10 }}><div><strong>{formatPayrollDate(day.laborDate) || "Scheduled day"}</strong><div className="small muted">{day.description}</div></div><span className="badge">{money((day.payMode === "hourly" ? poDraftNumber(day.regularHours) * poDraftNumber(day.regularRate) : poDraftNumber(day.defaultAmount)) + poDraftNumber(day.overtimeHours) * poDraftNumber(day.overtimeRate) + poDraftNumber(day.doubleTimeHours) * poDraftNumber(day.doubleTimeRate))}</span></div>
                                      <div className="grid grid-2">
                                        <div className="field"><span>Scheduled (from Events, informational)</span><strong>{day.scheduledTime || "Not recorded"} · {day.scheduledHours || "0"} hours</strong></div>
                                        <label className="field">Pay method<select value={day.payMode} onChange={(event) => updatePurchaseOrderDayDraft(row, day.key, { payMode: event.target.value as "day" | "hourly" })}><option value="day">Day amount</option><option value="hourly">Hourly</option></select></label>
                                        {day.payMode === "hourly" ? <><label className="field">Regular hours<input inputMode="decimal" value={day.regularHours} onChange={(event) => updatePurchaseOrderDayDraft(row, day.key, { regularHours: sanitizeCurrencyInput(event.target.value) })} /></label><label className="field">Regular hourly rate<input inputMode="decimal" value={day.regularRate} onChange={(event) => updatePurchaseOrderDayDraft(row, day.key, { regularRate: sanitizeCurrencyInput(event.target.value) })} /></label></> : <label className="field">Default day pay<input inputMode="decimal" value={day.defaultAmount} onChange={(event) => updatePurchaseOrderDayDraft(row, day.key, { defaultAmount: sanitizeCurrencyInput(event.target.value) })} />{poDraftNumber(day.defaultAmount) !== poDraftNumber(day.calculatedDefaultAmount) ? <button className="ghost" type="button" style={{ marginTop: 6 }} onClick={() => updatePurchaseOrderDayDraft(row, day.key, { defaultAmount: day.calculatedDefaultAmount })}>Use current crew rate {money(poDraftNumber(day.calculatedDefaultAmount))}</button> : <span className="small muted">Matches the current crew-pay rate.</span>}</label>}
                                        <div className="field"><span>Day</span><strong>{formatPayrollDate(day.laborDate)}</strong></div>
                                        <label className="field">Overtime hours<input inputMode="decimal" value={day.overtimeHours} onChange={(event) => updatePurchaseOrderDayDraft(row, day.key, { overtimeHours: sanitizeCurrencyInput(event.target.value) })} /><span className="small muted">Defaults to every hour after 10 at 1.5×, including hours after 12.</span></label>
                                        <label className="field">Overtime hourly rate<input inputMode="decimal" value={day.overtimeRate} onChange={(event) => updatePurchaseOrderDayDraft(row, day.key, { overtimeRate: sanitizeCurrencyInput(event.target.value) })} /></label>
                                        <label className="field">Double-time hours<input inputMode="decimal" value={day.doubleTimeHours} onChange={(event) => updatePurchaseOrderDayDraft(row, day.key, { doubleTimeHours: sanitizeCurrencyInput(event.target.value) })} /><span className="small muted">Optional. Reduce OT hours and enter only the hours you choose to pay at double time.</span></label>
                                        <label className="field">Double-time hourly rate<input inputMode="decimal" value={day.doubleTimeRate} onChange={(event) => updatePurchaseOrderDayDraft(row, day.key, { doubleTimeRate: sanitizeCurrencyInput(event.target.value) })} /></label>
                                        <label className="field" style={{ gridColumn: "1 / -1" }}>Day note (optional)<textarea rows={2} value={day.note} onChange={(event) => updatePurchaseOrderDayDraft(row, day.key, { note: event.target.value })} placeholder="Missing meal, hours, rate detail, or anything specific to this day…" /><span className="small muted">Shown with this day on the contractor's Purchase Order only when you enter a note.</span></label>
                                      </div>
                                    </div>)}
                                  </div> : <>
                                    <label className="field">Base show pay<input inputMode="decimal" value={poDraft.baseAmount} onChange={(event) => updatePurchaseOrderDraft(row, { baseAmount: sanitizeCurrencyInput(event.target.value) })} /></label>
                                    <label className="field">Overtime hours<input inputMode="decimal" value={poDraft.overtimeHours} onChange={(event) => updatePurchaseOrderDraft(row, { overtimeHours: sanitizeCurrencyInput(event.target.value) })} /></label>
                                    <label className="field">Overtime hourly rate<input inputMode="decimal" value={poDraft.overtimeRate} onChange={(event) => updatePurchaseOrderDraft(row, { overtimeRate: sanitizeCurrencyInput(event.target.value) })} /></label>
                                    <label className="field">Double-time hours<input inputMode="decimal" value={poDraft.doubleTimeHours} onChange={(event) => updatePurchaseOrderDraft(row, { doubleTimeHours: sanitizeCurrencyInput(event.target.value) })} /></label>
                                    <label className="field">Double-time hourly rate<input inputMode="decimal" value={poDraft.doubleTimeRate} onChange={(event) => updatePurchaseOrderDraft(row, { doubleTimeRate: sanitizeCurrencyInput(event.target.value) })} /></label>
                                  </>}
                                  <label className="field">Meal penalty occurrences<input inputMode="numeric" value={poDraft.mealPenaltyCount} onChange={(event) => updatePurchaseOrderDraft(row, { mealPenaltyCount: event.target.value.replace(/\D/g, "").slice(0, 2) })} /></label>
                                  <label className="field">Amount per meal penalty<input inputMode="decimal" value={poDraft.mealPenaltyRate} onChange={(event) => updatePurchaseOrderDraft(row, { mealPenaltyRate: sanitizeCurrencyInput(event.target.value) })} /></label>
                                  <label className="field">Under-8-hour turnaround hours<input inputMode="decimal" value={poDraft.shortTurnHours} onChange={(event) => updatePurchaseOrderDraft(row, { shortTurnHours: sanitizeCurrencyInput(event.target.value) })} /></label>
                                  <label className="field">Turnaround hourly rate<input inputMode="decimal" value={poDraft.shortTurnRate} onChange={(event) => updatePurchaseOrderDraft(row, { shortTurnRate: sanitizeCurrencyInput(event.target.value) })} /></label>
                                  <div style={{ gridColumn: "1 / -1", border: "2px solid #d4a62a", borderRadius: 12, padding: 12, background: "#fffdf5" }}>
                                    <strong>Additional / OT Pay</strong>
                                    <div className="small muted" style={{ marginTop: 3 }}>Extra pay stays separate and is never divided across the scheduled day lines.</div>
                                    <div className="grid grid-2" style={{ marginTop: 10 }}>
                                      <label className="field">Amount<input inputMode="decimal" value={poDraft.otherAmount} onChange={(event) => updatePurchaseOrderDraft(row, { otherAmount: sanitizeCurrencyInput(event.target.value) })} placeholder="Extra amount above the day lines" /></label>
                                      <label className="field">Note <span className="small muted">(optional)</span><input value={poDraft.otherDescription} onChange={(event) => updatePurchaseOrderDraft(row, { otherDescription: event.target.value })} placeholder="Additional / OT Pay, travel day, kit fee…" /></label>
                                    </div>
                                  </div>
                                  <label className="field">Late / missed hours deduction<input inputMode="decimal" value={poDraft.lateHours} onChange={(event) => updatePurchaseOrderDraft(row, { lateHours: sanitizeCurrencyInput(event.target.value) })} placeholder="Hours missed" /></label>
                                  <label className="field">Late deduction hourly rate<input inputMode="decimal" value={poDraft.lateHourlyRate} onChange={(event) => updatePurchaseOrderDraft(row, { lateHourlyRate: sanitizeCurrencyInput(event.target.value) })} placeholder="Rate per hour" /></label>
                                  <label className="field">Negative adjustment reason<input value={poDraft.negativeDescription} onChange={(event) => updatePurchaseOrderDraft(row, { negativeDescription: event.target.value })} placeholder="Equipment damage, advance…" /></label>
                                  <label className="field">Negative adjustment amount<input inputMode="decimal" value={poDraft.negativeAmount} onChange={(event) => updatePurchaseOrderDraft(row, { negativeAmount: sanitizeCurrencyInput(event.target.value) })} placeholder="Amount to deduct" /></label>
                                </div>
                                <div className="toolbar" style={{ marginTop: 10 }}><button className="primary" type="button" disabled={savingPurchaseOrderKey === row.key} onClick={() => void savePurchaseOrder(row)}>{savingPurchaseOrderKey === row.key ? "Saving…" : row.purchaseOrder ? "Save Purchase Order revision" : "Save Purchase Order"}</button><button className="ghost" type="button" disabled={savingPurchaseOrderKey === row.key} onClick={() => { if(previewPurchaseOrderKey===row.key)setPreviewPurchaseOrderKey(null);else void refreshPurchaseOrderFromEvents(row,false).then(result=>{if(result)setPreviewPurchaseOrderKey(row.key);}); }}>{previewPurchaseOrderKey === row.key ? "Close preview" : "Preview Purchase Order"}</button><button className="ghost" type="button" disabled={savingPurchaseOrderKey===row.key} onClick={()=>void refreshPurchaseOrderFromEvents(row)}>Refresh hours from Events</button><span className="small muted">Late and negative adjustments reduce the total. Only non-zero categories appear to the contractor.</span></div>
                                {previewPurchaseOrderKey === row.key ? <div style={{ marginTop: 14, border: "2px solid #0f5f3d", borderRadius: 14, overflow: "hidden" }}>
                                  <div style={{ padding: "14px 16px", background: "#f5faf7", borderBottom: "1px solid var(--line)" }}><div className="small muted">Contractor preview</div><strong style={{ fontSize: 18 }}>Purchase Order — {row.showName}</strong><div style={{ color: "#0f5f3d", fontWeight: 900 }}>{purchaseOrderPreviewNumber(row, poDraft)}</div><div className="small muted">{row.crewName} · {[row.showClient, row.showVenue].filter(Boolean).join(" · ")}</div></div>
                                  {purchaseOrderPreviewLines(poDraft).map((line, index) => <div key={`${line.label}-${index}`} className="row" style={{ padding: "11px 14px", borderBottom: "1px solid var(--line)", background: line.amount < 0 ? "#fff4f2" : "white" }}><div><strong>{line.label}</strong>{line.detail ? <div className="small muted">{line.detail}</div> : null}</div><strong style={{ color: line.amount < 0 ? "#b42318" : undefined }}>{money(line.amount)}</strong></div>)}
                                  <div className="row" style={{ padding: "14px", background: "#f5faf7", fontSize: 18 }}><strong>Total</strong><strong>{money(purchaseOrderDraftTotal(poDraft))}</strong></div>
                                </div> : null}
                              </div>}
                              <label className="field">
                                Payroll notes
                                <textarea
                                  value={row.notes}
                                  rows={2}
                                  onChange={(event) => updateLocal(row.key, { notes: event.target.value })}
                                  onBlur={() => void saveStatus(row, { notes: row.notes })}
                                  placeholder="Check number, Zelle confirmation, invoice note..."
                                />
                              </label>
                              <div className="list" style={{ marginTop: 12 }}>
                                {row.calls.map((call) => (
                                  <div key={call.assignmentId} className="small" style={{ borderTop: "1px solid var(--line)", paddingTop: 8 }}>
                                    <strong>{formatPayrollDate(call.laborDate)}</strong> • {formatPayrollTime(call.startTime)}–{formatPayrollTime(call.endTime)} • {call.roleName}
                                    <div className="muted">{call.area}</div>
                                    <div>{money(call.amount)} • {call.payLabel} • {call.rateSource}</div>
                                    <div className="muted">Client revenue: {money(call.clientRevenueAmount ?? 0)} • {call.clientRateSource || "Client rate sheet"}</div>
                                  </div>
                                ))}
                              </div>
                            </div>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
              </>
            )}
          </section>
        );
        })}
        {collapsedPaidEvents.length ? (
          <section className="card" style={{ borderTop: "4px solid #16a34a" }}>
            <div className="row" style={{ alignItems: "center" }}>
              <div>
                <h2 style={{ marginBottom: 4 }}>Paid shows</h2>
                <p className="muted" style={{ margin: 0 }}>Paid shows stay at the bottom from the start and use saved snapshots for immediate totals. Expand one only when you need historical row-level controls.</p>
              </div>
              <div className="toolbar" style={{ justifyContent: "flex-end" }}>
                <span className="badge event-badge-current">{collapsedPaidEvents.length} paid</span>
                <button className="ghost" type="button" onClick={() => { setPaidShowsOpen((current) => !current); setPaidShowsVisible(25); }}>
                  {paidShowsOpen ? "Hide paid shows" : "Show paid shows"}
                </button>
              </div>
            </div>
            {paidShowsOpen ? (
              <>
                <div className="list" style={{ marginTop: 14 }}>
                  {collapsedPaidEvents.slice(0, paidShowsVisible).map((event) => (
                    <div key={event.showId} className="card compact" style={{ boxShadow: "none", background: "#f7fff9" }}>
                      <div className="row" style={{ alignItems: "center" }}>
                        <div>
                          <strong>{event.showName}</strong>
                          <div className="muted small">{event.showClient || "No client"} • {event.showVenue || "No venue"} • {formatPayrollDate(event.showStart)} to {formatPayrollDate(event.showEnd)}</div>
                          <div className="toolbar" style={{ marginTop: 8 }}>
                            <span className="badge event-badge-current">Paid complete</span>
                            <span className="badge">{event.rows.length ? `${event.rows.length} techs` : "Details not loaded"}</span>
                            <span className="badge">Crew paid {money(event.paidTotal)}</span>
                            {event.coordinatorPayment ? <span className="badge">Coordinator {money(event.coordinatorPayment.payableAmount)}</span> : null}
                            <span className={event.consecratedHandsDone ? "badge event-badge-current" : "badge event-badge-upcoming"}>
                              The Emanuel Initiative {event.consecratedHandsDone ? "Paid" : "Unpaid"} {money(event.consecratedHandsDonation)}
                            </span>
                          </div>
                        </div>
                        <div className="toolbar" style={{ justifyContent: "flex-end" }}>
                          <button className="ghost" type="button" onClick={() => exportEventPdf(event)}>PDF</button>
                          <button className="ghost" type="button" onClick={() => exportEventCsv(event)}>CSV</button>
                          <button className="primary" type="button" onClick={() => { setPaidEventExpanded(event.showId, true); void loadPayrollEventDetails(event.showId); }}>Expand payroll</button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
                {collapsedPaidEvents.length > paidShowsVisible ? (
                  <div className="toolbar" style={{ marginTop: 12, justifyContent: "center" }}>
                    <button className="ghost" type="button" onClick={() => setPaidShowsVisible((current) => current + 25)}>Load 25 more paid shows</button>
                  </div>
                ) : null}
              </>
            ) : null}
          </section>
        ) : null}
        {events.length === 0 ? <section className="card"><p className="muted">No event payroll rows match the current filters.</p></section> : null}
      </div>
      </div>
    </>
  );
}
