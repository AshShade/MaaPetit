import { sourceForServer } from '@/catalog/aggregatorSource';
import { aggregatorWindowKey } from '@/catalog/listing';
import { useAppStore } from '@/stores/appStore';

type MarketEndpoint = 'shop_items' | 'vegetable_prices';

export function marketWindow(endpoint: MarketEndpoint, now = Date.now()) {
  const source = sourceForServer(useAppStore.getState().gameServer);
  return source + ':' + aggregatorWindowKey(endpoint, now, source);
}

export function captureMarketBatch(endpoint: MarketEndpoint, checkedAt: number) {
  const source = sourceForServer(useAppStore.getState().gameServer);
  const windowKey = aggregatorWindowKey(endpoint, checkedAt, source);
  let changed = false;
  const release = useAppStore.subscribe(state => {
    if (sourceForServer(state.gameServer) !== source) changed = true;
  });
  return {
    source,
    release,
    current: () => !changed && aggregatorWindowKey(endpoint, Date.now(), source) === windowKey,
  };
}
