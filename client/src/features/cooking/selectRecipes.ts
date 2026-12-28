import { matchesNeighborGift } from '@/catalog/cookingNeighborGifts';
import type { NeighborGiftFilter } from '@/catalog/neighborGifts';
import { recipeUsesItem } from '@/catalog/handbookCooking';
import { filterRecipes, type BuffFamilyId, type CookingApplianceId, type DishCategoryId, type DishQuality } from '@/catalog/recipes';
import { sortRecipes, type RecipeSortMode } from '@/catalog/recipeValue';
import { explorable } from '@/records/cookingPlan';
import { EMPTY_STATUS_FILTERS, matchesStatusFilters, type StatusFilters, unlockLevelKey, type UnlockLevelKey } from '@/records/recipeStatus';
import type { useRecipeRecord } from './useRecipeRecord';

interface RecipeFilters {
  query: string;
  exploreOnly: boolean;
  appliance: CookingApplianceId | 'all';
  category: DishCategoryId | 'all';
  buffFamily: BuffFamilyId | 'all';
  quality: DishQuality | 'all';
  zeroRareOnly: boolean;
  statusFilters: StatusFilters;
  levelFilter: UnlockLevelKey[];
  neighborGift: NeighborGiftFilter;
  sortBy: RecipeSortMode;
  itemId: string | null;
}

type RecordIndex = Pick<ReturnType<typeof useRecipeRecord>, 'cuisineRecord' | 'owned' | 'albumKnown' | 'statusById' | 'cookableById'>;

export function selectRecipes({
  query, exploreOnly, appliance, category, buffFamily, quality, zeroRareOnly,
  statusFilters, levelFilter, neighborGift, sortBy, itemId,
}: RecipeFilters, { cuisineRecord, owned, albumKnown, statusById, cookableById }: RecordIndex) {
  // 料理记录还没读到时，看它的条件一道菜也不筛掉
  const known = cuisineRecord !== null;
  const byStatus = known ? statusFilters : { ...EMPTY_STATUS_FILTERS, cookableOnly: statusFilters.cookableOnly };
  // 自由烹饪专属菜只认图鉴收集：没同步过万象收藏时是 null（不知道），不算可探索
  const collectedOrUnknown = (id: string): boolean | null => (albumKnown ? owned.has(id) : null);
  const base = filterRecipes({
    query,
    appliance,
    category,
    buffFamily,
    quality,
    zeroRareOnly,
  });
  return sortRecipes(base.filter(
    (recipe) =>
      matchesStatusFilters(
        byStatus,
        statusById.get(recipe.id)!,
        cookableById.get(recipe.id) ?? null,
        owned.has(recipe.id),
        albumKnown,
      ) &&
      (levelFilter.length === 0 || levelFilter.includes(unlockLevelKey(recipe))) &&
      matchesNeighborGift(neighborGift, recipe) &&
      (!exploreOnly || !known || explorable(statusById.get(recipe.id), recipe, collectedOrUnknown(recipe.id))) &&
      (!itemId || recipeUsesItem(recipe, itemId)),
  ), sortBy);
}
