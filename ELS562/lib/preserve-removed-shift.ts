import type { SupabaseClient } from "@supabase/supabase-js";

// Transfer one position, not the whole call: other crew retain their original hours.
export async function preserveRemovedShift(admin: SupabaseClient, assignmentId: string) {
  const assignmentResult = await admin.from("assignments").select("id,sub_call_id,start_time,end_time,day_type").eq("id", assignmentId).maybeSingle();
  if (assignmentResult.error) throw new Error(assignmentResult.error.message);
  const assignment = assignmentResult.data;
  if (!assignment) throw new Error("Assignment no longer exists. Refresh before removing crew.");
  const callResult = await admin.from("sub_calls").select("*").eq("id", assignment.sub_call_id).single();
  if (callResult.error) throw new Error(callResult.error.message);
  const call = callResult.data;
  const start = assignment.start_time || call.start_time;
  const end = assignment.end_time || call.end_time;
  const dayType = assignment.day_type || call.day_type;
  const normalizeTime = (value: unknown) => String(value || "").slice(0, 5);
  if (normalizeTime(start) === normalizeTime(call.start_time) && normalizeTime(end) === normalizeTime(call.end_time) && dayType === call.day_type) return;

  const capacity = Number(call.crew_needed);
  if (!Number.isFinite(capacity) || capacity < 1) throw new Error("Cannot preserve this shift's opening. Refresh the event and try again.");
  // Claim capacity using a compare-and-set so concurrent removals cannot lose positions.
  const claim = await admin.from("sub_calls").update({ crew_needed: capacity - 1 }).eq("id", call.id).eq("crew_needed", capacity).select("id");
  if (claim.error || !claim.data?.length) throw new Error(claim.error?.message || "This call changed. Refresh and try again.");
  let newCallId: string | null = null;
  let moved = false;
  try {
    const fields = ["labor_day_id", "area", "location", "po_number", "sub_call_group_id", "area_lead_contact_id", "area_lead_name", "area_lead_phone", "assigned_coordinator_user_id", "role_name", "master_rate_id", "message_rate", "sort_order", "one_hour_walkaway"];
    const payload: Record<string, unknown> = {};
    for (const field of fields) if (field in call) payload[field] = call[field];
    // Holds and arrival checkmarks belong to the source call, not its new vacancy.
    payload.notes = String(call.notes || "").replace(/\[\[ELS_BOOKING_HOLDS:[\s\S]*?\]\]/g, "").replace(/\[\[ELS_ARRIVALS:[\s\S]*?\]\]/g, "").trim() || null;
    Object.assign(payload, { start_time: start, end_time: end, day_type: dayType, crew_needed: 0 });
    const created = await admin.from("sub_calls").insert(payload).select("id").single();
    if (created.error) throw new Error(created.error.message);
    newCallId = created.data.id;
    const move = await admin.from("assignments").update({ sub_call_id: newCallId }).eq("id", assignmentId).eq("sub_call_id", call.id).select("id");
    if (move.error || !move.data?.length) throw new Error(move.error?.message || "Assignment changed. Refresh before removing crew.");
    moved = true;
    const activate = await admin.from("sub_calls").update({ crew_needed: 1 }).eq("id", newCallId);
    if (activate.error) {
      const rollback = await admin.from("assignments").update({ sub_call_id: call.id }).eq("id", assignmentId).eq("sub_call_id", newCallId).select("id");
      if (!rollback.error && rollback.data?.length) moved = false;
      throw new Error(activate.error.message);
    }
  } catch (error) {
    if (!moved) {
      if (newCallId) await admin.from("sub_calls").delete().eq("id", newCallId);
      // Restore only our claimed capacity; never overwrite another edit.
      const restore = await admin.from("sub_calls").update({ crew_needed: capacity }).eq("id", call.id).eq("crew_needed", capacity - 1).select("id");
      if (restore.error || !restore.data?.length) throw new Error("Shift removal stopped after another change. Refresh and check the call's position count.");
    }
    throw error;
  }
}
