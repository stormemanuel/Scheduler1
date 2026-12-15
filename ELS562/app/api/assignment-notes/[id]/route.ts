import { isProtectedChangeNote } from "@/lib/half-day-changes";
import { NextResponse } from "next/server";
import { createSupabaseAdminClient, createSupabaseServerClient } from "@/lib/supabase-server";

async function requireSignedIn() {
  const supabase = await createSupabaseServerClient();
  if (!supabase) return { ok: false as const, response: NextResponse.json({ message: "Supabase is not configured." }, { status: 500 }) };
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false as const, response: NextResponse.json({ message: "Unauthorized." }, { status: 401 }) };
  return { ok: true as const, user };
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireSignedIn();
  if (!auth.ok) return auth.response;
  const admin = createSupabaseAdminClient();
  if (!admin) return NextResponse.json({ message: "SUPABASE_SERVICE_ROLE_KEY is missing." }, { status: 500 });
  const { id } = await params;
  const existing = await admin.from("assignment_notes").select("note_code").eq("id",id).maybeSingle();
  if(existing.error)return NextResponse.json({message:existing.error.message},{status:400});
  if(existing.data&&isProtectedChangeNote(existing.data))return NextResponse.json({message:"Half-day change records are retained for invoice review and cannot be deleted as ordinary notes."},{status:400});
  const { error } = await admin.from("assignment_notes").delete().eq("id", id);
  if (error) return NextResponse.json({ message: error.message }, { status: 400 });
  return NextResponse.json({ ok: true, message: "Worker note removed." });
}
