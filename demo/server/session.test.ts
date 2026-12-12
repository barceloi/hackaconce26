import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { criteria, versions } from "../catalog/fixtures.ts";
import { LOCKOUT_MS, MAX_FAILED_ATTEMPTS, Session, TOKEN_TTL_MS } from "./session.ts";

const [evita, consulta] = criteria;
const here = path.dirname(fileURLToPath(import.meta.url));

test("las huellas de fixtures coinciden con los clips reales y pesan < 1 MB", () => {
  for (const v of versions) {
    const buf = readFileSync(path.resolve(here, "../private", v.privateFile));
    assert.ok(buf.length < 1_000_000, `${v.id} pesa ${buf.length}`);
    assert.equal(v.fileHash, `sha256:${createHash("sha256").update(buf).digest("hex")}`);
  }
});

test("PIN: incorrecto → error; correcto → token; revocar lo anula", () => {
  const s = new Session({ pin: "1234" });
  const bad = s.unlock("0000");
  assert.equal(bad.ok, false);
  assert.equal(s.isTutor("cualquiera"), false);
  const ok = s.unlock("1234");
  assert.ok(ok.ok);
  assert.equal(s.isTutor(ok.token), true);
  assert.equal(s.revoke(ok.token), true);
  assert.equal(s.isTutor(ok.token), false);
});

test("tras 5 fallos bloquea 60 s, incluso con el PIN correcto", () => {
  let t = 1_000_000;
  const s = new Session({ pin: "1234", now: () => t });
  for (let i = 0; i < MAX_FAILED_ATTEMPTS - 1; i++) assert.equal((s.unlock("9999") as { reason: string }).reason, "pin-incorrecto");
  assert.equal((s.unlock("9999") as { reason: string }).reason, "bloqueado");
  assert.equal(s.unlock("1234").ok, false);
  t += LOCKOUT_MS + 1;
  assert.equal(s.unlock("1234").ok, true);
});

test("el token caduca a los 15 min", () => {
  let t = 0;
  const s = new Session({ pin: "1234", now: () => t });
  const r = s.unlock("1234");
  assert.ok(r.ok);
  t += TOKEN_TTL_MS - 1;
  assert.equal(s.isTutor(r.token), true);
  t += 2;
  assert.equal(s.isTutor(r.token), false);
});

test("AC-009: misma versión, dos criterios, decisiones distintas; cambiar huella invalida", () => {
  const s = new Session({ pin: "1234" });
  assert.equal(s.activeCriterionId, evita.id);
  assert.equal(s.status("dino-paseo@1", evita.id)!.label, "Descartada");
  assert.equal(s.status("dino-paseo@1", consulta.id)!.label, "Pendiente");
  assert.ok(s.decide("dino-paseo@1", "aprobada", consulta.id).ok);
  assert.equal(s.status("dino-paseo@1", consulta.id)!.label, "Aprobada");
  assert.equal(s.status("dino-paseo@1", evita.id)!.label, "Descartada");
  assert.equal(s.playable("dino-paseo@1"), false); // criterio activo: evita
  assert.ok(s.setActiveCriterion(consulta.id));
  assert.equal(s.playable("dino-paseo@1"), true);
  s.simulateNewEdition("dino-paseo@1");
  assert.equal(s.status("dino-paseo@1")!.label, "Pendiente");
  assert.equal(s.playable("dino-paseo@1"), false);
});

test("sin revisión completa la decisión se rechaza con 409", () => {
  const s = new Session({ pin: "1234" });
  const r = s.decide("dino-paseo@2", "aprobada");
  assert.equal(r.ok, false);
  assert.equal((r as { code: number }).code, 409);
  assert.equal((s.decide("no-existe@1", "aprobada") as { code: number }).code, 404);
  assert.equal((s.decide("huellas@1", "quizas") as { code: number }).code, 400);
  assert.equal(s.setActiveCriterion("inventado"), false);
});

test("al arrancar no hay nada reproducible", () => {
  const s = new Session({ pin: "1234" });
  for (const c of criteria) {
    s.setActiveCriterion(c.id);
    for (const v of versions) assert.equal(s.playable(v.id), false);
  }
});

test("el token firmado lo valida otra instancia con el mismo PIN, no una con otro PIN ni uno alterado", () => {
  const a = new Session({ pin: "1234" });
  const b = new Session({ pin: "1234" });
  const otra = new Session({ pin: "9999" });
  const { token } = a.issueToken();
  assert.equal(b.isTutor(token), true, "otra instancia con el mismo PIN lo acepta");
  assert.equal(otra.isTutor(token), false, "otro PIN no lo acepta");
  const [exp, rnd, firma] = token.split(".");
  assert.equal(b.isTutor(`${Number(exp) + 999999}.${rnd}.${firma}`), false, "alterar la expiración invalida la firma");
  assert.equal(b.isTutor("basura"), false);
  assert.equal(b.isTutor(""), false);
});

test("estado portable: otra instancia con el mismo PIN ve lo aprobado; uno alterado o de otro PIN se rechaza", () => {
  const a = new Session({ pin: "1234" });
  const id = versions.find((v) => v.reviewedSec >= v.durationSec && v.marks.length === 0)!.id;
  assert.equal(a.decide(id, "aprobada").ok, true);
  const cookie = a.exportState();

  const b = new Session({ pin: "1234" });
  assert.equal(b.playable(id), false, "una instancia nueva no sabe nada");
  assert.equal(b.importState(cookie), true);
  assert.equal(b.playable(id), true, "tras cargar la cookie, la versión está aprobada");

  const otra = new Session({ pin: "9999" });
  assert.equal(otra.importState(cookie), false, "otro PIN: firma inválida");
  assert.equal(otra.playable(id), false);

  const [body, firma] = cookie.split(".");
  const falso = Buffer.from(JSON.stringify({ c: "casa-evita-aranas", d: [{ versionId: id, fileHash: "x", criterionId: "casa-evita-aranas", verdict: "aprobada", decidedAt: "" }], h: {}, e: 0 })).toString("base64url");
  assert.equal(new Session({ pin: "1234" }).importState(`${falso}.${firma}`), false, "cuerpo inventado con firma ajena");
  assert.equal(new Session({ pin: "1234" }).importState("basura"), false);
  assert.equal(new Session({ pin: "1234" }).importState(`${body}x.${firma}`), false);
});

test("resetState: una petición sin cookie no hereda lo aprobado por otra en la misma instancia", () => {
  const s = new Session({ pin: "1234" });
  const id = versions.find((v) => v.reviewedSec >= v.durationSec && v.marks.length === 0)!.id;
  s.decide(id, "aprobada");
  assert.equal(s.playable(id), true);
  s.resetState();
  assert.equal(s.playable(id), false);
});
