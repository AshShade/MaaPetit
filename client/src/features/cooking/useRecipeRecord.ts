import { useEffect, useMemo } from 'react';
import { RECIPES, isZeroRareRecipe, type DishCategoryId } from '@/catalog/recipes';
import { explorable } from '@/records/cookingPlan';
import { isReading, lastRead } from '@/records/account';
import { markDishes, useCookingRecordStore } from '@/records/cooking/store';
import { collectedRecipeIds, wholeRecipeMarks } from '@/records/cooking';
import { loadBackpack, useBackpack, useIngredientStock } from '@/records/inventory/store';
import type { Marked } from '@/records/marks';
import {
  PROFICIENCY_LEVELS,
  hasIngredientsFor,
  getRecipeStatus,
  isCookableNow,
  proficiencyKey,
  type ProficiencyFilter,
  type UnlockStatus,
  uncookedReason,
} from '@/records/recipeStatus';

export function useRecipeRecord(open: boolean) {
  // 按账号的两份记录：料理的烹饪等级、每道菜的状态和图鉴收集，背包里的食材（切换账号时跟着换）
  const cuisineRecord = useCookingRecordStore(lastRead);
  const backpackState = useBackpack();
  const backpack = lastRead(backpackState);
  const owned = useMemo(() => collectedRecipeIds(cuisineRecord), [cuisineRecord]);
  /** 图鉴里收集了哪些；料理记录还没读到时谁也不知道 */
  const marked: Marked = cuisineRecord && owned;
  useEffect(() => {
    if (!open) return;
    void useCookingRecordStore.getState().load();
    void loadBackpack();
  }, [open]);
  const statusById = useMemo(
    () =>
      new Map(
        RECIPES.map((recipe) => [recipe.id, getRecipeStatus(recipe, cuisineRecord, owned.has(recipe.id))]),
      ),
    [cuisineRecord, owned],
  );
  // 「待确认」的菜不算未解锁：工具还不知道，图标照常亮着
  const isLocked = (recipeId: string) => statusById.get(recipeId)?.status === 'locked';
  // 只随库存重算：改状态、勾图鉴时不用把每道菜的槽位组合再试一遍
  const inventory = useIngredientStock();
  const cookableById = useMemo(
    () => new Map(RECIPES.map((recipe) => [recipe.id, hasIngredientsFor(recipe, inventory)])),
    [inventory],
  );
  const albumKnown = wholeRecipeMarks(cuisineRecord) !== null;
  const uncookedById = useMemo(
    () =>
      new Map(
        RECIPES.map((recipe) => [
          recipe.id,
          uncookedReason(statusById.get(recipe.id)!, owned.has(recipe.id), albumKnown),
        ]),
      ),
    [statusById, owned, albumKnown],
  );

  // 图鉴收集的勾选按单道菜写进当前账号的记录
  const markOwned = (ids: string[], collected: boolean) => void markDishes(ids, collected);

  const toggleOwned = (id: string) => markOwned([id], !owned.has(id));

  const setCategoryOwnedAll = (catId: DishCategoryId, selectAll: boolean) => {
    markOwned(RECIPES.filter((r) => r.category === catId).map((r) => r.id), selectAll);
  };

  const markZeroRareOwned = () => {
    markOwned(RECIPES.filter(isZeroRareRecipe).map((r) => r.id), true);
  };

  // 筛选芯片上的数量按全部菜谱统计，不随其他筛选变化
  const statusChipOptions = useMemo(() => {
    const infos = [...statusById.values()];
    /** 看料理记录的条件：还没读到时没有数字 */
    const recorded = (count: number) => (cuisineRecord ? count : undefined);
    const unlock = (['locked', 'unlocked', 'unknown'] as UnlockStatus[]).map((id) => ({
      id,
      count: recorded(infos.filter((info) => info.status === id).length),
    }));
    const proficiency = ([...PROFICIENCY_LEVELS, 'none'] as ProficiencyFilter[]).map((id) => ({
      id,
      count: recorded(infos.filter((info) => proficiencyKey(info) === id).length),
    }));
    const cookable = RECIPES.filter((r) =>
      isCookableNow(statusById.get(r.id)!, cookableById.get(r.id) ?? null),
    ).length;
    const uncollected = RECIPES.length - RECIPES.filter((r) => owned.has(r.id)).length;
    const uncooked = [...uncookedById.values()].filter((reason) => reason !== null).length;
    const explore = RECIPES.filter((r) =>
      explorable(statusById.get(r.id), r, albumKnown ? owned.has(r.id) : null),
    ).length;
    return { unlock, proficiency, cookable, uncollected: recorded(uncollected), uncooked: recorded(uncooked), explore: recorded(explore) };
  }, [cuisineRecord, statusById, cookableById, owned, uncookedById, albumKnown]);

  return {
    cuisineRecord, backpack, readingBackpack: isReading(backpackState), inventory, owned, marked, albumKnown, isLocked, statusById, cookableById, uncookedById,
    statusChipOptions, markOwned, toggleOwned, setCategoryOwnedAll, markZeroRareOwned,
  };
}
