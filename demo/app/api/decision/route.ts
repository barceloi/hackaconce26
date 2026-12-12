// POST /api/decision — solo tutor (header x-tutor-token; si falta o no vale → 401).
// Body, una de estas acciones:
//   {versionId, verdict: "aprobada"|"descartada", criterionId?} → guarda la decisión con la huella vigente (409 sin revisión completa)
//   {activeCriterionId} → cambia el criterio familiar activo
//   {simulateNewEdition: versionId} → solo demo: cambia la huella vigente; la aprobación previa deja de valer
import { NextResponse } from "next/server";
import { getSession, tutorToken } from "../../../server/session.ts";
import { loadState, stateCookie } from "../../../server/state-cookie.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const noStore = { "cache-control": "no-store" };
const err = (status: number, error: string) => NextResponse.json({ error }, { status, headers: noStore });

export async function POST(req: Request) {
  loadState(req);
  const s = getSession();
  if (!s.isTutor(tutorToken(req))) return err(401, "Falta autorización del tutor");

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return err(400, "JSON inválido");
  }
  if (!body || typeof body !== "object") return err(400, "JSON inválido");

  if (typeof body.activeCriterionId === "string") {
    if (!s.setActiveCriterion(body.activeCriterionId)) return err(400, "Criterio desconocido");
    return NextResponse.json({ activeCriterionId: s.activeCriterionId }, { headers: { ...noStore, "set-cookie": stateCookie() } });
  }

  if (typeof body.simulateNewEdition === "string") {
    const id = body.simulateNewEdition;
    const hash = s.simulateNewEdition(id);
    if (!hash) return err(404, "Versión desconocida");
    return NextResponse.json({ versionId: id, fileHash: hash, status: s.status(id) }, { headers: { ...noStore, "set-cookie": stateCookie() } });
  }

  if (typeof body.versionId === "string") {
    const criterionId = typeof body.criterionId === "string" ? body.criterionId : undefined;
    const r = s.decide(body.versionId, body.verdict, criterionId);
    if (!r.ok) return err(r.code, r.error);
    return NextResponse.json({ decision: r.decision, status: r.status }, { headers: { ...noStore, "set-cookie": stateCookie() } });
  }

  return err(400, "Acción desconocida");
}
