/** 「礼物推荐」的选项，存在本机；点过「换一个」的只管当天 */
import { create } from 'zustand';
import type { GiftGoal } from '@/utils/giftPlan';
import { loggers } from '@/utils/logger';

const KEY = 'maapetit-gift-plan-v1';

interface GiftPlanOptions {
  goal: GiftGoal;
  /** 只剩一件的家具也送 */
  giveLast: boolean;
}

interface GiftPlanState extends GiftPlanOptions {
  /** 账号 → 游戏里的哪一天，友邻 id → 不要的东西 */
  skipped: Readonly<Record<string, { day: string; items: Readonly<Record<string, readonly string[]>> }>>;
  /** 送出去时背包里有什么（`stock`），和送掉、用掉了哪几样，编号 */
  spent: { stock: object | null; things: ReadonlySet<string> };
  choose: (options: Partial<GiftPlanOptions>) => void;
  spend: (stock: object, things: readonly string[]) => void;
  skip: (account: string, day: string, neighbor: string, item: string) => void;
}

const NOTHING: ReadonlySet<string> = new Set();

function read(): GiftPlanOptions {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<GiftPlanOptions> | null;
    return { goal: saved?.goal === 'visits' ? 'visits' : 'cost', giveLast: saved?.giveLast !== false };
  } catch {
    return { goal: 'cost', giveLast: true };
  }
}

export const useGiftPlanStore = create<GiftPlanState>((set, get) => ({
  ...read(),
  skipped: {},
  spent: { stock: null, things: NOTHING },
  choose: (options) => {
    set(options);
    const { goal, giveLast } = get();
    try {
      localStorage.setItem(KEY, JSON.stringify({ goal, giveLast }));
    } catch (error) {
      loggers.app.warn('保存礼物推荐的选项失败:', error);
    }
  },
  spend: (stock, things) => set((state) => ({ spent: { stock, things: new Set([...spentFrom(state, stock), ...things]) } })),
  skip: (account, day, neighbor, item) => set(({ skipped }) => {
    const items = skipped[account]?.day === day ? skipped[account].items : {};
    return { skipped: { ...skipped, [account]: { day, items: { ...items, [neighbor]: [...(items[neighbor] ?? []), item] } } } };
  }),
}));

/** 当天在这个账号里对这位友邻点过「换一个」的 */
export const skippedToday = ({ skipped }: Pick<GiftPlanState, 'skipped'>, account: string | null, day: string, neighbor: string): readonly string[] => {
  const today = account === null ? undefined : skipped[account];
  return today?.day === day ? today.items[neighbor] ?? [] : [];
};

/** 读到这份背包以后送掉、用掉的几样，里面还算着它们。背包重新读到就是另一份，已经减掉了 */
export const spentFrom = ({ spent }: Pick<GiftPlanState, 'spent'>, stock: object): ReadonlySet<string> => (spent.stock === stock ? spent.things : NOTHING);
