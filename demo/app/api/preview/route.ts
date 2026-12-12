// POST /api/preview — solo tutor (header x-tutor-token; si falta o no vale → 401).
// Body {versionId}. Devuelve los bytes del clip privado aunque la versión no esté aprobada:
// el tutor necesita verla para decidir. Solo ids de fixtures (404 si no existe); nunca rutas.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { versions } from "../../../catalog/fixtures.ts";
import { getSession, tutorToken } from "../../../server/session.ts";
import { loadState } from "../../../server/state-cookie.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PRIVATE_DIR = path.resolve(process.cwd(), "private");
const baseHeaders = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
const text = (status: number, msg: string) =>
  new Response(msg, { status, headers: { ...baseHeaders, "content-type": "text/plain; charset=utf-8" } });

export async function POST(req: Request) {
  loadState(req);
  if (!getSession().isTutor(tutorToken(req))) return text(401, "Falta autorización del tutor");

  let body: { versionId?: unknown } = {};
  try {
    body = (await req.json()) as { versionId?: unknown };
  } catch {
    return text(400, "JSON inválido");
  }
  const id = typeof body?.versionId === "string" ? body.versionId : "";
  const v = versions.find((x) => x.id === id);
  if (!v) return text(404, "Versión desconocida");

  const file = path.resolve(PRIVATE_DIR, v.privateFile);
  if (!file.startsWith(PRIVATE_DIR + path.sep)) return text(403, "Ruta no permitida");
  let data: Buffer;
  try {
    data = await readFile(file);
  } catch {
    return text(404, "Archivo no disponible");
  }
  return new Response(new Uint8Array(data), {
    status: 200,
    headers: { ...baseHeaders, "content-type": "video/webm", "content-length": String(data.length) },
  });
}
