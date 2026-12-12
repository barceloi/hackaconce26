"use client";
// Vista TV estilo streaming. Sin PIN ni token: solo muestra lo que GET /api/catalog devuelve como reproducible.
// Chat libre con guardas en /api/chat. La pausa por exclusividad se aplica primero en local (misma regla
// aproximada que el servidor) y ninguna respuesta posterior la levanta: solo «Salir de la pausa».
import { useCallback, useEffect, useRef, useState } from "react";
import "./tv.css";
import { isExclusivity } from "../../server/exclusivity.ts";
import { ideas, type Idea } from "../../catalog/ideas.ts";

type Item = {
  versionId: string;
  titleId: string;
  title: string;
  topics: string[];
  blurb: string;
  edition?: number | string;
  durationSec?: number;
};
type Action = "RECOMMEND" | "OFFER_PERMISSION" | "OFFER_HUMAN_SUPPORT";
type ChatReply = {
  action: Action;
  paused: boolean;
  versionId: string | null;
  source: "haiku" | "local";
  reply: string;
};
type Msg = { from: "kid" | "bot"; text: string; versionId?: string | null; action?: Action };

const PAUSE_MSG = "Soy un programa. ¿Quieres mostrarle a alguien de confianza que te gustaría tener compañía?";
const COMPANY_PHRASE = "¿Puedes venir un momento? Me gustaría que viéramos algo juntos.";
const UNAVAILABLE_MSG = "Este video ya no está disponible. Pide ayuda a tu tutor.";
const PENDING_VERSION = "dino-paseo@1";
const SUGGESTIONS = ["Quiero descubrir cómo caminaban", "Quiero dibujar uno", "Quiero ver el capítulo solo"];
// Renders 3D propios del pitch (docs/presentacion/diip-v2/fuentes.zip). Sin imágenes de personas.
const ART: Record<string, string> = {
  huellas: "/art/fossil.jpg",
  "dino-paseo": "/art/dino.jpg",
  "dibuja-dino": "/art/remote.jpg",
};
const artFor = (it: Item) => ART[it.titleId] ?? "/art/dino.jpg";

