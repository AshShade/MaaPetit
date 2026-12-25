import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '@/i18n';

type Found = Record<string, { love: Record<string, boolean> }>;
const SCAN = 'CN:100000002';
const OTHER = 'CN:100000001';
const host = vi.hoisted(() => ({
  report: null as Record<string, unknown> | null,
  saved: [] as [string, unknown][],
  shown: 'CN:100000002',
  /** 只有一个账号时，按「没有账号」存的会归它 */
  only: null as string | null,
  /** 有人来读扫描报告时先发生的事 */
  onReport: null as (() => void) | null,
  /** 有人来读友邻记录时先做的事，做完才回答 */
  onRead: null as (() => void | Promise<void>) | null,
  /** 修改到了主机端、还没有存下时先发生的事 */
  onWrite: null as (() => void) | null,
  broken: false,
  end: 'success' as 'success' | 'failure',
  params: null as Record<string, unknown> | null,
}));
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
vi.mock('@/utils/backendApi', () => ({
  apiGet: async (path: string) => {
    if (path.startsWith('/scan-report?report=neighbor-scan&')) {
      host.onReport?.();
      return structuredClone(host.report);
    }
    await host.onRead?.();
    const key = new URLSearchParams(path.split('?')[1]).get('accountKey') ?? host.shown;
    return { account_key: key, accounts: [], found: Object.assign({}, ...host.saved.filter(([account]) => account === key).map(([, changes]) => (changes as { found: object }).found)), settled: {}, sent: {} };
  },
  /** 账号没有确认的，和记录对不上就拒绝，和 `neighbors.rs` 的 `update_in` 一样 */
  apiPost: async (path: string, { accountKey, changes: { account_certain: certain = true, ...changes } }: { accountKey: string; changes: { account_certain?: boolean; found: Found } }) => {
    if (host.broken || path !== '/account-record') throw new Error('refused');
    host.onWrite?.();
    const key = accountKey === 'default' ? host.only ?? accountKey : accountKey;
    const record = Object.assign({}, ...host.saved.filter(([account]) => account === key).map(([, saved]) => (saved as { found: Found }).found)) as Found;
    if (!certain && !changes.found.heyu.love[2010075] && record.heyu?.love[2010075]) {
      throw new Error('API POST /account-record failed (400): NEIGHBOR_SCAN_MISMATCH: 对不上');
    }
    host.saved.push([key, changes]);
    return { account_key: key, found: changes.found, settled: {}, sent: {} };
  },
}));
vi.mock('@/services/workbenchTask', () => ({
  runWorkbenchTask: async ({ params, signal, poll, onSuccess, failureDetail, onError }: Record<string, (...args: unknown[]) => Promise<string>> & { params: Record<string, unknown>; signal: AbortSignal }) => {
    host.params = params;
    await poll();
    try {
      if (host.end === 'failure') throw new Error(await failureDetail());
      await onSuccess();
    } catch (error) {
      onError((error as Error).message, signal.aborted);
    }
  },
}));

import { toast } from 'sonner';
import { startNeighborScan, stopNeighborScan, useNeighborScan } from '@/services/neighborScanService';
import { useNeighborRecord } from '@/stores/neighborRecordStore';

const found = { heyu: { love: { 2289: true, 2010075: false } } };
const lines = () => useNeighborScan.getState().lines;

beforeEach(() => {
  vi.clearAllMocks();
  setLanguage('zh-CN');
  Object.assign(host, { report: { status: 'succeeded', lines: ['鹤玉 · 已解锁 1 条，未解锁 1 条'], account: SCAN, account_certain: true, results: found }, saved: [], shown: SCAN, only: null, onReport: null, onRead: null, onWrite: null, broken: false, end: 'success', params: null });
  useNeighborScan.setState({ busy: false, stopping: false, lines: [] });
  useNeighborRecord.setState({ accountKey: null, chosenKey: null, found: {}, error: null });
});
afterEach(() => vi.restoreAllMocks());

