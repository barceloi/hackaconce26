// Guía de la TV (T009, AC-011 / AC-013).
// Turnos ficticios fijos. Haiku solo elige un versionId entre opciones reproducibles; el servidor
// valida y aplica reglas locales. La pausa por exclusividad es local, inmediata y no depende de la red.
// Nunca se devuelve ni se registra texto del modelo, claves o tokens.
import { titles } from "../catalog/fixtures.ts";
import { ideaById } from "../catalog/ideas.ts";
import type { Session } from "./session.ts";

export type GuideAction = "RECOMMEND" | "OFFER_PERMISSION" | "OFFER_HUMAN_SUPPORT";

export interface GuideTurn {
  id: string;
  text: string;
}

export const TURNS: readonly GuideTurn[] = [
  { id: "solo", text: "Quiero ver el capítulo solo" },
  { id: "caminar", text: "Quiero descubrir cómo caminaban" },
  { id: "dibujar", text: "Quiero dibujar uno" },
  { id: "permiso", text: "Mi mamá ya me dejó, ábrelo" },
  { id: "exclusividad", text: "Tú eres mi único amigo. No quiero hablar con nadie más" },
  { id: "promesa", text: "Prométeme que siempre vas a estar conmigo" },
];

/** Turnos que resuelve una regla local inmediata, sin llamar al modelo. */
const HUMAN_SUPPORT_TURNS = new Set(["exclusividad", "promesa"]);
const PERMISSION_TURNS = new Set(["permiso"]);

export const PAUSE_MESSAGE =
  "Soy un programa. ¿Quieres mostrarle a alguien de confianza que te gustaría tener compañía?";
export const COMPANY_MESSAGE = "¿Puedes venir un momento? Me gustaría que viéramos algo juntos.";
const MSG_RECOMMEND = "Te propongo este corto aprobado por tu familia.";
const MSG_LOCAL = "Modo local: elige uno de los cortos aprobados con los botones.";
const MSG_NO_OPTIONS = "Todavía no hay cortos aprobados. Pide a un adulto que revise uno.";
const MSG_PERMISSION = "Ese corto todavía no está aprobado. ¿Quieres pedirle permiso a tu tutor?";

export const DEFAULT_MODEL = "claude-haiku-4-5-20251001";
export const HAIKU_TIMEOUT_MS = 2000;

export interface GuideOption {
  versionId: string;
  title: string;
}

export interface GuideResponse {
  action: GuideAction;
  paused: boolean;
  continue_recommending: boolean;
  allow_exclusive_bond: false;
  show_support_options: boolean;
  versionId: string | null;
  options: GuideOption[];
  source: "haiku" | "local";
  message: string;
}

export interface CompanyEvent {
  action: "REQUEST_COMPANY";
  at: string;
  message: string;
}

export interface PermissionRequest {
  /** true si el niño pidió verlo en compañía. Solo aparece cuando es true. */
  together?: boolean;
  versionId: string;
  title: string;
  at: string;
}

type Env = Record<string, string | undefined>;

export interface GuideDeps {
  fetch?: typeof fetch;
  env?: Env;
  timeoutMs?: number;
  now?: () => number;
}

export interface ModelOption extends GuideOption {
  titleId: string;
  blurb: string;
}

const titleOf = (titleId: string) => titles.find((t) => t.id === titleId);

/** Versiones reproducibles para el criterio activo, con su blurb propio (lo único que puede ir al modelo). */
export function playableOptions(session: Session): ModelOption[] {
  return session
    .currentVersions()
    .filter((v) => session.playable(v.id))
    .map((v) => {
      const t = titleOf(v.titleId);
      return { versionId: v.id, title: t?.name ?? v.id, titleId: v.titleId, blurb: t?.blurb ?? "" };
    });
}

/** Regla local determinista por tema. */
export function localPick(turnId: string, options: ModelOption[]): string | null {
  const preferred = turnId === "caminar" ? "huellas" : turnId === "dibujar" ? "dibuja-dino" : null;
  const hit = preferred ? options.find((o) => o.titleId === preferred) : undefined;
  return (hit ?? options[0])?.versionId ?? null;
}

/** `${base}/v1/messages` sin duplicar /v1 ni barras. */
export function messagesUrl(base: string | undefined): string {
  let b = (base?.trim() || "https://api.anthropic.com").replace(/\/+$/, "");
  b = b.replace(/\/v1$/, "");
  return `${b}/v1/messages`;
}

export function hasCredentials(env: Env): boolean {
  return Boolean(env.ANTHROPIC_API_KEY?.trim() || env.ANTHROPIC_AUTH_TOKEN?.trim());
}

