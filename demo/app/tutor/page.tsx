"use client";
// App del tutor. PIN temporal o passkey (WebAuthn, biometría del propio dispositivo). Bandeja de decisiones por
// versión, escena con marcas sobre la línea de tiempo, chat con Dii sobre el catálogo y avisos de la TV sin contexto.
// El token vive solo en estado React (y una ref para pagehide): nada de cookies ni storage.
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import "./tutor.css";

interface Mark { id: string; startSec: number; endSec: number; description: string }
interface Opinion { reviewer: string; markId: string; confirms: boolean; note: string }
interface Status { light: "verde" | "amarillo" | "rojo"; label: "Aprobada" | "Pendiente" | "Descartada"; reason: string }
interface VersionItem {
  id: string;
  title: string;
  edition: number;
  durationSec: number;
  reviewedSec: number;
  fileHash: string;
  marks: Mark[];
  opinions: Opinion[];
  status: Status;
}
interface Criterion { id: string; label: string; conversationPrompt?: string }
interface Candidate { source: string; sourceItemId: string; title: string; url: string; fetchedAt: string; reviewStatus: string; isExample: boolean }
interface Catalog { activeCriterionId: string; criteria: Criterion[]; versions: VersionItem[]; candidates: Candidate[] }
interface CompanyEvent { action: string; at: string | number; message: string }
interface PermissionReq { versionId: string; title: string; at: string | number; together?: boolean }
type Tab = "decisiones" | "chat" | "avisos";

const ART: Record<string, string> = { huellas: "/art/fossil.jpg", "dino-paseo": "/art/dino.jpg", "dibuja-dino": "/art/remote.jpg" };
const artFor = (id: string) => ART[id.split("@")[0]] ?? "/art/dino.jpg";
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const hora = (at: string | number) => {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? String(at) : d.toLocaleTimeString("es-CL", { hour: "2-digit", minute: "2-digit" });
};

