import { saveHourlyOutChange } from '@/lib/hourly-out-change-server';
import { saveOvertimeChange } from '@/lib/overtime-change-server';
import { savePaidCancellation } from "@/lib/paid-cancellation-server";
import { PAID_CANCELLATION_CODE, readPaidCancellation } from "@/lib/paid-cancellation";
import { saveHalfDayChange } from "@/lib/half-day-change-server";
import { crewAreaSwapRows } from "@/lib/crew-area-swap";
import type { AssignmentRecord, SubCallRecord } from "@/lib/events-types";
import { preserveRemovedShift } from "@/lib/preserve-removed-shift";
import { NextResponse } from "next/server";
import { createSupabaseAdminClient, createSupabaseServerClient, findCrewAssignmentConflict, recordRemovedAssignmentsAndCancelQueue, invalidateShowScheduleStatus } from "@/lib/supabase-server";
import { normalizeRole } from "@/lib/auth";
import { effectiveDayTypeFromTimes } from "@/lib/payroll-calculations";

async function requireSignedIn() {
  const supabase = await createSupabaseServerClient();
  if (!supabase) return { ok: false as const, response: NextResponse.json({ message: "Supabase is not configured." }, { status: 500 }) };
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false as const, response: NextResponse.json({ message: "Unauthorized." }, { status: 401 }) };
  return { ok: true as const, user };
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

async function canAccessAssignment(admin: NonNullable<ReturnType<typeof createSupabaseAdminClient>>, userId: string, assignmentId: string) {
  if (await isOwnerAdmin(admin, userId)) return true;
  const { data: assignment } = await admin.from("assignments").select("sub_call_id").eq("id", assignmentId).maybeSingle();
  const subCallId = String((assignment as { sub_call_id?: string | null } | null)?.sub_call_id || "");
  if (!subCallId) return false;
  const { data: call } = await admin.from("sub_calls").select("labor_day_id, assigned_coordinator_user_id").eq("id", subCallId).maybeSingle();
  const typedCall = call as { labor_day_id?: string | null; assigned_coordinator_user_id?: string | null } | null;
  if (typedCall?.assigned_coordinator_user_id === userId) return true;
  const laborDayId = String(typedCall?.labor_day_id || "");
  if (!laborDayId) return false;
  const { data: day } = await admin.from("labor_days").select("show_id").eq("id", laborDayId).maybeSingle();
  const showId = String((day as { show_id?: string | null } | null)?.show_id || "");
  if (!showId) return false;
  const { data: show } = await admin.from("shows").select("created_by, assigned_coordinator_user_id").eq("id", showId).maybeSingle();
  const typedShow = show as { created_by?: string | null; assigned_coordinator_user_id?: string | null } | null;
  if (typedShow?.created_by === userId || typedShow?.assigned_coordinator_user_id === userId) return true;
  const accessByUser = await admin.from("event_user_access").select("id").eq("show_id", showId).eq("user_id", userId).limit(1);
  if (!accessByUser.error && accessByUser.data?.length) return true;
  if (accessByUser.error?.message?.includes("user_id")) {
    const accessByProfile = await admin.from("event_user_access").select("id").eq("show_id", showId).eq("user_profile_id", userId).limit(1);
    return Boolean(!accessByProfile.error && accessByProfile.data?.length);
  }
  return false;
}

async function canManageAssignment(admin: NonNullable<ReturnType<typeof createSupabaseAdminClient>>, userId: string, assignmentId: string) {
  if (await isOwnerAdmin(admin, userId)) return true;
  const { data, error } = await admin
    .from("assignments")
    .select("coordination_owner_user_id")
    .eq("id", assignmentId)
    .maybeSingle();
  if (error) return false;
  return String((data as { coordination_owner_user_id?: string | null } | null)?.coordination_owner_user_id || "") === userId;
}

