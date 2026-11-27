// Perfil creado por Frijol a peticion de Carlos (2026-11-24), porque su
// blinder esta en modo A001. Orden de canales segun el manual que el
// subio (manualblinder.pdf) para el modo A001. Carlos mismo advirtio
// que ese manual podria no ser el oficial: si al probar un canal no
// hace lo que dice aqui, hay que corregirlo en modo Manual y volver a
// verificar en vivo. No se precarga ningun otro perfil.
import type { FixtureProfile } from "./library";

export const DEFAULT_LIBRARY: FixtureProfile[] = [
  {
    id: "lib-blinder200-a001",
    manufacturer: "",
    model: "Blinder 200 RGBW - A001",
    mode: "A001 (8CH)",
    source: "manual",
    verified: false,
    createdAt: "2026-11-24",
    channels: [
      { channel: 1, name: "Dimmer", attribute: "dimmer", description: "000-255 Dimmer" },
      { channel: 2, name: "Estrobo", attribute: "strobe", description: "000-255: 0-9 sin estrobo, 10-255 estrobo" },
      { channel: 3, name: "Modo", attribute: "mode", description: "000-255 Mode effect" },
      { channel: 4, name: "Velocidad", attribute: "speed", description: "000-255 Mode effect speed" },
      { channel: 5, name: "Rojo", attribute: "red", description: "000-255 Red dimmer" },
      { channel: 6, name: "Verde", attribute: "green", description: "000-255 Green dimmer" },
      { channel: 7, name: "Azul", attribute: "blue", description: "000-255 Blue dimmer" },
      { channel: 8, name: "Blanco", attribute: "white", description: "000-255 White dimmer" },
    ],
  },
];
