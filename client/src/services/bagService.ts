/** 「扫描背包」：读游戏背包的各个页签，把件数存进当前账号的背包，在图鉴里显示并标成已收集；其中的食材更新料理「库存」 */
import { create } from 'zustand';
import { invoke } from '@tauri-apps/api/core';
import i18n from '@/i18n';
import { loadLivingCatalogs, markCollected } from '@/utils/albumProgress';
import { apiGet } from '@/utils/backendApi';
import {
  BAG_SECTIONS, bagEntry, bagShelves, collectedInBag, countBag, materialShelf, type BagResults, type BagSectionId, type BagShelves,
} from '@/utils/bagLiving';
import { starSlots } from '@/utils/cuisineInventory';
import { loggers } from '@/utils/logger';
import { isTauri } from '@/utils/paths';
import { randomUUID } from '@/utils/randomUUID';
import { queueWrite } from './accountWrites';
import { editBackpack, fetchBackpack, saveBackpackScan, type BackpackView } from './backpackService';
import type { CuisineInventory, EnteredCounts } from './cuisineRecordService';
import { watchJournal } from './hostClient';

const INSTANCE_ID = 'maapetit-bag-scan';

interface BagReport {
  status?: 'running' | 'succeeded' | 'failed' | 'stopped';
  lines?: unknown;
  /** 扫描的是哪个账号的背包，扫描开始时就定下 */
  account?: string | null;
  results?: BagResults | null;
}

interface BagState {
  busy: boolean;
  stopping: boolean;
  sections: BagSectionId[];
  lines: string[];
  /** shelves 和 ingredients 是哪个账号的；还没读到时为 null */
  account: string | null;
  shelves: BagShelves;
  /** 其中的食材，按星级分开的数量 */
  ingredients: CuisineInventory | null;
  /** 识别到账号以前记下的还单独留着，没有并进这个账号 */
  beforeAccount: boolean;
  /** 存过的件数读不出来 */
  loadFailed: boolean;
}

export const useBag = create<BagState>(() => ({
  busy: false,
  stopping: false,
  sections: ['furniture'],
  lines: [],
  account: null,
  shelves: {},
  ingredients: null,
  beforeAccount: false,
  loadFailed: false,
}));

let cancellation: AbortController | null = null;
let unwatch: (() => void) | null = null;
/** 读和存按发出的先后编号，只用最后发出的那次的结果 */
let requests = 0;

function show(request: number, { selected_key: account, sections, ingredients, before_account: beforeAccount = false }: BackpackView): void {
  if (request === requests) useBag.setState({ account, shelves: bagShelves(sections, ingredients), ingredients, beforeAccount, loadFailed: false });
}

/** 读出当前账号存过的件数；之后别处存了新的会自动重读 */
export async function loadBagShelves(): Promise<void> {
  unwatch ??= watchJournal('cuisine-record-changed', () => void loadBagShelves());
  const request = ++requests;
  try {
    show(request, await fetchBackpack());
  } catch (error) {
    loggers.app.warn('读取背包记录失败:', error);
    if (request === requests) useBag.setState({ loadFailed: true });
  }
}

/** 加一行进度；和上一行相同时不重复 */
function addLine(line: string): void {
  useBag.setState(({ lines }) => ({ lines: lines[lines.length - 1] === line ? lines : [...lines, line] }));
}

function notifyToast(kind: 'success' | 'error', message: string): void {
  void import('sonner').then(({ toast }) => toast[kind](message));
}

const linesOf = (report: BagReport | null): string[] =>
  Array.isArray(report?.lines) ? report.lines.filter((line): line is string => typeof line === 'string') : [];

function readBagReport(session: string): Promise<BagReport | null> {
  return isTauri()
    ? invoke<BagReport | null>('read_bag_scan', { session })
    : apiGet<BagReport | null>(`/bag-scan?session=${encodeURIComponent(session)}`);
}

/**
 * 手动改一种材料的数量，没有星级的只有一项；没改的星级是 null，整种拿掉和全填 0 一样。
 * 记给页面上显示的那个账号，上一次改的写完再写这一次。没有存下时提示、重读，返回 false
 */
export async function setMaterialCount(id: string, counts: EnteredCounts): Promise<boolean> {
  const { account, shelves } = useBag.getState();
  const shelf = materialShelf(id);
  // 食材的记录里没有「拿掉」，删了就分不清是没有还是没看过，所以写成 0
  const change = shelf === 'ingredients' ? counts ?? Array<number>(starSlots(id)).fill(0) : counts?.[0] || null;
  // 别的页签里也有时是同一份，那边以前数到的一起拿掉，不然拿掉以后又变回旧数
  const elsewhere = BAG_SECTIONS.filter((key) => key !== shelf && bagEntry(shelves[key], id));
  try {
    if (account === null) throw new Error('还没有读到背包记录');
    await queueWrite(account, async () => {
      const request = ++requests;
      const view = await editBackpack(account, {
        [shelf]: { [id]: change },
        ...Object.fromEntries(elsewhere.map((key) => [key, { [id]: null }])),
      });
      // 排队时换了账号的，不把页面换回去
      if (useBag.getState().account === account) show(request, view);
    });
    return true;
  } catch (error) {
    loggers.app.warn('保存手动改的件数失败:', error);
    void loadBagShelves();
    notifyToast('error', i18n.t('bag.saveFailed'));
    return false;
  }
}