// base64url ↔ ArrayBuffer para WebAuthn.
const b64uToBuf = (s: string) => {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "="));
  return Uint8Array.from(b, (c) => c.charCodeAt(0)).buffer;
};
const bufToB64u = (b: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export default function TutorPage() {
  const [token, setToken] = useState<string | null>(null);
  const tokenRef = useRef<string | null>(null);
  const [pin, setPin] = useState("");
  const [pinMsg, setPinMsg] = useState("");
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [msg, setMsg] = useState("");
  const [company, setCompany] = useState<CompanyEvent[]>([]);
  const [perms, setPerms] = useState<PermissionReq[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("decisiones");
  const [mobileDetail, setMobileDetail] = useState(false);
  const [preview, setPreview] = useState<{ versionId: string; url: string; startSec: number } | null>(null);
  const [chat, setChat] = useState<{ from: "me" | "dii"; text: string }[]>([]);
  const [draft, setDraft] = useState("");
  const [thinking, setThinking] = useState(false);
  const [passkeyOk, setPasskeyOk] = useState(false);
  const [hasPasskey, setHasPasskey] = useState(false);
  const [passkeyMsg, setPasskeyMsg] = useState("");
  const [seenCompany, setSeenCompany] = useState(0);
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    tokenRef.current = token;
  }, [token]);
  useEffect(() => {
    setPasskeyOk(typeof window !== "undefined" && !!window.PublicKeyCredential && window.isSecureContext);
    fetch("/api/passkey/login-options", { method: "POST" })
      .then((r) => setHasPasskey(r.ok))
      .catch(() => {});
  }, []);

  const auth = useCallback((t: string): Record<string, string> => ({ "x-tutor-token": t, "content-type": "application/json" }), []);

  const lockLocal = useCallback((why: string) => {
    setToken(null);
    tokenRef.current = null;
    setCatalog(null);
    setCompany([]);
    setPerms([]);
    setChat([]);
    setPreview((p) => {
      if (p) URL.revokeObjectURL(p.url);
      return null;
    });
    setPinMsg(why);
  }, []);

  const refresh = useCallback(
    async (t: string) => {
      const r = await fetch("/api/catalog", { headers: auth(t), cache: "no-store" });
      const j = await r.json();
      if (!j.tutor) return lockLocal("La sesión expiró. Vuelve a entrar.");
      setCatalog(j as Catalog);
    },
    [auth, lockLocal],
  );

  const start = async (t: string) => {
    setToken(t);
    tokenRef.current = t;
    await refresh(t);
  };

  async function unlock(e: FormEvent) {
    e.preventDefault();
    setPinMsg("");
    const r = await fetch("/api/catalog/unlock", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pin }) });
    const j = await r.json().catch(() => ({}));
    setPin("");
    if (r.ok && j.token) await start(j.token);
    else if (r.status === 429) setPinMsg(`Demasiados intentos. Espera ${j.retryAfterSec ?? 60} s y vuelve a probar.`);
    else setPinMsg(`PIN incorrecto. Te quedan ${j.remaining ?? "?"} intentos.`);
  }

  async function loginPasskey() {
    setPinMsg("");
    try {
      const o = await (await fetch("/api/passkey/login-options", { method: "POST" })).json();
      if (!o.challenge) return setPinMsg("Todavía no hay una llave de acceso en esta sesión. Entra con el PIN y regístrala.");
      const cred = (await navigator.credentials.get({
        publicKey: {
          challenge: b64uToBuf(o.challenge),
          rpId: o.rpId,
          allowCredentials: (o.allowCredentials ?? []).map((c: { id: string }) => ({ type: "public-key", id: b64uToBuf(c.id) })),
          userVerification: "required",
          timeout: o.timeout,
        },
      })) as PublicKeyCredential | null;
      if (!cred) return;
      const res = cred.response as AuthenticatorAssertionResponse;
      const r = await fetch("/api/passkey/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: cred.id,
          rawId: bufToB64u(cred.rawId),
          response: {
            clientDataJSON: bufToB64u(res.clientDataJSON),
            authenticatorData: bufToB64u(res.authenticatorData),
            signature: bufToB64u(res.signature),
          },
        }),
      });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.token) await start(j.token);
      else setPinMsg("No se pudo verificar la llave de acceso. Usa el PIN.");
    } catch {
      setPinMsg("Se canceló la llave de acceso. Puedes usar el PIN.");
    }
  }

  async function registerPasskey() {
    const t = tokenRef.current;
    if (!t) return;
    setPasskeyMsg("");
    try {
      const o = await (await fetch("/api/passkey/register-options", { method: "POST", headers: auth(t) })).json();
      const cred = (await navigator.credentials.create({
        publicKey: {
          challenge: b64uToBuf(o.challenge),
          rp: o.rp,
          user: { ...o.user, id: b64uToBuf(o.user.id) },
          pubKeyCredParams: o.pubKeyCredParams,
          timeout: o.timeout,
          attestation: "none",
          authenticatorSelection: o.authenticatorSelection,
          excludeCredentials: (o.excludeCredentials ?? []).map((c: { id: string }) => ({ type: "public-key", id: b64uToBuf(c.id) })),
        },
      })) as PublicKeyCredential | null;
      if (!cred) return;
      const res = cred.response as AuthenticatorAttestationResponse;
      const r = await fetch("/api/passkey/register", {
        method: "POST",
        headers: auth(t),
        body: JSON.stringify({
          id: cred.id,
          rawId: bufToB64u(cred.rawId),
          type: cred.type,
          response: { clientDataJSON: bufToB64u(res.clientDataJSON), attestationObject: bufToB64u(res.attestationObject) },
        }),
      });
      if (r.ok) {
        setHasPasskey(true);
        setPasskeyMsg("Listo. La próxima vez entra con tu huella o rostro.");
      } else setPasskeyMsg("Este dispositivo no es compatible. Sigue con el PIN.");
    } catch {
      setPasskeyMsg("Se canceló el registro.");
    }
  }

  async function lock() {
    const t = tokenRef.current;
    if (t) await fetch("/api/catalog/unlock", { method: "DELETE", headers: auth(t) }).catch(() => {});
    lockLocal("Vista bloqueada.");
  }

  useEffect(() => {
    const onHide = () => {
      const t = tokenRef.current;
      if (t) fetch("/api/catalog/unlock", { method: "DELETE", headers: { "x-tutor-token": t }, keepalive: true }).catch(() => {});
    };
    window.addEventListener("pagehide", onHide);
    return () => window.removeEventListener("pagehide", onHide);
  }, []);

  // Avisos de la TV: polling cada 2 s. Solo la frase fija, sin conversación.
  useEffect(() => {
    if (!token) return;
    let alive = true;
    const poll = async () => {
      try {
        const r = await fetch("/api/guide/company", { headers: auth(token), cache: "no-store" });
        const j = r.ok ? await r.json() : null;
        if (alive) setCompany(Array.isArray(j?.events) ? j.events : []);
      } catch {
        if (alive) setCompany([]);
      }
      try {
        const r = await fetch("/api/guide/permission", { headers: auth(token), cache: "no-store" });
        const j = r.ok ? await r.json() : null;
        if (alive) setPerms(Array.isArray(j?.requests) ? j.requests : []);
      } catch {
        if (alive) setPerms([]);
      }
      if (alive && tokenRef.current) refresh(tokenRef.current).catch(() => {});
    };
    poll();
    const id = setInterval(poll, 2000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [token, auth, refresh]);

  async function post(body: unknown) {
    const t = tokenRef.current;
    if (!t) return;
    setMsg("");
    const r = await fetch("/api/decision", { method: "POST", headers: auth(t), body: JSON.stringify(body) });
    if (r.status === 401) return lockLocal("La sesión expiró. Vuelve a entrar.");
    if (!r.ok) {
      const j = await r.json().catch(() => ({}));
      setMsg(`No se guardó el cambio: ${j.error ?? r.status}`);
    }
    await refresh(t);
    return r.ok;
  }

  async function attendCompany() {
    const t = tokenRef.current;
    if (!t) return;
    const r = await fetch("/api/guide/company", { method: "DELETE", headers: auth(t) });
    if (r.ok) { setCompany([]); setSeenCompany(0); }
    else setMsg(`No se pudo cerrar la invitación (${r.status}).`);
  }

  // Resuelve una solicitud de permiso: permitir aprueba la versión y la cierra; rechazar solo la cierra.
  async function resolvePermission(versionId: string, grant: boolean) {
    const t = tokenRef.current;
    if (!t) return;
    if (grant && !(await post({ versionId, verdict: "aprobada" }))) return;
    const r = await fetch("/api/guide/permission", { method: "DELETE", headers: auth(t), body: JSON.stringify({ versionId }) });
    if (r.ok) setPerms((p) => p.filter((x) => x.versionId !== versionId));
    else setMsg(`No se pudo cerrar la solicitud (${r.status}).`);
  }

  async function openPreview(v: VersionItem, startSec: number) {
    const t = tokenRef.current;
    if (!t) return;
    const r = await fetch("/api/preview", { method: "POST", headers: auth(t), body: JSON.stringify({ versionId: v.id }) });
    if (!r.ok) return setMsg(`No se abrió la escena (${r.status}).`);
    const url = URL.createObjectURL(await r.blob());
    setPreview((p) => {
      if (p) URL.revokeObjectURL(p.url);
      return { versionId: v.id, url, startSec };
    });
    if (videoRef.current && preview?.versionId === v.id) videoRef.current.currentTime = startSec;
  }

  async function ask(text: string) {
    const t = tokenRef.current;
    const q = text.trim();
    if (!t || !q) return;
    setDraft("");
    setChat((c) => [...c, { from: "me", text: q }]);
    setThinking(true);
    try {
      const r = await fetch("/api/chat", { method: "POST", headers: auth(t), body: JSON.stringify({ role: "tutor", text: q.slice(0, 1000) }) });
      const j = await r.json().catch(() => ({}));
      setChat((c) => [...c, { from: "dii", text: r.ok ? j.reply : "No pude responder ahora. Revisa la escena directamente." }]);
    } catch {
      setChat((c) => [...c, { from: "dii", text: "Sin conexión. Revisa la escena directamente." }]);
    } finally {
      setThinking(false);
    }
  }

  if (!token || !catalog) {
    return (
      <main className="tt-login">
        <div className="tt-login-card">
          <div className="tt-login-art" aria-hidden="true" />
          <div className="tt-brand">
            <span className="tt-mark" aria-hidden="true" /> diip <small>para tutores</small>
          </div>
          <h1>Revisa la escena antes de decir que sí</h1>
          {passkeyOk && hasPasskey ? (
            <button className="tt-btn tt-btn--primary tt-btn--block" onClick={loginPasskey}>
              <FingerIcon /> Entrar con huella o rostro
            </button>
          ) : null}
          <form onSubmit={unlock} className="tt-pin">
            <label htmlFor="pin">{passkeyOk && hasPasskey ? "O usa el PIN temporal" : "PIN temporal del ensayo"}</label>
            <div className="tt-pin-row">
              <input
                id="pin"
                value={pin}
                onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 8))}
                inputMode="numeric"
                autoComplete="one-time-code"
                autoFocus
                placeholder="••••"
              />
              <button type="submit" className="tt-btn tt-btn--accent" disabled={!pin}>
                Entrar
              </button>
            </div>
          </form>
          {pinMsg && <p role="status" className="tt-alert">{pinMsg}</p>}
          <p className="tt-fine">PIN de la demo: <strong>1234</strong></p>
          <p className="tt-fine">La huella o el rostro se verifican en tu dispositivo. Diip nunca los recibe.</p>
        </div>
      </main>
    );
  }

  const active = catalog.criteria.find((c) => c.id === catalog.activeCriterionId);
  const sel = catalog.versions.find((v) => v.id === selected) ?? catalog.versions.find((v) => v.status.light === "amarillo") ?? catalog.versions[0];
  const byLabel = (l: Status["label"]) => catalog.versions.filter((v) => v.status.label === l);
  const pending = byLabel("Pendiente");
  const approved = byLabel("Aprobada");
  const discarded = byLabel("Descartada");

  // Una solicitud por versión (la más reciente), con cuántas veces la pidió el niño.
  const asked = new Map<string, { req: PermissionReq; times: number }>();
  for (const p of perms) {
    const prev = asked.get(p.versionId);
    // «Verlo juntos» se conserva si cualquiera de los pedidos de esa versión lo pidió así.
    asked.set(p.versionId, { req: { ...p, together: p.together || prev?.req.together }, times: (prev?.times ?? 0) + 1 });
  }
  const waiting = company.length + asked.size;
  const isFull = (v: VersionItem) => v.durationSec > 0 && v.reviewedSec >= v.durationSec;
  const newCompany = Math.max(0, company.length - seenCompany);
  const avisos = newCompany + asked.size;

  const pick = (id: string) => {
    setSelected(id);
    setMobileDetail(true);
    setPreview((p) => (p && p.versionId !== id ? (URL.revokeObjectURL(p.url), null) : p));
  };

  const renderVersionRow = (v: VersionItem) => (
    <li key={v.id}>
      <button className={`tt-row${sel?.id === v.id ? " is-sel" : ""}`} onClick={() => pick(v.id)} aria-current={sel?.id === v.id}>
        <span className="tt-thumb" style={{ backgroundImage: `url(${artFor(v.id)})` }} aria-hidden="true" />
        <span className="tt-row-main">
          <b>
            {v.title} · ed. {v.edition}
          </b>
          <small>
            {v.marks.length ? `${v.marks.length} marca: ${v.marks[0].description.toLowerCase()}` : v.reviewedSec < v.durationSec ? "Edición nueva sin revisar" : "Sin marcas · revisada completa"}
          </small>
        </span>
        <span className={`tt-status tt-status--${v.status.light}`} data-testid={`estado-${v.id}`}>
          {v.status.label}
        </span>
      </button>
    </li>
  );

  const full = sel ? sel.durationSec > 0 && sel.reviewedSec >= sel.durationSec : false;

  return (
    <main className={`tt-app tab-${tab}${mobileDetail ? " show-detail" : ""}`}>
      <nav className="tt-side" aria-label="Secciones">
        <div className="tt-brand">
          <span className="tt-mark" aria-hidden="true" /> diip
        </div>
        <button className={`tt-nav${tab === "decisiones" ? " is-on" : ""}`} onClick={() => { setTab("decisiones"); setMobileDetail(false); }}>
          <InboxIcon /> Decisiones {pending.length ? <i>{pending.length}</i> : null}
        </button>
        <button className={`tt-nav${tab === "chat" ? " is-on" : ""}`} onClick={() => setTab("chat")}>
          <ChatIcon /> Hablar con Dii
        </button>
        <button className={`tt-nav${tab === "avisos" ? " is-on" : ""}`} onClick={() => { setTab("avisos"); setSeenCompany(company.length); }}>
          <BellIcon /> Avisos {avisos ? <i className="hot">{avisos}</i> : null}
        </button>
        <div className="tt-side-foot">
          {passkeyOk && !hasPasskey ? (
            <button className="tt-nav" onClick={registerPasskey}>
              <FingerIcon /> Huella o rostro
            </button>
          ) : null}
          {passkeyMsg ? <p className="tt-fine">{passkeyMsg}</p> : null}
          <button className="tt-nav" onClick={lock}>
            <LockIcon /> Bloquear
          </button>
        </div>
      </nav>

      <section className="tt-list" aria-label="Decisiones">
        <header>
          <h1>Decisiones</h1>
          <p>
            {pending.length} por decidir · {approved.length} permitidas
          </p>
        </header>
      <section aria-labelledby="pendiente" className={`tutor-inbox${waiting > 0 ? " tutor-inbox--on" : ""}`}>
        <h2 id="pendiente" className="tutor-h2 tutor-h2--first">
          {waiting > 0 ? `Tu hijo te pidió ${waiting === 1 ? "algo" : `${waiting} cosas`}` : "Nada pendiente"}
        </h2>
        <div aria-live="polite">
          {waiting === 0 && (
            <p className="d-muted">Cuando tu hijo pida compañía o un video que aún no aprobaste, aparece aquí.</p>
          )}

          {company.length > 0 && (
            <div className="tutor-ask tutor-ask--company">
              <div>
                <strong>Quiere que lo acompañes</strong>
                <p className="tutor-meta">
                  {hora(company[company.length - 1].at)}
                  {company.length > 1 ? ` · lo pidió ${company.length} veces` : ""}
                </p>
                <p className="tutor-say">{company[company.length - 1].message}</p>
              </div>
              <button onClick={attendCompany} className="d-btn d-btn--accent">Ya voy</button>
            </div>
          )}

          {[...asked.values()].map(({ req, times }) => {
            const v = catalog.versions.find((x) => x.id === req.versionId);
            const full = v ? isFull(v) : false;
            const already = v?.status.label === "Aprobada";
            return (
              <div key={req.versionId} className="tutor-ask">
                <div>
                  <strong>Pidió ver «{req.title}»</strong>
                  <p className="tutor-meta">
                    {hora(req.at)}
                    {times > 1 ? ` · lo pidió ${times} veces` : ""}
                    {v ? ` · ${v.status.label.toLowerCase()} hoy` : ""}
                  </p>
                  {!already && !full && (
                    <p className="tutor-hint">Antes de permitirlo, revisa la versión completa abajo.</p>
                  )}
                </div>
                <div className="d-row">
                  {already ? (
                    <button onClick={() => resolvePermission(req.versionId, false)} className="d-btn">Cerrar</button>
                  ) : (
                    <>
                      <button
                        onClick={() => resolvePermission(req.versionId, true)}
                        disabled={!full}
                        className="d-btn d-btn--success"
                      >
                        Permitir
                      </button>
                      <button onClick={() => resolvePermission(req.versionId, false)} className="d-btn">Ahora no</button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>
        {msg && <p role="alert" className="tt-alert">{msg}</p>}
        <h2>Por decidir</h2>
        <ul className="tt-rows">{pending.map(renderVersionRow)}</ul>
        <h2>En la TV</h2>
        <ul className="tt-rows">{approved.length ? approved.map(renderVersionRow) : <li className="tt-fine">Aún nada aprobado.</li>}</ul>
        <details>
          <summary>Descartadas ({discarded.length})</summary>
          <ul className="tt-rows">{discarded.map(renderVersionRow)}</ul>
        </details>
        <details>
          <summary>Criterio familiar · {active?.label}</summary>
        <div className="tt-criteria" role="group" aria-label="Criterio de la casa">
          {catalog.criteria.map((c) => (
            <button key={c.id} onClick={() => post({ activeCriterionId: c.id })} aria-pressed={c.id === catalog.activeCriterionId} className="tt-chip">
              <HomeIcon /> {c.label}
            </button>
          ))}
        </div>
        </details>
        <details>
          <summary>Herramientas de ensayo</summary>
          {catalog.versions.map((v) => (
            <button key={v.id} className="tt-chip" onClick={() => post({ simulateNewEdition: v.id })}>
              Simular nueva edición · {v.title} (ed. {v.edition})
            </button>
          ))}
        </details>
        {catalog.candidates.length > 0 ? (
          <details>
            <summary>Fichas importadas sin revisar</summary>
            <p className="tt-fine">Solo metadatos con procedencia. No llegan a la TV hasta tener una versión propia revisada.</p>
            <ul className="tt-rows">
              {catalog.candidates.map((c) => (
                <li key={`${c.source}|${c.sourceItemId}`} className="tt-cand">
                  <b>{c.title}</b>
                  <small>
                    {c.source} ·{" "}
                    <a href={c.url} target="_blank" rel="noopener noreferrer nofollow">
                      procedencia
                    </a>
                  </small>
                  <span className="tt-status tt-status--gris">Incompleta</span>
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </section>

      {sel ? (
        <section className="tt-detail" aria-label="Detalle de la versión">
          <button className="tt-back" onClick={() => setMobileDetail(false)}>
            ← Decisiones
          </button>
          <header className="tt-detail-head">
            <div>
              <h1>{sel.title}</h1>
              <p>
                Edición {sel.edition} · {mmss(sel.durationSec)} · revisada {mmss(sel.reviewedSec)} de {mmss(sel.durationSec)} · huella {sel.fileHash.replace(/^sha256:/, "").slice(0, 7)}
              </p>
            </div>
            <span className={`tt-status tt-status--${sel.status.light}`}>{sel.status.label}</span>
          </header>

          <div className="tt-scene">
            <div className="tt-player">
              {preview?.versionId === sel.id ? (
                <video
                  ref={videoRef}
                  key={preview.url}
                  src={preview.url}
                  controls
                  autoPlay
                  muted
                  onLoadedMetadata={(e) => {
                    e.currentTarget.currentTime = preview.startSec;
                  }}
                />
              ) : (
                <button className="tt-poster" style={{ backgroundImage: `url(${artFor(sel.id)})` }} onClick={() => openPreview(sel, 0)} aria-label="Ver versión completa">
                  <span className="tt-play">▶</span>
                </button>
              )}
              <div className="tt-timeline" aria-label="Línea de tiempo">
                <div className="tt-track">
                  {sel.marks.map((m) => (
                    <button
                      key={m.id}
                      className="tt-mark-seg"
                      style={{ left: `${(m.startSec / sel.durationSec) * 100}%`, width: `${Math.max(4, ((m.endSec - m.startSec) / sel.durationSec) * 100)}%` }}
                      onClick={() => openPreview(sel, Math.max(0, m.startSec - 3))}
                      aria-label={`Ir a ${mmss(m.startSec)}`}
                    />
                  ))}
                  <span className="tt-reviewed" style={{ width: `${(sel.reviewedSec / Math.max(1, sel.durationSec)) * 100}%` }} />
                </div>
                <div className="tt-ticks">
                  <span>0:00</span>
                  {sel.marks.map((m) => (
                    <span key={m.id} style={{ left: `${(m.startSec / sel.durationSec) * 100}%` }} className="tt-tick">
                      {mmss(m.startSec)}
                    </span>
                  ))}
                  <span>{mmss(sel.durationSec)}</span>
                </div>
              </div>
            </div>

            <div className="tt-facts">
              {sel.marks.length ? (
                sel.marks.map((m) => (
                  <button key={m.id} className="tt-markcard" onClick={() => openPreview(sel, Math.max(0, m.startSec - 3))}>
                    <span className="tt-flag">
                      <FlagIcon /> Marca · {mmss(m.startSec)}–{mmss(m.endSec)}
                    </span>
                    <b>{m.description}</b>
                    <small>Hecho observable, marcado por el equipo. Toca para ver 3 s antes.</small>
                  </button>
                ))
              ) : (
                <p className="tt-fine">{full ? "Sin marcas en esta edición." : "Nadie ha revisado esta edición todavía."}</p>
              )}
              {sel.opinions.length > 0 ? (
                <div className="tt-ops">
                  <h3>Cómo lo vivieron otras personas</h3>
                  <p className="tt-fine">Reacciones, no reglas. Tú decides.</p>
                  {sel.opinions.map((o, i) => (
                    <div key={i} className="tt-op">
                      <span>
                        {o.reviewer} <em>Ejemplo preparado</em>
                      </span>
                      «{o.note}»
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          </div>

          <div className="tt-decide">
            <h3>Tu decisión para esta edición</h3>
            <p className="tt-fine">
              Criterio activo: <b>{active?.label}</b>
            </p>
            <div className="tt-decide-row">
              {sel.status.label !== "Aprobada" && (
                <button onClick={() => asked.has(sel.id) ? resolvePermission(sel.id, true) : post({ versionId: sel.id, verdict: "aprobada" })} disabled={!full} className="tt-btn tt-btn--ok" aria-describedby={full ? undefined : "falta"}>
                  {sel.status.label === "Descartada" ? "Permitir igual" : "Permitir"}
                </button>
              )}
              {sel.status.label !== "Descartada" && (
                <button onClick={() => post({ versionId: sel.id, verdict: "descartada" })} className="tt-btn tt-btn--no">
                  {sel.status.label === "Aprobada" ? "Quitar de la TV" : "Evitar"}
                </button>
              )}
            </div>
            {!full ? (
              <p id="falta" className="tt-fine">
                Para permitir, primero hay que revisar la edición completa.
              </p>
            ) : null}
            {sel.status.label === "Descartada" && active?.conversationPrompt ? (
              <p className="tt-prompt">Para conversar en casa: «{active.conversationPrompt}»</p>
            ) : null}
          </div>
        </section>
      ) : null}

      <aside className="tt-aside" aria-label="Dii y avisos">
        <section className="tt-chat" aria-label="Hablar con Dii">
          <header>
            <span className="tt-dii" aria-hidden="true" />
            <div>
              <h2>Pregúntale a Dii</h2>
              <p className="tt-fine">Dii explica y sugiere. Solo tus botones cambian permisos. No ve el chat de la TV.</p>
            </div>
          </header>
          <div className="tt-thread" aria-live="polite">
            {chat.length === 0 ? (
              <div className="tt-suggest">
                {["¿Qué pasa en la escena de la araña?", "¿Qué falta revisar?", "¿Qué puede ver solo?"].map((s) => (
                  <button key={s} className="tt-chip" onClick={() => ask(s)}>
                    {s}
                  </button>
                ))}
              </div>
            ) : null}
            {chat.map((m, i) => (
              <p key={i} className={`tt-msg ${m.from}`}>
                {m.text}
              </p>
            ))}
            {thinking ? <p className="tt-msg dii tt-typing"><i /><i /><i /></p> : null}
          </div>
          <form
            className="tt-compose"
            onSubmit={(e) => {
              e.preventDefault();
              ask(draft);
            }}
          >
            <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Pregunta sobre un video…" aria-label="Pregunta para Dii" maxLength={1000} />
            <button className="tt-send" disabled={!draft.trim()} aria-label="Enviar">
              →
            </button>
          </form>
        </section>

        <section className="tt-avisos" aria-label="Avisos de la TV">
          <h2>Avisos de la TV</h2>
          {waiting > 0 && <button className="tt-chip" onClick={() => {
            setTab("decisiones");
            setMobileDetail(false);
            requestAnimationFrame(() => document.getElementById("pendiente")?.scrollIntoView());
          }}>Resolver solicitudes</button>}
          {company.length === 0 && perms.length === 0 ? <p className="tt-fine">Sin avisos.</p> : null}
          <ul aria-live="polite">
            {company.map((e, i) => (
              <li key={`c${i}`} className="tt-aviso hot">
                <PairIcon />
                <span>
                  <b>{e.message}</b>
                  <small>{hora(e.at)} · solo el aviso, sin la conversación</small>
                </span>
              </li>
            ))}
            {[...asked.values()].map(({ req: p }, i) => (
              <li key={`p${i}`} className="tt-aviso">
                <BellIcon />
                <span>
                  <b>Pide permiso para «{p.title}»{p.together ? " · quiere verlo contigo" : ""}</b>
                  <small>{hora(p.at)}</small>
                </span>
              </li>
            ))}
          </ul>
        </section>
      </aside>

      <nav className="tt-tabs" aria-label="Secciones">
        <button className={tab === "decisiones" ? "is-on" : ""} onClick={() => { setTab("decisiones"); setMobileDetail(false); }}>
          <InboxIcon />
          Decisiones
          {pending.length ? <i>{pending.length}</i> : null}
        </button>
        <button className={tab === "chat" ? "is-on" : ""} onClick={() => setTab("chat")}>
          <ChatIcon />
          Dii
        </button>
        <button className={tab === "avisos" ? "is-on" : ""} onClick={() => { setTab("avisos"); setSeenCompany(company.length); }}>
          <BellIcon />
          Avisos
          {avisos ? <i className="hot">{avisos}</i> : null}
        </button>
      </nav>
    </main>
  );
}

const S = ({ children }: { children: React.ReactNode }) => (
  <svg className="tt-i" viewBox="0 0 24 24" aria-hidden="true">
    {children}
  </svg>
);
const InboxIcon = () => <S><path d="M4 13h4l2 3h4l2-3h4M4 13l2.5-7h11L20 13v6H4z" /></S>;
const ChatIcon = () => <S><path d="M5 5h14v10H9l-4 4z" /></S>;
const BellIcon = () => <S><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20h4" /></S>;
const LockIcon = () => <S><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></S>;
const HomeIcon = () => <S><path d="M4 11 12 4l8 7M6 9.5V20h12V9.5" /></S>;
const FlagIcon = () => <S><path d="M6 21V4h10l-2 4 2 4H6" /></S>;
const PairIcon = () => <S><circle cx="8.5" cy="8" r="3" /><circle cx="16.5" cy="9" r="2.5" /><path d="M3 19c.6-3.3 2.8-5 5.5-5s4.9 1.7 5.5 5M14.5 14.3c.6-.2 1.3-.3 2-.3 2.3 0 4 1.4 4.5 4.5" /></S>;
const FingerIcon = () => <S><path d="M12 11v4M8.5 7.5A5 5 0 0 1 17 11v2M7 11a5 5 0 0 1 .4-2M7 15c0-1.3 0-2.6 0-4M9.5 19c.9-1.5 1.5-3.5 1.5-6M14.5 18.5c.4-1.4.5-2.6.5-4.5M17 15.5c0 .9-.1 1.6-.3 2.4" /></S>;
