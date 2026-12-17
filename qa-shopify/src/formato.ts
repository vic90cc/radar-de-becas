/** Formatea centavos de Shopify como moneda en español de México. */
export function dinero(centavos: number, moneda = 'MXN'): string {
  try {
    return new Intl.NumberFormat('es-MX', { style: 'currency', currency: moneda }).format(centavos / 100);
  } catch {
    return `$${(centavos / 100).toFixed(2)}`;
  }
}

export function fechaLarga(iso: string): string {
  return new Intl.DateTimeFormat('es-MX', { dateStyle: 'long', timeStyle: 'short' }).format(new Date(iso));
}
