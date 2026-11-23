import type { FixtureKind, FixtureZone } from "./fixtureTypes";

export type ChannelFunction =
  | "dimmer"
  | "pan"
  | "tilt"
  | "red"
  | "green"
  | "blue"
  | "strobe"
  | "gobo"
  | "colorWheel"
  | "other";

export interface FixtureChannel {
  channel: number; // relativo a la luminaria, 1..N
  fn: ChannelFunction;
  label: string;
  min?: number;
  max?: number;
}

// Una luminaria del patch. El patch pertenece a cada show/usuario:
// nada aqui es global ni fijo. Tipo, direccion, zona y orden se editan.
export interface Fixture {
  id: string;
  name: string;
  kind: FixtureKind;
  manufacturer: string;
  model: string;
  mode: string;
  dmxAddress: number; // direccion inicial 1-512
  channels: FixtureChannel[];
  zone: FixtureZone;
  order: number;
}

export interface MidiMapping {
  device: string; // ej. "AKAI APC MINI MK2"
  note: number;
  action: string; // ej. "scene:drop" | "blackout" | "tapTempo"
}
