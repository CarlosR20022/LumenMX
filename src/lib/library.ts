// Creador automatico de libreria de fixtures - fase PDF (la foto viene despues).
// Flujo MA2/OFL: manual PDF -> extraer texto -> detectar la tabla DMX
// (canal + funcion + rango) -> perfil borrador -> el usuario lo verifica
// en vivo moviendo cada fader -> se guarda en la libreria y se puede
// agregar al patch. Nada se guarda como definitivo sin verificar.

export type ChannelAttribute =
  | "dimmer" | "strobe" | "color" | "red" | "green" | "blue" | "white"
  | "pan" | "tilt" | "gobo" | "zoom" | "iris" | "focus" | "speed"
  | "mode" | "control" | "other";

export interface LibraryChannel {
  channel: number; // 1..N dentro del modo, no la direccion DMX del patch
  name: string;
  attribute: ChannelAttribute;
  description: string;
}

export interface FixtureProfile {
  id: string;
  manufacturer: string;
  model: string;
  mode: string;
  channels: LibraryChannel[];
  source: "pdf" | "foto" | "manual";
  verified: boolean;
  createdAt: string;
}

const KEYWORDS: Array<[RegExp, ChannelAttribute, string]> = [
  [/dimmer|intensidad|intensity|brillo/i, "dimmer", "Dimmer"],
  [/estrobo|strobe|flash/i, "strobe", "Estrobo"],
  [/\brojo\b|\bred\b/i, "red", "Rojo"],
  [/\bverde\b|\bgreen\b/i, "green", "Verde"],
  [/\bazul\b|\bblue\b/i, "blue", "Azul"],
  [/\bblanco\b|\bwhite\b/i, "white", "Blanco"],
  [/color|colour/i, "color", "Color"],
  [/\bpan\b/i, "pan", "Pan"],
  [/\btilt\b/i, "tilt", "Tilt"],
  [/gobo/i, "gobo", "Gobo"],
  [/zoom/i, "zoom", "Zoom"],
  [/iris/i, "iris", "Iris"],
  [/foco|focus/i, "focus", "Foco"],
  [/velocidad|speed/i, "speed", "Velocidad"],
  [/modo|mode/i, "mode", "Modo"],
  [/control|reset|lamp|lampara/i, "control", "Control"],
];

function attributeOf(text: string): { attribute: ChannelAttribute; name: string } {
  for (const [re, attr, name] of KEYWORDS) if (re.test(text)) return { attribute: attr, name };
  return { attribute: "other", name: text.trim().slice(0, 40) || "Canal" };
}

// Detecta filas tipo: "CH1 Dimmer 0-255", "Canal 1 - Dimmer", "1. Dimmer",
// "Channel 2 Strobe" o tablas "1 | Dimmer | 0-255".
export function parseManualText(text: string): LibraryChannel[] {
  const channels: LibraryChannel[] = [];
  const seen = new Set<number>();
  const pushRow = (ch: number, rest: string) => {
    if (!ch || ch > 512 || seen.has(ch) || rest.trim().length < 2) return;
    if (/^(19|20)\d\d$/.test(rest.trim()) || /^\d{2,3}V$/.test(rest.trim())) return;
    const { attribute, name } = attributeOf(rest);
    channels.push({ channel: ch, name, attribute, description: rest.trim().slice(0, 120) });
    seen.add(ch);
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(/^(?:ch(?:annel)?|canal)\s*[-#:.]?\s*(\d{1,3})\b[\s\-:.|]*(.*)$/i)
      || line.match(/^(\d{1,3})\s*[\s\-:.|]+(.+)$/);
    if (m) pushRow(Number(m[1]), m[2] || "");
  }
  // Tablas que pdfjs entrega en una sola linea larga, tipo
  // "1 000-255 Dimmer 2 000-255 0-9 non strobe 10-255 strobe 3 ...":
  // se buscan todas las ocurrencias numero + rango 000-255 + funcion.
  if (!channels.length) {
    const re = /(\d{1,3})\s+0{3}-255\s+([A-Za-z][A-Za-z0-9 \-()]*?)(?=\s+\d{1,3}\s+0{3}-255|\s*$)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) pushRow(Number(m[1]), m[2]);
  }
  channels.sort((a, b) => a.channel - b.channel);
  // Si la tabla no se detecto por filas, busca "X canales / X CH" y
  // genera un borrador generico que el usuario corrige y verifica.
  if (!channels.length) {
    const count = text.match(/(\d{1,2})\s*(?:canales|channels|ch\b)/i);
    const n = count ? Number(count[1]) : 0;
    if (n >= 1 && n <= 512) {
      for (let i = 1; i <= n; i++) {
        channels.push({ channel: i, name: i === 1 ? "Dimmer" : `Canal ${i}`, attribute: i === 1 ? "dimmer" : "other", description: "Borrador: corrigelo segun el manual y verificalo en vivo." });
      }
    }
  }
  return channels;
}

export function guessKindFromProfile(p: FixtureProfile): string {
  if (/blinder/i.test(p.model)) return "blinder";
  if (/estrob/i.test(p.model)) return "strobe";
  const text = p.channels.map((c) => c.name).join(" ").toLowerCase();
  if (/pan|tilt/.test(text)) return "moving_head";
  if (/strobe|estrobo/.test(text) && p.channels.length <= 3) return "strobe";
  if (/red|green|blue|rojo|verde|azul/.test(text)) return "par";
  return "other";
}

export async function extractPdfText(file: File): Promise<string> {
  // pdfjs-dist sin worker (disableWorker) para no depender del bundler
  // para el worker en Tauri. Manuales de 2-20 paginas van bien asi.
  const pdfjs = await import("pdfjs-dist");
  const data = await file.arrayBuffer();
  const pdf = await pdfjs.getDocument({ data, disableWorker: true } as never).promise;
  let out = "";
  for (let page = 1; page <= pdf.numPages; page++) {
    const pg = await pdf.getPage(page);
    const content = await pg.getTextContent();
    // pdfjs no devuelve saltos de linea: se reconstruyen agrupando
    // los fragmentos por su coordenada Y (transform[5]). Sin esto,
    // toda la pagina queda en una sola linea y la tabla DMX no se
    // detecta fila por fila (eso le paso al manual de la blinder).
    const rows = new Map<number, string[]>();
    for (const it of content.items) {
      if (!("str" in it) || !it.str.trim()) continue;
      const y = Math.round((it as { transform: number[] }).transform?.[5] ?? 0);
      const arr = rows.get(y) ?? [];
      arr.push(it.str);
      rows.set(y, arr);
    }
    const lines = [...rows.entries()].sort((a, b) => b[0] - a[0]).map(([, parts]) => parts.join(" "));
    out += `\n--- pagina ${page} ---\n${lines.join("\n")}`;
  }
  return out;
}
