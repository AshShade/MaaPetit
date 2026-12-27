/**
 * The settings of the program in its configuration file (`settings` in `config/mxu-MaaPetit.json`): whatever changes in the program, what
 * stands there is read as it was meant, and nothing of it is lost when it is saved again.
 *
 * `fixtures/saved/<release>/settings.json` is what a release wrote once a player had changed every setting, as the client hands it to the
 * host, which keeps it so but for the secrets. `saved/today` is what is written now; the next release adds what is new of it
 * (`scripts/saved_files.py`).
 *
 * `saved/odd-settings/read.json` is what no release wrote and can stand there all the same, since anybody can edit the file, and what the
 * program makes of it: `has` is what the store has then, `writes` what is saved of it. Where a line does not say so, a value is taken and
 * saved as it stands in the file, and all the rest is as with an empty file, the first line. A new line needs no more than its `file`.
 *
 * Both are written by the test: npx vitest run tests/settingsFile.test.ts -u. Whoever only moves something changes nothing in them, and a
 * new setting is added to what an empty file gives, and to no other line that was there.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushConfig, useAppStore } from '@/stores/appStore';
import type { MxuConfig, WindowPinSettings } from '@/types/config';

const client = vi.hoisted(() => ({ desktop: false, saveConfig: vi.fn() }));
vi.mock('@/utils/paths', async (original) => ({ ...(await original<object>()), isTauri: () => client.desktop }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock('@/stores/configFile', async (original) => ({ ...(await original<object>()), saveConfig: client.saveConfig }));
// The real one: a browser keeps some of them itself, and hands back what the host has of these
vi.mock('@/stores/appearanceStorage', () => import('../src/stores/appearanceStorage'));

const SAVED = '../tests/fixtures/saved';
type Settings = Record<string, unknown>;

/** What a line of `read.json` gives */
interface Given {
  /** Without a file nothing is read, and the store is as it begins: so it is for whoever starts the program the first time */
  file: Settings | null;
  /** What this browser has kept itself, by its keys there. Without it the program runs on the desktop */
  browser?: Record<string, unknown>;
  /** The options of a task 「常驻辅助」, as it was before that became a setting */
  flow?: Record<string, unknown>;
  /** The version of the program */
  build?: string;
  /** The window was pinned here before another one saved `then` */
  pinned?: Partial<WindowPinSettings>;
  then?: Settings;
}

