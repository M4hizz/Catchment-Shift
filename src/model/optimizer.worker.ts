import { searchMixedRetrofit, type PlanSearchGoal } from './network';
import type { RainfallDataset } from '../data/rainfall';
import type { RoofId } from '../data/scenario';
import type { SiteConfig } from './network';

interface SearchRequest {
  readonly requestId: number;
  readonly sites: Record<RoofId, SiteConfig>;
  readonly dataset: RainfallDataset;
  readonly budgetUsd: number;
  readonly gardenAvailable: boolean;
  readonly goal: PlanSearchGoal;
  readonly targetM3: number | null;
}

const workerScope = self as unknown as {
  onmessage: ((event: MessageEvent<SearchRequest>) => void) | null;
  postMessage: (message: unknown) => void;
};

workerScope.onmessage = (event) => {
  const request = event.data;
  const result = searchMixedRetrofit(
    request.sites,
    request.dataset,
    request.budgetUsd,
    request.gardenAvailable,
    request.goal,
    request.targetM3,
    (testedCount) => workerScope.postMessage({ type: 'progress', requestId: request.requestId, testedCount }),
  );
  workerScope.postMessage({ type: 'result', requestId: request.requestId, result });
};
