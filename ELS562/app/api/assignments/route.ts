import { PAID_CANCELLATION_CODE, readPaidCancellation } from "@/lib/paid-cancellation";
import { activeBookingHolds } from "@/lib/booking-holds";
import { updateBookingHold, consumeBookingHoldsForCrew } from "@/lib/booking-holds-server";
import { NextResponse } from "next/server";
import { createSupabaseAdminClient, createSupabaseServerClient, findCrewAssignmentConflict } from "@/lib/supabase-server";
import { normalizeRole } from "@/lib/auth";

async function requireSignedIn() {
  const supabase = await createSupabaseServerClient();
  if (!supabase) return { ok: false as const, response: NextResponse.json({ message: "Supabase is not configured." }, { status: 500 }) };
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false as const, response: NextResponse.json({ message: "Unauthorized." }, { status: 401 }) };
  return { ok: true as const, user };
}

function missingAssignmentColumns(error: { message?: string } | null) {
  return Boolean(
    error?.message?.includes("sort_order") ||
    error?.message?.includes("start_time") ||
    error?.message?.includes("end_time") ||
    error?.message?.includes("day_type") ||
    error?.message?.includes("coordination_owner") ||
    error?.message?.includes("coordination_fee_waived")
  );
}

async function isOwnerAdmin(admin: NonNullable<ReturnType<typeof createSupabaseAdminClient>>, userId: string) {
  const { data } = await admin.from("profiles").select("role").eq("id", userId).maybeSingle();
  const role = normalizeRole((data as { role?: string | null } | null)?.role);
  return role === "owner" || role === "admin";
}

async function resolveCoordinationOwner(
  admin: NonNullable<ReturnType<typeof createSupabaseAdminClient>>,
  requestedOwnerId: string | null,
  crewId: string,
) {
  const ownerId = String(requestedOwnerId || "").trim();
  if (!ownerId) return { ok: true as const, userId: null as string | null, name: null as string | null };
  if (ownerId === crewId) {
    return { ok: false as const, message: "Coordination owner cannot be the crew member being assigned." };
  }
  const { data, error } = await admin
    .from("profiles")
    .select("id, full_name, email, role")
    .eq("id", ownerId)
    .maybeSingle();
  if (error) return { ok: false as const, message: error.message };
  const profile = data as { id?: string | null; full_name?: string | null; email?: string | null; role?: string | null } | null;
  const role = normalizeRole(profile?.role || "");
  if (!profile?.id || !["owner", "admin", "coordinator"].includes(role)) {
    return { ok: false as const, message: "Coordination owner must be an active ELS owner, admin, or coordinator user." };
  }
  return { ok: true as const, userId: String(profile.id), name: String(profile.full_name || profile.email || "ELS user") };
}

async function subCallAccess(admin: NonNullable<ReturnType<typeof createSupabaseAdminClient>>, userId: string, subCallId: string) {
  const ownerAdmin = await isOwnerAdmin(admin, userId);
  if (ownerAdmin) return { allowed: true, ownerAdmin: true, coordinatorOwnsCall: false, coordinatorName: "" };

  const { data: call, error: callError } = await admin
    .from("sub_calls")
    .select("labor_day_id, assigned_coordinator_user_id")
    .eq("id", subCallId)
    .maybeSingle();
  if (callError) return { allowed: false, ownerAdmin: false, coordinatorOwnsCall: false, coordinatorName: "" };
  const typedCall = call as { labor_day_id?: string | null; assigned_coordinator_user_id?: string | null } | null;
  const partialOwner = typedCall?.assigned_coordinator_user_id === userId;

  const laborDayId = String(typedCall?.labor_day_id || "");
  if (!laborDayId) return { allowed: partialOwner, ownerAdmin: false, coordinatorOwnsCall: partialOwner, coordinatorName: "" };
  const { data: day } = await admin.from("labor_days").select("show_id").eq("id", laborDayId).maybeSingle();
  const showId = String((day as { show_id?: string | null } | null)?.show_id || "");
  if (!showId) return { allowed: partialOwner, ownerAdmin: false, coordinatorOwnsCall: partialOwner, coordinatorName: "" };

  const { data: show } = await admin.from("shows").select("created_by, assigned_coordinator_user_id").eq("id", showId).maybeSingle();
  const typedShow = show as { created_by?: string | null; assigned_coordinator_user_id?: string | null } | null;
  const wholeShowOwner = typedShow?.assigned_coordinator_user_id === userId;
  const createdByUser = typedShow?.created_by === userId;

  let shared = false;
  const accessByUser = await admin.from("event_user_access").select("id").eq("show_id", showId).eq("user_id", userId).limit(1);
  if (!accessByUser.error && accessByUser.data?.length) shared = true;
  if (!shared && accessByUser.error?.message?.includes("user_id")) {
    const accessByProfile = await admin.from("event_user_access").select("id").eq("show_id", showId).eq("user_profile_id", userId).limit(1);
    shared = Boolean(!accessByProfile.error && accessByProfile.data?.length);
  }

  const { data: profile } = await admin.from("profiles").select("full_name, email").eq("id", userId).maybeSingle();
  const coordinatorName = String((profile as { full_name?: string | null; email?: string | null } | null)?.full_name || (profile as { email?: string | null } | null)?.email || "Coordinator");
  return {
    allowed: Boolean(partialOwner || wholeShowOwner || createdByUser || shared),
    ownerAdmin: false,
    coordinatorOwnsCall: Boolean(partialOwner || wholeShowOwner),
    coordinatorName,
  };
}