/** A player who has changed every setting there is. A new one is added here */
const CHANGED = {
  theme: 'dark', accentColor: 'petit', language: 'ja-JP', backgroundImage: 'images/wallpaper.png', backgroundOpacity: 73.46, winterSnowEnabled: false, backgroundBlur: 15.23,
  confirmBeforeDelete: true, interfaceMotionEnabled: false, gameServer: 'eu', maxLogsPerInstance: 2000, autoClearLogsOnLaunch: false, logRetentionDays: 30, logRetentionConfigured: true,
  lastLogCleanupAt: 1766000000000, lastCacheCleanupAt: 1766000000001, helpImproveSoftware: false, helpImproveUsageTelemetry: false, helpImproveCoastalSamples: false,
  windowSize: { width: 1440, height: 900 }, windowPosition: { x: 120, y: 80 }, showOptionPreview: false, sidePanelExpanded: false, rightPanelWidth: 400, rightPanelCollapsed: true,
  addTaskPanelHeight: 300, connectionPanelExpanded: false,
  mirrorChyan: { channel: 'beta', autoUpdate: false, autoCheckIntervalMinutes: 60, customMirrors: ['https://mirror.example.com'], customMirrorsOnly: true },
  proxy: { url: 'http://127.0.0.1:7890' }, welcomeShownHash: 'a1b2c3', devMode: true,
  debugOverlay: {
    enabled: true, island: true, islandMode: 'summary', placementMode: 'desktop', desktopPosition: 'custom', desktopCustomX: 30, desktopCustomY: 40, showMode: 'whenRunning', position: 'custom',
    customX: 10, customY: 20, collapsed: true, clickThroughLocked: true, antiCapture: false, opacity: 70, showDetailLogs: false, maxLogLines: 100,
  },
  tcpCompatMode: true, explorationEnabled: true,
  exploration: {
    AssistDialogue: true, AssistPickup: true, AssistAutoJump: true, AssistAutoSprint: false, AssistAutoEat: true, AssistFishing: false, AssistAutoCatch: false, AssistAutoBug: true, AssistHarvestStats: true,
    AssistRhythm: true, AssistCooking: true, AssistCrafting: false, AssistFertilizerReminder: true, AssistFootprints: true, AssistEncyclopedia: false, AssistStarOrder: true,
    starOrderMuted: true, starOrderOptions: { fishing: false, minimum: 600, quiet: false, from: 23, until: 8 },
  },
  allowLanHttp: true, webServerEnabled: true, webServerPort: 18080, autoStartInstanceId: 'first', autoRunOnLaunch: true, autoStartRemovedInstanceName: '周末', minimizeToTray: true,
  releaseWindowWhenIdle: false, multiAccountStats: false, hdrCaptureMode: 'force', hdrBrightness: 120,
  fishingOverlay: {
    enabled: true, showMode: 'always', placementMode: 'desktop', position: 'custom', customX: 10, customY: 20, desktopCustomX: 30, desktopCustomY: 40, collapsed: true, clickThroughLocked: true, antiCapture: false,
    opacity: 70, uiMode: 'classic', islandScene: 'shore', islandTheme: 'aurora', islandCollapseMode: 'never', islandAutoCollapseSec: 30, islandAutoExpandOnFishing: true, islandRareCatchToast: false,
  },
  windowPinClickThrough: true, windowPinOpacity: 70, onboardingCompleted: true, setupVersion: 1, preflightAcks: ['elevation'],
  externalNotification: {
    delivery: {
      enable: true, sendWhenComplete: false, sendWhenError: false, sendWhenStopped: true, radiantWhale: true, sendOnRadiantCatch: false, botCommands: true, botControl: true,
      detailLevel: 'compact', includeFishingStats: false,
    },
    configs: [
      { id: 'web', enabled: true, type: 'customWebhook', url: 'https://example.com/hook', headers: 'X-From: MaaPetit', body: '{"text":"{{message}}"}' },
      { id: 'qq', enabled: true, type: 'qqBot', format: 'markdown', appId: '1', appSecret: 'secret of the app', userOpenid: 'openid' },
      { id: 'chat', enabled: false, type: 'serverChanMax', sendKey: 'key to send' },
      { id: 'telegram', type: 'telegram', enabled: true, botToken: 'token of the bot', chatId: '2', messageThreadId: '3' },
      { id: 'bark', type: 'bark', enabled: true, deviceKey: 'key of the phone', group: 'MaaPetit', level: 'passive' },
    ],
  },
  preActionConnectDelaySec: 8, hotkeys: { startTasks: 'F5', stopTasks: 'F6', toggleDialogue: 'F7', globalEnabled: true },
  minimap: { enabled: true, autoShow: false, width: 360, height: 320, opacity: 0.7, viewMode: 'overview', zoom: 2, editHotkey: 'Alt+Shift+N', windowMode: 'window', allowCapture: true, x: 5, y: 6 },
};

/** What a release wrote and nobody reads any more */
const GONE: Record<string, string> = {
  allowLanAccess: 'it was given before anybody was told that the connection is not encrypted, so `allowLanHttp` is asked for anew',
  runResultWebhook: 'the external notifications took its place',
  helpImproveRouteTelemetry: 'nothing of the kind is reported any more',
  helpImproveBlessingStats: 'nothing of the kind is reported any more',
  aggregatorSource: 'the market goes by the server of the game. It is still read where there is none',
};

