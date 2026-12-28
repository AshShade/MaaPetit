/**
 * 愿望单「去哪几家买」：点了才查。每件想要的搜一次聚合站，记下谁的格连商店在卖，再由 `records/wishlist/wishShops` 挑出跑得最少的几家。
 * 店每天刷新，结果只在查的那一天有效。只查国服。
 */
import { create } from 'zustand';
import type { AggregatorItem, AggregatorListData } from '@/market/contract';
import { petitServerDayKey } from '@/stores/accountStateStore';
import { useAppStore } from '@/stores/appStore';
import { useNeighborRecord } from '@/records/neighbors/store';
import { useWishlistStore } from '@/records/wishlist/store';
import type { LivingItem } from '@/catalog/livingCatalog';
import { loggers } from '@/utils/logger';
import { giftsBought, type NeighborRecord } from '@/records/neighbors';
import { groupWishes, DAILY_PURCHASES, MAX_SHOP_WISHES } from '@/records/wishlist';
import { aggregatorFetch, aggregatorWindowKey } from '@/services/aggregatorService';
import { normalizeVisitStarCode } from '@/services/starVisitService';

const LISTINGS_PER_ITEM = 50;
/** 连着几件都查不了，就不再往下查 */
const MAX_FAILURES = 2;
const GONE = ['closed', 'fulfilled', 'sold_out', 'sold', 'completed'];

export interface ShopSearch {
  /** 哪一天的店：过了刷新时间就作废 */
  day: string;
  /** 查完的时间，毫秒 */
  at: number;
  /** 查过的物品，按图鉴的顺序 */
  items: ReadonlyMap<string, LivingItem>;
  /** 星空码 → 卖哪些 */
  offers: ReadonlyMap<string, ReadonlySet<string>>;
  /** 网络出错没查成的 */
  failed: readonly string[];
}

interface WishShops {
  /** 正在查第几件，一共几件；没在查时为 null */
  progress: { done: number; total: number } | null;
  search: ShopSearch | null;
  /** 点过「换一家」的 */
  skipped: ReadonlySet<string>;
  /** 不算买来送友邻的，还能买几件，和它是哪个账号、哪一天的 */
  quota: { account: string | null; day: string; left: number };
}

export const shopDay = () => aggregatorWindowKey('shop_items');

export const useWishShops = create<WishShops>(() => ({
  progress: null, search: null, skipped: new Set(), quota: { account: null, day: '', left: DAILY_PURCHASES },
}));

/** 今天买来送友邻的 */
const gifts = (sent: NeighborRecord['sent']) => giftsBought(sent, petitServerDayKey(Date.now(), useAppStore.getState().gameServer));
const pieces = (count: number) => Math.min(DAILY_PURCHASES, Math.max(0, Math.round(count)));

/** 一个账号今天还能买几件：减去它买来送友邻的，那些记在它的友邻记录里（`sent`），撤销送礼就加回来。换了一天就重新是全部 */
export const purchasesLeft = ({ quota }: Pick<WishShops, 'quota'>, account: string | null, sent: NeighborRecord['sent']): number =>
  pieces((quota.account === account && quota.day === shopDay() ? quota.left : DAILY_PURCHASES) - gifts(sent));

/** 愿望单那个账号，和它送过友邻什么。各页看的总是同一个账号（`records/account`），所以就是页面上的友邻记录；还没读到、读不出来时当作没有送过 */
const buyer = () => ({
  account: useWishlistStore.getState().record?.accountKey ?? null, sent: useNeighborRecord.getState().record?.sent ?? {},
});

/** 玩家在愿望单里填的：从这会儿起照它算 */
export function setPurchasesLeft(left: number): void {
  const { account, sent } = buyer();
  useWishShops.setState({ quota: { account, day: shopDay(), left: pieces(left) + gifts(sent) } });
}

export function skipShop(star: string): void {
  useWishShops.setState(({ skipped }) => ({ skipped: new Set([...skipped, star]) }));
}

/** 在一家买好了：从愿望单里减掉，今天还能买的也减掉 */
export function markBought(items: readonly { id: string; count: number }[]): void {
  const { record, change } = useWishlistStore.getState();
  const changes = items.flatMap(({ id, count }) => {
    const wish = record?.wishes[id];
    return wish ? [[id, wish.count > count ? { ...wish, count: wish.count - count } : null] as const] : [];
  });
  const { account, sent } = buyer();
  setPurchasesLeft(purchasesLeft(useWishShops.getState(), account, sent) - items.reduce((sum, { count }) => sum + count, 0));
  if (changes.length) void change(Object.fromEntries(changes));
}

/** 愿望单里要去格连商店买的，家具和服饰一起 */
export async function shopWishes(): Promise<Map<string, LivingItem>> {
  const [{ furnitureCatalog }, { clothingCatalog }] = await Promise.all([
    import('@/catalog/furnitureCatalog'), import('@/catalog/clothingCatalog'),
  ]);
  const { record } = useWishlistStore.getState();
  return new Map([furnitureCatalog, clothingCatalog]
    .flatMap((catalog) => (record ? groupWishes(catalog, record.wishes).glenn : []))
    .map(({ id, item }) => [id, item]));
}

const onSale = (listing: AggregatorItem) => !GONE.includes(String(listing.status ?? 'active').trim().toLowerCase());

/** 今天谁的店在卖这件东西 */
async function sellersOf(name: string, day: string): Promise<string[]> {
  const response = await aggregatorFetch<AggregatorListData>({ endpoint: 'shop_items', search: name, page: 1, limit: LISTINGS_PER_ITEM });
  if (response.stale || response.windowKey !== day) throw new Error('不是今天的数据');
  return (response.data.items ?? [])
    .filter((listing) => String(listing.item_name ?? '').trim() === name && onSale(listing))
    .map((listing) => normalizeVisitStarCode(listing.star_code || listing.starCode))
    .filter(Boolean);
}

let running = false;

export async function findShops(): Promise<void> {
  if (running) return;
  running = true;
  try {
    const items = new Map([...await shopWishes()].slice(0, MAX_SHOP_WISHES));
    const day = shopDay();
    const offers = new Map<string, Set<string>>();
    const failed: string[] = [];
    let failures = 0;
    let done = 0;
    useWishShops.setState({ progress: { done, total: items.size }, skipped: new Set() });
    for (const [id, { name }] of items) {
      try {
        if (failures >= MAX_FAILURES) failed.push(id);
        else {
          for (const star of await sellersOf(name, day)) offers.set(star, (offers.get(star) ?? new Set()).add(id));
          failures = 0;
        }
      } catch (error) {
        loggers.app.warn('查谁的店在卖失败:', error);
        failed.push(id);
        failures++;
      }
      useWishShops.setState({ progress: { done: ++done, total: items.size } });
    }
    useWishShops.setState({ search: { day, at: Date.now(), items, offers, failed } });
  } finally {
    running = false;
    useWishShops.setState({ progress: null });
  }
}
