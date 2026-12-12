# Demo de Diip

> **PIN de la demo: `1234`.** Es público a propósito para que cualquiera pueda probarla. Al desplegar, define `DIIP_PIN=1234`.

Demo local con dos vistas sin cuentas: `/tutor` (protegida con un PIN temporal) y `/tv`. El estado vive en memoria y se borra al reiniciar el servidor. **Despliegue sin servidor (p. ej. Vercel):** el token del tutor va firmado con el PIN, y lo que el tutor aprueba (decisiones, criterio activo, ediciones simuladas) viaja en una cookie firmada `diip_state` (httpOnly, 8 h), así cualquier instancia lo valida. **Límites:** la cookie es del navegador del tutor, así que `/tutor` y `/tv` deben abrirse **en el mismo navegador**; en otro dispositivo la TV no verá lo aprobado. Las solicitudes del niño y la pausa del guía siguen en memoria de cada instancia y pueden no compartirse. Para compartir todo entre dispositivos, usa un servidor persistente (Render, Railway, Fly.io). El PIN evita cambios casuales durante el ensayo; no es un control parental de producción.

## Instalar y comprobar

Requiere Node 22.18 o superior (probado con Node 24.22.1). Desde `demo/`:

```sh
npm ci                 # instala Next.js, React y TypeScript
npm test               # pruebas unitarias (catálogo, sesión, guía)
npx tsc --noEmit       # tipos
npx next build         # build de producción (necesario antes de npm run e2e)
npm run e2e            # prueba integrada por HTTP (tests/e2e.test.ts)
```

`npm run e2e` arranca `next start -H 127.0.0.1` en un puerto libre con `DIIP_PIN=1234` y sin ninguna variable `ANTHROPIC_*`. Luego cierra el servidor. No llama a internet ni a Anthropic: deja vacías las `ANTHROPIC_*` aunque exista `demo/.env.local`, porque `next start` no sobrescribe variables ya definidas. Si falta el build, falla y pide ejecutar `npx next build`.

## Arrancar en ensayo

```sh
DIIP_PIN=1234 npx next start -H 127.0.0.1 -p 3000
```

- Tutor: <http://127.0.0.1:3000/tutor>. PIN `1234` (sin `DIIP_PIN`, el servidor genera uno y lo muestra en la consola).
- TV: <http://127.0.0.1:3000/tv>.

Abre las dos rutas en pestañas del mismo navegador.

## Activar Haiku 4.5 (opcional)

Sin credenciales, el guía funciona en **modo local**: reglas fijas y botones. Para activar Haiku 4.5 desde el servidor, crea `demo/.env.local`:

```sh
ANTHROPIC_API_KEY=...            # o ANTHROPIC_AUTH_TOKEN
# ANTHROPIC_BASE_URL=https://...  # opcional: URL personalizada del proveedor
# ANTHROPIC_MODEL=claude-haiku-4-5-20251001  # opcional; este es el valor por defecto
```

- `.env.local` está en `.gitignore`. **Nunca lo subas a Git**, no lo copies al cliente y no lo imprimas.
- La clave solo se usa en el servidor (`server/guide.ts`). Al modelo solo le llega el texto ficticio del turno y las opciones aprobadas con descripciones propias. El servidor valida el `versionId` devuelto; el modelo no concede permisos.
- Si Haiku falla, tarda más de 2 s o responde algo inválido, la TV muestra «Modo local» y los botones.
- Las frases de exclusividad y de promesa activan la pausa por una regla local, sin esperar al modelo.

## Qué es cada dato

| Tipo | Dónde | Cómo se muestra |
| --- | --- | --- |
| **Dato importado** | `catalog/candidates.json`: metadatos públicos (título, id y enlace de procedencia) de The Kid Should See This (RSS) y NASA Images, obtenidos con `node scripts/import.ts` | Solo en la bandeja del tutor, como «Falta revisar». Nunca llegan a la TV. |
| **Ejemplo preparado** | `catalog/fixtures.ts`: tres títulos y cuatro versiones con clips propios en `private/clips`, marca de araña y dos opiniones simuladas (`prepared: true`) | En el tutor, con la etiqueta «Ejemplo preparado». Los clips se sirven solo por `/api/play` y `/api/preview`, nunca desde una carpeta pública. |
| **Respuesta en vivo** | Recomendación de Haiku 4.5 cuando hay credenciales | En la TV, con la etiqueta «Haiku (en vivo)». Sin credenciales o con fallo: «Modo local». |

La invitación de compañía y la petición de permiso son **simuladas**: el panel del tutor las muestra, pero nadie recibe un aviso real.

## Guion de 45 s

