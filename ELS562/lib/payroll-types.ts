import type { ShowExpenseItemRecord } from "@/lib/financial-types";
import type { ContractorPurchaseOrder, CoordinatorCompensationSchedule } from "@/lib/payroll-calculations";

export type PayrollTaxProfileSummary = {
  taxLegalName: string;
  businessName: string;
  federalTaxClassification: string;
  llcTaxClassification: string;
  otherClassification: string;
  taxAddressLine1: string;
  taxCityStateZip: string;
  tinType: string;
  tinLast4: string;
  signerName: string;
  certificationConfirmed: boolean;
  signedAt: string | null;
  source: string;
  updatedAt: string | null;
  hasEncryptedTin: boolean;
  signatureCaptured: boolean;
};

export type PayrollPaymentStatus = "unpaid" | "scheduled" | "paid";

export type PayrollStatusRecord = {
  id: string;
  show_id: string;
  crew_id: string;
  role_name: string;
  paid: boolean;
  payment_status: PayrollPaymentStatus;
  payout_override: number | null;
  notes: string;
  scheduled_for: string | null;
};

export type PayrollCallDetail = {
  assignmentId: string;
  subCallId: string;
  laborDayId: string;
  laborDate: string;
  area: string;
  roleName: string;
  startTime: string;
  endTime: string;
  status: string;
  amount: number;
  durationHours: number | null;
  payLabel: string;
  hourlyOut?: boolean;
  premiumPay?: {baseAmount:number;otHours:number;otPay:number;dtHours:number;dtPay:number};
  rateSource: string;
  fullDayRate: number;
  clientRevenueAmount?: number;
  clientRateSource?: string;
  coordinationOwnerUserId?: string | null;
  coordinationOwnerName?: string | null;
  coordinationFeeWaived?: boolean;
  coordinationPaymentStatus?: PayrollPaymentStatus;
  coordinationPaid?: boolean;
  coordinationScheduledFor?: string | null;
  coordinationOverrideAmount?: number | null;
  coordinationNotes?: string;
  coordinationPaymentStatusId?: string | null;
  coordinationRateSchedule?: CoordinatorCompensationSchedule | null;
};

export type PayrollCrewShowRow = {
  key: string;
  showId: string;
  showName: string;
  showClient: string;
  showVenue: string;
  showStart: string;
  showEnd: string;
  showYear: number;
  showAssignedCoordinatorUserId?: string | null;
  showAssignedCoordinatorName?: string | null;
  coordinatorPaymentStatus?: PayrollPaymentStatus;
  coordinatorPaid?: boolean;
  coordinatorScheduledFor?: string | null;
  coordinatorOverrideAmount?: number | null;
  coordinatorNotes?: string;
  coordinatorPaymentStatusId?: string | null;
  coordinatorRateSchedule?: CoordinatorCompensationSchedule | null;
  crewId: string;
  crewName: string;
  crewEmail: string;
  crewPhone: string;
  w9Status?: string | null;
  taxProfileStatus?: string | null;
  w9DocumentUrl?: string | null;
  taxProfileNotes?: string | null;
  directDepositReady?: boolean;
  taxProfile?: PayrollTaxProfileSummary | null;
  roles: string[];
  calls: PayrollCallDetail[];
  estimatedTotal: number;
  overrideAmount: number | null;
  paid: boolean;
  paymentStatus: PayrollPaymentStatus;
  notes: string;
  scheduledFor: string | null;
  ownerPassThroughAmount?: number;
  paymentTermsDays?: 15 | 30;
  scheduleMode?: "automatic" | "manual";
  statusId: string | null;
  purchaseOrder?: ContractorPurchaseOrder | null;
  showRevenueOverride?: number | null;
  showExpenses?: number;
  showFinancialNotes?: string;
  showExpenseItems?: ShowExpenseItemRecord[];
  taxReserveDone?: boolean;
  taxReserveDoneAt?: string | null;
  consecratedHandsDone?: boolean;
  consecratedHandsDoneAt?: string | null;
};

export type PayrollCoordinatorPaymentSummary = {
  showId: string;
  coordinatorUserId: string | null;
  coordinatorName: string;
  fullDayTechDays: number;
  halfDayTechs: number;
  alternateUnusedDays?: number;
  alternateUnusedFee?: number;
  projectedAmount: number;
  overrideAmount: number | null;
  payableAmount: number;
  paymentStatus: PayrollPaymentStatus;
  paid: boolean;
  scheduledFor: string | null;
  notes: string;
  statusId: string | null;
  rateSchedule?: CoordinatorCompensationSchedule | null;
};

export type PayrollEventSummary = {
  ownerDrawTotal?: number;
  estimatedRevenue: number;
  estimatedProfit: number;
  consecratedHandsDonation: number;
  taxReserve: number;
  combinedReserve: number;
  pureProfit: number;
  expenses: number;
  revenueOverride: number | null;
  financialNotes: string;
  expenseItems: ShowExpenseItemRecord[];
  taxReserveDone: boolean;
  taxReserveDoneAt: string | null;
  consecratedHandsDone: boolean;
  consecratedHandsDoneAt: string | null;
  showId: string;
  showName: string;
  showClient: string;
  showVenue: string;
  showStart: string;
  showEnd: string;
  showYear: number;
  rows: PayrollCrewShowRow[];
  coordinatorPayment?: PayrollCoordinatorPaymentSummary | null;
  coordinatorPayments?: PayrollCoordinatorPaymentSummary[];
  estimatedTotal: number;
  payableTotal: number;
  paidTotal: number;
  unpaidTotal: number;
  payrollSnapshotStatus?: "saved" | "missing" | "not_completed";
  payrollSnapshotSavedAt?: string | null;
  payrollSnapshotSource?: string | null;
};

export type PayrollYearTechSummary = {
  crewId: string;
  crewName: string;
  crewEmail: string;
  crewPhone: string;
  w9Status: string;
  taxProfileStatus: string;
  w9DocumentUrl: string;
  taxProfileNotes: string;
  taxProfile: PayrollTaxProfileSummary | null;
  paidTotal: number;
  unpaidTotal: number;
  eventCountPaid: number;
  eventCountUnpaid: number;
};

export type PayrollYearPLSummary = {
  estimatedRevenue: number;
  contractLabor: number;
  expenses: number;
  estimatedProfit: number;
  consecratedHandsDonation: number;
  taxReserve: number;
  combinedReserve: number;
  pureProfit: number;
};

export type PayrollPerformanceTiming = {
  label: string;
  ms: number;
};

export type PayrollPerformanceDiagnostics = {
  mode: "summary" | "event" | "full";
  loadedYear: number;
  showCount: number;
  rowCount: number;
  totalMs: number;
  generatedAt: string;
  timings: PayrollPerformanceTiming[];
  summaryRequest?: {
    request: string;
    status: "ok" | "failed";
    httpStatus: number;
    reachedSupabase: boolean;
    returnedRows: number | null;
    responseShape: string;
    supabaseCode?: string;
    supabaseMessage?: string;
    supabaseDetails?: string;
    supabaseHint?: string;
  };
};

export type PayrollPageData = {
  eventSummaries: PayrollEventSummary[];
  crewRows: PayrollCrewShowRow[];
  availableYears: number[];
  loadedYear: number;
  setupMissing: boolean;
  error: string | null;
  diagnostics?: PayrollPerformanceDiagnostics;
};
