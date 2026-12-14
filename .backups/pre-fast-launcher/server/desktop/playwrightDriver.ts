import fs from 'node:fs';
import { chromium, Browser, Page } from 'playwright-core';
import { UiElementNode } from '../../shared/desktopTypes';

const CANDIDATE_BROWSER_PATHS = [
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
].filter((p): p is string => Boolean(p));

export function detectChromiumExecutable(): string | null {
  for (const candidate of CANDIDATE_BROWSER_PATHS) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      // continue checking
    }
  }
  return null;
}

class PlaywrightDomDriver {
  private browser: Browser | null = null;
  private page: Page | null = null;

  getStatus(): { available: boolean; executablePath: string | null; activeUrl: string | null; activeTitle: string | null } {
    const executablePath = detectChromiumExecutable();
    return {
      available: Boolean(executablePath),
      executablePath,
      activeUrl: this.page && !this.page.isClosed() ? this.page.url() : null,
      activeTitle: null,
    };
  }

  private async ensurePage(): Promise<Page> {
    const execPath = detectChromiumExecutable();
    if (!execPath) {
      throw new Error(
        'No Chromium/Edge browser binary detected on this host for Playwright fallback. Launch JARVIS-SOUL inside Electron on Windows or set PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH.',
      );
    }
    if (!this.browser || !this.browser.isConnected()) {
      this.browser = await chromium.launch({
        executablePath: execPath,
        headless: true,
        args: ['--no-sandbox', '--disable-dev-shm-usage'],
      });
    }
    if (!this.page || this.page.isClosed()) {
      const ctx = await this.browser.newContext({ viewport: { width: 1280, height: 800 } });
      this.page = await ctx.newPage();
    }
    return this.page;
  }

  hasActivePage(): boolean {
    return Boolean(this.page && !this.page.isClosed());
  }

  async openUrl(url: string): Promise<{ url: string; title: string; status: number }> {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('Only http and https URLs are permitted.');
    }
    const page = await this.ensurePage();
    const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
    const title = await page.title();
    return {
      url: page.url(),
      title,
      status: res?.status() || 200,
    };
  }

  async captureDomAndScreenshot(): Promise<{
    base64: string;
    mimeType: string;
    dataUrl: string;
    width: number;
    height: number;
    title: string;
    url: string;
    elements: UiElementNode[];
  }> {
    const page = await this.ensurePage();
    const buf = await page.screenshot({ type: 'png' });
    const viewport = page.viewportSize() || { width: 1280, height: 800 };
    const title = await page.title();
    const url = page.url();

    const domNodes = await page.evaluate(() => {
      const nodes: Array<{
        type: string;
        label: string;
        x: number;
        y: number;
        width: number;
        height: number;
        selector: string;
        focused: boolean;
      }> = [];
      const candidates = document.querySelectorAll(
        'a, button, input, textarea, select, [role="button"], [role="link"], [role="textbox"], h1, h2',
      );
      let count = 0;
      for (const el of candidates) {
        if (count >= 75) break;
        const rect = el.getBoundingClientRect();
        if (rect.width < 4 || rect.height < 4) continue;
        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden') continue;
        const htmlEl = el as HTMLElement;
        const inputEl = el as HTMLInputElement;
        const label = (
          el.getAttribute('aria-label') ||
          htmlEl.innerText ||
          inputEl.placeholder ||
          el.getAttribute('name') ||
          el.tagName.toLowerCase()
        )
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 90);
        if (!label) continue;
        const idAttr = el.getAttribute('id');
        const selector = idAttr
          ? `#${CSS.escape(idAttr)}`
          : `${el.tagName.toLowerCase()}`;
        nodes.push({
          type: el.tagName.toLowerCase(),
          label,
          x: Math.round(rect.left),
          y: Math.round(rect.top),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
          selector,
          focused: document.activeElement === el,
        });
        count++;
      }
      return nodes;
    });

    const elements: UiElementNode[] = domNodes.map((n, idx) => ({
      id: `dom_${idx + 1}`,
      type: n.type,
      label: n.label,
      bounds: { x: n.x, y: n.y, width: n.width, height: n.height },
      confidence: 0.99,
      source: 'dom',
      selector: n.selector,
      focused: n.focused,
      enabled: true,
    }));

    const base64 = buf.toString('base64');
    return {
      base64,
      mimeType: 'image/png',
      dataUrl: `data:image/png;base64,${base64}`,
      width: viewport.width,
      height: viewport.height,
      title,
      url,
      elements,
    };
  }

  async click(x: number, y: number, button: 'left' | 'right' | 'middle' = 'left', clickCount = 1): Promise<void> {
    const page = await this.ensurePage();
    await page.mouse.click(x, y, { button, clickCount });
  }

  async typeText(text: string): Promise<void> {
    const page = await this.ensurePage();
    await page.keyboard.type(text, { delay: 12 });
  }

  async pressKey(key: string): Promise<void> {
    const page = await this.ensurePage();
    await page.keyboard.press(key);
  }

  async scroll(deltaX: number, deltaY: number): Promise<void> {
    const page = await this.ensurePage();
    await page.mouse.wheel(deltaX, deltaY);
  }

  async close(): Promise<void> {
    if (this.browser) {
      await this.browser.close().catch(() => undefined);
      this.browser = null;
      this.page = null;
    }
  }
}

export const playwrightDriver = new PlaywrightDomDriver();