/** As it stands in a file, where a part that is `undefined` is not there. In which order the parts stand says nothing, and a number that is none has no word there */
const asText = (value: unknown): string | undefined => JSON.stringify(value, (_, part: unknown) => {
  if (typeof part === 'number' && !Number.isFinite(part)) return String(part);
  return part && typeof part === 'object' && !Array.isArray(part) ? Object.fromEntries(Object.entries(part).sort(([a], [b]) => (a < b ? -1 : 1))) : part;
});
const same = (one: unknown, other: unknown) => asText(one) === asText(other);
const inOrder = <T>(value: T): T => JSON.parse(asText(value)!) as T;

let kept: Map<string, string>;
beforeEach(() => {
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, text: string) => { kept.set(key, text); }, removeItem: (key: string) => { kept.delete(key); },
  });
  // As for the players: a build that is still tested reports nothing, whatever they have chosen
  vi.stubEnv('DEV', false);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.useFakeTimers();
  client.saveConfig.mockReset().mockResolvedValue({ ok: true });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** The program after it has started with this file: what its store has, and what it would save now */
function read({ file, browser, flow, build = '1.0.0', pinned, then }: Given): { has: Settings; writes: Settings } {
  client.desktop = !browser;
  kept = new Map(Object.entries(browser ?? {}).map(([key, value]) => [key, JSON.stringify(value)]));
  useAppStore.setState(useAppStore.getInitialState(), true);
  useAppStore.setState({ projectInterface: { interface_version: 2, name: 'MaaPetit', version: build, controller: [], resource: [], task: [] }, dataPath: 'data', configPersistenceReady: true });
  const tasks = flow ? [{ id: '1', taskName: 'exploration', enabled: true, optionValues: flow }] : [];
  const saved = (settings: Settings) => ({ version: '1.0', instances: [{ id: 'first', name: '每日', tasks }], settings: structuredClone(settings) }) as unknown as MxuConfig;
  const { importConfig, setWindowPin } = useAppStore.getState();
  if (file) importConfig(saved(file));
  if (pinned) setWindowPin(pinned);
  if (then) importConfig(saved(then), { preserveLocalState: true });
  return { has: { ...useAppStore.getState() }, writes: inOrder(flushConfig()!.settings) as unknown as Settings };
}

/** What the settings are called in the store: what is called as in the file, and what else is another thing once every setting was changed */
function namesInTheStore(): string[] {
  const [none, all] = [read({ file: {} }).has, read({ file: CHANGED }).has];
  return Object.keys(none).filter((name) => name in CHANGED || (typeof none[name] !== 'function' && !same(none[name], all[name])));
}

/** These of what came out, with a word for those that are not there */
const only = (out: Settings, which: string[]): Settings => Object.fromEntries(which.map((name) => [name, out[name] ?? (out[name] === null ? null : '(nothing)')]));
/** Of what came out: what is not as it stood in the file, and besides what is not as with an empty one */
const unlike = (out: Settings, file: Settings, empty: Settings): Settings => only(out, [...new Set([...Object.keys(file), ...Object.keys(empty), ...Object.keys(out)])]
  .filter((name) => (name in file && (name in out || name in empty) ? !same(out[name], file[name]) : !same(out[name], empty[name]))));

/** What comes of what a line gives */
function outcome(given: Given): { has?: Settings; writes?: Settings; fails?: string } {
  const { browser, flow, then, file } = given;
  const settings = namesInTheStore();
  const empty = read({ file: {}, ...(browser && { browser: {} }) });
  if (file && ![file, browser, flow, then].some((part) => part && Object.keys(part).length)) return inOrder({ has: only(empty.has, settings), writes: empty.writes });
  try {
    const { has, writes } = read(given);
    const now = then ?? file ?? {};
    // What is called otherwise in the store is only looked for in what is saved
    const inTheStore = unlike(only(has, settings), Object.fromEntries(Object.entries(now).filter(([name]) => settings.includes(name))), only(empty.has, settings));
    const inTheFile = unlike(writes, now, empty.writes);
    return inOrder({ ...(Object.keys(inTheStore).length && { has: inTheStore }), ...(Object.keys(inTheFile).length && { writes: inTheFile }) });
  } catch (error) {
    return { fails: (error as Error).message };
  }
}