async function canAccessSubCall(admin: NonNullable<ReturnType<typeof createSupabaseAdminClient>>, userId: string, subCallId: string) {
  if (await isOwnerAdmin(admin, userId)) return true;
  const { data: call } = await admin.from("sub_calls").select("labor_day_id, assigned_coordinator_user_id").eq("id", subCallId).maybeSingle();
  const typedCall = call as { labor_day_id?: string | null; assigned_coordinator_user_id?: string | null } | null;
  if (typedCall?.assigned_coordinator_user_id === userId) return true;
  const laborDayId = String(typedCall?.labor_day_id || "");
  if (!laborDayId) return false;
  const { data: day } = await admin.from("labor_days").select("show_id").eq("id", laborDayId).maybeSingle();
  const showId = String((day as { show_id?: string | null } | null)?.show_id || "");
  if (!showId) return false;
  const { data: show } = await admin.from("shows").select("created_by, assigned_coordinator_user_id").eq("id", showId).maybeSingle();
  const typedShow = show as { created_by?: string | null; assigned_coordinator_user_id?: string | null } | null;
  if (typedShow?.created_by === userId || typedShow?.assigned_coordinator_user_id === userId) return true;
  const accessByUser = await admin.from("event_user_access").select("id").eq("show_id", showId).eq("user_id", userId).limit(1);
  if (!accessByUser.error && accessByUser.data?.length) return true;
  if (accessByUser.error?.message?.includes("user_id")) {
    const accessByProfile = await admin.from("event_user_access").select("id").eq("show_id", showId).eq("user_profile_id", userId).limit(1);
    return Boolean(!accessByProfile.error && accessByProfile.data?.length);
  }
  return false;
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireSignedIn();
  if (!auth.ok) return auth.response;
  const admin = createSupabaseAdminClient();
  if (!admin) return NextResponse.json({ message: "SUPABASE_SERVICE_ROLE_KEY is missing." }, { status: 500 });
  const { id } = await params;
  if (!(await canAccessAssignment(admin, auth.user.id, id))) return NextResponse.json({ message: "Forbidden." }, { status: 403 });
  if (!(await canManageAssignment(admin, auth.user.id, id))) {
    return NextResponse.json({ message: "This crew member was booked by an admin or another coordinator and is view-only for your login." }, { status: 403 });
  }
  const body = await request.json();
  if(body.action==='preview_paid_cancellation'||body.action==='cancel_paid_24h'){
    if(!(await isOwnerAdmin(admin,auth.user.id)))return NextResponse.json({message:'Only an owner or admin can approve paid cancellations.'},{status:403});
    try{return NextResponse.json(await savePaidCancellation(admin,id,{id:auth.user.id,name:String(auth.user.user_metadata?.full_name||auth.user.email||'ELS user')},body));}catch(error){return NextResponse.json({message:error instanceof Error?error.message:'Could not record paid cancellation.'},{status:400});}
  }

  if(body.action==='set_hourly_out'){
    if(!(await isOwnerAdmin(admin,auth.user.id)))return NextResponse.json({message:'Only an owner or admin can set hourly out times.'},{status:403});
    try{return NextResponse.json(await saveHourlyOutChange(admin,id,{id:auth.user.id,name:String(auth.user.user_metadata?.full_name||auth.user.email||'ELS user')},body));}catch(error){return NextResponse.json({message:error instanceof Error?error.message:'Could not set hourly out time.'},{status:400});}
  }
  if(body.action==='add_overtime'||body.action==='edit_overtime'){
    if(!(await isOwnerAdmin(admin,auth.user.id)))return NextResponse.json({message:'Only an owner or admin can add or edit OT / DT.'},{status:403});
    try{return NextResponse.json(await saveOvertimeChange(admin,id,{id:auth.user.id,name:String(auth.user.user_metadata?.full_name||auth.user.email||'ELS user')},body));}catch(error){return NextResponse.json({message:error instanceof Error?error.message:'Could not add overtime.'},{status:400});}
  }
  if(body.action==='half_day_availability'||body.action==='extend_half_day'){
    if(!(await isOwnerAdmin(admin,auth.user.id)))return NextResponse.json({message:'Only an owner or admin can manage half-day extensions.'},{status:403});
    try{return NextResponse.json(await saveHalfDayChange(admin,id,{id:auth.user.id,name:String(auth.user.user_metadata?.full_name||auth.user.email||'ELS user')},body));}
    catch(error){return NextResponse.json({message:error instanceof Error?error.message:'Could not save the half-day change.'},{status:400});}
  }

  if (body.action === "swap_crew_area") {
    try {
    const otherId = String(body.other_assignment_id || "");
    if (!otherId || otherId === id) return NextResponse.json({ message: "Select two different crew members." }, { status: 400 });
    if (!(await canAccessAssignment(admin, auth.user.id, otherId)) || !(await canManageAssignment(admin, auth.user.id, otherId))) return NextResponse.json({ message: "You cannot change the selected crew member's assignment." }, { status: 403 });
    const people = await admin.from("assignments").select("*").in("id", [id, otherId]);
    if (people.error) return NextResponse.json({ message: people.error.message }, { status: 400 });
    const first = people.data?.find(row => row.id === id) as AssignmentRecord | undefined;
    const second = people.data?.find(row => row.id === otherId) as AssignmentRecord | undefined;
    if (!first || !second) return NextResponse.json({ message: "An assignment was removed. Refresh before swapping." }, { status: 409 });
    if (body.expected_first_call !== first.sub_call_id || body.expected_second_call !== second.sub_call_id) return NextResponse.json({ message: "A selected crew member has moved. Refresh before swapping." }, { status: 409 });
    if (!(await canAccessSubCall(admin, auth.user.id, first.sub_call_id)) || !(await canAccessSubCall(admin, auth.user.id, second.sub_call_id))) return NextResponse.json({ message: "You cannot change these areas." }, { status: 403 });
    const calls = await admin.from("sub_calls").select("*").in("id", [first.sub_call_id, second.sub_call_id]);
    if (calls.error) return NextResponse.json({ message: calls.error.message }, { status: 400 });
    const source = calls.data?.find(row => row.id === first.sub_call_id) as SubCallRecord | undefined;
    const target = calls.data?.find(row => row.id === second.sub_call_id) as SubCallRecord | undefined;
    if (!source || !target) return NextResponse.json({ message: "An area no longer exists. Refresh before swapping." }, { status: 409 });
    const expectedTimes = [body.expected_first_start, body.expected_first_end, body.expected_second_start, body.expected_second_end];
    const currentTimes = [first.start_time || source.start_time, first.end_time || source.end_time, second.start_time || target.start_time, second.end_time || target.end_time];
    if (expectedTimes.some((value, index) => typeof value !== "string" || value.slice(0,5) !== String(currentTimes[index] || "").slice(0,5))) return NextResponse.json({ message: "Shift times changed since this list loaded. Refresh before swapping." }, { status: 409 });
    let rows: AssignmentRecord[];
    try { rows = crewAreaSwapRows(first, second, source, target); }
    catch (error) { return NextResponse.json({ message: error instanceof Error ? error.message : "Cannot swap these crew members." }, { status: 400 }); }
    const duplicates = await admin.from("assignments").select("id,sub_call_id,crew_id").in("sub_call_id", [source.id, target.id]).in("crew_id", [first.crew_id, second.crew_id]);
    if (duplicates.error) return NextResponse.json({ message: duplicates.error.message }, { status: 400 });
    if (duplicates.data?.some(row => row.id !== id && row.id !== otherId)) return NextResponse.json({ message: "One of these crew members is already booked in the destination area." }, { status: 409 });
    for (const row of rows) {
      const conflict = await findCrewAssignmentConflict(admin, { crewId: row.crew_id, targetSubCallId: row.sub_call_id, targetStartTime: row.start_time, targetEndTime: row.end_time, targetStatus: row.status, ignoreAssignmentIds: [id, otherId] });
      if (conflict) return NextResponse.json({ message: "This swap conflicts with another booking. Resolve that booking first." }, { status: 409 });
    }
    // A single SQL upsert statement swaps both rows atomically; no capacity gap,
    // removal notices, new assignment IDs, or partial one-person move.
    const day = await admin.from("labor_days").select("show_id").eq("id", source.labor_day_id).single();
    if (day.error || !day.data?.show_id) return NextResponse.json({ message: "Could not verify the event before swapping." }, { status: 400 });
    // Invalidate queued schedules before changing areas, so old area details
    // cannot be delivered if a later queue update fails.
    await invalidateShowScheduleStatus(admin, [day.data.show_id], { reason: "Crew areas were swapped. Send updated schedules.", changedByUserId: auth.user.id });
    // Only send writable booking fields. SELECT * can include generated or
    // read-only database columns which must never be replayed in an upsert.
    const writableRows = rows.map(row => ({ id: row.id, crew_id: row.crew_id, sub_call_id: row.sub_call_id,
      status: row.status, sort_order: row.sort_order, start_time: row.start_time, end_time: row.end_time, day_type: row.day_type,
    }));
    const saved = await admin.from("assignments").upsert(writableRows, { onConflict: "id" }).select("*");
    if (saved.error) return NextResponse.json({ message: saved.error.message }, { status: 400 });
    if (!saved.data || rows.some(expected => !saved.data.some(actual => actual.id === expected.id && actual.sub_call_id === expected.sub_call_id))) return NextResponse.json({ message: "The swap could not be verified. Refresh the event before trying again." }, { status: 409 });
    return NextResponse.json({ ok: true, rows: saved.data, message: "Crew areas swapped. Each person's shift times were kept. Send updated schedules when ready." });
    } catch (error) {
      return NextResponse.json({ message: error instanceof Error ? error.message : "Could not verify and save this swap." }, { status: 400 });
    }
  }

  const { data: assignmentState, error: assignmentStateError } = await admin
    .from("assignments")
    .select("sub_call_id, crew_id, status, start_time, end_time, day_type")
    .eq("id", id)
    .maybeSingle();
  if (assignmentStateError) return NextResponse.json({ message: assignmentStateError.message }, { status: 400 });
  const currentSubCallId = String((assignmentState as { sub_call_id?: string | null } | null)?.sub_call_id || "");
  const crewId = String((assignmentState as { crew_id?: string | null } | null)?.crew_id || "");
  const currentStatus = String((assignmentState as { status?: string | null } | null)?.status || "confirmed");
  if(['cancelled','canceled','removed','declined','no_show_replaced'].includes(currentStatus)){
    const paid=await admin.from('assignment_notes').select('note_code,custom_note').eq('assignment_id',id).eq('note_code',PAID_CANCELLATION_CODE);
    if(paid.error)return NextResponse.json({message:paid.error.message},{status:400});
    if(paid.data?.some(note=>{const record=readPaidCancellation(note);return record&&record.state!=='failed';}))return NextResponse.json({message:'This assignment retains paid cancellation pay and cannot be reactivated or moved. Book the replacement separately.'},{status:409});
  }
  const currentStartTime = String((assignmentState as { start_time?: string | null } | null)?.start_time || "") || null;
  const currentEndTime = String((assignmentState as { end_time?: string | null } | null)?.end_time || "") || null;
  const currentDayType = String((assignmentState as { day_type?: string | null } | null)?.day_type || "") || null;
  if (!currentSubCallId || !crewId) return NextResponse.json({ message: "Crew assignment was not found." }, { status: 404 });

  const payload: { sub_call_id?: string; sort_order?: number; status?: string; start_time?: string | null; end_time?: string | null; day_type?: string | null; coordination_owner_user_id?: string | null; coordination_owner_name?: string | null; coordination_fee_waived?: boolean } = {};
  let movingToDifferentSubCall = false;
  if (body.sub_call_id !== undefined) {
    const targetSubCallId = String(body.sub_call_id || "").trim();
    if (!targetSubCallId) return NextResponse.json({ message: "Choose a destination position/sub-call." }, { status: 400 });
    if (!(await canAccessSubCall(admin, auth.user.id, targetSubCallId))) return NextResponse.json({ message: "You cannot move this crew member to that position." }, { status: 403 });

    if (targetSubCallId !== currentSubCallId) {
      movingToDifferentSubCall = true;
      const duplicate = await admin
        .from("assignments")
        .select("id")
        .eq("sub_call_id", targetSubCallId)
        .eq("crew_id", crewId)
        .limit(1);
      if (duplicate.error) return NextResponse.json({ message: duplicate.error.message }, { status: 400 });
      if (duplicate.data?.length) return NextResponse.json({ message: "This crew member is already assigned to the destination position on that labor day." }, { status: 400 });

      const targetCall = await admin.from("sub_calls").select("crew_needed").eq("id", targetSubCallId).maybeSingle();
      if (targetCall.error) return NextResponse.json({ message: targetCall.error.message }, { status: 400 });
      const maxCrew = Math.max(0, Number((targetCall.data as { crew_needed?: number | null } | null)?.crew_needed || 0));
      if (maxCrew > 0) {
        const targetAssignments = await admin.from("assignments").select("id", { count: "exact", head: true }).eq("sub_call_id", targetSubCallId);
        if (targetAssignments.error) return NextResponse.json({ message: targetAssignments.error.message }, { status: 400 });
        const assignedCount = Number(targetAssignments.count || 0);
        if (assignedCount >= maxCrew) {
          return NextResponse.json({ message: `The destination position is full (${assignedCount}/${maxCrew}). Increase Crew Needed before moving this crew member.` }, { status: 400 });
        }
      }
    }
    payload.sub_call_id = targetSubCallId;
  }
  if (body.sort_order !== undefined) {
    const sortOrder = Math.max(1, Number(body.sort_order || 1));
    payload.sort_order = Number.isFinite(sortOrder) ? sortOrder : 1;
  }
  if (body.status !== undefined) payload.status = String(body.status || "confirmed").trim() || "confirmed";
  if (body.start_time !== undefined) payload.start_time = String(body.start_time || "").trim() || null;
  if (body.end_time !== undefined) payload.end_time = String(body.end_time || "").trim() || null;
  if (body.day_type !== undefined) {
    const dayType = String(body.day_type || "").trim();
    payload.day_type = ["full_day", "half_day", "hourly", "custom"].includes(dayType) ? dayType : null;
  }
  if (body.coordination_owner_user_id !== undefined || body.coordination_owner_name !== undefined || body.coordination_fee_waived !== undefined) {
    const ownerAdmin = await isOwnerAdmin(admin, auth.user.id);
    if (!ownerAdmin) return NextResponse.json({ message: "Only owner/admin users can change coordination fee ownership." }, { status: 403 });
    if (body.coordination_owner_user_id !== undefined) {
      const ownerId = String(body.coordination_owner_user_id || "").trim();
      const resolvedOwner = await resolveCoordinationOwner(admin, ownerId || null, crewId);
      if (!resolvedOwner.ok) return NextResponse.json({ message: resolvedOwner.message }, { status: 400 });
      payload.coordination_owner_user_id = resolvedOwner.userId;
      payload.coordination_owner_name = resolvedOwner.name;
    } else if (body.coordination_owner_name !== undefined) {
      payload.coordination_owner_name = String(body.coordination_owner_name || "").trim() || null;
    }
    if (body.coordination_fee_waived !== undefined) payload.coordination_fee_waived = Boolean(body.coordination_fee_waived);
  }
  if (!Object.keys(payload).length) return NextResponse.json({ message: "Nothing to update." }, { status: 400 });

  if (body.sub_call_id !== undefined || body.start_time !== undefined || body.end_time !== undefined || body.day_type !== undefined) {
    const targetSubCallId = payload.sub_call_id || currentSubCallId;
    const { data: targetSubCall, error: targetSubCallError } = await admin
      .from("sub_calls")
      .select("start_time, end_time, day_type, one_hour_walkaway")
      .eq("id", targetSubCallId)
      .maybeSingle();
    if (targetSubCallError) return NextResponse.json({ message: targetSubCallError.message }, { status: 400 });
    const typedTarget = targetSubCall as { start_time?: string | null; end_time?: string | null; day_type?: string | null; one_hour_walkaway?: boolean | null } | null;
    const requestedDayType = body.day_type !== undefined ? payload.day_type : currentDayType || typedTarget?.day_type || null;
    const targetStartTime = body.start_time !== undefined
      ? payload.start_time || typedTarget?.start_time || null
      : currentStartTime || typedTarget?.start_time || null;
    const targetEndTime = body.end_time !== undefined
      ? payload.end_time || typedTarget?.end_time || null
      : currentEndTime || typedTarget?.end_time || null;
    payload.day_type = effectiveDayTypeFromTimes(requestedDayType, targetStartTime, targetEndTime, {
      oneHourWalkaway: Boolean(typedTarget?.one_hour_walkaway),
    });
  }

  if (body.sub_call_id !== undefined || body.start_time !== undefined || body.end_time !== undefined || body.status !== undefined) {
    try {
      const requestedReplacementSourceId = String(body.replacement_source_assignment_id || "").trim();
      let replacementSourceId = "";
      if (requestedReplacementSourceId) {
        const source = await admin.from("assignments").select("id, crew_id, sub_call_id").eq("id", requestedReplacementSourceId).maybeSingle();
        if (source.error) throw new Error(source.error.message);
        const sourceRow = source.data as { id?: string | null; crew_id?: string | null; sub_call_id?: string | null } | null;
        const targetSubCallId = payload.sub_call_id || currentSubCallId;
        if (!sourceRow?.id || String(sourceRow.crew_id || "") !== crewId) throw new Error("The selected alternate assignment does not belong to this crew member.");
        const calls = await admin.from("sub_calls").select("id, labor_day_id, role_name").in("id", [String(sourceRow.sub_call_id || ""), targetSubCallId]);
        if (calls.error) throw new Error(calls.error.message);
        const byId = new Map((calls.data || []).map((row) => [String(row.id), row as { id: string; labor_day_id?: string | null; role_name?: string | null }]));
        const sourceCall = byId.get(String(sourceRow.sub_call_id || ""));
        const targetCall = byId.get(targetSubCallId);
        const sourceRole = String(sourceCall?.role_name || "").toLowerCase().replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
        if (!sourceCall || !targetCall || !(sourceRole.includes("replacement") || sourceRole.includes("standby")) || sourceCall.labor_day_id !== targetCall.labor_day_id) {
          throw new Error("Alternate overlap is allowed only from a replacement row on the same labor day.");
        }
        replacementSourceId = requestedReplacementSourceId;
      }
      const conflict = await findCrewAssignmentConflict(admin, {
        crewId,
        targetSubCallId: payload.sub_call_id || currentSubCallId,
        targetStartTime: body.start_time !== undefined ? (payload.start_time || null) : currentStartTime,
        targetEndTime: body.end_time !== undefined ? (payload.end_time || null) : currentEndTime,
        targetStatus: payload.status || currentStatus,
        ignoreAssignmentIds: [id, replacementSourceId].filter(Boolean),
      });
      if (conflict) {
        return NextResponse.json({
          message: `This change would double-book this crew member with another call on ${conflict.laborDate} (${conflict.startTime || "TBD"}–${conflict.endTime || "TBD"}). Remove or move the other assignment first.`,
          code: "CREW_TIME_CONFLICT",
        }, { status: 409 });
      }
    } catch (error) {
      return NextResponse.json({ message: error instanceof Error ? error.message : "Could not verify crew booking conflicts." }, { status: 400 });
    }
  }

  if (movingToDifferentSubCall) {
    await recordRemovedAssignmentsAndCancelQueue(admin, {
      assignmentIds: [id],
      removedByUserId: auth.user.id,
      removedByName: auth.user.email || "ELS user",
      reason: "Crew moved to another sub-call.",
    });
  }

  if (!Object.keys(payload).length) return NextResponse.json({ message: "No assignment change was supplied. Refresh the app and try again." }, { status: 400 });

  const { data, error } = await admin
    .from("assignments")
    .update(payload)
    .eq("id", id)
    .select("id, sub_call_id, crew_id, status, sort_order, start_time, end_time, day_type, coordination_owner_user_id, coordination_owner_name, coordination_fee_waived")
    .single();
  if (error) return NextResponse.json({ message: error.message }, { status: 400 });
  return NextResponse.json({ ok: true, row: data, message: "Crew assignment updated." });
}

