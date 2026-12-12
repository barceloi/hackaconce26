// GET /api/guide → {turns, paused}
// POST /api/guide body {turnId} → respuesta acotada del guía (Haiku validado o modo local). 400 si turnId desconocido.
import { NextResponse } from "next/server";
import { GuideState, getGuide } from "../../../server/guide.ts";
import { getSession } from "../../../server/session.ts";
import { loadState } from "../../../server/state-cookie.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const noStore = { "cache-control": "no-store" };

export async function GET() {
  const g = getGuide();
  return NextResponse.json({ turns: g.turns(), paused: g.paused }, { headers: noStore });
}

export async function POST(req: Request) {
  let body: { turnId?: unknown } = {};
  try {
    body = await req.json();
  } catch {
    // cuerpo inválido → turno desconocido
  }
  if (!GuideState.isTurn(body?.turnId)) {
    return NextResponse.json({ error: "Turno desconocido" }, { status: 400, headers: noStore });
  }
  loadState(req);
  const r = await getGuide().respond(body.turnId, getSession());
  if (!r) return NextResponse.json({ error: "Turno desconocido" }, { status: 400, headers: noStore });
  return NextResponse.json(r, { headers: noStore });
}
