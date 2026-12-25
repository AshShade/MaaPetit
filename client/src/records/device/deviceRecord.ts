/**
 * 存在这台设备上的东西，例如制作队列：一份 JSON，放在浏览器的 localStorage 里，几个页面都会改。
 *
 * `createDeviceRecord` 写明存在哪个键下、怎么读，`createWorkingCopy` 把它交给页面，改动都经它的 `change`。改动只说「从现在
 * 存着的改成什么」，不把页面上的整份交上去：别的页面刚改过的，这个页面可能还不知道。读、改、存之间也不能插进别的页面，不然两边
 * 各读一份、各存一份，先存的那边就没了，所以几个页面排着队来。
 *
 * 排队也不是万无一失：浏览器只给 https 和本机的页面 Web Locks，局域网的 http 页面排不了；刚存下的传到别的页面，也要一点时间。
 * 所以不能丢的东西要这样存：
 *
 * - 要一起变的放在一份里。被别的页面的旧数据盖掉时，它们一起回到以前，还是对得上的。
 * - 不能被盖掉的，例如「开始了哪一次」，另放一个键，只由开始的那一步写。别的页面改的时候只存自己那一份，盖不到它。旧数据可能隔了
 *   很久才写回来，所以要补上什么，也由这一步记下到那时为止的总数，不只是最近一次的。
 * - 按存着的决定要不要做一件收不回来的事，用 `inTurn`，不用 `change`。
 */

/** 存着的一样东西 */
export interface DeviceRecord<T> {
  readonly key: string;
  /** 现在存着的，没存过时是空的。浏览器不让读，或者读不懂时是 null */
  read: () => T | null;
  /** 整份存下，返回存下了没有。它不排队，页面上的改动不直接叫它 */
  save: (value: T) => boolean;
  /** 别的页面存了新的，就叫 `changed` */
  watch: (changed: () => void) => void;
}

/** `read` 把存下的 JSON 读成页面用的样子，没存过时给它的是 null */
export function createDeviceRecord<T>(key: string, { read }: { read: (stored: unknown) => T }): DeviceRecord<T> {
  return {
    key,
    read: () => {
      try {
        return read(JSON.parse(localStorage.getItem(key) ?? 'null'));
      } catch {
        return null;
      }
    },
    save: (value) => {
      const text = JSON.stringify(value);
      try {
        if (localStorage.getItem(key) !== text) localStorage.setItem(key, text);
        return true;
      } catch {
        return false;
      }
    },
    watch: (changed) => {
      if (typeof window === 'undefined') return;
      // 没有写是哪个键，是全部清空了
      window.addEventListener('storage', (event) => { if (event.key === null || event.key === key) changed(); });
    },
  };
}

/** 页面把它放在哪里，例如一个 zustand store */
interface Page<T> {
  get: () => T;
  set: (value: T) => void;
}

/**
 * 页面开着时用的那一份。改动在页面上马上生效，再排队存下：轮到时从存着的改起，页面也跟着变成存下的样子。没存下的先只留在页面上，
 * 下一次改动一起存。
 */
export function createWorkingCopy<T>(record: DeviceRecord<T>, page: Page<T>) {
  type Update = (now: T) => T;
  /** 页面上已经改了，还没轮到存的 */
  const waiting: Update[] = [];
  /** 上一次没存下，页面上的比存着的新 */
  let unsaved = false;

  const after = (updates: readonly Update[], stored: T) => updates.reduce<T>((now, update) => update(now), stored);
  const show = (value: T) => {
    if (JSON.stringify(value) !== JSON.stringify(page.get())) page.set(value);
  };
  const settle = () => {
    const updates = waiting.splice(0);
    if (!updates.length && !unsaved) return; // 上一轮一起存下了
    const stored = unsaved ? null : record.read();
    const next = stored === null ? page.get() : after(updates, stored);
    unsaved = !record.save(next);
    show(next);
  };
  record.watch(() => {
    const stored = record.read();
    if (stored === null) return;
    unsaved = false;
    show(after(waiting, stored));
  });

  return {
    /**
     * `update` 只能从拿到的算出新的，它会做不止一次：先在页面上，轮到时再在存着的上面。返回的在存过以后完成，不管存没存下。
     * 等不到轮到自己时照样存：玩家改的不能一直不存，最多盖掉别的页面同时改的
     */
    change: (update: Update): Promise<void> => {
      show(update(page.get()));
      waiting.push(update);
      return takeTurn(record.key, settle).then((had) => { if (!had) settle(); });
    },
    /**
     * 轮到时先存下页面上改过的，再把存着的交给 `work`，页面也变成存着的样子。返回 `work` 的结果；等不到轮到自己、页面上的存不下，
     * 或者读不出存着的时，`work` 不做，返回 undefined
     */
    inTurn: async <R>(work: (saved: T) => R): Promise<R | undefined> => {
      let result: R | undefined;
      await takeTurn(record.key, () => {
        settle();
        const stored = unsaved ? null : record.read();
        if (stored === null) return;
        show(stored);
        result = work(stored);
      });
      return result;
    },
  };
}

/** 排队最多等这么久：轮到的那个页面可能正被浏览器冻着，不能跟着它一直等 */
const TURN_MS = 3000;

/** 轮到了才做 `work`：这个浏览器的几个页面里，同一时刻只有一个在做；没有 Web Locks 的页面马上就做。等不到时不做，返回 false */
async function takeTurn(name: string, work: () => void): Promise<boolean> {
  const locks = typeof navigator === 'undefined' ? undefined : (navigator.locks as LockManager | undefined);
  if (!locks) {
    work();
    return true;
  }
  const giveUp = new AbortController();
  const timer = setTimeout(() => giveUp.abort(), TURN_MS);
  let had = false;
  try {
    await locks.request(name, { signal: giveUp.signal }, () => {
      had = true;
      work();
    });
  } catch (error) {
    if (had) throw error;
  } finally {
    clearTimeout(timer);
  }
  return had;
}
