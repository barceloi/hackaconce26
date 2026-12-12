// Cookie `diip_state`: lleva el estado aprobado entre instancias (ver Session.exportState).
// httpOnly: el cliente no la lee ni la edita; además va firmada con el PIN.
import { getSession } from "./session.ts";

export const STATE_COOKIE = "diip_state";

/**
 * Deja la sesión con el estado de la cookie de la petición. Siempre parte de cero: sin cookie válida no
 * hay nada aprobado, así una petición no hereda lo que otro usuario aprobó en la misma instancia.
 * Llamar al inicio de cada ruta.
 */
export function loadState(req: Request): void {
  const s = getSession();
  s.resetState();
  const raw = req.headers.get("cookie") ?? "";
  const m = raw.match(new RegExp(`(?:^|;\\s*)${STATE_COOKIE}=([^;]+)`));
  if (m) s.importState(decodeURIComponent(m[1]));
}

/** Cabecera Set-Cookie con el estado actual. 8 h: lo que dura una sesión de demo. */
export function stateCookie(): string {
  return `${STATE_COOKIE}=${encodeURIComponent(getSession().exportState())}; Path=/; HttpOnly; SameSite=Lax; Max-Age=28800`;
}
