// Catalogo generico de tipos de luminaria. No es una lista cerrada:
// cualquier usuario puede usar "Otro" y luego crear su perfil en la
// libreria (OFL/GDTF o foto al manual). El patch de cada show guarda
// sus propios tipos, direcciones y posiciones.
export type FixtureKind =
  | "moving_head"
  | "par"
  | "wash"
  | "spot"
  | "blinder"
  | "strobe"
  | "laser"
  | "bar"
  | "smoke"
  | "other";

export interface FixtureKindInfo {
  kind: FixtureKind;
  label: string;
  defaultChannels: number;
  note: string;
}

export const FIXTURE_KINDS: FixtureKindInfo[] = [
  { kind: "moving_head", label: "Cabeza movil", defaultChannels: 12, note: "Pan, tilt, color, gobo, dimmer" },
  { kind: "par", label: "PAR LED", defaultChannels: 4, note: "Dimmer + RGB" },
  { kind: "wash", label: "Wash", defaultChannels: 6, note: "Color y zoom" },
  { kind: "spot", label: "Spot", defaultChannels: 8, note: "Haz, color, gobo" },
  { kind: "blinder", label: "Blinder", defaultChannels: 2, note: "Dimmer + estrobo" },
  { kind: "strobe", label: "Estrobo", defaultChannels: 3, note: "Velocidad e intensidad" },
  { kind: "laser", label: "Laser", defaultChannels: 6, note: "Patron, color, velocidad" },
  { kind: "bar", label: "Barra LED", defaultChannels: 8, note: "Pixeles / segmentos" },
  { kind: "smoke", label: "Maquina de humo", defaultChannels: 2, note: "Disparo y ventilador" },
  { kind: "other", label: "Otro / generico", defaultChannels: 1, note: "Se define en la libreria" },
];

export type FixtureZone = "top" | "bottom" | "left" | "right" | "front" | "back";

export const ZONE_LABELS: Record<FixtureZone, string> = {
  top: "Arriba / colgando",
  bottom: "Piso / escenario",
  left: "Izquierda",
  right: "Derecha",
  front: "Frente",
  back: "Fondo",
};

export interface PatchFixture {
  id: string;
  name: string;
  kind: FixtureKind;
  universe: number; // 1, 2 o 3. El canal absoluto es (universo-1)*512 + dmxAddress.
  dmxAddress: number;
  channels: number;
  zone: FixtureZone;
  order: number;
  x: number; // posicion en el panel 2D, 0-100 (% del ancho)
  y: number; // posicion en el panel 2D, 0-100 (% del alto)
}

// Plantilla SOLO de ejemplo. No es el patch por defecto del programa:
// el programa arranca con el patch vacio y el usuario carga esta
// plantilla solo si le sirve, o crea el suyo desde cero.
export function exampleHeadsTemplate(): PatchFixture[] {
  const top = [5, 6, 7, 8].map((n, i) => ({
    id: `ej-${n}`, name: `Cabeza ${n}`, kind: "moving_head" as FixtureKind,
    universe: 1, dmxAddress: 1 + i * 12, channels: 12, zone: "top" as FixtureZone, order: n,
    x: 20 + i * 20, y: 15,
  }));
  const bottom = [1, 2, 3, 4].map((n, i) => ({
    id: `ej-${n}`, name: `Cabeza ${n}`, kind: "moving_head" as FixtureKind,
    universe: 1, dmxAddress: 49 + i * 12, channels: 12, zone: "bottom" as FixtureZone, order: n,
    x: 20 + i * 20, y: 80,
  }));
  return [...top, ...bottom];
}
