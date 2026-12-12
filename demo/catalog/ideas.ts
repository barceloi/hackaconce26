// Ideas que el niño puede pedirle a su familia. Lista cerrada y propia: no son videos ni se reproducen.
// Pulsar una idea crea una solicitud de permiso para el tutor; nunca abre contenido.
// Sin logos ni imágenes de terceros: los nombres de series son solo texto.
export interface Idea {
  id: string;
  title: string;
  emoji: string;
  /** Fila de la TV donde aparece. */
  group: "Muévete" | "Piensa y juega" | "Series que podrías querer" | "Descubre";
  /** Colores del degradado de la tarjeta. */
  from: string;
  to: string;
}

export const ideas: Idea[] = [
  { id: "judo", title: "Judo para principiantes", emoji: "🥋", group: "Muévete", from: "#ff8a8a", to: "#8398ee" },
  { id: "baile", title: "Baila y muévete", emoji: "💃", group: "Muévete", from: "#ffce35", to: "#ff8a8a" },
  { id: "yoga", title: "Yoga y estiramientos", emoji: "🧘", group: "Muévete", from: "#7fe3a6", to: "#92edee" },
  { id: "ajedrez", title: "Ajedrez desde cero", emoji: "♟️", group: "Piensa y juega", from: "#8398ee", to: "#030921" },
  { id: "mates", title: "Juegos de matemáticas", emoji: "➗", group: "Piensa y juega", from: "#92edee", to: "#8398ee" },
  { id: "experimentos", title: "Experimentos fáciles", emoji: "🔬", group: "Piensa y juega", from: "#7fe3a6", to: "#8398ee" },
  { id: "pawpatrol", title: "Paw Patrol", emoji: "🐾", group: "Series que podrías querer", from: "#1e88e5", to: "#030921" },
  { id: "bluey", title: "Bluey", emoji: "🐕", group: "Series que podrías querer", from: "#92edee", to: "#ffce35" },
  { id: "animales", title: "Animales del mundo", emoji: "🦒", group: "Descubre", from: "#ffce35", to: "#7fe3a6" },
  { id: "espacio", title: "Espacio y planetas", emoji: "🪐", group: "Descubre", from: "#8398ee", to: "#01061b" },
];

export const ideaById = (id: unknown): Idea | undefined => (typeof id === "string" ? ideas.find((i) => i.id === id) : undefined);