function assignmentCountsAsFilled(status: string | null | undefined) {
  const text = String(status || "").trim().toLowerCase();
  return !["no_show_replaced", "called_in_replacement_used", "cancelled", "canceled", "removed", "declined", "unavailable"].includes(text);
}

async function canAddToSubCall(admin: NonNullable<ReturnType<typeof createSupabaseAdminClient>>, subCallId: string, replacingAssignmentId: string | null, crewId = "") {
  const callRes = await admin.from("sub_calls").select("id, crew_needed, notes").eq("id", subCallId).maybeSingle();
  if (callRes.error) throw callRes.error;
  const maxCrew = Math.max(0, Number((callRes.data as { crew_needed?: number | null } | null)?.crew_needed || 0));
  if (!maxCrew) return { ok: true, maxCrew, assignedCount: 0 };

  const assignedRes = await admin.from("assignments").select("id, crew_id, status").eq("sub_call_id", subCallId);
  if (assignedRes.error) throw assignedRes.error;
  const assignedCount = ((assignedRes.data ?? []) as Array<{ status?: string | null }>).filter((row) => assignmentCountsAsFilled(row.status)).length;
  const bookedCrewIds = ((assignedRes.data || []) as Array<{crew_id: string; status: string}>).filter(row => assignmentCountsAsFilled(row.status)).map(row => row.crew_id);
  const heldCount = activeBookingHolds(callRes.data?.notes, bookedCrewIds).filter(hold => hold.crew_id !== crewId).length;
  if (assignedCount + heldCount < maxCrew) return { ok: true, maxCrew, assignedCount };

  if (replacingAssignmentId) {
    const replaceRes = await admin.from("assignments").select("id, sub_call_id").eq("id", replacingAssignmentId).eq("sub_call_id", subCallId).maybeSingle();
    if (replaceRes.error) throw replaceRes.error;
    if (replaceRes.data?.id) return { ok: true, maxCrew, assignedCount };
  }

  return { ok: false, maxCrew, assignedCount };
}

async function validatedReplacementSourceAssignmentId(
  admin: NonNullable<ReturnType<typeof createSupabaseAdminClient>>,
  requestedAssignmentId: unknown,
  crewId: string,
  targetSubCallId: string,
) {
  const assignmentId = String(requestedAssignmentId || "").trim();
  if (!assignmentId) return null;
  const source = await admin.from("assignments").select("id, crew_id, sub_call_id").eq("id", assignmentId).maybeSingle();
  if (source.error) throw new Error(source.error.message);
  const sourceRow = source.data as { id?: string | null; crew_id?: string | null; sub_call_id?: string | null } | null;
  if (!sourceRow?.id || String(sourceRow.crew_id || "") !== crewId) throw new Error("The selected alternate assignment does not belong to this crew member.");
  const callIds = [String(sourceRow.sub_call_id || ""), targetSubCallId].filter(Boolean);
  const calls = await admin.from("sub_calls").select("id, labor_day_id, role_name").in("id", callIds);
  if (calls.error) throw new Error(calls.error.message);
  const callById = new Map((calls.data || []).map((row) => [String(row.id), row as { id: string; labor_day_id?: string | null; role_name?: string | null }]));
  const sourceCall = callById.get(String(sourceRow.sub_call_id || ""));
  const targetCall = callById.get(targetSubCallId);
  const sourceRole = String(sourceCall?.role_name || "").toLowerCase().replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
  const replacementRole = sourceRole.includes("replacement") || sourceRole.includes("standby");
  if (!sourceCall || !targetCall || !replacementRole || sourceCall.labor_day_id !== targetCall.labor_day_id) {
    throw new Error("Alternate overlap is allowed only from a replacement row on the same labor day.");
  }
  return assignmentId;
}

