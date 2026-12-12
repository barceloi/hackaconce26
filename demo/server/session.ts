// Estado de sesión de la demo: en memoria, por proceso, compartido entre rutas.
// Se borra al reiniciar. El PIN evita cambios casuales; no es control parental de producción.
import { createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { criteria, initialDecisions, versions } from "../catalog/fixtures.ts";
import {
  isFullyReviewed,
  isPlayable,
  versionStatus,
  type Decision,
  type FamilyCriterion,
  type Version,
  type VersionStatus,
} from "../catalog/types.ts";

export const MAX_FAILED_ATTEMPTS = 5;
export const LOCKOUT_MS = 60_000;
export const TOKEN_TTL_MS = 15 * 60_000;

export type UnlockResult =
  | { ok: true; token: string; expiresAt: number }
  | { ok: false; reason: "pin-incorrecto"; remaining: number }
  | { ok: false; reason: "bloqueado"; retryAfterSec: number };

export type DecideResult =
  | { ok: true; decision: Decision; status: VersionStatus }
  | { ok: false; code: 404 | 409 | 400; error: string };

export interface SessionOptions {
  pin?: string;
  now?: () => number;
}

export class Session {
  readonly pin: string;
  private now: () => number;
  activeCriterionId: string = criteria[0].id;
  /** Clave `${versionId}|${criterionId}` → decisión vigente. */
  private decisions = new Map<string, Decision>();
  /** Huella vigente en memoria por versión (permite simular una nueva edición). */
  private hashes = new Map<string, string>();
  /** Tokens revocados en esta instancia. Los tokens están firmados y no dependen de la memoria compartida. */
  private revoked = new Set<string>();
  private failed = 0;
  private lockedUntil = 0;
  private editionCounter = 0;

  constructor(opts: SessionOptions = {}) {
    this.pin = opts.pin ?? String(randomInt(0, 10_000)).padStart(4, "0");
    this.now = opts.now ?? Date.now;
    for (const v of versions) this.hashes.set(v.id, v.fileHash);
    for (const d of initialDecisions) this.decisions.set(`${d.versionId}|${d.criterionId}`, d);
  }

  // --- Autorización del tutor -------------------------------------------------
  unlock(pin: unknown): UnlockResult {
    const t = this.now();
    if (t < this.lockedUntil) {
      return { ok: false, reason: "bloqueado", retryAfterSec: Math.ceil((this.lockedUntil - t) / 1000) };
    }
    const given = Buffer.from(String(pin ?? ""));
    const expected = Buffer.from(this.pin);
    const match = given.length === expected.length && timingSafeEqual(given, expected);
    if (!match) {
      this.failed += 1;
      if (this.failed >= MAX_FAILED_ATTEMPTS) {
        this.failed = 0;
        this.lockedUntil = t + LOCKOUT_MS;
        return { ok: false, reason: "bloqueado", retryAfterSec: Math.ceil(LOCKOUT_MS / 1000) };
      }
      return { ok: false, reason: "pin-incorrecto", remaining: MAX_FAILED_ATTEMPTS - this.failed };
    }
    this.failed = 0;
    return { ok: true, ...this.issueToken() };
  }

  /**
   * Emite un token de tutor firmado (HMAC con el PIN): `<expira>.<aleatorio>.<firma>`.
   * Cualquier instancia que conozca el PIN lo valida sin compartir memoria. Esto evita que, en un
   * despliegue con varias instancias (p. ej. Vercel), el token emitido por una no lo reconozca otra.
   */
  issueToken(): { token: string; expiresAt: number } {
    const expiresAt = this.now() + TOKEN_TTL_MS;
    const body = `${expiresAt}.${randomBytes(12).toString("hex")}`;
    return { token: `${body}.${this.sign(body)}`, expiresAt };
  }

  private sign(body: string): string {
    return createHmac("sha256", `diip-tutor|${this.pin}`).update(body).digest("hex");
  }

  isTutor(token: string | null | undefined): boolean {
    if (!token || this.revoked.has(token)) return false;
    const i = token.lastIndexOf(".");
    if (i < 1) return false;
    const body = token.slice(0, i);
    const given = Buffer.from(token.slice(i + 1));
    const expected = Buffer.from(this.sign(body));
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return false;
    const exp = Number(body.split(".")[0]);
    return Number.isFinite(exp) && this.now() < exp;
  }

  /** Revoca en esta instancia. Con varias instancias, el token sigue valiendo en las otras hasta que caduque. */
  revoke(token: string | null | undefined): boolean {
    if (!token || !this.isTutor(token)) return false;
    this.revoked.add(token);
    return true;
  }

  // --- Estado portable (cookie firmada) -----------------------------------------
  // En despliegues sin servidor cada petición puede caer en otra instancia, y el estado en memoria no se
  // comparte. Lo que decide el tutor (decisiones, criterio activo, ediciones simuladas) viaja en una cookie
  // firmada con el PIN; cada instancia la carga antes de responder. La firma impide inventar aprobaciones.
  exportState(): string {
    const payload = {
      c: this.activeCriterionId,
      d: [...this.decisions.values()],
      h: Object.fromEntries(this.hashes),
      e: this.editionCounter,
    };
    const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
    return `${body}.${this.sign("estado|" + body)}`;
  }

  /** Vuelve al estado inicial (sin decisiones). Evita que una petición herede lo aprobado por otra. */
  resetState(): void {
    this.activeCriterionId = criteria[0].id;
    this.decisions = new Map(initialDecisions.map((d) => [`${d.versionId}|${d.criterionId}`, d]));
    this.hashes = new Map(versions.map((v) => [v.id, v.fileHash]));
    this.editionCounter = 0;
  }

  /** Carga el estado de una cookie firmada. Devuelve false (y no cambia nada) si falta o la firma no vale. */
  importState(cookie: string | null | undefined): boolean {
    if (!cookie) return false;
    const i = cookie.lastIndexOf(".");
    if (i < 1) return false;
    const body = cookie.slice(0, i);
    const given = Buffer.from(cookie.slice(i + 1));
    const expected = Buffer.from(this.sign("estado|" + body));
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return false;
    try {
      const p = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as {
        c: string;
        d: Decision[];
        h: Record<string, string>;
        e: number;
      };
      if (!criteria.some((x) => x.id === p.c) || !Array.isArray(p.d)) return false;
      const known = new Set(versions.map((v) => v.id));
      this.activeCriterionId = p.c;
      this.decisions = new Map(
        p.d.filter((d) => known.has(d.versionId)).map((d) => [`${d.versionId}|${d.criterionId}`, d]),
      );
      for (const [id, h] of Object.entries(p.h ?? {})) if (known.has(id) && typeof h === "string") this.hashes.set(id, h);
      this.editionCounter = Number.isFinite(p.e) ? p.e : this.editionCounter;
      return true;
    } catch {
      return false;
    }
  }

  // --- Catálogo y permisos ----------------------------------------------------
  activeCriterion(): FamilyCriterion {
    return criteria.find((c) => c.id === this.activeCriterionId) ?? criteria[0];
  }

  setActiveCriterion(id: string): boolean {
    if (!criteria.some((c) => c.id === id)) return false;
    this.activeCriterionId = id;
    return true;
  }

  /** Versión con la huella vigente en memoria. */
  current(versionId: string): Version | undefined {
    const v = versions.find((x) => x.id === versionId);
    return v ? { ...v, fileHash: this.hashes.get(v.id) ?? v.fileHash } : undefined;
  }

  currentVersions(): Version[] {
    return versions.map((v) => this.current(v.id)!);
  }

  decisionFor(versionId: string, criterionId: string = this.activeCriterionId): Decision | undefined {
    return this.decisions.get(`${versionId}|${criterionId}`);
  }

  allDecisions(): Decision[] {
    return [...this.decisions.values()];
  }

  status(versionId: string, criterionId: string = this.activeCriterionId): VersionStatus | undefined {
    const v = this.current(versionId);
    const c = criteria.find((x) => x.id === criterionId);
    if (!v || !c) return undefined;
    return versionStatus(v, c, this.decisionFor(versionId, criterionId));
  }

  playable(versionId: string): boolean {
    const v = this.current(versionId);
    if (!v) return false;
    const c = this.activeCriterion();
    return isPlayable(v, c, this.decisionFor(versionId, c.id));
  }

  decide(versionId: string, verdict: unknown, criterionId: string = this.activeCriterionId): DecideResult {
    const v = this.current(versionId);
    if (!v) return { ok: false, code: 404, error: "Versión desconocida" };
    if (!criteria.some((c) => c.id === criterionId)) return { ok: false, code: 400, error: "Criterio desconocido" };
    if (verdict !== "aprobada" && verdict !== "descartada") {
      return { ok: false, code: 400, error: "verdict debe ser 'aprobada' o 'descartada'" };
    }
    if (!isFullyReviewed(v)) return { ok: false, code: 409, error: "Falta revisar la versión completa" };
    const decision: Decision = {
      versionId,
      fileHash: v.fileHash,
      criterionId,
      verdict,
      decidedAt: new Date(this.now()).toISOString(),
    };
    this.decisions.set(`${versionId}|${criterionId}`, decision);
    return { ok: true, decision, status: this.status(versionId, criterionId)! };
  }

  /** Solo demo: cambia la huella vigente como si el archivo hubiera cambiado. Las aprobaciones previas dejan de valer. */
  simulateNewEdition(versionId: string): string | undefined {
    const base = versions.find((x) => x.id === versionId);
    if (!base) return undefined;
    this.editionCounter += 1;
    const hash = `${base.fileHash}-simulada-${this.editionCounter}`;
    this.hashes.set(versionId, hash);
    return hash;
  }
}

const KEY = Symbol.for("diip.demo.session");
type G = typeof globalThis & { [KEY]?: Session };

/** Singleton por proceso; sobrevive al hot reload de `next dev` y se comparte entre rutas. */
export function getSession(): Session {
  const g = globalThis as G;
  if (!g[KEY]) {
    const envPin = process.env.DIIP_PIN?.trim();
    g[KEY] = new Session({ pin: envPin || undefined });
    if (!envPin) console.log(`\n[diip] PIN temporal del tutor: ${g[KEY].pin}\n`);
    else console.log("[diip] PIN del tutor tomado de DIIP_PIN");
  }
  return g[KEY]!;
}

export const TUTOR_HEADER = "x-tutor-token";

export const tutorToken = (req: Request): string | null => req.headers.get(TUTOR_HEADER);
