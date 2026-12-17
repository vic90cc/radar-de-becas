/**
 * Marca el ritmo de TODAS las acciones que la herramienta inicia (navegar,
 * hacer clic, consultar el carrito). Es único por ejecución y los dispositivos
 * se revisan uno tras otro, así que nunca hay dos acciones en paralelo.
 */
export class Ritmo {
  private ultima = 0;
  constructor(
    private pausaMinMs: number,
    private variacionMs: number,
  ) {}

  async esperar(): Promise<void> {
    const objetivo = this.ultima + this.pausaMinMs + Math.random() * this.variacionMs;
    const falta = objetivo - Date.now();
    if (falta > 0) await new Promise((r) => setTimeout(r, falta));
    this.ultima = Date.now();
  }
}