export async function GET(request: Request) {
  const auth = await requireSignedIn();
  if (!auth.ok) return auth.response;
  const supabase = await createSupabaseServerClient();
  if (!supabase) return NextResponse.json({ message: "Supabase is not configured." }, { status: 500 });
  const url = new URL(request.url);
  const subCallId = url.searchParams.get("sub_call_id");
  const admin = createSupabaseAdminClient();
  if (!admin) return NextResponse.json({ message: "SUPABASE_SERVICE_ROLE_KEY is missing." }, { status: 500 });
  const ownerAdmin = await isOwnerAdmin(admin, auth.user.id);
  if (!ownerAdmin && !subCallId) return NextResponse.json({ message: "Sub-call is required." }, { status: 400 });
  if (subCallId) {
    const access = await subCallAccess(admin, auth.user.id, subCallId);
    if (!access.allowed) return NextResponse.json({ message: "Forbidden." }, { status: 403 });
  }
  let query = supabase.from("assignments").select("id, sub_call_id, crew_id, status, sort_order, start_time, end_time, day_type, coordination_owner_user_id, coordination_owner_name, coordination_fee_waived").order("sort_order", { ascending: true });
  if (subCallId) query = query.eq("sub_call_id", subCallId);
  let { data, error } = await query;
  if (missingAssignmentColumns(error)) {
    let fallback = supabase.from("assignments").select("id, sub_call_id, crew_id, status");
    if (subCallId) fallback = fallback.eq("sub_call_id", subCallId);
    const fallbackRes = await fallback;
    data = fallbackRes.data as typeof data;
    error = fallbackRes.error;
  }
  if (error) return NextResponse.json({ message: error.message }, { status: 400 });
  return NextResponse.json({ ok: true, rows: data ?? [] });
}