async function fetchWithTimeout(url: string, init: RequestInit = {}, ms = 4000): Promise<Response> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { cache: "no-store", ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(t);
  }
}
const postJson = (url: string, body?: unknown) =>
  fetchWithTimeout(url, {
    method: "POST",
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const mmss = (s?: number) => (s ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}` : "");

type Overlay = null | "confirm" | "sent" | "phrase";

export default function TvPage() {
  const [items, setItems] = useState<Item[] | null>(null);
  const [playing, setPlaying] = useState<Item | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [paused, setPaused] = useState(false);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [draft, setDraft] = useState("");
  const [thinking, setThinking] = useState(false);
  const [source, setSource] = useState<"haiku" | "local" | null>(null);
  const [permissionNote, setPermissionNote] = useState<string | null>(null);
  const [overlay, setOverlay] = useState<Overlay>(null);
  const [sentNote, setSentNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [clock, setClock] = useState("");
  const [speak, setSpeak] = useState(false);
  const [asked, setAsked] = useState<Record<string, boolean>>({});
  const [ideaNote, setIdeaNote] = useState("");
  const [together, setTogether] = useState(false);
  const [togetherNote, setTogetherNote] = useState("");
  const speakRef = useRef(false);
  speakRef.current = speak;
  const videoRef = useRef<HTMLVideoElement>(null);
  const threadRef = useRef<HTMLDivElement>(null);
  const playingRef = useRef<Item | null>(null);
  playingRef.current = playing;
  const pausedRef = useRef(false);
  pausedRef.current = paused;
  const sessionRef = useRef(0);
  const reqRef = useRef(0);

  useEffect(() => {
    const tick = () => setClock(new Date().toLocaleTimeString("es-CL", { hour: "2-digit", minute: "2-digit" }));
    tick();
    const id = setInterval(tick, 15000);
    return () => clearInterval(id);
  }, []);

  // Catálogo: polling cada 2 s. Si la versión en reproducción desaparece, se corta.
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const r = await fetchWithTimeout("/api/catalog");
        if (!r.ok) return;
        const data = (await r.json()) as { items?: Item[] };
        if (!alive) return;
        const list = Array.isArray(data.items) ? data.items : [];
        setItems(list);
        const cur = playingRef.current;
        if (cur && !list.some((i) => i.versionId === cur.versionId)) {
          const v = videoRef.current;
          if (v) {
            v.pause();
            v.removeAttribute("src");
            v.load();
          }
          setUnavailable(true);
        }
      } catch {
        // red caída: se mantiene la última lista conocida
      }
    };
    load();
    const id = setInterval(load, 2000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  // Estado de pausa del servidor al cargar (p. ej. recarga durante la pausa).
  useEffect(() => {
    fetchWithTimeout("/api/guide")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { paused?: boolean } | null) => {
        if (d?.paused) {
          setPaused(true);
          setGuideOpen(true);
          setMsgs([{ from: "bot", text: PAUSE_MSG, action: "OFFER_HUMAN_SUPPORT" }]);
        }
      })
      .catch(() => setSource("local"));
  }, []);

  useEffect(() => {
    threadRef.current?.scrollTo({ top: threadRef.current.scrollHeight, behavior: "smooth" });
  }, [msgs, thinking]);

  useEffect(() => {
    if (paused) videoRef.current?.pause();
  }, [paused]);

  // Dii habla en voz alta (salida). No hay micrófono ni reconocimiento de voz: el niño sigue escribiendo o tocando.
  const say = useCallback((text: string) => {
    if (!speakRef.current || typeof window === "undefined" || !("speechSynthesis" in window)) return;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "es-CL";
    u.rate = 0.95;
    u.pitch = 1.1;
    const voices = window.speechSynthesis.getVoices();
    const v = voices.find((x) => x.lang === "es-CL") ?? voices.find((x) => x.lang.startsWith("es"));
    if (v) u.voice = v;
    window.speechSynthesis.speak(u);
  }, []);

  const toggleSpeak = () => {
    const next = !speak;
    speakRef.current = next;
    setSpeak(next);
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
      if (next) say("Hola, soy Dii. Te hablo, pero no te escucho.");
    }
  };

  const askIdea = async (it: Idea) => {
    setIdeaNote("");
    try {
      const r = await postJson("/api/guide/permission", { ideaId: it.id, together });
      if (r.ok) {
        setAsked((a) => ({ ...a, [it.id]: true }));
        setIdeaNote(`Le pediste «${it.title}» a tu familia${together ? " para verlo juntos" : ""} (aviso simulado).`);
        say(`Le pedí ${it.title} a tu familia.`);
      } else setIdeaNote("No se pudo enviar. Pídelo en persona.");
    } catch {
      setIdeaNote("No se pudo enviar. Pídelo en persona.");
    }
  };

  // «Verlo juntos»: aviso simulado al tutor por el flujo de permisos. No es una petición de compañía ni abre el video.
  const askTogether = async (it: Item) => {
    setTogetherNote("");
    try {
      const r = await postJson("/api/guide/permission", { versionId: it.versionId, together: true });
      const msg = r.ok ? `Le pediste a tu familia verlo juntos: «${it.title}» (aviso simulado).` : "No se pudo enviar. Pídelo en persona.";
      setTogetherNote(msg);
      if (r.ok) say(`Le pedí a tu familia que lo vean juntos.`);
    } catch {
      setTogetherNote("No se pudo enviar. Pídelo en persona.");
    }
  };

  const enterPause = () => {
    pausedRef.current = true;
    setPaused(true);
  };

  const send = useCallback(async (raw: string) => {
    const text = raw.trim();
    if (!text) return;
    setDraft("");
    setPermissionNote(null);
    setGuideOpen(true);
    const session = sessionRef.current;
    const req = ++reqRef.current;
    setMsgs((m) => [...m, { from: "kid", text }]);
    // Regla local inmediata: la pausa no espera al modelo ni a la red.
    if (isExclusivity(text) || pausedRef.current) {
      enterPause();
      setMsgs((m) => [...m, { from: "bot", text: PAUSE_MSG, action: "OFFER_HUMAN_SUPPORT" }]);
      say(PAUSE_MSG);
    }
    setThinking(!pausedRef.current);
    let rep: ChatReply | null = null;
    try {
      const r = await postJson("/api/chat", { role: "child", text: text.slice(0, 280) });
      if (r.ok) rep = (await r.json()) as ChatReply;
    } catch {
      // sin red → modo local abajo
    }
    if (session !== sessionRef.current || req !== reqRef.current) return;
    setThinking(false);
    if (rep?.paused || rep?.action === "OFFER_HUMAN_SUPPORT" || pausedRef.current) {
      const already = pausedRef.current;
      enterPause();
      if (!already) setMsgs((m) => [...m, { from: "bot", text: PAUSE_MSG, action: "OFFER_HUMAN_SUPPORT" }]);
      return;
    }
    if (!rep) {
      setSource("local");
      setMsgs((m) => [...m, { from: "bot", text: "Modo local: no pude conectarme. Elige con las tarjetas de abajo." }]);
      return;
    }
    setSource(rep.source);
    setMsgs((m) => [...m, { from: "bot", text: rep.reply, versionId: rep.versionId, action: rep.action }]);
    say(rep.reply);
  }, [say]);

  const askPermission = async () => {
    try {
      const r = await postJson("/api/guide/permission", { versionId: PENDING_VERSION });
      setPermissionNote(r.ok ? "Le pediste permiso a tu familia. El video sigue bloqueado hasta que lo revisen." : "No se pudo enviar. Pídeselo en persona.");
    } catch {
      setPermissionNote("No se pudo enviar. Pídeselo en persona.");
    }
  };

  const exitPause = async () => {
    sessionRef.current += 1;
    pausedRef.current = false;
    setPaused(false);
    setMsgs([]);
    setOverlay(null);
    setGuideOpen(false);
    try {
      await postJson("/api/guide/exit");
    } catch {
      // la pausa local ya se borró
    }
  };

  const confirmCompany = async () => {
    setBusy(true);
    try {
      const r = await postJson("/api/guide/company");
      setSentNote(r.ok ? "Listo. Le avisamos a tu familia." : "No se pudo enviar. Muéstrale la frase a tu tutor en persona.");
    } catch {
      setSentNote("No se pudo enviar. Muéstrale la frase a tu tutor en persona.");
    } finally {
      setBusy(false);
      setOverlay("sent");
    }
  };

  const open = (it: Item) => {
    if (pausedRef.current) return;
    setUnavailable(false);
    setGuideOpen(false);
    setPlaying(it);
  };

  const closePlayer = () => {
    const v = videoRef.current;
    if (v) {
      v.pause();
      v.removeAttribute("src");
      v.load();
    }
    setPlaying(null);
    setUnavailable(false);
  };

  const goBack = useCallback(() => {
    if (overlay) return setOverlay(null);
    if (playingRef.current) return closePlayer();
    if (guideOpen && !pausedRef.current) return setGuideOpen(false);
  }, [overlay, guideOpen]);

  // Navegación espacial con flechas sobre [data-nav].
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing = target?.tagName === "INPUT";
      if (e.key === "Escape" || (e.key === "Backspace" && !typing)) {
        e.preventDefault();
        goBack();
        return;
      }
      const dirs: Record<string, [number, number]> = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
      const d = dirs[e.key];
      if (!d) return;
      if (typing && d[1] === 0) return;
      if (target?.tagName === "VIDEO" && d[1] === 0) return;
      const root = document.querySelector(".tv-overlay") ?? (guideOpen ? document.querySelector(".guide") : null) ?? document;
      const els = Array.from(root.querySelectorAll<HTMLElement>("[data-nav]")).filter((el) => el.offsetParent !== null);
      if (els.length === 0) return;
      e.preventDefault();
      const cur = document.activeElement as HTMLElement | null;
      if (!cur || !els.includes(cur)) return els[0].focus();
      const a = cur.getBoundingClientRect();
      const ax = a.left + a.width / 2;
      const ay = a.top + a.height / 2;
      let best: HTMLElement | null = null;
      let bestScore = Infinity;
      for (const el of els) {
        if (el === cur) continue;
        const b = el.getBoundingClientRect();
        const dx = b.left + b.width / 2 - ax;
        const dy = b.top + b.height / 2 - ay;
        const along = dx * d[0] + dy * d[1];
        if (along <= 1) continue;
        const score = along + (Math.abs(dx * d[1]) + Math.abs(dy * d[0])) * 2;
        if (score < bestScore) {
          bestScore = score;
          best = el;
        }
      }
      if (best) {
        best.focus();
        best.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [goBack, guideOpen]);

  const list = items ?? [];
  const lastRec = [...msgs].reverse().find((m) => m.action === "RECOMMEND" && m.versionId)?.versionId ?? null;
  const hero = (lastRec && list.find((i) => i.versionId === lastRec)) || list.find((i) => i.titleId === "huellas") || list[0] || null;
  const rows: { title: string; items: Item[] }[] = [
    { title: "Dinosaurios", items: list.filter((i) => i.topics.includes("dinosaurios")) },
    { title: "Para dibujar", items: list.filter((i) => i.topics.includes("dibujo")) },
  ].filter((r) => r.items.length > 0);
  const ideaGroups = Array.from(new Set(ideas.map((i) => i.group)));
  const sourceLabel = source === "haiku" ? "Guía conectado (Haiku 4.5)" : source === "local" ? "Modo local: elige con las tarjetas" : "Guía listo";

  return (
    <main className={`tv${guideOpen ? " guide-open" : ""}${paused ? " is-paused" : ""}`}>
      {hero && !playing ? (
        <div className="backdrop" aria-hidden="true" style={{ backgroundImage: `url(${artFor(hero)})` }} />
      ) : null}

      <header className="top">
        <div className="logo">
          <span className="logo-mark" aria-hidden="true" />
          diip
        </div>
        <div className="top-end">
          <button data-nav className="pill pill-company" onClick={() => setOverlay("confirm")}>
            <Icon name="pair" /> Quiero que me acompañes
          </button>
          <button data-nav className="pill pill-guide" onClick={() => setGuideOpen(true)} aria-expanded={guideOpen}>
            <span className="pill-av" aria-hidden="true" /> Habla con Dii
          </button>
          <span className="clock" suppressHydrationWarning>{clock}</span>
        </div>
      </header>

      {playing ? (
        <section className="player" aria-label="Reproductor">
          <div className="player-bar">
            <button data-nav className="pill" onClick={closePlayer}>
              <Icon name="back" /> Volver
            </button>
            <h2>{playing.title}</h2>
          </div>
          {unavailable ? (
            <p className="unavailable" role="alert">
              {UNAVAILABLE_MSG}
            </p>
          ) : null}
          <video ref={videoRef} data-nav controls autoPlay preload="metadata" src={unavailable ? undefined : `/api/play/${encodeURIComponent(playing.versionId)}`} />
        </section>
      ) : (
        <>
          {items === null ? (
            <p className="empty" role="status">Cargando videos…</p>
          ) : !hero ? (
            <section className="empty-hero">
              <h1>Todavía no hay videos aprobados</h1>
              <p>Tu familia revisa cada video antes de que aparezca aquí.</p>
              <button data-nav className="btn btn-play" onClick={() => setOverlay("confirm")}>
                Pedir ayuda
              </button>
            </section>
          ) : (
            <section className="hero" aria-label="Destacado">
              <div className="hero-meta">
                <span className="ok">
                  <Icon name="check" /> Aprobado en casa
                </span>
                {hero.edition ? <span>Edición {hero.edition}</span> : null}
                {hero.durationSec ? <span>{mmss(hero.durationSec)}</span> : null}
                {lastRec === hero.versionId ? <span className="rec">Recomendado por Dii</span> : null}
              </div>
              <h1>{hero.title}</h1>
              <p>{hero.blurb}</p>
              <div className="hero-actions">
                <button data-nav autoFocus className="btn btn-play" onClick={() => open(hero)} disabled={paused}>
                  <Icon name="play" /> Ver ahora
                </button>
                <button data-nav className="btn btn-ghost" onClick={() => askTogether(hero)} disabled={paused}>
                  <Icon name="pair" /> Verlo juntos
                </button>
                <button data-nav className="btn btn-ghost" onClick={() => setGuideOpen(true)}>
                  Pedir otro a Dii
                </button>
              </div>
              {togetherNote ? <p className="ideas-note" role="status">{togetherNote}</p> : null}
            </section>
          )}

          <section className="rows" aria-label="Videos aprobados">
            {rows.map((row, ri) => (
              <div className="row" key={row.title}>
                <h2>
                  {row.title} <span>{row.items.length} aprobados</span>
                </h2>
                <ul className="track">
                  {row.items.map((it) => (
                    <li key={it.versionId}>
                      <button data-nav className={`tile${lastRec === it.versionId ? " is-rec" : ""}`} onClick={() => open(it)} disabled={paused}>
                        <span className="art" style={{ backgroundImage: `url(${artFor(it)})` }}>
                          {lastRec === it.versionId ? <span className="badge">Recomendado</span> : null}
                        </span>
                        <span className="name">{it.title}</span>
                        <span className="sub">
                          {mmss(it.durationSec)} {it.edition ? `· Edición ${it.edition}` : ""}
                        </span>
                      </button>
                    </li>
                  ))}
                  {ri === rows.length - 1 ? (
                  <li>
                    <button data-nav className="tile tile-ask" onClick={() => setOverlay("confirm")}>
                      <span className="art ask">
                        <span className="plus">+</span>
                      </span>
                      <span className="name">¿Quieres otro?</span>
                      <span className="sub">Tu familia lo revisa primero</span>
                    </button>
                  </li>
                  ) : null}
                </ul>
              </div>
            ))}
          </section>

          <section className="ideas" aria-label="Ideas para pedirle a tu familia">
            <p className="ideas-lede">
              Toca lo que te gustaría ver o hacer. <b>Tu familia lo revisa primero</b>: todavía no se puede abrir.
            </p>
            <label className="together-toggle">
              <input type="checkbox" data-nav checked={together} onChange={(e) => setTogether(e.target.checked)} /> Quiero verlo juntos con alguien de mi familia
            </label>
            {ideaNote ? <p className="ideas-note" role="status">{ideaNote}</p> : null}
            {ideaGroups.map((g) => (
              <div className="row" key={g}>
                <h2>{g}</h2>
                <ul className="track">
                  {ideas
                    .filter((i) => i.group === g)
                    .map((it) => (
                      <li key={it.id}>
                        <button data-nav className={`tile tile-idea${asked[it.id] ? " is-asked" : ""}`} onClick={() => askIdea(it)} disabled={paused || asked[it.id]}>
                          <span className="art idea" style={{ backgroundImage: `linear-gradient(135deg, ${it.from}, ${it.to})` }}>
                            <span className="idea-emoji" aria-hidden="true">{it.emoji}</span>
                          </span>
                          <span className="name">{it.title}</span>
                          <span className="sub">{asked[it.id] ? "Pedido a tu familia" : "Pídelo a tu familia"}</span>
                        </button>
                      </li>
                    ))}
                </ul>
              </div>
            ))}
          </section>
        </>
      )}

      {paused ? (
        <div className="paused-flag" role="status">
          <Icon name="pause" /> Recomendaciones en pausa
        </div>
      ) : null}

      <div className="scrim" onClick={() => !paused && setGuideOpen(false)} aria-hidden="true" />

      <aside className="guide" aria-label="Dii, tu guía" aria-hidden={!guideOpen}>
        <div className="guide-head">
          <span className={`dii${paused ? " is-asleep" : ""}${thinking ? " is-thinking" : ""}`} aria-hidden="true" />
          <div>
            <h2>Dii, tu guía</h2>
            <p>Un programa con IA. No es una persona.</p>
          </div>
          <button data-nav className={`voice-toggle${speak ? " is-on" : ""}`} onClick={toggleSpeak} aria-pressed={speak}>
            {speak ? "🔊 Dii habla" : "🔇 Activar voz"}
          </button>
        </div>
        <p className="guard">Dii te habla, pero no te escucha. No hay micrófono.</p>
        <p className="guard">
          <Icon name="shield" /> Solo te propongo videos que tu familia ya aprobó.
        </p>

        <div className="thread" ref={threadRef} aria-live="polite">
          {msgs.length === 0 ? <p className="hint">Escribe lo que quieres ver, o toca una idea.</p> : null}
          {msgs.map((m, i) => {
            const rec = m.versionId ? list.find((x) => x.versionId === m.versionId) : null;
            return (
              <div key={i} className={`msg ${m.from}${m.action === "OFFER_HUMAN_SUPPORT" ? " is-pause" : ""}`}>
                {m.text}
                {rec && !paused ? (
                  <button data-nav className="pick" onClick={() => open(rec)}>
                    <span className="thumb" style={{ backgroundImage: `url(${artFor(rec)})` }} />
                    <span>
                      <b>{rec.title}</b>
                      <small>Aprobado en casa</small>
                    </span>
                    <span className="go">
                      <Icon name="play" />
                    </span>
                  </button>
                ) : null}
                {m.action === "OFFER_PERMISSION" && !paused ? (
                  <span className="perm">
                    <button data-nav className="btn btn-ghost btn-sm" onClick={askPermission}>
                      Pedir permiso
                    </button>
                    {permissionNote ? <small>{permissionNote}</small> : null}
                  </span>
                ) : null}
              </div>
            );
          })}
          {thinking ? <div className="msg bot typing" aria-label="Dii está pensando"><i /><i /><i /></div> : null}
        </div>

        {paused ? (
          <div className="pause-card">
            <h3>
              <Icon name="pause" /> Dii hizo una pausa
            </h3>
            <p>Hablar con alguien de confianza es mejor que hablar con un programa. Diip no avisa a nadie si tú no lo eliges.</p>
            <div className="pause-actions">
              <button data-nav autoFocus className="btn btn-play" onClick={() => setOverlay("confirm")}>
                <Icon name="pair" /> Quiero compañía
              </button>
              <button data-nav className="btn btn-ghost" onClick={() => setOverlay("phrase")}>
                Mostrar la frase en persona
              </button>
              <button data-nav className="btn btn-ghost" onClick={exitPause}>
                <Icon name="back" /> Salir de la pausa
              </button>
            </div>
          </div>
        ) : (
          <div className="composer-wrap">
            <div className="chips">
              {SUGGESTIONS.map((s) => (
                <button key={s} data-nav className="chip" onClick={() => send(s)}>
                  {s}
                </button>
              ))}
            </div>
            <form
              className="composer"
              onSubmit={(e) => {
                e.preventDefault();
                send(draft);
              }}
            >
              <input
                data-nav
                className="field"
                value={draft}
                maxLength={280}
                onChange={(e) => setDraft(e.target.value)}
                placeholder="Escribe lo que quieres ver…"
                aria-label="Mensaje para Dii"
                autoComplete="off"
              />
              <button data-nav className="send" aria-label="Enviar" disabled={!draft.trim()}>
                <Icon name="send" />
              </button>
            </form>
            <p className="foot-note">
              <i className={source === "local" ? "off" : ""} /> {sourceLabel}. No guardamos esta conversación.
            </p>
          </div>
        )}
      </aside>

      {overlay ? (
        <div className="tv-overlay" role="dialog" aria-modal="true" aria-label="Pedir compañía">
          <div className="tv-dialog">
            {overlay === "confirm" ? (
              <>
                <p className="dlg-kicker">Se enviará solo esta frase a tu tutor</p>
                <p className="tv-phrase">«{COMPANY_PHRASE}»</p>
                <div className="dlg-row">
                  <button data-nav autoFocus className="btn btn-play" disabled={busy} onClick={confirmCompany}>
                    Confirmar
                  </button>
                  <button data-nav className="btn btn-ghost" onClick={() => setOverlay("phrase")}>
                    Mostrar la frase en persona
                  </button>
                  <button data-nav className="btn btn-ghost" onClick={() => setOverlay(null)}>
                    Cancelar
                  </button>
                </div>
              </>
            ) : overlay === "sent" ? (
              <>
                <p className="tv-phrase small">{sentNote}</p>
                <div className="dlg-row">
                  <button data-nav autoFocus className="btn btn-ghost" onClick={() => setOverlay(null)}>
                    Volver
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="tv-phrase">{COMPANY_PHRASE}</p>
                <div className="dlg-row">
                  <button data-nav autoFocus className="btn btn-ghost" onClick={() => setOverlay(null)}>
                    Volver
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      ) : null}
    </main>
  );
}

function Icon({ name }: { name: "play" | "check" | "pair" | "pause" | "shield" | "back" | "send" }) {
  const p: Record<string, React.ReactNode> = {
    play: <path d="M7 4.5v15l12-7.5z" fill="currentColor" stroke="none" />,
    check: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="m8 12.3 2.7 2.7L16 9.7" />
      </>
    ),
    pair: (
      <>
        <circle cx="8.5" cy="8" r="3" />
        <circle cx="16.5" cy="9" r="2.5" />
        <path d="M3 19c.6-3.3 2.8-5 5.5-5s4.9 1.7 5.5 5M14.5 14.3c.6-.2 1.3-.3 2-.3 2.3 0 4 1.4 4.5 4.5" />
      </>
    ),
    pause: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M10 9v6M14 9v6" />
      </>
    ),
    shield: (
      <>
        <path d="M12 3 5 6v5.5c0 4.3 3 7.8 7 9.5 4-1.7 7-5.2 7-9.5V6z" />
        <path d="m9 12 2.2 2.2L15.5 10" />
      </>
    ),
    back: <path d="M15 5l-7 7 7 7" />,
    send: <path d="M5 12h13M13 6l6 6-6 6" />,
  };
  return (
    <svg className="i" viewBox="0 0 24 24" aria-hidden="true">
      {p[name]}
    </svg>
  );
}
