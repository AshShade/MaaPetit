/** What a page may count on when it keeps something in the browser that several pages change (`records/device`). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeviceRecord, createWorkingCopy } from '@/records/device';
import { webLocks } from './stubs/webLocks';

const KEY = 'plots';
const kept = new Map<string, string>();
const saved = () => JSON.parse(kept.get(KEY) ?? 'null') as unknown;
let full = false;
let locks: ReturnType<typeof webLocks>;
let windows: EventTarget[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  kept.clear();
  full = false;
  locks = webLocks();
  windows = [];
  vi.stubGlobal('navigator', { locks });
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, text: string) => {
      if (full) throw new Error('quota');
      kept.set(key, text);
    },
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** A page that shows a list of plots. */
function open() {
  const window = new EventTarget();
  windows.push(window);
  vi.stubGlobal('window', window);
  const record = createDeviceRecord<readonly string[]>(KEY, { read: (stored) => (Array.isArray(stored) ? stored : []) });
  const page = { plots: record.read() ?? [], drawn: 0 };
  const { change, inTurn } = createWorkingCopy(record, { get: () => page.plots, set: (plots) => { page.plots = plots; page.drawn += 1; } });
  return { page, change, inTurn, add: (plot: string) => change((plots) => [...plots, plot]) };
}
/** The browser tells a page that another one has saved something. */
const tell = (page: number, key: string | null = KEY) => windows[page].dispatchEvent(Object.assign(new Event('storage'), { key }));
const turns = () => vi.advanceTimersByTimeAsync(0);

describe.each([['that take turns', true], ['without Web Locks', false]])('pages %s', (_, taking) => {
  beforeEach(() => { if (!taking) vi.stubGlobal('navigator', {}); });

  it('show a change at once, and it is saved when that is said', async () => {
    const { page, add } = open();
    const done = add('east');
    expect(page.plots).toEqual(['east']);
    await done;
    expect(saved()).toEqual(['east']);
    expect(page.drawn).toBe(1);
  });

  it('start from what is saved, though they have not heard of it', async () => {
    const [one, other] = [open(), open()];
    await one.add('east');
    expect(other.page.plots).toEqual([]);
    await other.add('west');
    expect([other.page.plots, saved()]).toEqual([['east', 'west'], ['east', 'west']]);
    tell(0);
    expect(one.page.plots).toEqual(['east', 'west']);
  });

  it('keep what could not be saved, and save it with the next change', async () => {
    const { page, add } = open();
    full = true;
    await add('east');
    expect([page.plots, saved()]).toEqual([['east'], null]);
    full = false;
    await add('west');
    expect(saved()).toEqual(['east', 'west']);
  });

  it('go on with their own where the browser keeps nothing, or something nobody can read', async () => {
    const { page, add } = open();
    await add('east');
    kept.set(KEY, '{bad');
    tell(0);
    await add('west');
    expect([page.plots, saved()]).toEqual([['east', 'west'], ['east', 'west']]);
    vi.stubGlobal('localStorage', undefined);
    await add('north');
    expect(page.plots).toEqual(['east', 'west', 'north']);
  });

  it('decide by what is saved, and show that', async () => {
    const [one, other] = [open(), open()];
    await one.add('east');
    expect(await other.inTurn((plots) => plots.length)).toBe(1);
    expect(other.page.plots).toEqual(['east']);
  });

  it('decide nothing while their own changes cannot be saved, and save those first when they can', async () => {
    const { add, inTurn } = open();
    full = true;
    await add('east');
    const decide = vi.fn((plots: readonly string[]) => plots.length);
    expect(await inTurn(decide)).toBeUndefined();
    expect(decide).not.toHaveBeenCalled();
    full = false;
    expect(await inTurn(decide)).toBe(1);
    expect(saved()).toEqual(['east']);
  });

  it('give way to what another page saves, and follow when everything was cleared', async () => {
    const { page, add } = open();
    full = true;
    await add('east');
    kept.set(KEY, '["south"]');
    tell(0, 'something else');
    expect(page.plots).toEqual(['east']);
    tell(0);
    expect(page.plots).toEqual(['south']);
    kept.clear();
    tell(0, null);
    expect(page.plots).toEqual([]);
  });
});

it('changes the page while another one has its turn, and saves all of that once, on what the other has saved', async () => {
  const { page, change, add } = open();
  await add('east');
  const release = locks.hold();
  void add('west');
  void change((plots) => [...plots].reverse());
  await turns();
  expect([page.plots, saved()]).toEqual([['west', 'east'], ['east']]);
  kept.set(KEY, '["east","south"]');
  tell(0);
  expect(page.plots).toEqual(['west', 'south', 'east']);
  const { setItem } = localStorage;
  const saves = vi.fn(setItem);
  localStorage.setItem = saves;
  release();
  await turns();
  expect([page.plots, saved()]).toEqual([['west', 'south', 'east'], ['west', 'south', 'east']]);
  expect(saves).toHaveBeenCalledTimes(1);
});

it('waits only so long for a page that keeps its turn, for the browser may have frozen it', async () => {
  const { add } = open();
  locks.hold();
  const done = add('east');
  await vi.advanceTimersByTimeAsync(2900);
  expect(saved()).toBeNull();
  await vi.advanceTimersByTimeAsync(200);
  await done;
  expect(saved()).toEqual(['east']);
});

it('decides nothing when it cannot have its turn, neither then nor later', async () => {
  const { inTurn } = open();
  const release = locks.hold();
  const decide = vi.fn();
  const done = inTurn(decide);
  await vi.advanceTimersByTimeAsync(3100);
  expect(await done).toBeUndefined();
  release();
  await turns();
  expect(decide).not.toHaveBeenCalled();
  await expect(inTurn(() => { throw new Error('broken'); })).rejects.toThrow('broken');
});

it('says so when a change cannot be made at all, and the next one is not held up by it', async () => {
  const { page, change, add } = open();
  expect(() => change(() => { throw new Error('broken'); })).toThrow('broken');
  await add('east');
  expect([page.plots, saved()]).toEqual([['east'], ['east']]);
});
