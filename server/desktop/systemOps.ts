import { execFile } from 'node:child_process';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  electronBridgeClient,
  isElectronBridgeConnected,
} from './electronBridgeClient';
import { getDefaultSafeFileRoots, resolveSafeUserPath } from './fileManager';

const execFileAsync = promisify(execFile);

const SAFE_HOSTNAME_RE = /^(?=.{1,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$|^localhost$/;

const CATEGORY_BY_EXT: Record<string, string> = {
  '.pdf': 'Documents',
  '.doc': 'Documents',
  '.docx': 'Documents',
  '.txt': 'Documents',
  '.md': 'Documents',
  '.rtf': 'Documents',
  '.odt': 'Documents',
  '.csv': 'Spreadsheets',
  '.tsv': 'Spreadsheets',
  '.xls': 'Spreadsheets',
  '.xlsx': 'Spreadsheets',
  '.ods': 'Spreadsheets',
  '.ppt': 'Presentations',
  '.pptx': 'Presentations',
  '.png': 'Images',
  '.jpg': 'Images',
  '.jpeg': 'Images',
  '.gif': 'Images',
  '.webp': 'Images',
  '.svg': 'Images',
  '.bmp': 'Images',
  '.mp4': 'Videos',
  '.mkv': 'Videos',
  '.avi': 'Videos',
  '.mov': 'Videos',
  '.webm': 'Videos',
  '.mp3': 'Audio',
  '.wav': 'Audio',
  '.flac': 'Audio',
  '.m4a': 'Audio',
  '.ogg': 'Audio',
  '.zip': 'Archives',
  '.rar': 'Archives',
  '.7z': 'Archives',
  '.tar': 'Archives',
  '.gz': 'Archives',
  '.exe': 'Installers',
  '.msi': 'Installers',
  '.msix': 'Installers',
  '.ts': 'Code',
  '.tsx': 'Code',
  '.js': 'Code',
  '.jsx': 'Code',
  '.py': 'Code',
  '.json': 'Code',
  '.html': 'Code',
  '.css': 'Code',
  '.sql': 'Code',
  '.ps1': 'Code',
};

const SENSITIVE_SKIP_RE =
  /(^\.env(\.|$)|id_rsa|id_ed25519|\.pem$|\.key$|\.pfx$|credentials\.json|secrets\.json|^\.jarvis)/i;

export interface ProcessUsageRow {
  pid: number;
  name: string;
  memoryMb: number;
  cpuPct: number;
}

export interface PerformanceDiagnosis {
  ok: boolean;
  platform: string;
  cpuCores: number;
  totalRamGb: number;
  freeRamGb: number;
  ramUsedPct: number;
  loadAvg1m: number;
  topMemoryProcesses: ProcessUsageRow[];
  culprits: string[];
  summary: string;
  source: 'windows_powershell' | 'os_ps' | 'os_only';
  durationMs: number;
}

export async function diagnosePerformanceCulprits(limit = 8): Promise<PerformanceDiagnosis> {
  const t0 = Date.now();
  const totalRam = os.totalmem();
  const freeRam = os.freemem();
  const totalRamGb = Number((totalRam / 1024 ** 3).toFixed(2));
  const freeRamGb = Number((freeRam / 1024 ** 3).toFixed(2));
  const ramUsedPct = Number((((totalRam - freeRam) / Math.max(1, totalRam)) * 100).toFixed(1));
  const cpuCores = os.cpus().length || 1;
  const loadAvg1m = Number((os.loadavg()[0] || 0).toFixed(2));
  const safeLimit = Math.max(3, Math.min(20, Math.round(limit)));

  let topMemoryProcesses: ProcessUsageRow[] = [];
  let source: PerformanceDiagnosis['source'] = 'os_only';

  if (process.platform === 'win32' && isElectronBridgeConnected()) {
    try {
      const psCmd = `Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First ${safeLimit} Id,ProcessName,@{N='MemMB';E={[math]::Round($_.WorkingSet64/1MB,1)}},@{N='CPU';E={[math]::Round($_.CPU,1)}} | ConvertTo-Json -Compress`;
      const out = await electronBridgeClient.runPowerShell(psCmd, 6000);
      if (out.ok && out.stdout?.trim()) {
        const parsed = JSON.parse(out.stdout.trim()) as
          | Array<{ Id: number; ProcessName: string; MemMB: number; CPU: number }>
          | { Id: number; ProcessName: string; MemMB: number; CPU: number };
        const arr = Array.isArray(parsed) ? parsed : [parsed];
        topMemoryProcesses = arr.map((p) => ({
          pid: Number(p.Id || 0),
          name: String(p.ProcessName || 'unknown'),
          memoryMb: Number(p.MemMB || 0),
          cpuPct: Number(p.CPU || 0),
        }));
        source = 'windows_powershell';
      }
    } catch {
      // fall through to os_only
    }
  } else if (process.platform !== 'win32') {
    try {
      const { stdout } = await execFileAsync(
        'ps',
        ['-eo', 'pid,pcpu,rss,comm', '--sort=-rss'],
        { timeout: 3000, maxBuffer: 512 * 1024 },
      );
      const lines = stdout.trim().split(/\r?\n/).slice(1, safeLimit + 1);
      topMemoryProcesses = lines
        .map((line) => {
          const m = line.trim().match(/^(\d+)\s+([\d.]+)\s+(\d+)\s+(.+)$/);
          if (!m) return null;
          return {
            pid: Number(m[1]),
            cpuPct: Number(m[2]),
            memoryMb: Number((Number(m[3]) / 1024).toFixed(1)),
            name: m[4].trim(),
          };
        })
        .filter((x): x is ProcessUsageRow => Boolean(x));
      source = 'os_ps';
    } catch {
      source = 'os_only';
    }
  }

  const culprits: string[] = [];
  if (ramUsedPct >= 82) {
    culprits.push(`High RAM pressure (${ramUsedPct}% used, ${freeRamGb} GB free of ${totalRamGb} GB).`);
  }
  for (const p of topMemoryProcesses.slice(0, 3)) {
    if (p.memoryMb >= 750) {
      culprits.push(`"${p.name}" (PID ${p.pid}) is using ${p.memoryMb} MB RAM.`);
    } else if (p.cpuPct >= 50) {
      culprits.push(`"${p.name}" (PID ${p.pid}) is using high CPU (${p.cpuPct}).`);
    }
  }

  const topLead = topMemoryProcesses[0]
    ? `Top memory process: ${topMemoryProcesses[0].name} (${topMemoryProcesses[0].memoryMb} MB).`
    : 'Process list unavailable in this environment.';
  const summary =
    culprits.length > 0
      ? `${culprits[0]} ${topLead}`
      : `System looks healthy: ${ramUsedPct}% RAM used (${freeRamGb} GB free). ${topLead}`;

  return {
    ok: true,
    platform: process.platform,
    cpuCores,
    totalRamGb,
    freeRamGb,
    ramUsedPct,
    loadAvg1m,
    topMemoryProcesses,
    culprits,
    summary,
    source,
    durationMs: Date.now() - t0,
  };
}

export async function runNetworkDiagnostics(targetHost = 'www.google.com'): Promise<{
  ok: boolean;
  host: string;
  interfaces: Array<{ name: string; address: string; family: string }>;
  dnsOk: boolean;
  resolvedAddress: string | null;
  tcpReachable: boolean;
  tcpLatencyMs: number | null;
  summary: string;
  error?: string;
  durationMs: number;
}> {
  const t0 = Date.now();
  const host = String(targetHost || 'www.google.com').trim();
  if (!SAFE_HOSTNAME_RE.test(host)) {
    return {
      ok: false,
      host,
      interfaces: [],
      dnsOk: false,
      resolvedAddress: null,
      tcpReachable: false,
      tcpLatencyMs: null,
      summary: 'Invalid hostname provided for network diagnostics.',
      error: 'Invalid hostname format.',
      durationMs: Date.now() - t0,
    };
  }

  const rawIfs = os.networkInterfaces();
  const interfaces: Array<{ name: string; address: string; family: string }> = [];
  for (const [name, list] of Object.entries(rawIfs)) {
    for (const entry of list || []) {
      if (!entry.internal) {
        interfaces.push({ name, address: entry.address, family: String(entry.family) });
      }
    }
  }

  let dnsOk = false;
  let resolvedAddress: string | null = null;
  try {
    const res = await dns.lookup(host);
    dnsOk = true;
    resolvedAddress = res.address;
  } catch {
    dnsOk = false;
  }

  let tcpReachable = false;
  let tcpLatencyMs: number | null = null;
  if (dnsOk && resolvedAddress) {
    const probeStart = Date.now();
    tcpReachable = await new Promise<boolean>((resolve) => {
      const sock = new net.Socket();
      let settled = false;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        sock.destroy();
        resolve(ok);
      };
      sock.setTimeout(2500);
      sock.once('connect', () => done(true));
      sock.once('timeout', () => done(false));
      sock.once('error', () => done(false));
      sock.connect(443, resolvedAddress);
    });
    if (tcpReachable) {
      tcpLatencyMs = Date.now() - probeStart;
    }
  }

  const summary = tcpReachable
    ? `Connected: ${host} resolved (${resolvedAddress}) and responded on HTTPS/443 in ${tcpLatencyMs}ms.`
    : dnsOk
      ? `DNS resolved ${host} (${resolvedAddress}) but TCP/443 probe timed out or was blocked.`
      : `Unable to resolve ${host}. Check Wi-Fi, Ethernet, or DNS settings.`;

  return {
    ok: true,
    host,
    interfaces: interfaces.slice(0, 8),
    dnsOk,
    resolvedAddress,
    tcpReachable,
    tcpLatencyMs,
    summary,
    durationMs: Date.now() - t0,
  };
}

function parseDelimitedLine(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

export function analyzeSpreadsheetCsv(
  filePath: string,
  options?: { allowedRoots?: string[]; previewRows?: number },
): {
  ok: boolean;
  path?: string;
  columns?: string[];
  rowCount?: number;
  numericStats?: Record<string, { count: number; min: number; max: number; sum: number; avg: number }>;
  preview?: Array<Record<string, string>>;
  summary?: string;
  error?: string;
} {
  const check = resolveSafeUserPath(filePath, options?.allowedRoots || getDefaultSafeFileRoots());
  if (!check.ok) return { ok: false, error: check.error };

  const ext = path.extname(check.resolved).toLowerCase();
  if (ext !== '.csv' && ext !== '.tsv') {
    return {
      ok: false,
      error: `Expected a .csv or .tsv spreadsheet (got ${ext || 'no extension'}).`,
    };
  }

  try {
    const st = fs.statSync(check.resolved);
    if (st.size > 4 * 1024 * 1024) {
      return { ok: false, error: 'Spreadsheet exceeds 4 MB safe analysis limit.' };
    }
    const raw = fs.readFileSync(check.resolved, 'utf8');
    const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length === 0) {
      return { ok: true, path: check.resolved, columns: [], rowCount: 0, numericStats: {}, preview: [], summary: 'Spreadsheet is empty.' };
    }

    const delimiter = ext === '.tsv' ? '\t' : ',';
    const columns = parseDelimitedLine(lines[0], delimiter);
    const dataLines = lines.slice(1);
    const rows = dataLines.map((l) => parseDelimitedLine(l, delimiter));

    const numericStats: Record<string, { count: number; min: number; max: number; sum: number; avg: number }> = {};
    for (let colIdx = 0; colIdx < columns.length; colIdx++) {
      const colName = columns[colIdx] || `col_${colIdx + 1}`;
      let count = 0;
      let sum = 0;
      let min = Number.POSITIVE_INFINITY;
      let max = Number.NEGATIVE_INFINITY;
      for (const r of rows) {
        const val = r[colIdx];
        if (val === undefined || val === '') continue;
        const cleaned = val.replace(/[$,]/g, '');
        const num = Number(cleaned);
        if (Number.isFinite(num)) {
          count += 1;
          sum += num;
          if (num < min) min = num;
          if (num > max) max = num;
        }
      }
      if (count > 0 && count >= Math.ceil(rows.length * 0.5)) {
        numericStats[colName] = {
          count,
          min: Number(min.toFixed(2)),
          max: Number(max.toFixed(2)),
          sum: Number(sum.toFixed(2)),
          avg: Number((sum / count).toFixed(2)),
        };
      }
    }

    const maxPrev = Math.max(1, Math.min(20, Number(options?.previewRows ?? 5)));
    const preview = rows.slice(0, maxPrev).map((r) => {
      const obj: Record<string, string> = {};
      columns.forEach((c, i) => {
        obj[c || `col_${i + 1}`] = r[i] ?? '';
      });
      return obj;
    });

    const statKeys = Object.keys(numericStats);
    const summary = `Spreadsheet has ${rows.length} rows and ${columns.length} columns (${columns.slice(0, 6).join(', ')})${
      statKeys.length ? `. Numeric columns analyzed: ${statKeys.join(', ')}.` : '.'
    }`;

    return {
      ok: true,
      path: check.resolved,
      columns,
      rowCount: rows.length,
      numericStats,
      preview,
      summary,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export function inspectPdfBasic(
  filePath: string,
  options?: { allowedRoots?: string[] },
): {
  ok: boolean;
  path?: string;
  sizeBytes?: number;
  isValidPdfHeader?: boolean;
  estimatedPages?: number;
  title?: string | null;
  author?: string | null;
  extractedTextPreview?: string;
  needsOcrOrViewer?: boolean;
  note?: string;
  error?: string;
} {
  const check = resolveSafeUserPath(filePath, options?.allowedRoots || getDefaultSafeFileRoots());
  if (!check.ok) return { ok: false, error: check.error };
  try {
    const st = fs.statSync(check.resolved);
    if (st.size > 12 * 1024 * 1024) {
      return { ok: false, error: 'PDF exceeds 12 MB quick-inspection limit.' };
    }
    const buf = fs.readFileSync(check.resolved);
    const header = buf.subarray(0, 8).toString('latin1');
    const isValidPdfHeader = header.startsWith('%PDF-');
    if (!isValidPdfHeader) {
      return {
        ok: false,
        path: check.resolved,
        isValidPdfHeader: false,
        error: 'File does not start with a valid %PDF- header.',
      };
    }

    const latin = buf.toString('latin1');
    const pageMatches = latin.match(/\/Type\s*\/Page\b/g);
    const estimatedPages = pageMatches ? pageMatches.length : 1;
    const titleMatch = latin.match(/\/Title\s*\(([^()]{1,160})\)/);
    const authorMatch = latin.match(/\/Author\s*\(([^()]{1,120})\)/);

    const literalStrings = Array.from(latin.matchAll(/\(([^()\\]{4,140})\)\s*Tj/g))
      .map((m) => m[1].replace(/[^\x20-\x7E]/g, ' ').trim())
      .filter((s) => s.length >= 4);
    const preview = literalStrings.slice(0, 40).join(' ').slice(0, 1200);
    const needsOcrOrViewer = preview.length < 40;

    return {
      ok: true,
      path: check.resolved,
      sizeBytes: st.size,
      isValidPdfHeader: true,
      estimatedPages,
      title: titleMatch ? titleMatch[1].trim() : null,
      author: authorMatch ? authorMatch[1].trim() : null,
      extractedTextPreview: preview,
      needsOcrOrViewer,
      note: needsOcrOrViewer
        ? 'PDF uses compressed streams or scanned images. Open it in Chrome/Edge/Acrobat and use desktop screenshot + OCR to read full text.'
        : 'Extracted readable PDF text snippets and metadata.',
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export interface OrganizeMovePlan {
  from: string;
  to: string;
  fileName: string;
  category: string;
}

export function planFolderOrganization(
  folderPath: string,
  options?: { allowedRoots?: string[] },
): {
  ok: boolean;
  folder?: string;
  moves: OrganizeMovePlan[];
  byCategory: Record<string, number>;
  skipped: string[];
  error?: string;
} {
  const check = resolveSafeUserPath(folderPath, options?.allowedRoots || getDefaultSafeFileRoots());
  if (!check.ok) {
    return { ok: false, moves: [], byCategory: {}, skipped: [], error: check.error };
  }
  try {
    const st = fs.statSync(check.resolved);
    if (!st.isDirectory()) {
      return { ok: false, moves: [], byCategory: {}, skipped: [], error: 'Target path is not a folder.' };
    }
    const entries = fs.readdirSync(check.resolved, { withFileTypes: true }).slice(0, 500);
    const moves: OrganizeMovePlan[] = [];
    const byCategory: Record<string, number> = {};
    const skipped: string[] = [];

    for (const ent of entries) {
      if (!ent.isFile()) continue;
      if (SENSITIVE_SKIP_RE.test(ent.name)) {
        skipped.push(ent.name);
        continue;
      }
      const ext = path.extname(ent.name).toLowerCase();
      const category = CATEGORY_BY_EXT[ext] || 'Other';
      const from = path.join(check.resolved, ent.name);
      const to = path.join(check.resolved, category, ent.name);
      moves.push({ from, to, fileName: ent.name, category });
      byCategory[category] = (byCategory[category] || 0) + 1;
    }

    return { ok: true, folder: check.resolved, moves, byCategory, skipped };
  } catch (err) {
    return {
      ok: false,
      moves: [],
      byCategory: {},
      skipped: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function executeFolderOrganization(
  folderPath: string,
  options?: { approved?: boolean; allowedRoots?: string[] },
): {
  ok: boolean;
  requiresApproval?: boolean;
  safetyReason?: string;
  folder?: string;
  plannedMoves: OrganizeMovePlan[];
  movedCount: number;
  byCategory: Record<string, number>;
  manifestPath?: string | null;
  error?: string;
} {
  const plan = planFolderOrganization(folderPath, { allowedRoots: options?.allowedRoots });
  if (!plan.ok || !plan.folder) {
    return {
      ok: false,
      plannedMoves: [],
      movedCount: 0,
      byCategory: {},
      error: plan.error,
    };
  }

  if (plan.moves.length === 0) {
    return {
      ok: true,
      folder: plan.folder,
      plannedMoves: [],
      movedCount: 0,
      byCategory: {},
      manifestPath: null,
    };
  }

  if (options?.approved !== true) {
    return {
      ok: false,
      requiresApproval: true,
      safetyReason: `Organizing "${plan.folder}" will move ${plan.moves.length} file(s) into category subfolders. Confirm to proceed (a rollback manifest will be saved).`,
      folder: plan.folder,
      plannedMoves: plan.moves,
      movedCount: 0,
      byCategory: plan.byCategory,
    };
  }

  const completed: OrganizeMovePlan[] = [];
  for (const m of plan.moves) {
    const destDir = path.dirname(m.to);
    fs.mkdirSync(destDir, { recursive: true });
    let dest = m.to;
    if (fs.existsSync(dest)) {
      const ext = path.extname(m.fileName);
      const stem = path.basename(m.fileName, ext);
      let n = 1;
      while (fs.existsSync(dest) && n < 200) {
        dest = path.join(destDir, `${stem}_${n}${ext}`);
        n += 1;
      }
    }
    fs.renameSync(m.from, dest);
    completed.push({ ...m, to: dest });
  }

  const manifestPath = path.join(plan.folder, '.jarvis-organize-manifest.json');
  fs.writeFileSync(
    manifestPath,
    JSON.stringify({ organizedAt: new Date().toISOString(), moves: completed }, null, 2),
    'utf8',
  );

  return {
    ok: true,
    folder: plan.folder,
    plannedMoves: completed,
    movedCount: completed.length,
    byCategory: plan.byCategory,
    manifestPath,
  };
}
