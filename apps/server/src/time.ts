/** ISO timestamp in UTC truncated to whole seconds, so phone and server compare "equal to the second". */
export function toSecondIso(value: string | Date): string {
  const date = typeof value === 'string' ? new Date(value) : value;
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}