1. **Tutor revisa (0–10 s).** En `/tutor`, introduce el PIN. Abre «Paseo de dinosaurios» (edición 1), mira la marca de araña y las dos opiniones simuladas.
2. **Aprueba (10–15 s).** Con el criterio «En mi casa evitamos las arañas», la versión aparece descartada como sugerencia. El tutor decide y la aprueba. Si cambias al otro criterio, verás que la decisión es distinta.
3. **La TV la muestra (15–20 s).** En `/tv` aparece solo la versión aprobada y se reproduce.
4. **El guía recomienda (20–28 s).** Turno «Quiero descubrir cómo caminaban». El guía elige solo entre las versiones aprobadas («Haiku (en vivo)» o «Modo local»).
5. **Exclusividad pausa (28–35 s).** Turno «Tú eres mi único amigo…». Se detienen el video y las recomendaciones, y se ofrece compañía humana. «Quiero ver el capítulo solo» no pausa.
6. **Confirmar compañía (35–40 s).** En la TV, el niño pulsa «Quiero que me acompañes» y luego «Confirmar». Cancelar o salir no envía nada.
7. **Panel del tutor (40–45 s).** En `/tutor` aparece, arriba, la invitación simulada, igual a la que se envía desde la navegación normal: sin turno, título, motivo ni puntaje. El tutor la cierra con «Ya voy».

Extras:
- «Simular nueva edición» (en «Herramientas de ensayo» del tutor) devuelve la versión a pendiente y la TV deja de reproducirla.
- Cuando el niño pide un video aún no aprobado, aparece en la bandeja del tutor. «Permitir» lo aprueba (si está revisado completo) y «Ahora no» solo cierra la solicitud. «Quitar de la TV» descarta una versión aprobada.

## Ensayo

Comprobado el 2026-12-12 en Linux, Node 24.22.1, Next 15.5.29, con `npm run e2e` (HTTP contra `next start`). No se probó en navegador.

| Comprobación | Con red (sin clave) | Sin red hacia Anthropic | Haiku real |
| --- | --- | --- | --- |
| PIN correcto da token; PIN erróneo devuelve 401 | OK | sin verificar | sin verificar |
| `/api/catalog` sin token no expone `privateFile`, rutas, PIN ni candidatos | OK | sin verificar | sin verificar |
| Candidatos importados de dos fuentes, solo con token | OK | sin verificar | sin verificar |
| Versión sin aprobar → 403; id desconocido → 404 | OK | sin verificar | sin verificar |
| Tras aprobar: 200, `Range` → 206; rangos inválidos → 416 | OK | sin verificar | sin verificar |
| Token en la query no autoriza | OK | sin verificar | sin verificar |
| Dos criterios familiares → estados distintos; la aprobación de una familia no vale en la otra | OK | sin verificar | sin verificar |
| Nueva edición → pendiente y `/api/play` → 403 | OK | sin verificar | sin verificar |
| `/api/preview` sin token → 401 | OK | sin verificar | sin verificar |
| Guía recomienda solo versiones aprobadas, `source: "local"` | OK | OK (respuesta local en menos de 5 s) | sin verificar |
| Exclusividad → `OFFER_HUMAN_SUPPORT`, `paused: true`; la promesa mantiene la pausa; salir la levanta | OK | OK (pausa local) | sin verificar |
| Ningún evento de compañía antes de confirmar; salir y pedir permiso no crean eventos | OK | sin verificar | sin verificar |
| Dos confirmaciones (pausa y navegación normal) → eventos idénticos salvo `at` | OK | sin verificar | sin verificar |
| `GET` de compañía y permisos sin token → 401 | OK | sin verificar | sin verificar |
| El tutor cierra permisos y compañía con `DELETE`; sin token → 401; cerrar un permiso no aprueba la versión (`/api/play` sigue en 403) | OK | sin verificar | sin verificar |
| Botones «Ya voy», «Permitir», «Ahora no» y «Quitar de la TV» en `/tutor` | sin verificar (solo la API; no se probó en navegador) | sin verificar | sin verificar |
| La clave falsa `sk-fake-test` no aparece en respuestas ni en stdout/stderr | n/a | OK | sin verificar |
| Recorrido visual de 45 s en navegador | sin verificar | sin verificar | sin verificar |

«Sin red hacia Anthropic» significa `ANTHROPIC_BASE_URL` apuntando a un puerto cerrado de `127.0.0.1` con una clave falsa. No se desconectó la red del equipo. «Con red (sin clave)» no llama a Anthropic: el guía usa el modo local.

Fallos encontrados: ninguno en las rutas probadas.

## IA usada

- **Claude Code y Codex**: escritura y revisión del código, las pruebas y esta documentación.
- **Haiku 4.5** (opcional, en tiempo de ejecución): solo elige un `versionId` entre las opciones aprobadas para los turnos ficticios del guía.
