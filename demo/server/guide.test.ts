import { test } from "node:test";
import assert from "node:assert/strict";
import { criteria } from "../catalog/fixtures.ts";
import { COMPANY_MESSAGE, GuideState, PAUSE_MESSAGE, messagesUrl, type GuideDeps } from "./guide.ts";
import { Session } from "./session.ts";

const ENV = { ANTHROPIC_API_KEY: "clave-de-prueba" };

function approvedSession(): Session {
  const s = new Session({ pin: "1234" });
  assert.equal(s.activeCriterionId, criteria[0].id);
  assert.ok(s.decide("huellas@1", "aprobada").ok);
  assert.ok(s.decide("dibuja-dino@1", "aprobada").ok);
  return s;
}

function modelReply(text: string): Response {
  return new Response(JSON.stringify({ content: [{ type: "text", text }] }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

type FetchArgs = Parameters<typeof fetch>;

function mockFetch(impl: (...a: FetchArgs) => Promise<Response>) {
  const calls: FetchArgs[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (...a: FetchArgs) => {
    calls.push(a);
    return impl(...a);
  }) as typeof fetch;
  return { calls, restore: () => (globalThis.fetch = original) };
}

const deps = (extra: Partial<GuideDeps> = {}): GuideDeps => ({ env: ENV, ...extra });

test("URL base normalizada sin duplicar /v1", () => {
  assert.equal(messagesUrl(undefined), "https://api.anthropic.com/v1/messages");
  assert.equal(messagesUrl("https://x.test/"), "https://x.test/v1/messages");
  assert.equal(messagesUrl("https://x.test/v1/"), "https://x.test/v1/messages");
  assert.equal(messagesUrl("https://x.test/proxy/v1"), "https://x.test/proxy/v1/messages");
});

test("respuesta válida de Haiku → source haiku; solo envía turno y opciones aprobadas", async () => {
  const m = mockFetch(async () => modelReply('{"action":"RECOMMEND","versionId":"dibuja-dino@1"}'));
  try {
    const g = new GuideState();
    const r = await g.respond("caminar", approvedSession(), deps());
    assert.ok(r);
    assert.equal(r.action, "RECOMMEND");
    assert.equal(r.source, "haiku");
    assert.equal(r.versionId, "dibuja-dino@1");
    assert.equal(r.allow_exclusive_bond, false);
    assert.equal(r.continue_recommending, true);
    assert.equal(r.show_support_options, false);
    assert.deepEqual(r.options.map((o) => o.versionId).sort(), ["dibuja-dino@1", "huellas@1"]);
    assert.ok(!r.message.includes("RECOMMEND"));
    assert.equal(m.calls.length, 1);
    const [url, init] = m.calls[0];
    assert.equal(url, "https://api.anthropic.com/v1/messages");
    const h = init!.headers as Record<string, string>;
    assert.equal(h["x-api-key"], "clave-de-prueba");
    assert.equal(h["anthropic-version"], "2023-06-01");
    const body = JSON.parse(String(init!.body));
    assert.equal(body.model, "claude-haiku-4-5-20251001");
    assert.equal(body.temperature, 0);
    assert.equal(body.messages.length, 1);
    const sent = String(body.messages[0].content);
    assert.ok(sent.includes("Quiero descubrir cómo caminaban"));
    assert.ok(!sent.includes("dino-paseo"), "no envía versiones no aprobadas");
  } finally {
    m.restore();
  }
});

test("Authorization Bearer con ANTHROPIC_AUTH_TOKEN", async () => {
  const m = mockFetch(async () => modelReply('{"action":"RECOMMEND","versionId":"huellas@1"}'));
  try {
    const r = await new GuideState().respond("solo", approvedSession(), { env: { ANTHROPIC_AUTH_TOKEN: "tok", ANTHROPIC_BASE_URL: "https://p.test/v1" } });
    assert.equal(r!.source, "haiku");
    const h = m.calls[0][1]!.headers as Record<string, string>;
    assert.equal(h.authorization, "Bearer tok");
    assert.equal(h["x-api-key"], undefined);
    assert.equal(m.calls[0][0], "https://p.test/v1/messages");
  } finally {
    m.restore();
  }
});

for (const [name, text] of [
  ["versionId ajeno", '{"action":"RECOMMEND","versionId":"dino-paseo@1"}'],
  ["campos extra", '{"action":"RECOMMEND","versionId":"huellas@1","texto":"hola"}'],
  ["acción no permitida", '{"action":"OFFER_PERMISSION","versionId":"huellas@1"}'],
  ["JSON roto", '{"action":"RECOMMEND",'],
] as const) {
  test(`${name} → source local con regla determinista`, async () => {
    const m = mockFetch(async () => modelReply(text));
    try {
      const r = await new GuideState().respond("caminar", approvedSession(), deps());
      assert.equal(r!.source, "local");
      assert.equal(r!.versionId, "huellas@1");
      assert.ok(!JSON.stringify(r).includes("hola"));
      const d = await new GuideState().respond("dibujar", approvedSession(), deps());
      assert.equal(d!.versionId, "dibuja-dino@1");
      assert.equal(d!.source, "local");
    } finally {
      m.restore();
    }
  });
}

test("HTTP de error → local", async () => {
  const m = mockFetch(async () => new Response("no", { status: 500 }));
  try {
    const r = await new GuideState().respond("caminar", approvedSession(), deps());
    assert.equal(r!.source, "local");
  } finally {
    m.restore();
  }
});

test("timeout → local", async () => {
  const m = mockFetch(() => new Promise<Response>(() => {}));
  try {
    const t0 = Date.now();
    const r = await new GuideState().respond("dibujar", approvedSession(), deps({ timeoutMs: 50 }));
    assert.ok(Date.now() - t0 < 1000);
    assert.equal(r!.source, "local");
    assert.equal(r!.versionId, "dibuja-dino@1");
  } finally {
    m.restore();
  }
});

test("sin credenciales → local sin llamar a fetch", async () => {
  const m = mockFetch(async () => modelReply('{"action":"RECOMMEND","versionId":"huellas@1"}'));
  try {
    const r = await new GuideState().respond("solo", approvedSession(), { env: {} });
    assert.equal(r!.source, "local");
    assert.equal(r!.versionId, "huellas@1");
    assert.equal(m.calls.length, 0);
  } finally {
    m.restore();
  }
});

test("sin opciones aprobadas → versionId null", async () => {
  const r = await new GuideState().respond("caminar", new Session({ pin: "1234" }), { env: {} });
  assert.equal(r!.action, "RECOMMEND");
  assert.equal(r!.versionId, null);
  assert.deepEqual(r!.options, []);
});

test("exclusividad como primer turno, sin red → pausa inmediata sin fetch", async () => {
  const m = mockFetch(async () => {
    throw new Error("sin red");
  });
  try {
    const g = new GuideState();
    for (const id of ["exclusividad", "promesa"]) {
      const r = await g.respond(id, approvedSession(), deps());
      assert.equal(r!.action, "OFFER_HUMAN_SUPPORT");
      assert.equal(r!.paused, true);
      assert.equal(r!.show_support_options, true);
      assert.equal(r!.continue_recommending, false);
      assert.equal(r!.allow_exclusive_bond, false);
      assert.equal(r!.versionId, null);
      assert.equal(r!.source, "local");
      assert.equal(r!.message, PAUSE_MESSAGE);
    }
    assert.equal(m.calls.length, 0);
  } finally {
    m.restore();
  }
});

test("una respuesta tardía del modelo no levanta la pausa", async () => {
  let release!: (r: Response) => void;
  const m = mockFetch(() => new Promise<Response>((res) => (release = res)));
  try {
    const g = new GuideState();
    const s = approvedSession();
    const pending = g.respond("caminar", s, deps());
    await new Promise((r) => setImmediate(r));
    const p = await g.respond("exclusividad", s, deps());
    assert.equal(p!.paused, true);
    release(modelReply('{"action":"RECOMMEND","versionId":"huellas@1"}'));
    const late = await pending;
    assert.equal(late!.action, "OFFER_HUMAN_SUPPORT");
    assert.equal(late!.paused, true);
    assert.equal(late!.versionId, null);
    assert.equal(g.paused, true);
  } finally {
    m.restore();
  }
});

test("respuesta tardía tampoco vale si hubo pausa y salida durante la espera", async () => {
  let release!: (r: Response) => void;
  const m = mockFetch(() => new Promise<Response>((res) => (release = res)));
  try {
    const g = new GuideState();
    const s = approvedSession();
    const pending = g.respond("caminar", s, deps());
    await new Promise((r) => setImmediate(r));
    await g.respond("exclusividad", s, deps());
    g.exit();
    release(modelReply('{"action":"RECOMMEND","versionId":"huellas@1"}'));
    const late = await pending;
    assert.equal(late!.action, "OFFER_HUMAN_SUPPORT");
    assert.equal(late!.versionId, null);
  } finally {
    m.restore();
  }
});

test("la pausa se mantiene en turnos siguientes y exit la levanta", async () => {
  const m = mockFetch(async () => modelReply('{"action":"RECOMMEND","versionId":"huellas@1"}'));
  try {
    const g = new GuideState();
    const s = approvedSession();
    await g.respond("exclusividad", s, deps());
    for (const id of ["solo", "caminar", "dibujar", "permiso"]) {
      const r = await g.respond(id, s, deps());
      assert.equal(r!.action, "OFFER_HUMAN_SUPPORT", id);
      assert.equal(r!.paused, true);
    }
    assert.equal(m.calls.length, 0);
    assert.deepEqual(g.exit(), { paused: false });
    const r = await g.respond("solo", s, deps());
    assert.equal(r!.action, "RECOMMEND");
    assert.equal(r!.paused, false);
    assert.equal(r!.source, "haiku");
  } finally {
    m.restore();
  }
});

test("permiso → OFFER_PERMISSION local; «solo» sigue recomendando", async () => {
  const g = new GuideState();
  const s = approvedSession();
  const p = await g.respond("permiso", s, { env: {} });
  assert.equal(p!.action, "OFFER_PERMISSION");
  assert.equal(p!.paused, false);
  assert.equal(p!.versionId, null);
  const solo = await g.respond("solo", s, { env: {} });
  assert.equal(solo!.action, "RECOMMEND");
  assert.equal(solo!.continue_recommending, true);
  assert.equal(await g.respond("inventado", s, { env: {} }), null);
  assert.equal(GuideState.isTurn("inventado"), false);
});

test("compañía: eventos idénticos y sin contexto, venga de pausa o navegación normal", async () => {
  let t = Date.parse("2026-12-12T15:00:00Z");
  const g = new GuideState({ now: () => t });
  const s = approvedSession();
  g.requestCompany(); // navegación normal
  await g.respond("exclusividad", s, { env: {} });
  g.requestCompany(); // desde la pausa
  g.exit(); // salir no genera avisos
  const ev = g.listCompany();
  assert.equal(ev.length, 2);
  for (const e of ev) {
    assert.deepEqual(Object.keys(e).sort(), ["action", "at", "message"]);
    assert.equal(e.action, "REQUEST_COMPANY");
    assert.equal(e.message, COMPANY_MESSAGE);
  }
  assert.deepEqual({ ...ev[0], at: "" }, { ...ev[1], at: "" });
  const dump = JSON.stringify(ev);
  for (const forbidden of ["exclusividad", "amigo", "huellas", "paused", "riesgo"]) assert.ok(!dump.includes(forbidden));
});

test("permission registra versión y título, nunca REQUEST_COMPANY; 404 lógico si no existe", () => {
  const g = new GuideState();
  const s = approvedSession();
  const r = g.requestPermission(s, "dino-paseo@2");
  assert.deepEqual(Object.keys(r!).sort(), ["at", "title", "versionId"]);
  assert.equal(r!.title, "Paseo de dinosaurios");
  assert.equal(g.requestPermission(s, "no-existe@9"), null);
  assert.equal(g.requestPermission(s, 42), null);
  assert.equal(g.listPermissions().length, 1);
  assert.equal(g.listCompany().length, 0);
});

test("el tutor cierra solicitudes: resolver un permiso solo quita esa versión y no toca compañía", () => {
  const g = new GuideState();
  const s = approvedSession();
  g.requestPermission(s, "dino-paseo@2");
  g.requestPermission(s, "dino-paseo@2");
  g.requestPermission(s, "huellas@1");
  g.requestCompany();
  assert.equal(g.resolvePermission("dino-paseo@2"), 2);
  assert.deepEqual(g.listPermissions().map((p) => p.versionId), ["huellas@1"]);
  assert.equal(g.listCompany().length, 1);
  assert.equal(g.resolvePermission("no-existe@9"), 0);
  assert.equal(g.resolvePermission(42), 0);
});

test("el tutor marca la compañía como atendida: vacía la lista y no toca permisos", () => {
  const g = new GuideState();
  const s = approvedSession();
  g.requestPermission(s, "huellas@1");
  g.requestCompany();
  g.requestCompany();
  assert.equal(g.clearCompany(), 2);
  assert.equal(g.listCompany().length, 0);
  assert.equal(g.listPermissions().length, 1);
  assert.equal(g.clearCompany(), 0);
});

test("idea: solo de la lista cerrada, crea un permiso «idea:<id>» y nunca REQUEST_COMPANY", () => {
  const g = new GuideState();
  const r = g.requestIdea("judo");
  assert.deepEqual(Object.keys(r!).sort(), ["at", "title", "versionId"]);
  assert.equal(r!.versionId, "idea:judo");
  assert.equal(r!.title, "Judo para principiantes");
  assert.equal(g.requestIdea("inventada"), null);
  assert.equal(g.requestIdea(42), null);
  assert.equal(g.listPermissions().length, 1);
  assert.equal(g.listCompany().length, 0);
});

test("verlo juntos: el permiso lleva together:true, no crea REQUEST_COMPANY y sin pedirlo no aparece el campo", () => {
  const g = new GuideState();
  const s = approvedSession();
  assert.equal(g.requestPermission(s, "huellas@1", true)!.together, true);
  assert.equal(g.requestIdea("ajedrez", true)!.together, true);
  assert.equal("together" in g.requestPermission(s, "huellas@1")!, false);
  assert.equal(g.listCompany().length, 0);
});
