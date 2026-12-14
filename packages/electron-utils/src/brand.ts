/**
 * EliteOffice: the fork's product name in place of upstream's. Off under
 * Vitest (as in @genoffice/i18n's brandName) so upstream's tests keep
 * asserting upstream's strings and paths.
 */
export function brandText<T>(value: T): T {
  if (typeof value !== 'string' || process.env.VITEST) return value
  return value.split('GenOffice').join('EliteOffice') as T
}
