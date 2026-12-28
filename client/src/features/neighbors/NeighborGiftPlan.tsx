import { useMemo } from 'react';
import { GiftPlanPanel } from '@/features/neighbors/GiftPlanPanel';
import type { SearchMarket } from '@/components/items/ShopSearchButton';
import { useNeighborRecord } from '@/records/neighbors/store';
import { handbookName, neighborText } from '@/catalog/gameNames';
import { neighbors } from '@/catalog/handbookNeighbors';
import { useLivingEntries } from '@/catalog/livingLookup';
import { useGiftPeeks } from './useGiftPeeks';

interface Props {
  open: boolean;
  /** 已结识的友邻 */
  owned: ReadonlySet<string>;
  language: string;
  onJumpToRecipe?: (recipeId: string) => void;
  onSearchAggregator?: SearchMarket;
}

/** 「礼物推荐」页签：推荐的东西点开和详情里一样弹小卡 */
export function NeighborGiftPlan({ open, owned, language, onJumpToRecipe, onSearchAggregator }: Props) {
  const accountKey = useNeighborRecord((state) => state.accountKey);
  const living = useLivingEntries(open);
  const met = useMemo(() => neighbors.filter(({ id }) => owned.has(id)), [owned]);
  const { itemLabel, openGift, searchMarket, peeks } = useGiftPeeks({ living, language, onJumpToRecipe, onSearchAggregator });
  return (
    <>
      <GiftPlanPanel
        key={accountKey}
        met={met}
        living={living}
        neighborLabel={(item) => handbookName(item.names, language)}
        tagLabel={(text) => neighborText(text, language)}
        itemLabel={itemLabel}
        opener={openGift}
        onSearch={searchMarket}
      />
      {peeks}
    </>
  );
}
