import type { CityId } from '../data/scenario';

export type SimulatorTopMode = 'compare' | 'trace';

export interface EntryRouteOptions {
  readonly skipIntro: boolean;
  readonly cityId: CityId;
  readonly initialMode: SimulatorTopMode;
}

const DIRECT_SIMULATOR_PARAMS = ['sim', 'simulator', 'skipIntro', 'direct'] as const;

function isTruthyParam(value: string | null): boolean {
  if (value === null) return false;
  const normalized = value.trim().toLowerCase();
  return normalized === '' || normalized === '1' || normalized === 'true' || normalized === 'yes';
}

/**
 * Parses URL query parameters and hash so live demos can link directly into the simulator
 * (e.g. `?view=simulator`, `?sim=1`, `?skipIntro=1`, or `#simulator`) with optional `?city=` / `?mode=`.
 */
export function parseEntryRoute(loc: Pick<Location, 'search' | 'hash'>): EntryRouteOptions {
  const params = new URLSearchParams(loc.search || '');
  const viewParam = params.get('view')?.trim().toLowerCase();
  const modeParam = params.get('mode')?.trim().toLowerCase();
  const cityParam = params.get('city')?.trim().toLowerCase();
  const hash = (loc.hash || '').trim().toLowerCase();

  const hasDirectFlag =
    viewParam === 'simulator' ||
    viewParam === 'sim' ||
    hash === '#simulator' ||
    hash === '#sim' ||
    DIRECT_SIMULATOR_PARAMS.some((key) => isTruthyParam(params.get(key))) ||
    modeParam === 'compare' ||
    modeParam === 'trace';

  const cityId: CityId =
    cityParam === 'oakville'
      ? 'oakville'
      : cityParam === 'brampton'
        ? 'brampton'
        : hasDirectFlag
          ? 'brampton'
          : 'oakville';

  const initialMode: SimulatorTopMode = modeParam === 'trace' ? 'trace' : 'compare';

  return {
    skipIntro: hasDirectFlag,
    cityId,
    initialMode,
  };
}

export function buildSimulatorDirectUrl(
  loc: Pick<Location, 'pathname' | 'search'>,
  cityId: CityId = 'oakville',
): string {
  const params = new URLSearchParams(loc.search || '');
  params.set('view', 'simulator');
  params.set('city', cityId);
  return `${loc.pathname || '/'}?${params.toString()}`;
}
