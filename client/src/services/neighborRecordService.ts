/**
 * 按账号的友邻记录：每位友邻的送礼偏好解锁了哪些。
 *
 * 存在应用数据目录 `config/neighbors/CN/<uid>.json`，还没有识别到游戏账号时用 `config/neighbors/default.json`，
 * 识别到的第一个账号会接手它。桌面端和局域网页面读写同一份。
 */
import type { GiftReaction } from '@/utils/neighborGifts';
import type { CuisineAccount } from './cuisineRecordService';
import { command, query } from './hostClient';

/**
 * 一条喜好在记录里怎么认：东西按游戏里的编号，名字会改，也会重名（「竹子」是两样东西）；标签没有编号，按它的名字。
 * 由 `giftKey` 给出，写成东西的名字编译不过
 */
export type GiftKey = `${number}` | `#${string}`;
/** 解锁了没有；没写的是不知道 */
export type FoundGifts = Partial<Record<GiftReaction, Readonly<Record<GiftKey, boolean>>>>;
/** 友邻编号 → 解锁了哪些；没有这位友邻是从没记过 */
export type NeighborsFound = Readonly<Record<string, FoundGifts>>;
/** 只改写到的，null 是改回不知道 */
export interface NeighborChanges {
  found?: Readonly<Record<string, Partial<Record<GiftReaction, Readonly<Record<GiftKey, boolean | null>>>>>>;
  /** 扫描没有读到 UID 时是 false：和记录对不上就一条也不存 */
  account_certain?: boolean;
}

export interface NeighborRecordView {
  account_key: string;
  /** 能换着看的账号 */
  accounts: CuisineAccount[];
  found: NeighborsFound;
}

/** 一个账号的记录；不写账号时是当前账号的 */
export function fetchNeighborRecord(accountKey: string | null = null): Promise<NeighborRecordView> {
  const account = accountKey ? `&accountKey=${encodeURIComponent(accountKey)}` : '';
  return query<NeighborRecordView>('get_account_record', `/account-record?record=neighbors${account}`, { record: 'neighbors', accountKey });
}

/** `accountKey` 是页面上显示的那个账号，扫描时是游戏里登录的账号 */
export function updateNeighborRecord(accountKey: string, changes: NeighborChanges): Promise<NeighborRecordView> {
  return command<NeighborRecordView>('update_account_record', '/account-record', { record: 'neighbors', accountKey, changes });
}
