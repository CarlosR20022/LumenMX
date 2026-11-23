/**
 * Universo DMX en memoria: 512 canales, valores 0-255.
 * Fase 0: solo logica en el frontend. En la Fase 1 el motor en Rust
 * leera este estado 40 veces por segundo y lo enviara por Art-Net,
 * sACN o USB-DMX.
 */
export class DmxUniverse {
  readonly channelCount = 512;
  private values = new Uint8Array(512);

  setChannel(channel: number, value: number): void {
    if (channel < 1 || channel > 512) return;
    this.values[channel - 1] = Math.max(0, Math.min(255, Math.round(value)));
  }

  getChannel(channel: number): number {
    if (channel < 1 || channel > 512) return 0;
    return this.values[channel - 1];
  }

  reset(): void {
    this.values.fill(0);
  }

  snapshot(): Uint8Array {
    return Uint8Array.from(this.values);
  }
}