export async function POST(request: Request) {
  const auth = await requireSignedIn();
  if (!auth.ok) return auth.response;
  const admin = createSupabaseAdminClient();
  if (!admin) return NextResponse.json({ message: "SUPABASE_SERVICE_ROLE_KEY is missing." }, { status: 500 });
  const body = await request.json();
  const subCallId = String(body.sub_call_id || "").trim();
  const crewId = String(body.crew_id || "").trim();
  const status = String(body.status || "confirmed").trim() || "confirmed";
  const replacingAssignmentId = String(body.replacing_assignment_id || "").trim() || null;
  const requestedCoordinationOwnerId = String(body.coordination_owner_user_id || "").trim() || null;
  const requestedCoordinationOwnerName = String(body.coordination_owner_name || "").trim() || null;
  const requestedFeeWaived = Boolean(body.coordination_fee_waived);
  const requestedOverstaff = Boolean(body.allow_overstaff);
  const holdAction = ["booking_hold_add", "booking_hold_release"].includes(body.action);
  if (!subCallId || (!crewId && !holdAction)) {
    return NextResponse.json({ message: "Sub-call and crew are required." }, { status: 400 });
  }

  const access = await subCallAccess(admin, auth.user.id, subCallId);
  if (!access.allowed) {
    return NextResponse.json({ message: "You can only add crew to sub-calls specifically assigned to you or shows shared with you." }, { status: 403 });
  }
  if (holdAction) {
    try {
      const call = await updateBookingHold(admin, subCallId, auth.user.id, access.ownerAdmin, body.action, crewId, String(body.hold_id || ""), String(body.respond_by || ""));
      return NextResponse.json({ ok: true, call, message: body.action === "booking_hold_add" ? "Position held pending confirmation." : "Hold released." });
    } catch (error) {
      return NextResponse.json({ message: error instanceof Error ? error.message : "Could not save hold." }, { status: 400 });
    }
  }
  let coordination_owner_user_id: string | null = null;
  let coordination_owner_name: string | null = null;
  let coordination_fee_waived = false;
  if (access.ownerAdmin) {
    const resolvedOwner = await resolveCoordinationOwner(admin, requestedCoordinationOwnerId, crewId);
    if (!resolvedOwner.ok) return NextResponse.json({ message: resolvedOwner.message }, { status: 400 });
    coordination_owner_user_id = resolvedOwner.userId;
    coordination_owner_name = resolvedOwner.name;
    coordination_fee_waived = Boolean(resolvedOwner.userId && requestedFeeWaived);
  } else {
    // Every assignment created by a coordinator belongs to that coordinator,
    // including shared-event access. This is the durable ownership boundary used
    // to keep other coordinators from seeing or editing the technician's details.
    coordination_owner_user_id = auth.user.id;
    coordination_owner_name = access.coordinatorName;
  }

  const existingBooking=await admin.from('assignments').select('id,status').eq('sub_call_id',subCallId).eq('crew_id',crewId).maybeSingle();
  if(existingBooking.error)return NextResponse.json({message:existingBooking.error.message},{status:400});
  if(existingBooking.data&&['cancelled','canceled','removed','declined','no_show_replaced'].includes(existingBooking.data.status)){
    const paid=await admin.from('assignment_notes').select('note_code,custom_note').eq('assignment_id',existingBooking.data.id).eq('note_code',PAID_CANCELLATION_CODE);
    if(paid.error)return NextResponse.json({message:paid.error.message},{status:400});
    if(paid.data?.some(note=>{const record=readPaidCancellation(note);return record&&record.state!=='failed';}))return NextResponse.json({message:'This crew member retains paid cancellation pay for this position. Book a different replacement.'},{status:409});
  }
  const capacity = await canAddToSubCall(admin, subCallId, replacingAssignmentId, crewId);
  if (!capacity.ok && !(access.ownerAdmin && requestedOverstaff)) {
    return NextResponse.json({ message: `This subgroup is full or reserved by holds. Release a hold before adding another tech. Max: ${capacity.maxCrew} / Filled: ${capacity.assignedCount}. Increase crew needed before adding more crew.` }, { status: 400 });
  }

  let replacementSourceAssignmentId: string | null = null;
  try {
    replacementSourceAssignmentId = await validatedReplacementSourceAssignmentId(admin, body.replacement_source_assignment_id, crewId, subCallId);
    const conflict = await findCrewAssignmentConflict(admin, {
      crewId,
      targetSubCallId: subCallId,
      targetStatus: status,
      ignoreAssignmentIds: replacementSourceAssignmentId ? [replacementSourceAssignmentId] : [],
    });
    if (conflict) {
      return NextResponse.json({
        message: `This crew member is already assigned to another overlapping call on ${conflict.laborDate} (${conflict.startTime || "TBD"}–${conflict.endTime || "TBD"}). Remove or move the other assignment before adding them here.`,
        code: "CREW_TIME_CONFLICT",
      }, { status: 409 });
    }
  } catch (error) {
    return NextResponse.json({ message: error instanceof Error ? error.message : "Could not verify crew booking conflicts." }, { status: 400 });
  }

  const existingWithOrder = await admin
    .from("assignments")
    .select("id, sub_call_id, crew_id, status, sort_order, start_time, end_time, day_type, coordination_owner_user_id, coordination_owner_name, coordination_fee_waived")
    .eq("sub_call_id", subCallId)
    .eq("crew_id", crewId)
    .maybeSingle();

  if (missingAssignmentColumns(existingWithOrder.error) && requestedCoordinationOwnerId) {
    return NextResponse.json({ message: "Run the ELS181 SQL before saving admin-owned coordination assignments." }, { status: 400 });
  }

  if (!missingAssignmentColumns(existingWithOrder.error)) {
    if (existingWithOrder.error) return NextResponse.json({ message: existingWithOrder.error.message }, { status: 400 });
    if (existingWithOrder.data) return NextResponse.json({ ok: true, already_exists: true, row: existingWithOrder.data, message: "Crew already exists on this sub-call." });

    const requestedSortOrder = Number(body.sort_order || 0);
    const maxOrderRes = await admin
      .from("assignments")
      .select("sort_order")
      .eq("sub_call_id", subCallId)
      .order("sort_order", { ascending: false })
      .limit(1);
    if (maxOrderRes.error) return NextResponse.json({ message: maxOrderRes.error.message }, { status: 400 });
    const nextSortOrder = requestedSortOrder > 0
      ? requestedSortOrder
      : Number(maxOrderRes.data?.[0]?.sort_order || 0) + 1;

    const { data, error } = await admin
      .from("assignments")
      .insert({ sub_call_id: subCallId, crew_id: crewId, status, sort_order: nextSortOrder, coordination_owner_user_id, coordination_owner_name, coordination_fee_waived })
      .select("id, sub_call_id, crew_id, status, sort_order, start_time, end_time, day_type, coordination_owner_user_id, coordination_owner_name, coordination_fee_waived")
      .single();
    if (error) return NextResponse.json({ message: error.message }, { status: 400 });
    try {
      const conflict = await findCrewAssignmentConflict(admin, {
        crewId,
        targetSubCallId: subCallId,
        targetStatus: status,
        ignoreAssignmentIds: [String(data.id || ""), replacementSourceAssignmentId || ""].filter(Boolean),
      });
      if (conflict) {
        await admin.from("assignments").delete().eq("id", data.id);
        return NextResponse.json({
          message: `This crew member became double-booked with another call on ${conflict.laborDate} (${conflict.startTime || "TBD"}–${conflict.endTime || "TBD"}). The new assignment was rolled back.`,
          code: "CREW_TIME_CONFLICT",
        }, { status: 409 });
      }
    } catch (verifyError) {
      await admin.from("assignments").delete().eq("id", data.id);
      return NextResponse.json({ message: verifyError instanceof Error ? verifyError.message : "Could not verify the saved crew assignment. The new assignment was rolled back." }, { status: 400 });
    }
    const holdCleanup = await consumeBookingHoldsForCrew(admin, subCallId, crewId).then(call => ({ call, hold_cleanup_pending: false })).catch(() => ({ call: null, hold_cleanup_pending: true }));
    return NextResponse.json({ ok: true, row: data, ...holdCleanup, message: "Crew added to sub-call." });
  }

  const existingFallback = await admin
    .from("assignments")
    .select("id, sub_call_id, crew_id, status")
    .eq("sub_call_id", subCallId)
    .eq("crew_id", crewId)
    .maybeSingle();
  if (existingFallback.error) return NextResponse.json({ message: existingFallback.error.message }, { status: 400 });
  if (existingFallback.data) return NextResponse.json({ ok: true, already_exists: true, row: existingFallback.data, message: "Crew already exists on this sub-call." });

  const { data, error } = await admin
    .from("assignments")
    .insert({ sub_call_id: subCallId, crew_id: crewId, status })
    .select("id, sub_call_id, crew_id, status")
    .single();
  if (error) return NextResponse.json({ message: error.message }, { status: 400 });
  try {
    const conflict = await findCrewAssignmentConflict(admin, {
      crewId,
      targetSubCallId: subCallId,
      targetStatus: status,
      ignoreAssignmentIds: [String(data.id || ""), replacementSourceAssignmentId || ""].filter(Boolean),
    });
    if (conflict) {
      await admin.from("assignments").delete().eq("id", data.id);
      return NextResponse.json({
        message: `This crew member became double-booked with another call on ${conflict.laborDate} (${conflict.startTime || "TBD"}–${conflict.endTime || "TBD"}). The new assignment was rolled back.`,
        code: "CREW_TIME_CONFLICT",
      }, { status: 409 });
    }
  } catch (verifyError) {
    await admin.from("assignments").delete().eq("id", data.id);
    return NextResponse.json({ message: verifyError instanceof Error ? verifyError.message : "Could not verify the saved crew assignment. The new assignment was rolled back." }, { status: 400 });
  }
  const holdCleanup = await consumeBookingHoldsForCrew(admin, subCallId, crewId).then(call => ({ call, hold_cleanup_pending: false })).catch(() => ({ call: null, hold_cleanup_pending: true }));
  return NextResponse.json({ ok: true, row: data, ...holdCleanup, message: "Crew added to sub-call. Run the assignment order SQL to enable saved crew reordering." });
}
