// Shared by the P-049 tests: a headless Chrome with a chosen width, real key presses, fonts, requests and the accessibility tree.
/* eslint-disable @typescript-eslint/no-explicit-any -- DevTools replies are untyped */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { until } from './P-001-helpers';
import type { World } from './P-003-helpers';

function chromePath() {
  const found = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].find((path) => path && existsSync(path));
  if (!found) throw new Error('These tests need Chrome or Chromium. Set CHROME_PATH to it.');
  return found;
}

export type Browser = Awaited<ReturnType<typeof openBrowser>>;

export async function openBrowser(w: World) {
  const profile = mkdtempSync(join(tmpdir(), 'p049-chrome-'));
  const chrome: ChildProcess = spawn(
    chromePath(),
    ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu', 'about:blank'],
    { stdio: 'ignore' },
  );
  const portFile = join(profile, 'DevToolsActivePort');
  await until('Chrome to start', 30_000, () => existsSync(portFile) && readFileSync(portFile, 'utf8').includes('\n'));
  const port = readFileSync(portFile, 'utf8').split('\n')[0];
  let target: { webSocketDebuggerUrl: string } | undefined;
  await until('a Chrome tab', 10_000, async () => {
    const list = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as { type: string; webSocketDebuggerUrl: string }[];
    target = list.find((t) => t.type === 'page');
    return Boolean(target);
  });
  const socket = new WebSocket(target!.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  let next = 0;
  const pending = new Map<number, (message: any) => void>();
  /** Every address the page has asked for. */
  const requests: string[] = [];
  socket.onmessage = (event) => {
    const message = JSON.parse(String(event.data));
    if (message.method === 'Network.requestWillBeSent') requests.push(message.params.request.url);
    if (message.method === 'Network.webSocketCreated') requests.push(message.params.url);
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  };
  const cdp = (method: string, params: object = {}) =>
    new Promise<any>((resolve, reject) => {
      const id = ++next;
      pending.set(id, (m) => (m.error ? reject(new Error(m.error.message)) : resolve(m.result)));
      socket.send(JSON.stringify({ id, method, params }));
    });
  await cdp('Network.enable');

  const evaluate = async <T = unknown>(expression: string) => {
    const result = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? 'script failed');
    return result.result.value as T;
  };
  const waitFor = (what: string, probe: () => Promise<boolean>) => until(what, 20_000, () => probe().catch(() => false));

  const KEYS = {
    Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
    Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
    Space: { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' },
  };

  return {
    requests,
    evaluate,
    waitFor,
    async as(role: 'owner' | 'approver' | 'viewer' | null) {
      await cdp('Network.clearBrowserCookies');
      if (role) await cdp('Network.setCookie', { name: 'rmp_session', value: w.staff[role].token, url: w.origin });
    },
    width: (width: number) => cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false }),
    async goto(path: string) {
      await evaluate('window.p049old = true');
      await cdp('Page.navigate', { url: w.origin + path });
      await waitFor(`${path} to load`, () => evaluate<boolean>(`!window.p049old && location.href !== 'about:blank' && document.readyState === 'complete'`));
      // A button pressed before React has attached would do nothing.
      await waitFor('the page to be ready', () =>
        evaluate<boolean>(`!document.querySelector('button') || [...document.querySelectorAll('button')].every((b) => Object.keys(b).some((k) => k.startsWith('__react')))`),
      );
      await evaluate('document.fonts.ready.then(() => true)');
    },
    async press(name: keyof typeof KEYS) {
      await cdp('Input.dispatchKeyEvent', { type: 'keyDown', ...KEYS[name] });
      await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...KEYS[name] });
    },
    /** What a screen reader is told about each progress bar. */
    async progressBars() {
      const { nodes } = await cdp('Accessibility.getFullAXTree');
      return (nodes as any[])
        .filter((n) => !n.ignored && n.role?.value === 'progressbar')
        .map((n) => ({
          name: String(n.name?.value ?? ''),
          value: Number(n.value?.value),
          max: Number(n.properties?.find((p: any) => p.name === 'valuemax')?.value.value),
        }));
    },
    /** The fonts Chrome really drew this element's text with. */
    async fontsOf(selector: string) {
      await cdp('DOM.enable');
      await cdp('CSS.enable');
      const { root } = await cdp('DOM.getDocument');
      const { nodeId } = await cdp('DOM.querySelector', { nodeId: root.nodeId, selector });
      if (!nodeId) throw new Error(`nothing matches ${selector}`);
      const { fonts } = await cdp('CSS.getPlatformFontsForNode', { nodeId });
      return fonts as { familyName: string; isCustomFont: boolean }[];
    },
    async close() {
      socket.close();
      const gone = new Promise((resolve) => chrome.once('exit', resolve));
      chrome.kill('SIGKILL');
      await gone;
      await until('Chrome to finish with its profile folder', 10_000, () => {
        try {
          rmSync(profile, { recursive: true, force: true });
          return true;
        } catch (error) {
          if (['ENOTEMPTY', 'EBUSY', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) return false;
          throw error;
        }
      });
    },
  };
}
