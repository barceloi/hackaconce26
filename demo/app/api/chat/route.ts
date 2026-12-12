// POST /api/chat body {role:"child"|"tutor", text} → respuesta acotada (Haiku validado o modo local).
// role "tutor" exige header x-tutor-token válido (401). Nunca se registra ni guarda el texto.
import { NextResponse } from "next/server";
import { chatChild, chatTutor } from "../../../server/chat.ts";
import { getGuide } from "../../../server/guide.ts";
import { getSession, tutorToken } from "../../../server/session.ts";
import { loadState } from "../../../server/state-cookie.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const noStore = { "cache-control": "no-store" };

export async function POST(req: Request) {
  let body: { role?: unknown; text?: unknown } = {};
  try {
    body = await req.json();
  } catch {
    // cuerpo inválido → 400 abajo
  }
  loadState(req);
  const session = getSession();
  const r =
    body?.role === "child"
      ? await chatChild(body.text, session, getGuide())
      : body?.role === "tutor"
        ? await chatTutor(body.text, tutorToken(req), session)
        : ({ ok: false, status: 400, error: "role debe ser 'child' o 'tutor'" } as const);
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status, headers: noStore });
  return NextResponse.json(r.body, { headers: noStore });
}
