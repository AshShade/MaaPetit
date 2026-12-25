/** 友邻记录里的送礼偏好：解锁了几条、这一条解锁了没有 */
import type { FoundGifts, GiftKey, NeighborsFound } from '@/services/neighborRecordService';
import type { Gift, neighbors } from './handbookNeighbors';
import { GIFT_REACTIONS, type GiftReaction } from './neighborGifts';

type Neighbor = (typeof neighbors)[number];

/** 这一条在记录里怎么认 */
export const giftKey = ({ name, itemId }: Pick<Gift, 'name' | 'itemId'>): GiftKey => (itemId === undefined ? `#${name}` : `${itemId}`);

/** 这一条已经解锁、还没解锁，或者没记过 */
export type FoundState = 'found' | 'locked' | 'unknown';

export function foundState(found: FoundGifts | undefined, reaction: GiftReaction, gift: Pick<Gift, 'name' | 'itemId'>): FoundState {
  const known: boolean | undefined = found?.[reaction]?.[giftKey(gift)];
  return known === undefined ? 'unknown' : known ? 'found' : 'locked';
}

/** 点一下改成什么：没记过 → 已解锁 → 未解锁 → 没记过，点错了再点就能回去 */
export const NEXT_FOUND: Readonly<Record<FoundState, boolean | null>> = { unknown: true, found: false, locked: null };

/** 解锁过喜好的友邻，肯定已经结识 */
export const metByRecord = (found: NeighborsFound): string[] =>
  Object.keys(found).filter((id) => Object.values(found[id]).some((gifts) => Object.values(gifts).includes(true)));

/** 解锁了几条、一共几条；这位友邻没有记录时是 null，不能说成一条都没解锁 */
export function foundCount(neighbor: Neighbor, found: FoundGifts | undefined): { count: number; total: number } | null {
  if (!found) return null;
  const states = GIFT_REACTIONS.flatMap((reaction) => neighbor.gifts[reaction].map((gift) => foundState(found, reaction, gift)));
  return { count: states.filter((state) => state === 'found').length, total: states.length };
}
