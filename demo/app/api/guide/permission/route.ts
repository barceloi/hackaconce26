// POST /api/guide/permission (TV, sin token) body {versionId} → {ok:true}; 404 si la versión no existe.
// Flujo distinto de compañía: nunca crea REQUEST_COMPANY.
// GET /api/guide/permission (x-tutor-token) → {requests:[{versionId,title,at}]}. 401 sin token.
import { NextResponse } from "next/server";
import { getGuide } from "../../../../server/guide.ts";
import { getSession, tutorToken } from "../../../../server/session.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const noStore = { "cache-control": "no-store" };

export async function POST(req: Request) {
  let body: { versionId?: unknown; ideaId?: unknown; together?: unknown } = {};
  try {
    body = await req.json();
  } catch {
    // cuerpo inválido → versión desconocida
  }
  const r =
    body?.ideaId !== undefined
      ? getGuide().requestIdea(body.ideaId, body.together === true)
      : getGuide().requestPermission(getSession(), body?.versionId, body?.together === true);
  if (!r) return NextResponse.json({ error: "Versión o idea desconocida" }, { status: 404, headers: noStore });
  return NextResponse.json({ ok: true }, { headers: noStore });
}

// DELETE /api/guide/permission (x-tutor-token) body {versionId} → {ok:true,resolved:n}. Cierra la solicitud; no cambia la aprobación.
export async function DELETE(req: Request) {
  if (!getSession().isTutor(tutorToken(req))) {
    return NextResponse.json({ error: "Falta autorización del tutor" }, { status: 401, headers: noStore });
  }
  let body: { versionId?: unknown } = {};
  try {
    body = await req.json();
  } catch {
    // cuerpo inválido → nada que resolver
  }
  return NextResponse.json({ ok: true, resolved: getGuide().resolvePermission(body?.versionId) }, { headers: noStore });
}

export async function GET(req: Request) {
  if (!getSession().isTutor(tutorToken(req))) {
    return NextResponse.json({ error: "Falta autorización del tutor" }, { status: 401, headers: noStore });
  }
  return NextResponse.json({ requests: getGuide().listPermissions() }, { headers: noStore });
}