function truthyScope(value: unknown) {
  return value === true || value === "true" || value === "1" || value === "all_matching_sub_call";
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireSignedIn();
  if (!auth.ok) return auth.response;
  const admin = createSupabaseAdminClient();
  if (!admin) return NextResponse.json({ message: "SUPABASE_SERVICE_ROLE_KEY is missing." }, { status: 500 });
  const { id } = await params;
  if (!(await canAccessAssignment(admin, auth.user.id, id))) return NextResponse.json({ message: "Forbidden." }, { status: 403 });
  if (!(await canManageAssignment(admin, auth.user.id, id))) {
    return NextResponse.json({ message: "This crew member was booked by an admin or another coordinator and cannot be removed by your login." }, { status: 403 });
  }
  const body = await request.json().catch(() => ({})) as { all_matching_sub_call?: unknown; scope?: unknown };
  let assignmentIds = [id];
  const removeAllMatchingSubCallDays = truthyScope(body.all_matching_sub_call) || truthyScope(body.scope);
  if (removeAllMatchingSubCallDays) {
    const { data: anchorAssignment, error: assignmentError } = await admin
      .from("assignments")
      .select("id, sub_call_id, crew_id")
      .eq("id", id)
      .maybeSingle();
    if (assignmentError) return NextResponse.json({ message: assignmentError.message }, { status: 400 });
    const anchor = anchorAssignment as { id?: string | null; sub_call_id?: string | null; crew_id?: string | null } | null;
    const anchorSubCallId = String(anchor?.sub_call_id || "");
    const crewId = String(anchor?.crew_id || "");
    if (!anchorSubCallId || !crewId) return NextResponse.json({ message: "Crew assignment was not found." }, { status: 404 });

    const { data: anchorCall, error: callError } = await admin
      .from("sub_calls")
      .select("id, sub_call_group_id")
      .eq("id", anchorSubCallId)
      .maybeSingle();
    if (callError) return NextResponse.json({ message: callError.message }, { status: 400 });
    const groupId = String((anchorCall as { sub_call_group_id?: string | null } | null)?.sub_call_group_id || "").trim();
    let targetSubCallIds = [anchorSubCallId];
    if (groupId) {
      const { data: matchingCalls, error: matchingError } = await admin
        .from("sub_calls")
        .select("id")
        .eq("sub_call_group_id", groupId);
      if (matchingError) return NextResponse.json({ message: matchingError.message }, { status: 400 });
      targetSubCallIds = [...new Set((matchingCalls || []).map((row: { id?: string | null }) => String(row.id || "")).filter(Boolean))];
    }

    const { data: matchingAssignments, error: matchingAssignmentsError } = await admin
      .from("assignments")
      .select("id, coordination_owner_user_id")
      .eq("crew_id", crewId)
      .in("sub_call_id", targetSubCallIds);
    if (matchingAssignmentsError) return NextResponse.json({ message: matchingAssignmentsError.message }, { status: 400 });
    const ownerAdmin = await isOwnerAdmin(admin, auth.user.id);
    assignmentIds = [...new Set((matchingAssignments || [])
      .filter((row: { coordination_owner_user_id?: string | null }) => ownerAdmin || String(row.coordination_owner_user_id || "") === auth.user.id)
      .map((row: { id?: string | null }) => String(row.id || ""))
      .filter(Boolean))];
    if (!assignmentIds.length) assignmentIds = [id];
  }
  const paidNotes=await admin.from('assignment_notes').select('note_code,custom_note').in('assignment_id',assignmentIds).eq('note_code',PAID_CANCELLATION_CODE);
  if(paidNotes.error)return NextResponse.json({message:paidNotes.error.message},{status:400});
  if(paidNotes.data?.some(note=>{const record=readPaidCancellation(note);return record&&record.state!=='failed';}))return NextResponse.json({message:'Paid cancellation records must remain in payroll. Add the replacement without deleting this assignment.'},{status:409});
  try {
    for (const assignmentId of assignmentIds) await preserveRemovedShift(admin, assignmentId);
  } catch (error) {
    return NextResponse.json({ message: error instanceof Error ? error.message : "Could not preserve the removed shift. Refresh and try again." }, { status: 409 });
  }
  const cancellation = await recordRemovedAssignmentsAndCancelQueue(admin, {
    assignmentIds,
    removedByUserId: auth.user.id,
    removedByName: auth.user.email || "ELS user",
    reason: removeAllMatchingSubCallDays ? "Crew removed from all days in this sub-call." : "Crew removed from sub-call.",
  });
  const { error } = await admin.from("assignments").delete().in("id", assignmentIds);
  if (error) return NextResponse.json({ message: error.message }, { status: 400 });
  return NextResponse.json({
    ok: true,
    cancellation,
    assignmentIds,
    removedCount: assignmentIds.length,
    message: removeAllMatchingSubCallDays
      ? `Crew removed from ${assignmentIds.length} sub-call day${assignmentIds.length === 1 ? "" : "s"}.`
      : "Crew removed from sub-call.",
  });
}
