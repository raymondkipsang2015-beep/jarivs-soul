import fs from 'node:fs';
import path from 'node:path';
import { AppCatalogueEntry } from '../../shared/desktopTypes';

const CATALOGUE_DIR = path.resolve(process.cwd(), '.jarvis-data');
const CATALOGUE_FILE = path.join(CATALOGUE_DIR, 'app-catalogue.json');

const DEFAULT_ENTRIES: AppCatalogueEntry[] = [
  {
    id: 'app_notepad',
    displayName: 'Notepad',
    searchName: 'Notepad',
    aliases: ['notepad', 'notepad.exe', 'text editor', 'notes'],
    category: 'productivity',
    processHints: ['notepad'],
    windowTitleHints: ['notepad', 'untitled'],
    installed: true,
    launchCount: 0,
  },
  {
    id: 'app_calculator',
    displayName: 'Calculator',
    searchName: 'Calculator',
    aliases: ['calculator', 'calc', 'calc.exe'],
    category: 'utilities',
    processHints: ['calculatorapp', 'applicationframehost', 'calc'],
    windowTitleHints: ['calculator'],
    installed: true,
    launchCount: 0,
  },
  {
    id: 'app_explorer',
    displayName: 'File Explorer',
    searchName: 'File Explorer',
    aliases: ['file explorer', 'explorer', 'explorer.exe', 'files', 'folders'],
    category: 'system',
    processHints: ['explorer'],
    windowTitleHints: ['file explorer', 'home', 'this pc', 'quick access'],
    installed: true,
    launchCount: 0,
  },
  {
    id: 'app_chrome',
    displayName: 'Google Chrome',
    searchName: 'Google Chrome',
    aliases: ['chrome', 'google chrome', 'chrome.exe', 'browser'],
    category: 'browser',
    processHints: ['chrome'],
    windowTitleHints: ['google chrome', 'new tab', 'chrome'],
    launchCount: 0,
  },
  {
    id: 'app_edge',
    displayName: 'Microsoft Edge',
    searchName: 'Microsoft Edge',
    aliases: ['edge', 'microsoft edge', 'msedge', 'msedge.exe'],
    category: 'browser',
    processHints: ['msedge'],
    windowTitleHints: ['microsoft edge', 'edge'],
    installed: true,
    launchCount: 0,
  },
  {
    id: 'app_paint',
    displayName: 'Paint',
    searchName: 'Paint',
    aliases: ['paint', 'mspaint', 'mspaint.exe'],
    category: 'creative',
    processHints: ['mspaint'],
    windowTitleHints: ['paint'],
    installed: true,
    launchCount: 0,
  },
  {
    id: 'app_snipping',
    displayName: 'Snipping Tool',
    searchName: 'Snipping Tool',
    aliases: ['snipping tool', 'snip', 'screenshot tool'],
    category: 'utilities',
    processHints: ['snippingtool', 'screenclippinghost'],
    windowTitleHints: ['snipping tool'],
    installed: true,
    launchCount: 0,
  },
  {
    id: 'app_terminal',
    displayName: 'Terminal',
    searchName: 'Terminal',
    aliases: ['terminal', 'windows terminal', 'wt', 'cmd', 'command prompt', 'powershell'],
    category: 'developer',
    processHints: ['windowsterminal', 'cmd', 'powershell', 'pwsh'],
    windowTitleHints: ['terminal', 'command prompt', 'powershell'],
    installed: true,
    launchCount: 0,
  },
  {
    id: 'app_task_manager',
    displayName: 'Task Manager',
    searchName: 'Task Manager',
    aliases: ['task manager', 'taskmgr', 'taskmgr.exe'],
    category: 'system',
    processHints: ['taskmgr'],
    windowTitleHints: ['task manager'],
    installed: true,
    launchCount: 0,
  },
  {
    id: 'app_settings',
    displayName: 'Settings',
    searchName: 'Settings',
    aliases: ['settings', 'windows settings', 'system settings'],
    category: 'system',
    processHints: ['systemsettings', 'applicationframehost'],
    windowTitleHints: ['settings'],
    installed: true,
    launchCount: 0,
  },
  {
    id: 'app_vscode',
    displayName: 'Visual Studio Code',
    searchName: 'Visual Studio Code',
    aliases: ['vs code', 'vscode', 'visual studio code', 'code'],
    category: 'developer',
    processHints: ['code'],
    windowTitleHints: ['visual studio code'],
    launchCount: 0,
  },
];