/** 打开窗口时只选当前页面的那几类 */
export function presetBagSection(section: BagSectionId | readonly BagSectionId[]): void {
  if (!cancellation) useBag.setState({ sections: typeof section === 'string' ? [section] : [...section] });
}

export function toggleBagSection(section: BagSectionId): void {
  const { sections } = useBag.getState();
  if (cancellation || (sections.includes(section) && sections.length === 1)) return;
  useBag.setState({
    sections: BAG_SECTIONS.filter((key) => (key === section ? !sections.includes(key) : sections.includes(key))),
  });
}

export function stopBagScan(): void {
  if (!cancellation) return;
  useBag.setState({ stopping: true });
  cancellation.abort();
}

/** 把报告里读完的几类存进扫描时登录的账号，并把其中的生物、家具和服装标成已收集；一类也没有时什么都不做 */
async function keepResults(report: BagReport | null): Promise<void> {
  if (!report?.results || !Object.keys(report.results).length) return;
  const living = (['furniture', 'clothing'] as const).filter((section) => report.results?.[section]);
  await loadLivingCatalogs(living);
  const found = countBag(report.results);
  if (!found || !report.account) throw new Error(i18n.t('bag.invalid'));
  try {
    const request = ++requests;
    const view = await saveBackpackScan(report.account, found.sections, found.ingredients);
    if (view.active_key === null || view.active_key === view.selected_key) show(request, view);
    else {
      // 扫描后换了账号：页面显示的是现在的账号，不能换成刚存下的这份
      // 图鉴的收集进度不分账号，另一个账号的东西不往里标
      addLine(i18n.t('bag.otherAccount'));
      void loadBagShelves();
      return;
    }
  } catch (error) {
    loggers.app.warn('保存背包记录失败:', error);
    throw new Error(i18n.t('bag.saveFailed'));
  }
  try {
    const added = collectedInBag(found).reduce((sum, [group, ids]) => sum + markCollected(group, ids), 0);
    if (added) addLine(i18n.t('bag.collected', { count: added }));
  } catch (error) {
    loggers.app.warn('标记背包里的物品为已收集失败:', error);
    throw new Error(i18n.t('bag.collectFailed'));
  }
}

export async function startBagScan(): Promise<void> {
  if (cancellation) return;
  const { sections } = useBag.getState();
  const session = randomUUID().replace(/-/g, '');
  const controller = new AbortController();
  cancellation = controller;
  const { signal } = controller;
  if (typeof document !== 'undefined') document.addEventListener('mxu-stop-tasks', stopBagScan);
  useBag.setState({ busy: true, stopping: false, lines: [i18n.t('bag.connecting')] });

  let reading = false;
  let finished = false;
  const poll = async () => {
    if (reading || finished || signal.aborted) return;
    reading = true;
    try {
      const lines = linesOf(await readBagReport(session));
      if (lines.length && !finished && !signal.aborted) useBag.setState({ lines });
    } catch {
      /* 下一次轮询或结束时再读 */
    } finally {
      reading = false;
    }
  };

  try {
    const { runWorkbenchTask } = await import('./workbenchTask');
    await runWorkbenchTask({
      instanceId: INSTANCE_ID,
      taskName: 'bag_scan',
      label: i18n.t('bag.task'),
      entry: 'MaaPetit_BagScanNext',
      params: { session, tabs: sections },
      signal,
      allowWeb: true,
      pollIntervalMs: 750,
      poll,
      failureDetail: async () => {
        finished = true;
        const report = await readBagReport(session).catch(() => null);
        const lines = linesOf(report);
        if (lines.length) useBag.setState({ lines });
        // 后一类失败时，前一类已经整页读完，照样存下
        if (!signal.aborted) await keepResults(report);
        return (report?.status === 'failed' && lines[lines.length - 1]) || i18n.t('bag.failed');
      },
      onSuccess: async () => {
        finished = true;
        const report = await readBagReport(session);
        if (signal.aborted) throw new Error(i18n.t('bag.stopped'));
        const lines = linesOf(report);
        if (lines.length) useBag.setState({ lines });
        // 一类也没有读到时没有东西可存，不能说成已保存
        if (report?.status !== 'succeeded' || !Object.keys(report.results ?? {}).length) throw new Error(i18n.t('bag.failed'));
        await keepResults(report);
        const message = i18n.t('bag.saved');
        addLine(message);
        notifyToast('success', message);
      },
      onError: (message, aborted) => {
        finished = true;
        addLine(aborted ? i18n.t('bag.stopped') : message);
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    addLine(message);
    notifyToast('error', message);
  } finally {
    finished = true;
    if (typeof document !== 'undefined') document.removeEventListener('mxu-stop-tasks', stopBagScan);
    cancellation = null;
    useBag.setState({ busy: false, stopping: false });
  }
}
