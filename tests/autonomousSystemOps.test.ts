import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildAutonomousPlan,
  executeModularTool,
  listModularTools,
} from '../server/desktop/modularToolHub';
import {
  analyzeSpreadsheetCsv,
  diagnosePerformanceCulprits,
  executeFolderOrganization,
  inspectPdfBasic,
  planFolderOrganization,
  runNetworkDiagnostics,
} from '../server/desktop/systemOps';

describe('Autonomous system ops & modular tool hub', () => {
  let tmpDir = '';

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jtest-sysops-'));
    fs.writeFileSync(path.join(tmpDir, 'notes.txt'), 'hello', 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'photo.png'), 'png', 'utf8');
    fs.writeFileSync(path.join(tmpDir, '.env'), 'SECRET=nope', 'utf8');
    fs.writeFileSync(
      path.join(tmpDir, 'sales.csv'),
      'Item,Amount,Quantity\nLaptop,1200,2\nMouse,25,10\nKeyboard,75,4\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(tmpDir, 'sample.pdf'),
      '%PDF-1.4\n/Type /Page\n/Title (Quarterly Report)\n/Author (Raymond)\n(Revenue increased strongly this quarter) Tj\n',
      'utf8',
    );
  });

  afterEach(() => {
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('diagnoses live OS memory/CPU and processes cleanly', async () => {
    const diag = await diagnosePerformanceCulprits(5);
    expect(diag.ok).toBe(true);
    expect(diag.totalRamGb).toBeGreaterThan(0);
    expect(diag.cpuCores).toBeGreaterThan(0);
    expect(diag.summary.length).toBeGreaterThan(10);
  });

  it('rejects invalid hostnames in network diagnostics without invoking shell', async () => {
    const bad = await runNetworkDiagnostics('google.com; rm -rf /');
    expect(bad.ok).toBe(false);
    expect(bad.error).toContain('Invalid hostname');
  });

  it('analyzes CSV spreadsheets with numeric min/max/sum/avg statistics', () => {
    const res = analyzeSpreadsheetCsv(path.join(tmpDir, 'sales.csv'), { allowedRoots: [tmpDir] });
    expect(res.ok).toBe(true);
    expect(res.rowCount).toBe(3);
    expect(res.columns).toEqual(['Item', 'Amount', 'Quantity']);
    expect(res.numericStats?.Amount).toEqual({
      count: 3,
      min: 25,
      max: 1200,
      sum: 1300,
      avg: 433.33,
    });
  });

  it('inspects PDF header, metadata, page estimate, and readable text', () => {
    const res = inspectPdfBasic(path.join(tmpDir, 'sample.pdf'), { allowedRoots: [tmpDir] });
    expect(res.ok).toBe(true);
    expect(res.isValidPdfHeader).toBe(true);
    expect(res.estimatedPages).toBe(1);
    expect(res.title).toBe('Quarterly Report');
    expect(res.extractedTextPreview).toContain('Revenue increased');
  });

  it('organizes folders safely with approval gating, secret skipping, and rollback manifest', () => {
    const plan = planFolderOrganization(tmpDir, { allowedRoots: [tmpDir] });
    expect(plan.ok).toBe(true);
    expect(plan.skipped).toContain('.env');
    expect(plan.byCategory.Documents).toBe(2); // notes.txt + sample.pdf
    expect(plan.byCategory.Images).toBe(1);
    expect(plan.byCategory.Spreadsheets).toBe(1);

    const denied = executeFolderOrganization(tmpDir, { allowedRoots: [tmpDir], approved: false });
    expect(denied.ok).toBe(false);
    expect(denied.requiresApproval).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, 'notes.txt'))).toBe(true);

    const executed = executeFolderOrganization(tmpDir, { allowedRoots: [tmpDir], approved: true });
    expect(executed.ok).toBe(true);
    expect(executed.movedCount).toBe(4);
    expect(fs.existsSync(path.join(tmpDir, 'Documents', 'notes.txt'))).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, 'Images', 'photo.png'))).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, 'Spreadsheets', 'sales.csv'))).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, '.env'))).toBe(true);
    expect(executed.manifestPath && fs.existsSync(executed.manifestPath)).toBe(true);
  });

  it('lists modular tools, gates approval via hub dispatch, and builds autonomous execution plans', async () => {
    const catalog = listModularTools();
    expect(catalog.length).toBeGreaterThanOrEqual(12);
    expect(catalog.some((t) => t.id === 'system.diagnose_performance')).toBe(true);
    expect(catalog.some((t) => t.id === 'files.organize_folder')).toBe(true);

    const blocked = await executeModularTool(
      'coding.edit_with_backup',
      { filePath: 'README.md', content: 'test' },
      { approved: false },
    );
    expect(blocked.ok).toBe(false);
    expect(blocked.requiresApproval).toBe(true);

    const unknown = await executeModularTool('nope.missing');
    expect(unknown.ok).toBe(false);

    const plan = buildAutonomousPlan('Organize my downloads folder');
    expect(plan.intent).toBe('organize_folder');
    expect(plan.steps[0].phase).toBe('UNDERSTAND');
    expect(plan.steps[plan.steps.length - 1].phase).toBe('COMPLETE');

    const perfPlan = buildAutonomousPlan('Find the application causing performance problems');
    expect(perfPlan.intent).toBe('performance_diagnosis');
    expect(perfPlan.recommendedTools).toContain('system.diagnose_performance');

    const codePlan = buildAutonomousPlan('Open my project, find the error, fix it and test the app');
    expect(codePlan.intent).toBe('software_engineering');
    expect(codePlan.recommendedTools).toContain('coding.check');
  });
});
