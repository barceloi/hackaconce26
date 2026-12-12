// GET /api/play/:version — comprueba en cada solicitud (incluidos rangos) que la versión esté
// aprobada y vigente para el criterio activo; si no, 403. Lee de demo/private, nunca de public/.
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { versions } from "../../../../catalog/fixtures.ts";
import { getSession } from "../../../../server/session.ts";
import { loadState } from "../../../../server/state-cookie.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PRIVATE_DIR = path.resolve(process.cwd(), "private");
const baseHeaders = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
const text = (status: number, msg: string, extra: Record<string, string> = {}) =>
  new Response(msg, { status, headers: { ...baseHeaders, "content-type": "text/plain; charset=utf-8", ...extra } });

export async function GET(req: Request, ctx: { params: Promise<{ version: string }> }) {
  const { version } = await ctx.params;
  const id = decodeURIComponent(version);
  // Solo identificadores conocidos: nada que venga de la URL llega al sistema de archivos.
  const v = versions.find((x) => x.id === id);
  if (!v) return text(404, "Versión desconocida");
  loadState(req);
  if (!getSession().playable(v.id)) return text(403, "Versión no aprobada para esta familia");

  const file = path.resolve(PRIVATE_DIR, v.privateFile);
  if (!file.startsWith(PRIVATE_DIR + path.sep)) return text(403, "Ruta no permitida");
  let size: number;
  try {
    size = (await stat(file)).size;
  } catch {
    return text(404, "Archivo no disponible");
  }

  const headers: Record<string, string> = { ...baseHeaders, "content-type": "video/webm", "accept-ranges": "bytes" };
  const range = req.headers.get("range");
  if (!range) {
    const body = Readable.toWeb(createReadStream(file)) as ReadableStream;
    return new Response(body, { status: 200, headers: { ...headers, "content-length": String(size) } });
  }

  const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  let start: number;
  let end: number;
  if (!m || (m[1] === "" && m[2] === "")) return text(416, "Rango inválido", { "content-range": `bytes */${size}` });
  if (m[1] === "") {
    const suffix = Number(m[2]);
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start > end || start >= size) return text(416, "Rango fuera del archivo", { "content-range": `bytes */${size}` });

  const body = Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream;
  return new Response(body, {
    status: 206,
    headers: { ...headers, "content-length": String(end - start + 1), "content-range": `bytes ${start}-${end}/${size}` },
  });
}
