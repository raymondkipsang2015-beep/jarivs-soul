import fs from 'node:fs';
import path from 'node:path';
import { chromium, Browser, BrowserContext, Page } from 'playwright-core';
import { UiElementNode } from '../../shared/desktopTypes';
import { validateUploadFiles, verifySavedFileOnDisk } from './filePickerAndUpload';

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
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private lastTitle: string | null = null;

  getStatus(): {
    available: boolean;
    executablePath: string | null;
    activeUrl: string | null;
    activeTitle: string | null;
    tabCount: number;
  } {
    const executablePath = detectChromiumExecutable();
    const alive = Boolean(this.page && !this.page.isClosed());
    return {
      available: Boolean(executablePath),
      executablePath,
      activeUrl: alive ? this.page!.url() : null,
      activeTitle: alive ? this.lastTitle : null,
      tabCount: this.context ? this.context.pages().filter((p) => !p.isClosed()).length : 0,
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
      this.context = null;
      this.page = null;
    }
    if (!this.context) {
      this.context = await this.browser.newContext({
        viewport: { width: 1280, height: 800 },
        acceptDownloads: true,
      });
    }
    if (!this.page || this.page.isClosed()) {
      this.page = await this.context.newPage();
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
    this.lastTitle = title;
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
        'a, button, input, textarea, select, iframe, [role="button"], [role="link"], [role="textbox"], [role="menuitem"], h1, h2',
      );
      let count = 0;
      for (const el of candidates) {
        if (count >= 90) break;
        const rect = el.getBoundingClientRect();
        if (rect.width < 4 || rect.height < 4) continue;
        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden') continue;
        const htmlEl = el as HTMLElement;
        const inputEl = el as HTMLInputElement;
        const label = (
          el.getAttribute('aria-label') ||
          el.getAttribute('title') ||
          htmlEl.innerText ||
          inputEl.placeholder ||
          el.getAttribute('name') ||
          (inputEl.type === 'file' ? `File upload (${inputEl.accept || '*/*'})` : el.tagName.toLowerCase())
        )
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 90);
        if (!label) continue;
        const idAttr = el.getAttribute('id');
        const selector = idAttr
          ? `#${CSS.escape(idAttr)}`
          : inputEl.type === 'file'
            ? 'input[type="file"]'
            : `${el.tagName.toLowerCase()}`;
        nodes.push({
          type: inputEl.type === 'file' ? 'file_input' : el.tagName.toLowerCase(),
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

  async hoverAndSelectMenu(
    hoverSelector: string,
    targetSelectorOrText: string,
    options?: { frameMatch?: string },
  ): Promise<{ ok: boolean; url: string }> {
    const page = await this.ensurePage();
    let scope: Page | import('playwright-core').Frame = page;
    if (options?.frameMatch) {
      const needle = options.frameMatch.toLowerCase();
      const frame = page
        .frames()
        .find((f) => f.name().toLowerCase().includes(needle) || f.url().toLowerCase().includes(needle));
      if (!frame) throw new Error(`No nested frame matched "${options.frameMatch}".`);
      scope = frame;
    }
    await scope.locator(hoverSelector).first().hover({ timeout: 8000 });
    await page.waitForTimeout(250);
    const bySelector = scope.locator(targetSelectorOrText).first();
    if (await bySelector.isVisible().catch(() => false)) {
      await bySelector.click({ timeout: 8000 });
    } else {
      await scope.getByText(targetSelectorOrText, { exact: false }).first().click({ timeout: 8000 });
    }
    this.lastTitle = await page.title().catch(() => this.lastTitle);
    return { ok: true, url: page.url() };
  }

  async inspectFrames(): Promise<Array<{ index: number; name: string; url: string }>> {
    const page = await this.ensurePage();
    return page.frames().map((f, index) => ({
      index,
      name: f.name(),
      url: f.url(),
    }));
  }

  async clickInFrame(frameMatch: string, selectorOrText: string): Promise<{ ok: boolean; frameUrl: string }> {
    const page = await this.ensurePage();
    const needle = frameMatch.toLowerCase();
    const frame = page
      .frames()
      .find((f) => f.name().toLowerCase().includes(needle) || f.url().toLowerCase().includes(needle));
    if (!frame) {
      throw new Error(`No nested frame matched "${frameMatch}".`);
    }
    const loc = frame.locator(selectorOrText).first();
    if (await loc.isVisible().catch(() => false)) {
      await loc.click({ timeout: 8000 });
    } else {
      await frame.getByText(selectorOrText, { exact: false }).first().click({ timeout: 8000 });
    }
    return { ok: true, frameUrl: frame.url() };
  }

  async uploadFiles(
    selector: string,
    filePaths: string[],
    options?: { expectedSuccessText?: string; timeoutMs?: number; frameMatch?: string },
  ): Promise<{
    ok: boolean;
    attachedCount: number;
    attachedNames: string[];
    acceptFilter: string | null;
    allowsMultiple: boolean;
    verifiedSuccessText: boolean;
    error?: string;
  }> {
    const page = await this.ensurePage();
    let scope: Page | import('playwright-core').Frame = page;
    if (options?.frameMatch) {
      const needle = options.frameMatch.toLowerCase();
      const frame = page
        .frames()
        .find((f) => f.name().toLowerCase().includes(needle) || f.url().toLowerCase().includes(needle));
      if (!frame) {
        return {
          ok: false,
          attachedCount: 0,
          attachedNames: [],
          acceptFilter: null,
          allowsMultiple: false,
          verifiedSuccessText: false,
          error: `No nested frame matched "${options.frameMatch}".`,
        };
      }
      scope = frame;
    }

    const input = scope.locator(selector || 'input[type="file"]').first();
    const meta = await input.evaluate((el) => {
      const i = el as HTMLInputElement;
      return {
        accept: i.getAttribute('accept'),
        multiple: Boolean(i.multiple),
      };
    });

    if (filePaths.length > 1 && !meta.multiple) {
      return {
        ok: false,
        attachedCount: 0,
        attachedNames: [],
        acceptFilter: meta.accept,
        allowsMultiple: false,
        verifiedSuccessText: false,
        error: 'Upload input does not accept multiple files.',
      };
    }

    const validation = validateUploadFiles(filePaths, { accept: meta.accept || undefined });
    if (!validation.ok) {
      return {
        ok: false,
        attachedCount: 0,
        attachedNames: [],
        acceptFilter: meta.accept,
        allowsMultiple: meta.multiple,
        verifiedSuccessText: false,
        error: validation.rejected[0]?.reason || 'File upload validation failed.',
      };
    }

    await input.setInputFiles(validation.validPaths);
    const attached = await input.evaluate((el) => {
      const i = el as HTMLInputElement;
      return Array.from(i.files || []).map((f) => f.name);
    });

    let verifiedSuccessText = false;
    if (options?.expectedSuccessText) {
      const timeout = options.timeoutMs || 10000;
      try {
        await scope
          .getByText(options.expectedSuccessText, { exact: false })
          .first()
          .waitFor({ state: 'visible', timeout });
        verifiedSuccessText = true;
      } catch {
        // Fallback: check top-level page if upload happened inside an iframe
        if (scope !== page) {
          try {
            await page
              .getByText(options.expectedSuccessText, { exact: false })
              .first()
              .waitFor({ state: 'visible', timeout: 2500 });
            verifiedSuccessText = true;
          } catch {
            verifiedSuccessText = false;
          }
        }
      }
    }

    const allAttached = attached.length === validation.validPaths.length;
    const textCheckOk = !options?.expectedSuccessText || verifiedSuccessText;
    const ok = allAttached && textCheckOk;
    return {
      ok,
      attachedCount: attached.length,
      attachedNames: attached,
      acceptFilter: meta.accept,
      allowsMultiple: meta.multiple,
      verifiedSuccessText,
      error: ok
        ? undefined
        : !allAttached
          ? 'Browser input did not retain all selected files.'
          : `Files attached, but expected completion text "${options?.expectedSuccessText}" was not observed.`,
    };
  }

  async inspectUploadProgress(): Promise<{
    progressBars: Array<{ label: string; value: string | null }>;
    statusMessages: string[];
  }> {
    const page = await this.ensurePage();
    return page.evaluate(() => {
      const progressBars: Array<{ label: string; value: string | null }> = [];
      for (const el of document.querySelectorAll('progress, [role="progressbar"]')) {
        progressBars.push({
          label: el.getAttribute('aria-label') || el.tagName.toLowerCase(),
          value: el.getAttribute('aria-valuenow') || el.getAttribute('value'),
        });
      }
      const statusMessages: string[] = [];
      for (const el of document.querySelectorAll('[role="status"], [role="alert"]')) {
        const txt = (el as HTMLElement).innerText?.replace(/\s+/g, ' ').trim();
        if (txt) statusMessages.push(txt.slice(0, 140));
      }
      return { progressBars, statusMessages: statusMessages.slice(0, 8) };
    });
  }

  async detectAuthOrPermissionPrompt(): Promise<{
    blockedByAuth: boolean;
    signals: string[];
    url: string;
  }> {
    const page = await this.ensurePage();
    const res = await page.evaluate(() => {
      const signals: string[] = [];
      // Never inspect or return password values — only detect presence of auth UI
      if (document.querySelector('input[type="password"]')) signals.push('password_login_form');
      if (document.querySelector('input[autocomplete="one-time-code"], input[name*="otp" i], input[name*="2fa" i]')) {
        signals.push('two_factor_prompt');
      }
      const bodyText = (document.body?.innerText || '').toLowerCase().slice(0, 2500);
      if (/verify you are human|captcha|recaptcha|hcaptcha|cloudflare/.test(bodyText)) {
        signals.push('captcha_verification');
      }
      if (/sign in to continue|log in to continue|session expired/.test(bodyText)) {
        signals.push('session_auth_required');
      }
      return signals;
    });
    return {
      blockedByAuth: res.length > 0,
      signals: res,
      url: page.url(),
    };
  }

  async scrollLazyLoad(maxSteps = 4, waitMs = 450): Promise<{
    stepsExecuted: number;
    initialHeight: number;
    finalHeight: number;
    loadedMore: boolean;
  }> {
    const page = await this.ensurePage();
    const initialHeight = await page.evaluate(() => document.body.scrollHeight);
    let current = initialHeight;
    let stepsExecuted = 0;
    for (let i = 0; i < Math.min(10, Math.max(1, maxSteps)); i++) {
      const beforeY = await page.evaluate(() => window.scrollY);
      await page.mouse.wheel(0, 900);
      await page.waitForTimeout(120);
      const afterWheelY = await page.evaluate(() => window.scrollY);
      if (afterWheelY === beforeY) {
        await page.evaluate(() => window.scrollBy(0, 900));
      }
      stepsExecuted += 1;
      await page.waitForTimeout(waitMs);
      const next = await page.evaluate(() => document.body.scrollHeight);
      if (next > current) {
        current = next;
      } else if (i >= 1) {
        break;
      }
    }
    return {
      stepsExecuted,
      initialHeight,
      finalHeight: current,
      loadedMore: current > initialHeight,
    };
  }

  async listTabs(): Promise<Array<{ index: number; url: string; active: boolean }>> {
    await this.ensurePage();
    const pages = this.context ? this.context.pages().filter((p) => !p.isClosed()) : [];
    return pages.map((p, index) => ({
      index,
      url: p.url(),
      active: p === this.page,
    }));
  }

  async switchTab(index: number): Promise<{ ok: boolean; url: string }> {
    await this.ensurePage();
    const pages = this.context ? this.context.pages().filter((p) => !p.isClosed()) : [];
    const target = pages[index];
    if (!target) {
      throw new Error(`Tab index ${index} does not exist (open tabs: ${pages.length}).`);
    }
    this.page = target;
    await target.bringToFront();
    this.lastTitle = await target.title().catch(() => null);
    return { ok: true, url: target.url() };
  }

  async clickAndCapturePopup(selector: string, timeoutMs = 6000): Promise<{ openedPopup: boolean; url: string }> {
    const page = await this.ensurePage();
    const popupPromise = page.waitForEvent('popup', { timeout: timeoutMs }).catch(() => null);
    await page.locator(selector).first().click({ timeout: 8000 });
    const popup = await popupPromise;
    if (popup) {
      await popup.waitForLoadState('domcontentloaded', { timeout: 10000 }).catch(() => undefined);
      this.page = popup;
      this.lastTitle = await popup.title().catch(() => null);
      return { openedPopup: true, url: popup.url() };
    }
    return { openedPopup: false, url: page.url() };
  }

  async dragAndDrop(sourceSelector: string, targetSelector: string): Promise<{ ok: boolean }> {
    const page = await this.ensurePage();
    await page.locator(sourceSelector).first().dragTo(page.locator(targetSelector).first(), { timeout: 8000 });
    return { ok: true };
  }

  async downloadWithVerification(
    triggerSelector: string,
    targetDir: string,
    timeoutMs = 20000,
  ): Promise<{ ok: boolean; filePath?: string; sizeBytes?: number; suggestedFilename?: string; error?: string }> {
    const page = await this.ensurePage();
    fs.mkdirSync(targetDir, { recursive: true });
    const downloadPromise = page.waitForEvent('download', { timeout: timeoutMs });
    await page.locator(triggerSelector).first().click({ timeout: 8000 });
    const download = await downloadPromise;
    const failure = await download.failure();
    if (failure) {
      return {
        ok: false,
        suggestedFilename: download.suggestedFilename() || undefined,
        error: `Download failed: ${failure}`,
      };
    }
    const safeName = path.basename(download.suggestedFilename() || `download-${Date.now()}`);
    const destPath = path.join(path.resolve(targetDir), safeName);
    await download.saveAs(destPath);
    const check = verifySavedFileOnDisk(destPath, { minBytes: 1 });
    return {
      ok: check.ok,
      filePath: destPath,
      sizeBytes: check.sizeBytes,
      suggestedFilename: safeName,
      error: check.reason,
    };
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
      this.context = null;
      this.page = null;
    }
  }
}

export const playwrightDriver = new PlaywrightDomDriver();
