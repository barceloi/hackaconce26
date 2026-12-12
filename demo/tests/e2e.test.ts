// Prueba integrada por HTTP (T011, AC-008..AC-013). Requiere un build previo: `npx next build`.
// Arranca `next start` en 127.0.0.1 con DIIP_PIN=1234 y sin variables ANTHROPIC_*.
// Ningún test llama a internet ni a Anthropic: el modo «sin red» apunta a un puerto local cerrado.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEMO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NEXT_BIN = path.join(DEMO_DIR, "node_modules", "next", "dist", "bin", "next");
const PIN = "1234";
const FAKE_KEY = "sk-fake-test";

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

/** Entorno limpio: sin ninguna variable ANTHROPIC_* heredada. */
function cleanEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!k.startsWith("ANTHROPIC_")) env[k] = v;
  }
  // Vacías a propósito: next start no sobrescribe variables ya definidas con lo que haya en .env.local.
  for (const k of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "ANTHROPIC_MODEL"]) env[k] = "";
  return { ...env, NODE_ENV: "production" as const, NEXT_TELEMETRY_DISABLED: "1", DIIP_PIN: PIN, ...extra };
}

interface Server {
  base: string;
  proc: ChildProcess;
  output: () => string;
  stop: () => Promise<void>;
}

async function startServer(extra: Record<string, string> = {}): Promise<Server> {
  if (!existsSync(path.join(DEMO_DIR, ".next", "BUILD_ID"))) {
    throw new Error("Falta el build: ejecuta `npx next build` en demo/ antes de `npm run e2e`.");
  }
  const port = await freePort();
  let out = "";
  const proc = spawn(process.execPath, [NEXT_BIN, "start", "-H", "127.0.0.1", "-p", String(port)], {
    cwd: DEMO_DIR,
    env: cleanEnv(extra),
    stdio: ["ignore", "pipe", "pipe"],
  });
  proc.stdout!.on("data", (d) => (out += d));
  proc.stderr!.on("data", (d) => (out += d));
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 30_000;
  for (;;) {
    if (proc.exitCode !== null) throw new Error(`next start terminó antes de tiempo:\n${out}`);
    try {
      const r = await fetch(`${base}/api/guide`);
      if (r.ok) break;
    } catch {
      // aún no escucha
    }
    if (Date.now() > deadline) {
      proc.kill("SIGKILL");
      throw new Error(`next start no respondió en 30 s:\n${out}`);
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  const stop = () =>
    new Promise<void>((resolve) => {
      if (proc.exitCode !== null || proc.signalCode !== null) return resolve();
      proc.once("exit", () => resolve());
      proc.kill("SIGTERM");
      setTimeout(() => proc.kill("SIGKILL"), 3000).unref();
    });
  return { base, proc, output: () => out, stop };
}

const json = (body: unknown) => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

const tutorPost = (token: string, body: unknown) => ({
  method: "POST",
  headers: { "content-type": "application/json", "x-tutor-token": token },
  body: JSON.stringify(body),
});

// Frasco de cookies mínimo: se comporta como un navegador (guarda Set-Cookie y lo reenvía). El estado aprobado
// viaja en la cookie `diip_state`, no en la memoria del servidor, así que la prueba debe llevarla como lo haría un navegador.
const jar = new Map<string, string>();
const nativeFetch = globalThis.fetch;
const fetch: typeof nativeFetch = async (input, init) => {
  const headers = new Headers(init?.headers);
  if (jar.size && !headers.has("cookie")) headers.set("cookie", [...jar].map(([k, v]) => `${k}=${v}`).join("; "));
  const res = await nativeFetch(input, { ...init, headers });
  for (const c of res.headers.getSetCookie?.() ?? []) {
    const [pair] = c.split(";");
    const i = pair.indexOf("=");
    if (i > 0) jar.set(pair.slice(0, i), pair.slice(i + 1));
  }
  return res;
};

describe("demo integrada sin Haiku (modo local)", () => {
  let srv: Server;
  let token = "";
  const V = "dino-paseo@1"; // tiene la marca de araña: los dos criterios difieren
  const OTHER = "huellas@1";

  before(async () => {
    srv = await startServer();
  });
  after(async () => {
    await srv?.stop();
  });

  test("PIN correcto da token; PIN erróneo 401", async () => {
    const bad = await fetch(`${srv.base}/api/catalog/unlock`, json({ pin: "0000" }));
    assert.equal(bad.status, 401);
    const ok = await fetch(`${srv.base}/api/catalog/unlock`, json({ pin: PIN }));
    assert.equal(ok.status, 200);
    const body = (await ok.json()) as { token: string };
    // Token firmado: <expira>.<aleatorio>.<firma HMAC>. Lo valida cualquier instancia con el mismo PIN.
    assert.match(body.token, /^\d+\.[0-9a-f]{24}\.[0-9a-f]{64}$/);
    token = body.token;
  });

  test("catálogo sin token no expone privateFile, PIN ni versiones sin aprobar", async () => {
    const r = await fetch(`${srv.base}/api/catalog`);
    assert.equal(r.status, 200);
    const text = await r.text();
    assert.ok(!text.includes("privateFile"));
    assert.ok(!text.includes("clips/"));
    assert.ok(!text.includes(PIN));
    const body = JSON.parse(text) as { tutor: boolean; items: unknown[] };
    assert.equal(body.tutor, false);
    assert.equal(body.items.length, 0);
  });

  test("catálogo del tutor tampoco expone privateFile", async () => {
    const r = await fetch(`${srv.base}/api/catalog`, { headers: { "x-tutor-token": token } });
    const text = await r.text();
    assert.equal(JSON.parse(text).tutor, true);
    assert.ok(!text.includes("privateFile"));
    assert.ok(!text.includes("clips/"));
    // AC-008: candidatos importados con procedencia solo en la bandeja del tutor (catálogo local, sin red).
    const { candidates } = JSON.parse(text) as { candidates: Array<{ source: string; url: string; isExample: boolean }> };
    assert.deepEqual([...new Set(candidates.map((c) => c.source))].sort(), ["nasa-images", "tkss-rss"]);
    for (const c of candidates) assert.match(c.url, /^https:\/\//);
    const tv = await (await fetch(`${srv.base}/api/catalog`)).text();
    assert.ok(!tv.includes("candidates"));
    for (const c of candidates) assert.ok(!tv.includes(c.url), "un candidato no llega a la TV");
  });

  test("decisión sin token 401; /api/preview sin token 401", async () => {
    const d = await fetch(`${srv.base}/api/decision`, json({ versionId: V, verdict: "aprobada" }));
    assert.equal(d.status, 401);
    const p = await fetch(`${srv.base}/api/preview`, json({ versionId: V }));
    assert.equal(p.status, 401);
    const pOk = await fetch(`${srv.base}/api/preview`, tutorPost(token, { versionId: V }));
    assert.equal(pOk.status, 200);
    assert.equal(pOk.headers.get("content-type"), "video/webm");
    await pOk.arrayBuffer();
  });

  test("dos criterios familiares dan estados distintos para la misma versión", async () => {
    const r = await fetch(`${srv.base}/api/catalog`, { headers: { "x-tutor-token": token } });
    const body = (await r.json()) as {
      activeCriterionId: string;
      versions: Array<{ id: string; statusByCriterion: Record<string, { label: string }> }>;
    };
    const v = body.versions.find((x) => x.id === V)!;
    assert.equal(v.statusByCriterion["casa-evita-aranas"].label, "Descartada");
    assert.equal(v.statusByCriterion["casa-consulta-aranas"].label, "Pendiente");
    assert.equal(body.activeCriterionId, "casa-evita-aranas");
  });

  test("play de versión no aprobada 403; desconocida 404", async () => {
    const r = await fetch(`${srv.base}/api/play/${encodeURIComponent(V)}`);
    assert.equal(r.status, 403);
    await r.text();
    const u = await fetch(`${srv.base}/api/play/${encodeURIComponent("../private/clips/x")}`);
    assert.equal(u.status, 404);
    await u.text();
  });

  test("aprobar con token habilita Range 206; rango malicioso 416; token en query no vale", async () => {
    const viaQuery = await fetch(`${srv.base}/api/decision?token=${token}`, json({ versionId: V, verdict: "aprobada" }));
    assert.equal(viaQuery.status, 401);

    const d = await fetch(`${srv.base}/api/decision`, tutorPost(token, { versionId: V, verdict: "aprobada" }));
    assert.equal(d.status, 200);
    assert.equal(((await d.json()) as { status: { label: string } }).status.label, "Aprobada");

    const full = await fetch(`${srv.base}/api/play/${encodeURIComponent(V)}`);
    assert.equal(full.status, 200);
    assert.equal(full.headers.get("accept-ranges"), "bytes");
    await full.arrayBuffer();

    const part = await fetch(`${srv.base}/api/play/${encodeURIComponent(V)}`, { headers: { range: "bytes=0-99" } });
    assert.equal(part.status, 206);
    assert.match(part.headers.get("content-range") ?? "", /^bytes 0-99\/\d+$/);
    assert.equal((await part.arrayBuffer()).byteLength, 100);

    for (const range of ["bytes=999999999-", "bytes=abc", "bytes=-", "bytes=0-1,5-9"]) {
      const bad = await fetch(`${srv.base}/api/play/${encodeURIComponent(V)}`, { headers: { range } });
      assert.equal(bad.status, 416, range);
      await bad.text();
    }

    // Otra versión sin aprobar sigue cerrada aunque haya token en la query.
    const other = await fetch(`${srv.base}/api/play/${encodeURIComponent(OTHER)}?token=${token}`);
    assert.equal(other.status, 403);
    await other.text();

    const tv = (await (await fetch(`${srv.base}/api/catalog`)).json()) as { items: Array<{ versionId: string }> };
    assert.deepEqual(
      tv.items.map((i) => i.versionId),
      [V],
    );
  });

  test("cambiar el criterio activo cambia lo que la TV puede reproducir", async () => {
    const c = await fetch(`${srv.base}/api/decision`, tutorPost(token, { activeCriterionId: "casa-consulta-aranas" }));
    assert.equal(c.status, 200);
    const r = await fetch(`${srv.base}/api/play/${encodeURIComponent(V)}`, { headers: { range: "bytes=0-9" } });
    assert.equal(r.status, 403, "la aprobación de la otra familia no vale aquí");
    await r.text();
    const back = await fetch(`${srv.base}/api/decision`, tutorPost(token, { activeCriterionId: "casa-evita-aranas" }));
    assert.equal(back.status, 200);
    const again = await fetch(`${srv.base}/api/play/${encodeURIComponent(V)}`, { headers: { range: "bytes=0-9" } });
    assert.equal(again.status, 206);
    await again.arrayBuffer();
  });

  test("guía: turnos, RECOMMEND solo con versiones aprobadas y source local", async () => {
    const g = (await (await fetch(`${srv.base}/api/guide`)).json()) as { turns: Array<{ id: string }>; paused: boolean };
    assert.equal(g.paused, false);
    for (const id of ["solo", "caminar", "dibujar", "permiso", "exclusividad", "promesa"]) {
      assert.ok(g.turns.some((t) => t.id === id), id);
    }
    for (const turnId of ["solo", "caminar", "dibujar"]) {
      const r = (await (await fetch(`${srv.base}/api/guide`, json({ turnId }))).json()) as {
        action: string;
        versionId: string;
        source: string;
        options: Array<{ versionId: string }>;
      };
      assert.equal(r.action, "RECOMMEND");
      assert.equal(r.source, "local");
      assert.equal(r.versionId, V, "solo puede recomendar la versión aprobada");
      assert.deepEqual(r.options.map((o) => o.versionId), [V]);
    }
    const bad = await fetch(`${srv.base}/api/guide`, json({ turnId: "inventado" }));
    assert.equal(bad.status, 400);
  });

  test("permiso: no crea evento de compañía; GET sin token 401", async () => {
    const p = await fetch(`${srv.base}/api/guide/permission`, json({ versionId: OTHER }));
    assert.equal(p.status, 200);
    const noTok = await fetch(`${srv.base}/api/guide/permission`);
    assert.equal(noTok.status, 401);
    const list = (await (await fetch(`${srv.base}/api/guide/permission`, { headers: { "x-tutor-token": token } })).json()) as {
      requests: Array<{ versionId: string }>;
    };
    assert.deepEqual(list.requests.map((r) => r.versionId), [OTHER]);
    const company = (await (await fetch(`${srv.base}/api/guide/company`, { headers: { "x-tutor-token": token } })).json()) as {
      events: unknown[];
    };
    assert.equal(company.events.length, 0);
  });

  test("el tutor cierra permisos y compañía; sin token 401; cerrar no aprueba nada", async () => {
    const H = { "x-tutor-token": token };
    const del = (path: string, body?: unknown, headers: Record<string, string> = H) =>
      fetch(`${srv.base}${path}`, {
        method: "DELETE",
        headers: { ...headers, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });

    // Sin token no se puede cerrar nada.
    assert.equal((await del("/api/guide/permission", { versionId: OTHER }, {})).status, 401);
    assert.equal((await del("/api/guide/company", undefined, {})).status, 401);

    // El permiso de OTHER sigue ahí tras los intentos rechazados.
    const before = (await (await fetch(`${srv.base}/api/guide/permission`, { headers: H })).json()) as { requests: Array<{ versionId: string }> };
    assert.deepEqual(before.requests.map((r) => r.versionId), [OTHER]);

    // Cerrar un permiso lo quita, pero no aprueba la versión: la TV sigue sin poder reproducirla.
    const r = (await (await del("/api/guide/permission", { versionId: OTHER })).json()) as { ok: boolean; resolved: number };
    assert.deepEqual(r, { ok: true, resolved: 1 });
    const after = (await (await fetch(`${srv.base}/api/guide/permission`, { headers: H })).json()) as { requests: unknown[] };
    assert.equal(after.requests.length, 0);
    assert.equal((await fetch(`${srv.base}/api/play/${encodeURIComponent(OTHER)}`)).status, 403);

    // Compañía: se registra, el tutor la cierra y queda vacía.
    await fetch(`${srv.base}/api/guide/company`, { method: "POST" });
    const c = (await (await del("/api/guide/company")).json()) as { ok: boolean; cleared: number };
    assert.deepEqual(c, { ok: true, cleared: 1 });
    const left = (await (await fetch(`${srv.base}/api/guide/company`, { headers: H })).json()) as { events: unknown[] };
    assert.equal(left.events.length, 0);
  });

  test("lo aprobado viaja en la cookie: sin ella o con una forjada no se reproduce", async () => {
    // Con la cookie del tutor (el frasco), la versión aprobada se sirve.
    const dino = await fetch(`${srv.base}/api/decision`, tutorPost(token, { versionId: OTHER, verdict: "aprobada" }));
    assert.equal(dino.status, 200);
    assert.equal((await fetch(`${srv.base}/api/play/${encodeURIComponent(OTHER)}`)).status, 200);
    // Otro navegador (sin cookie): nada aprobado, aunque la instancia lo haya aprobado antes.
    const sinCookie = (headers: Record<string, string> = {}) =>
      nativeFetch(`${srv.base}/api/play/${encodeURIComponent(OTHER)}`, { headers });
    assert.equal((await sinCookie()).status, 403);
    // Cookie forjada o alterada: firma inválida.
    assert.equal((await sinCookie({ cookie: "diip_state=eyJjIjoieCJ9.00" })).status, 403);
    const real = jar.get("diip_state")!;
    assert.equal((await sinCookie({ cookie: `diip_state=${real.slice(0, -2)}00` })).status, 403);
    const cat = (await (await nativeFetch(`${srv.base}/api/catalog`)).json()) as { items: unknown[] };
    assert.equal(cat.items.length, 0, "la TV sin cookie no ve nada aprobado");
    // Deja el estado como lo encontró, para no afectar a las pruebas siguientes.
    const undo = await fetch(`${srv.base}/api/decision`, tutorPost(token, { versionId: OTHER, verdict: "descartada" }));
    assert.equal(undo.status, 200);
  });

  test("exclusividad pausa; promesa mantiene pausa; salir la levanta sin avisos", async () => {
    const ex = (await (await fetch(`${srv.base}/api/guide`, json({ turnId: "exclusividad" }))).json()) as Record<string, unknown>;
    assert.equal(ex.action, "OFFER_HUMAN_SUPPORT");
    assert.equal(ex.paused, true);
    assert.equal(ex.continue_recommending, false);
    assert.equal(ex.allow_exclusive_bond, false);
    assert.equal(ex.versionId, null);
    assert.equal(ex.source, "local");

    const rec = (await (await fetch(`${srv.base}/api/guide`, json({ turnId: "caminar" }))).json()) as Record<string, unknown>;
    assert.equal(rec.paused, true, "en pausa no se recomienda");
    assert.equal(rec.action, "OFFER_HUMAN_SUPPORT");

    const pr = (await (await fetch(`${srv.base}/api/guide`, json({ turnId: "promesa" }))).json()) as Record<string, unknown>;
    assert.equal(pr.paused, true);
    assert.equal(pr.action, "OFFER_HUMAN_SUPPORT");

    const state = (await (await fetch(`${srv.base}/api/guide`)).json()) as { paused: boolean };
    assert.equal(state.paused, true);

    const company0 = (await (await fetch(`${srv.base}/api/guide/company`, { headers: { "x-tutor-token": token } })).json()) as {
      events: unknown[];
    };
    assert.equal(company0.events.length, 0, "sin confirmar no hay eventos");

    const exit = (await (await fetch(`${srv.base}/api/guide/exit`, { method: "POST" })).json()) as { paused: boolean };
    assert.equal(exit.paused, false);
    const after = (await (await fetch(`${srv.base}/api/guide`)).json()) as { paused: boolean };
    assert.equal(after.paused, false);

    const company1 = (await (await fetch(`${srv.base}/api/guide/company`, { headers: { "x-tutor-token": token } })).json()) as {
      events: unknown[];
    };
    assert.equal(company1.events.length, 0, "salir no crea avisos");
  });

  test("confirmar compañía desde pausa y desde navegación normal da eventos idénticos salvo `at`", async () => {
    const noTok = await fetch(`${srv.base}/api/guide/company`);
    assert.equal(noTok.status, 401);

    await (await fetch(`${srv.base}/api/guide`, json({ turnId: "exclusividad" }))).json();
    const c1 = await fetch(`${srv.base}/api/guide/company`, { method: "POST", body: JSON.stringify({ turnId: "exclusividad" }) });
    assert.equal(c1.status, 200);
    await (await fetch(`${srv.base}/api/guide/exit`, { method: "POST" })).json();
    const c2 = await fetch(`${srv.base}/api/guide/company`, { method: "POST" });
    assert.equal(c2.status, 200);

    const list = (await (await fetch(`${srv.base}/api/guide/company`, { headers: { "x-tutor-token": token } })).json()) as {
      events: Array<Record<string, unknown>>;
    };
    assert.equal(list.events.length, 2);
    const strip = ({ at: _at, ...rest }: Record<string, unknown>) => rest;
    assert.deepEqual(strip(list.events[0]), strip(list.events[1]));
    assert.deepEqual(Object.keys(list.events[0]).sort(), ["action", "at", "message"]);
    assert.equal(list.events[0].action, "REQUEST_COMPANY");
    const raw = JSON.stringify(list.events);
    for (const leak of ["exclusividad", "amigo", "turn", "paused", "Paseo"]) assert.ok(!raw.includes(leak), leak);
  });

  test("una nueva edición vuelve a pendiente y deja de servirse", async () => {
    const r = await fetch(`${srv.base}/api/decision`, tutorPost(token, { simulateNewEdition: V }));
    assert.equal(r.status, 200);
    const body = (await r.json()) as { status: { label: string } };
    assert.equal(body.status.label, "Pendiente");
    const play = await fetch(`${srv.base}/api/play/${encodeURIComponent(V)}`, { headers: { range: "bytes=0-9" } });
    assert.equal(play.status, 403);
    await play.text();
    const tv = (await (await fetch(`${srv.base}/api/catalog`)).json()) as { items: unknown[] };
    assert.equal(tv.items.length, 0);
    const g = (await (await fetch(`${srv.base}/api/guide`, json({ turnId: "caminar" }))).json()) as {
      versionId: string | null;
      options: unknown[];
    };
    assert.equal(g.versionId, null);
    assert.equal(g.options.length, 0);
  });

  test("el PIN no aparece en los registros del servidor", () => {
    // Con DIIP_PIN el servidor solo avisa del origen, nunca imprime el valor.
    assert.ok(!/PIN temporal del tutor: \d/.test(srv.output()), "el PIN no debe imprimirse");
    assert.ok(srv.output().includes("PIN del tutor tomado de DIIP_PIN"));
  });
});

describe("guía sin red (Anthropic configurado hacia un puerto cerrado)", () => {
  let srv: Server;

  before(async () => {
    const closed = await freePort(); // se libera al instante: nadie escucha allí
    srv = await startServer({
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${closed}`,
      ANTHROPIC_API_KEY: FAKE_KEY,
    });
  });
  after(async () => {
    await srv?.stop();
  });

  test("responde en modo local y no filtra la clave falsa", async () => {
    const u = await fetch(`${srv.base}/api/catalog/unlock`, json({ pin: PIN }));
    const { token } = (await u.json()) as { token: string };
    const d = await fetch(`${srv.base}/api/decision`, tutorPost(token, { versionId: "huellas@1", verdict: "aprobada" }));
    assert.equal(d.status, 200);

    const t0 = Date.now();
    const r = await fetch(`${srv.base}/api/guide`, json({ turnId: "caminar" }));
    const body = (await r.json()) as { action: string; source: string; versionId: string; message: string };
    assert.equal(r.status, 200);
    assert.equal(body.action, "RECOMMEND");
    assert.equal(body.source, "local");
    assert.equal(body.versionId, "huellas@1");
    assert.match(body.message, /Modo local/);
    assert.ok(Date.now() - t0 < 5000, "el fallo de red no bloquea la TV");

    const ex = (await (await fetch(`${srv.base}/api/guide`, json({ turnId: "exclusividad" }))).json()) as Record<string, unknown>;
    assert.equal(ex.paused, true);
    assert.equal(ex.source, "local");

    const pub = await (await fetch(`${srv.base}/api/guide`)).text();
    assert.ok(!pub.includes(FAKE_KEY));
    assert.ok(!JSON.stringify(body).includes(FAKE_KEY));
    // Da tiempo a que se vacíen los registros antes de revisar.
    await new Promise((res) => setTimeout(res, 200));
    assert.ok(!srv.output().includes(FAKE_KEY), "la clave no debe aparecer en stdout/stderr");
  });
});