describe('the scan of the gift preferences', () => {
  it('saves what was read for the account the game showed, and shows it', async () => {
    await startNeighborScan();
    expect(host.params!.session).toMatch(/^[0-9a-f]{32}$/);
    expect(host.saved).toEqual([[SCAN, { found }]]);
    expect(useNeighborRecord.getState()).toMatchObject({ accountKey: SCAN, found });
    expect(lines().at(-1)).toBe('扫描完成，已更新解锁的喜好');
    expect(useNeighborScan.getState().busy).toBe(false);
  });

  it('saves who moved in as well, when the scan could tell', async () => {
    host.report = { ...host.report, settled: { heyu: true, harpeno: false } };
    await startNeighborScan();
    expect(host.saved).toEqual([[SCAN, { found, settled: { heyu: true, harpeno: false } }]]);
  });

  it('shows the account it read, also when the player had chosen another one, and says so', async () => {
    host.shown = OTHER;
    await useNeighborRecord.getState().selectAccount(OTHER);
    await startNeighborScan();
    expect(host.saved).toEqual([[SCAN, { found }]]);
    expect(useNeighborRecord.getState()).toMatchObject({ accountKey: SCAN, found });
    expect(lines().join('\n')).toContain('已存到扫描时的账号');
  });

  it('does not say so while the page is still reading the new record', async () => {
    // The first scan of an account: the page showed the record kept without one. It hears of the change
    // while the scan has it read the record, reads it once more, and that answer comes later.
    let answer = () => {};
    useNeighborRecord.setState({ accountKey: 'default' });
    host.onRead = () => {
      host.onRead = () => {
        host.onRead = null;
        return new Promise<void>((done) => { answer = done; });
      };
      void useNeighborRecord.getState().load();
    };
    await startNeighborScan();
    answer();
    expect(host.saved).toEqual([[SCAN, { found }]]);
    expect(lines().join('\n')).not.toContain('已存到扫描时的账号');
  });

  it('does not say so when the host knew the account and the scan did not', async () => {
    host.report = { ...host.report, account: 'default' };
    host.only = SCAN;
    await startNeighborScan();
    expect(host.saved).toEqual([[SCAN, { found }]]);
    expect(lines().join('\n')).not.toContain('已存到扫描时的账号');
  });

  it('is saved all the same when the record cannot be read again', async () => {
    host.onRead = () => { throw new Error('refused'); };
    await startNeighborScan();
    expect(host.saved).toEqual([[SCAN, { found }]]);
    expect(lines().at(-1)).toBe('扫描完成，已更新解锁的喜好');
    expect(lines().join('\n')).not.toContain('已存到扫描时的账号');
  });

  describe('without a UID in the game', () => {
    const before = { heyu: { love: { 2010075: true } } };
    beforeEach(() => {
      host.report = { ...host.report, account_certain: false };
      host.saved = [[SCAN, { found: before }]];
    });

    it('is not saved over preferences the account has discovered: the game never hides them again', async () => {
      await startNeighborScan();
      expect(host.saved).toEqual([[SCAN, { found: before }]]);
      expect(lines().at(-1)).toContain('没有保存');
    });

    it('is saved when it fits the record', async () => {
      host.saved = [[SCAN, { found: { heyu: { love: { 2289: false } } } }]];
      await startNeighborScan();
      expect(host.saved.at(-1)).toEqual([SCAN, { found }]);
      expect(lines().at(-1)).toBe('扫描完成，已更新解锁的喜好');
    });

    it('is held against the record it goes into, whichever account the client went on to', async () => {
      host.shown = OTHER;
      await startNeighborScan();
      expect(host.saved).toEqual([[SCAN, { found: before }]]);
      expect(lines().at(-1)).toContain('没有保存');
      // What the other one has discovered says nothing about this one.
      host.saved = [[OTHER, { found: before }]];
      await startNeighborScan();
      expect(host.saved).toEqual([[OTHER, { found: before }], [SCAN, { found }]]);
      expect(lines().join('\n')).toContain('已存到扫描时的账号');
    });

    it('is not saved over what another page notes just before it is', async () => {
      host.saved = [];
      host.onWrite = () => host.saved.push([SCAN, { found: before }]);
      await startNeighborScan();
      expect(host.saved).toEqual([[SCAN, { found: before }]]);
      expect(lines().at(-1)).toContain('没有保存');
      expect(toast.success).not.toHaveBeenCalled();
    });

    it('corrects the record of an account the game did show', async () => {
      host.report = { ...host.report, account_certain: true };
      await startNeighborScan();
      expect(host.saved.at(-1)).toEqual([SCAN, { found }]);
    });
  });

  it.each([
    ['failure', 'failed', '「鹤玉」之后的友邻没有读到。'],
    ['failure', 'stopped', '友邻喜好扫描未完成，请检查游戏画面'],
    ['failure', 'running', '友邻喜好扫描未完成，请检查游戏画面'],
    ['success', 'running', '友邻喜好扫描未完成，请检查游戏画面'],
  ] as const)('leaves the record as it was after a %s of the task with the report at %s', async (end, status, last) => {
    const before = { heyu: { love: { 2010075: true } }, tika: { like: { '#绿色': true } } };
    host.saved = [[SCAN, { found: before }]];
    host.end = end;
    host.report = { ...host.report, status, lines: ['鹤玉 · 已解锁 1 条，未解锁 1 条', '「鹤玉」之后的友邻没有读到。'] };
    await startNeighborScan();
    expect(host.saved).toEqual([[SCAN, { found: before }]]);
    expect(lines().at(-1)).toBe(last);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('saves nothing when the player stops before the last look at the report is over', async () => {
    host.onReport = stopNeighborScan;
    await startNeighborScan();
    expect(host.saved).toEqual([]);
    expect(lines().at(-1)).toBe('已停止友邻喜好扫描');
    expect(toast.success).not.toHaveBeenCalled();
    expect(useNeighborScan.getState()).toMatchObject({ busy: false, stopping: false });
  });

  it('does not call it saved when nothing was read or saving failed', async () => {
    host.report = { ...host.report, results: {} };
    await startNeighborScan();
    expect(host.saved).toEqual([]);
    expect(lines().at(-1)).toBe('友邻喜好扫描未完成，请检查游戏画面');
    host.report = { ...host.report, results: found };
    host.broken = true;
    await startNeighborScan();
    expect(lines().at(-1)).toBe('无法保存扫描到的喜好');
  });
});