const inFile = (saved: Settings) => `{\n${Object.entries(saved).map(([key, value]) => `  ${JSON.stringify(key)}: ${JSON.stringify(value)}`).join(',\n')}\n}\n`;

describe('the settings that are saved now', () => {
  it('are in saved/today, each with something else than an empty file gives', async () => {
    const { writes } = read({ file: CHANGED });
    const empty = read({ file: {} }).writes;
    // That one is always written, whatever stood there: it says that the days are what the player has chosen
    expect(Object.keys({ ...empty, ...writes }).filter((key) => same(writes[key], empty[key])), 'a new setting is missing in CHANGED').toEqual(['logRetentionConfigured']);
    await expect(inFile(writes)).toMatchFileSnapshot('../../tests/fixtures/saved/today/settings.json');
  });

  it('are not saved again only because they were read, here or when another window has changed the file', async () => {
    const { importConfig } = useAppStore.getState();
    read({ file: CHANGED });
    await vi.advanceTimersByTimeAsync(1000);
    importConfig({ version: '1.0', instances: [], settings: { theme: 'light', language: 'en-US' } }, { preserveLocalState: true });
    await vi.advanceTimersByTimeAsync(1000);
    expect(useAppStore.getState().preActionConnectDelaySec).toBe(5);
    expect(client.saveConfig).not.toHaveBeenCalled();
  });

  it('are saved again as soon as one changes', async () => {
    const [none, all] = [read({ file: {} }).has, read({ file: CHANGED }).has];
    const unsaved = [];
    for (const name of namesInTheStore()) {
      read({ file: {} });
      await vi.advanceTimersByTimeAsync(1000);
      client.saveConfig.mockClear();
      useAppStore.setState({ [name]: same(all[name], none[name]) ? !none[name] : all[name] });
      await vi.advanceTimersByTimeAsync(1000);
      if (!client.saveConfig.mock.calls.length) unsaved.push(name);
    }
    // Nothing in the program changes this one. It is there for whoever edits the file
    expect(unsaved).toEqual(['preActionConnectDelaySec']);
  });
});

describe.each(readdirSync(SAVED).filter((release) => readdirSync(`${SAVED}/${release}`).includes('settings.json')))('what %s wrote of the settings', (release) => {
  const file = JSON.parse(readFileSync(`${SAVED}/${release}/settings.json`, 'utf8')) as Settings;
  it.each(Object.keys(file))('%s is known', (key) => {
    const { writes } = read({ file });
    if (key in GONE) return expect(writes, GONE[key]).not.toHaveProperty(key);
    const now = writes[key];
    if (typeof file[key] !== 'object') return expect(now).toBe(file[key]);
    // Later releases put something to it. And the first ones hid what is secret here already, by a key that everybody has: now the host does
    const { configs } = CHANGED.externalNotification;
    const plain = JSON.parse(JSON.stringify(file[key]), function (this: { id?: string }, name: string, value: unknown) {
      return typeof value === 'string' && value.startsWith('enc:v1:') ? (configs.find(({ id }) => id === this.id) as unknown as Settings)[name] : value;
    }) as object;
    return expect(now).toMatchObject(plain);
  });
});

it('reads and saves what else can stand in the file as saved/odd-settings/read.json says', async () => {
  const lines = JSON.parse(readFileSync(`${SAVED}/odd-settings/read.json`, 'utf8')) as (Given & ReturnType<typeof outcome>)[];
  const now = lines.map(({ has, writes, fails, ...given }) => JSON.stringify({ ...given, ...outcome(given) }));
  await expect(`[\n  ${now.join(',\n  ')}\n]\n`).toMatchFileSnapshot('../../tests/fixtures/saved/odd-settings/read.json');
});
