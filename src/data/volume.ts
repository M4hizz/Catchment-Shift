export const LITRES_PER_CUBIC_METRE = 1000;

export function cubicMetresToLitres(volumeM3: number): number {
  return volumeM3 * LITRES_PER_CUBIC_METRE;
}

export function litresToCubicMetres(volumeLitres: number): number {
  return volumeLitres / LITRES_PER_CUBIC_METRE;
}

export function formatLitreCount(volumeM3: number, compact = false): string {
  const litres = cubicMetresToLitres(volumeM3);
  if (compact && Math.abs(litres) >= 10000) {
    const thousands = litres / 1000;
    const formattedThousands = new Intl.NumberFormat('en-CA', { maximumFractionDigits: 1 }).format(thousands);
    return `${formattedThousands}k`;
  }
  return Math.round(litres).toLocaleString('en-CA');
}

export function formatLitres(volumeM3: number, compact = false): string {
  return `${formatLitreCount(volumeM3, compact)} L`;
}
export function formatLitresRounded(volumeM3: number, incrementLitres: number): string {
  return `${formatLitreCountRounded(volumeM3, incrementLitres)} L`;
}

export function formatLitreCountRounded(volumeM3: number, incrementLitres: number): string {
  const litres = cubicMetresToLitres(volumeM3);
  const roundedLitres = Math.round(litres / incrementLitres) * incrementLitres;
  return roundedLitres.toLocaleString('en-CA');
}