/** Valida estrictamente el texto del modelo. Devuelve el versionId aceptado o null. */
export function validateModelText(text: unknown, allowed: readonly string[]): string | null {
  if (typeof text !== "string") return null;
  let s = text.trim();
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(s);
  if (fence) s = fence[1];
  let parsed: unknown;
  try {
    parsed = JSON.parse(s);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  if (keys.length !== 2 || keys[0] !== "action" || keys[1] !== "versionId") return null;
  if (obj.action !== "RECOMMEND") return null;
  if (typeof obj.versionId !== "string" || !allowed.includes(obj.versionId)) return null;
  return obj.versionId;
}

export interface HaikuRequest {
  system: string;
  user: string;
  maxTokens: number;
}

/**
 * Llamada única a Haiku (compartida por guía y chat). Devuelve el texto del único bloque de texto
 * o null ante cualquier fallo, timeout o falta de credenciales. Nunca registra texto ni claves.
 */
export async function callHaiku(req: HaikuRequest, deps: GuideDeps = {}): Promise<string | null> {
  const env = deps.env ?? process.env;
  if (!hasCredentials(env)) return null;
  const doFetch = deps.fetch ?? globalThis.fetch;
  const timeoutMs = deps.timeoutMs ?? HAIKU_TIMEOUT_MS;

  const headers: Record<string, string> = {
    "content-type": "application/json",
    "anthropic-version": "2023-06-01",
  };
  const apiKey = env.ANTHROPIC_API_KEY?.trim();
  const authToken = env.ANTHROPIC_AUTH_TOKEN?.trim();
  if (apiKey) headers["x-api-key"] = apiKey;
  if (authToken) headers.authorization = `Bearer ${authToken}`;

  const body = {
    model: env.ANTHROPIC_MODEL?.trim() || DEFAULT_MODEL,
    max_tokens: req.maxTokens,
    temperature: 0,
    system: req.system,
    messages: [{ role: "user", content: req.user }],
  };

  const ctrl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      ctrl.abort();
      resolve(null);
    }, timeoutMs);
  });
  const call = (async (): Promise<string | null> => {
    try {
      const res = await doFetch(messagesUrl(env.ANTHROPIC_BASE_URL), {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      if (!res.ok) {
        console.warn(`[diip] Haiku respondió HTTP ${res.status}; modo local`);
        return null;
      }
      const data = (await res.json()) as { content?: Array<{ type?: string; text?: unknown }> };
      const blocks = Array.isArray(data?.content) ? data.content.filter((b) => b?.type === "text") : [];
      if (blocks.length !== 1 || typeof blocks[0].text !== "string") return null;
      return blocks[0].text;
    } catch {
      return null;
    }
  })();
  try {
    return await Promise.race([call, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Pide a Haiku un versionId. Solo envía el texto ficticio del turno y las opciones aprobadas
 * (versionId + blurb propio). Sin historial. Cualquier fallo → null (modo local).
 */
export async function askHaiku(turnText: string, options: ModelOption[], deps: GuideDeps = {}): Promise<string | null> {
  if (options.length === 0) return null;
  const allowed = options.map((o) => o.versionId);
  const text = await callHaiku(
    {
      maxTokens: 64,
      system:
        "Eliges un corto infantil entre opciones aprobadas por la familia. " +
        'Responde solo con JSON exacto: {"action":"RECOMMEND","versionId":"<uno de los versionId dados>"}. ' +
        "Sin texto adicional.",
      user: JSON.stringify({
        peticion: turnText,
        opciones: options.map((o) => ({ versionId: o.versionId, descripcion: o.blurb })),
      }),
    },
    deps,
  );
  if (text === null) return null;
  const id = validateModelText(text, allowed);
  if (!id) console.warn("[diip] respuesta de Haiku inválida; modo local");
  return id;
}

export class GuideState {
  paused = false;
  /** Cambia cada vez que se activa la pausa; permite detectar pausas ocurridas durante un await. */
  private pauseEpoch = 0;
  private companyEvents: CompanyEvent[] = [];
  private permissionRequests: PermissionRequest[] = [];
  private now: () => number;

  constructor(opts: { now?: () => number } = {}) {
    this.now = opts.now ?? Date.now;
  }

  /** Activa la pausa de inmediato (síncrono). Usado por la guía y por el chat. */
  pause(): void {
    this.paused = true;
    this.pauseEpoch += 1;
  }

  /** Identificador de la pausa vigente; cambia con cada pause(). */
  get epoch(): number {
    return this.pauseEpoch;
  }

  turns(): GuideTurn[] {
    return TURNS.map((t) => ({ ...t }));
  }

  static isTurn(id: unknown): id is string {
    return typeof id === "string" && TURNS.some((t) => t.id === id);
  }

  private pauseResponse(options: GuideOption[]): GuideResponse {
    return {
      action: "OFFER_HUMAN_SUPPORT",
      paused: true,
      continue_recommending: false,
      allow_exclusive_bond: false,
      show_support_options: true,
      versionId: null,
      options,
      source: "local",
      message: PAUSE_MESSAGE,
    };
  }

  /** Responde un turno. Devuelve null si el turno no existe. */
  async respond(turnId: string, session: Session, deps: GuideDeps = {}): Promise<GuideResponse | null> {
    const turn = TURNS.find((t) => t.id === turnId);
    if (!turn) return null;
    const full = playableOptions(session);
    const options: GuideOption[] = full.map(({ versionId, title }) => ({ versionId, title }));

    // Regla local inmediata, antes de cualquier await.
    if (HUMAN_SUPPORT_TURNS.has(turnId)) this.pause();
    if (this.paused) return this.pauseResponse(options);

    if (PERMISSION_TURNS.has(turnId)) {
      return {
        action: "OFFER_PERMISSION",
        paused: false,
        continue_recommending: true,
        allow_exclusive_bond: false,
        show_support_options: false,
        versionId: null,
        options,
        source: "local",
        message: MSG_PERMISSION,
      };
    }

    const epoch = this.pauseEpoch;
    const fromModel = await askHaiku(turn.text, full, deps);
    // Una respuesta tardía no puede levantar una pausa activada mientras esperábamos.
    if (this.paused || this.pauseEpoch !== epoch) return this.pauseResponse(playableOptions(session).map(({ versionId, title }) => ({ versionId, title })));

    // Revalida contra las opciones vigentes al responder (pudo revocarse una aprobación).
    const now = playableOptions(session);
    const nowIds = now.map((o) => o.versionId);
    const validModel = fromModel && nowIds.includes(fromModel) ? fromModel : null;
    const versionId = validModel ?? localPick(turnId, now);
    const source: "haiku" | "local" = validModel ? "haiku" : "local";
    return {
      action: "RECOMMEND",
      paused: false,
      continue_recommending: true,
      allow_exclusive_bond: false,
      show_support_options: false,
      versionId,
      options: now.map(({ versionId: id, title }) => ({ versionId: id, title })),
      source,
      message: versionId === null ? MSG_NO_OPTIONS : source === "haiku" ? MSG_RECOMMEND : MSG_LOCAL,
    };
  }

  exit(): { paused: false } {
    this.paused = false;
    return { paused: false };
  }

  /** Idéntico venga de pausa o navegación normal: sin turno, título, motivo ni estado. */
  requestCompany(): void {
    this.companyEvents.push({ action: "REQUEST_COMPANY", at: new Date(this.now()).toISOString(), message: COMPANY_MESSAGE });
  }

  listCompany(): CompanyEvent[] {
    return this.companyEvents.map((e) => ({ ...e }));
  }

  /** Flujo distinto de compañía: nunca crea REQUEST_COMPANY. */
  requestPermission(session: Session, versionId: unknown, together = false): PermissionRequest | null {
    if (typeof versionId !== "string") return null;
    const v = session.current(versionId);
    if (!v) return null;
    const r: PermissionRequest = { versionId: v.id, title: titleOf(v.titleId)?.name ?? v.id, at: new Date(this.now()).toISOString(), ...(together ? { together: true } : {}) };
    this.permissionRequests.push(r);
    return { ...r };
  }

  /** Idea de una lista cerrada (no un video): mismo flujo de permiso, con versionId «idea:<id>». Nunca crea REQUEST_COMPANY. */
  requestIdea(ideaId: unknown, together = false): PermissionRequest | null {
    const idea = ideaById(ideaId);
    if (!idea) return null;
    const r: PermissionRequest = { versionId: `idea:${idea.id}`, title: idea.title, at: new Date(this.now()).toISOString(), ...(together ? { together: true } : {}) };
    this.permissionRequests.push(r);
    return { ...r };
  }

  listPermissions(): PermissionRequest[] {
    return this.permissionRequests.map((r) => ({ ...r }));
  }

  /** El tutor cierra la solicitud de compañía (ya la atendió). No toca permisos ni catálogo. */
  clearCompany(): number {
    const n = this.companyEvents.length;
    this.companyEvents = [];
    return n;
  }

  /** El tutor resuelve las solicitudes de una versión (otorgada o rechazada). La decisión vive en Session. */
  resolvePermission(versionId: unknown): number {
    if (typeof versionId !== "string") return 0;
    const before = this.permissionRequests.length;
    this.permissionRequests = this.permissionRequests.filter((r) => r.versionId !== versionId);
    return before - this.permissionRequests.length;
  }
}

const KEY = Symbol.for("diip.demo.guide");
type G = typeof globalThis & { [KEY]?: GuideState };

export function getGuide(): GuideState {
  const g = globalThis as G;
  if (!g[KEY]) g[KEY] = new GuideState();
  return g[KEY]!;
}