export interface CatalogueLookupResult {
  query: string;
  exactMatch: AppCatalogueEntry | null;
  candidates: AppCatalogueEntry[];
  ambiguous: boolean;
  resolvedSearchTerm: string;
}

class SmartAppCatalogue {
  private entries: AppCatalogueEntry[] = [];
  private loaded = false;
  private persistEnabled = true;

  constructor(private readonly filePath = CATALOGUE_FILE) {}

  setPersistenceEnabled(enabled: boolean): void {
    this.persistEnabled = enabled;
  }

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    const byId = new Map<string, AppCatalogueEntry>();
    for (const def of DEFAULT_ENTRIES) {
      byId.set(def.id, { ...def, aliases: [...def.aliases], processHints: [...def.processHints], windowTitleHints: [...def.windowTitleHints] });
    }
    if (this.persistEnabled && fs.existsSync(this.filePath)) {
      try {
        const raw = fs.readFileSync(this.filePath, 'utf8');
        const parsed = JSON.parse(raw) as AppCatalogueEntry[];
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (!item?.id || !item?.displayName) continue;
            byId.set(item.id, item);
          }
        }
      } catch {
        // Ignore corrupted cache and keep defaults
      }
    }
    this.entries = Array.from(byId.values());
  }

  private persist(): void {
    if (!this.persistEnabled) return;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.writeFileSync(this.filePath, JSON.stringify(this.entries, null, 2), 'utf8');
    } catch {
      // Non-fatal in read-only or ephemeral environments
    }
  }

  list(): AppCatalogueEntry[] {
    this.ensureLoaded();
    return this.entries.map((e) => ({
      ...e,
      aliases: [...e.aliases],
      processHints: [...e.processHints],
      windowTitleHints: [...e.windowTitleHints],
    }));
  }

  count(): number {
    this.ensureLoaded();
    return this.entries.length;
  }

  lookup(rawQuery: string): CatalogueLookupResult {
    this.ensureLoaded();
    const cleaned = rawQuery
      .trim()
      .replace(/^["']|["']$/g, '')
      .replace(/^(open|launch|start|run)\s+/i, '')
      .trim();
    const q = cleaned.toLowerCase();

    if (!q) {
      return {
        query: rawQuery,
        exactMatch: null,
        candidates: [],
        ambiguous: false,
        resolvedSearchTerm: '',
      };
    }

    const exact =
      this.entries.find(
        (e) =>
          e.displayName.toLowerCase() === q ||
          e.searchName.toLowerCase() === q ||
          e.aliases.some((a) => a.toLowerCase() === q),
      ) || null;

    if (exact) {
      return {
        query: cleaned,
        exactMatch: exact,
        candidates: [exact],
        ambiguous: false,
        resolvedSearchTerm: exact.searchName,
      };
    }

    const partials = this.entries.filter(
      (e) =>
        e.displayName.toLowerCase().includes(q) ||
        e.searchName.toLowerCase().includes(q) ||
        e.aliases.some((a) => a.toLowerCase().includes(q) || q.includes(a.toLowerCase())),
    );

    if (partials.length === 1) {
      return {
        query: cleaned,
        exactMatch: partials[0],
        candidates: partials,
        ambiguous: false,
        resolvedSearchTerm: partials[0].searchName,
      };
    }

    if (partials.length > 1) {
      return {
        query: cleaned,
        exactMatch: null,
        candidates: partials,
        ambiguous: true,
        resolvedSearchTerm: cleaned,
      };
    }

    return {
      query: cleaned,
      exactMatch: null,
      candidates: [],
      ambiguous: false,
      resolvedSearchTerm: cleaned,
    };
  }

  upsertEntry(partial: Partial<AppCatalogueEntry> & { displayName: string; searchName?: string }): AppCatalogueEntry {
    this.ensureLoaded();
    const slug = partial.displayName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '');
    const id = partial.id || `app_${slug || 'custom'}`;
    const existingIdx = this.entries.findIndex((e) => e.id === id || e.displayName.toLowerCase() === partial.displayName.toLowerCase());

    if (existingIdx >= 0) {
      const prev = this.entries[existingIdx];
      const merged: AppCatalogueEntry = {
        ...prev,
        ...partial,
        id: prev.id,
        aliases: Array.from(new Set([...(prev.aliases || []), ...(partial.aliases || [])])),
        processHints: Array.from(new Set([...(prev.processHints || []), ...(partial.processHints || [])])),
        windowTitleHints: Array.from(new Set([...(prev.windowTitleHints || []), ...(partial.windowTitleHints || [])])),
      };
      this.entries[existingIdx] = merged;
      this.persist();
      return merged;
    }

    const created: AppCatalogueEntry = {
      id,
      displayName: partial.displayName,
      searchName: partial.searchName || partial.displayName,
      aliases: Array.from(new Set([partial.displayName.toLowerCase(), ...(partial.aliases || [])])),
      category: partial.category || 'custom',
      processHints: partial.processHints || [slug],
      windowTitleHints: partial.windowTitleHints || [partial.displayName.toLowerCase()],
      installed: partial.installed,
      lastSuccessAt: partial.lastSuccessAt,
      lastLaunchDurationMs: partial.lastLaunchDurationMs,
      lastObservedResult: partial.lastObservedResult,
      launchCount: partial.launchCount ?? 0,
    };
    this.entries.push(created);
    this.persist();
    return created;
  }

  recordLaunchOutcome(params: {
    requestedApp: string;
    resolvedSearchTerm: string;
    catalogueId?: string;
    succeeded: boolean;
    durationMs?: number;
    observedResult: string;
    installed?: boolean;
    matchedProcessName?: string;
    matchedTitle?: string;
  }): AppCatalogueEntry | null {
    this.ensureLoaded();
    const match =
      (params.catalogueId ? this.entries.find((e) => e.id === params.catalogueId) : undefined) ||
      this.lookup(params.requestedApp).exactMatch;

    if (!match) {
      if (!params.succeeded && params.installed === false) {
        return this.upsertEntry({
          displayName: params.requestedApp,
          searchName: params.resolvedSearchTerm || params.requestedApp,
          installed: false,
          lastObservedResult: params.observedResult,
          launchCount: 0,
        });
      }
      if (params.succeeded) {
        return this.upsertEntry({
          displayName: params.requestedApp,
          searchName: params.resolvedSearchTerm || params.requestedApp,
          installed: true,
          processHints: params.matchedProcessName ? [params.matchedProcessName.toLowerCase()] : [],
          windowTitleHints: params.matchedTitle ? [params.matchedTitle.toLowerCase()] : [],
          lastSuccessAt: new Date().toISOString(),
          lastLaunchDurationMs: params.durationMs,
          lastObservedResult: params.observedResult,
          launchCount: 1,
        });
      }
      return null;
    }

    if (params.installed !== undefined) {
      match.installed = params.installed;
    } else if (params.succeeded) {
      match.installed = true;
    }
    if (params.succeeded) {
      match.lastSuccessAt = new Date().toISOString();
      if (params.durationMs !== undefined) {
        match.lastLaunchDurationMs = params.durationMs;
      }
      match.launchCount = (match.launchCount || 0) + 1;
      if (params.matchedProcessName) {
        const pn = params.matchedProcessName.toLowerCase();
        if (!match.processHints.includes(pn)) match.processHints.push(pn);
      }
    }
    match.lastObservedResult = params.observedResult;
    this.persist();
    return match;
  }

  syncInstalledHints(installedNames: Array<{ name: string; command?: string }>): number {
    this.ensureLoaded();
    const normalized = new Set(installedNames.map((a) => a.name.trim().toLowerCase()).filter(Boolean));
    let updated = 0;
    for (const entry of this.entries) {
      const seen =
        normalized.has(entry.displayName.toLowerCase()) ||
        normalized.has(entry.searchName.toLowerCase()) ||
        entry.aliases.some((al) => normalized.has(al.toLowerCase()));
      if (seen && entry.installed !== true) {
        entry.installed = true;
        updated++;
      }
    }
    if (updated > 0) this.persist();
    return updated;
  }
}

export const appCatalogue = new SmartAppCatalogue();
export { SmartAppCatalogue };
