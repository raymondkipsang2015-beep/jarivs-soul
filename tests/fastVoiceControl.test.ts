import { describe, expect, it } from 'vitest';
import { parseFastVoiceIntent } from '../shared/fastVoiceIntent';
import { executeFastVoiceCommand } from '../server/desktop/voiceControlExecutor';

describe('Fast voice-to-PC intent parser', () => {
  it('parses everyday PC, media, settings, folder, search, and diagnostics voice commands', () => {
    expect(parseFastVoiceIntent('open chrome')).toMatchObject({ kind: 'open_app', target: 'chrome' });
    expect(parseFastVoiceIntent('Please launch VS Code')).toMatchObject({ kind: 'open_app', target: 'vs code' });
    expect(parseFastVoiceIntent('switch to notepad')).toMatchObject({ kind: 'switch_window', target: 'notepad' });
    expect(parseFastVoiceIntent('volume up')?.kind).toBe('volume_up');
    expect(parseFastVoiceIntent('mute volume')?.kind).toBe('volume_mute');
    expect(parseFastVoiceIntent('next track')?.kind).toBe('media_next');
    expect(parseFastVoiceIntent('pause music')?.kind).toBe('media_play_pause');
    expect(parseFastVoiceIntent('show desktop')?.kind).toBe('show_desktop');
    expect(parseFastVoiceIntent('open wifi settings')).toMatchObject({ kind: 'open_setting', target: 'wifi' });
    expect(parseFastVoiceIntent('open task manager')).toMatchObject({ kind: 'open_setting', target: 'taskmgr' });
    expect(parseFastVoiceIntent('open my downloads folder')).toMatchObject({ kind: 'open_user_folder', target: 'Downloads' });
    expect(parseFastVoiceIntent('find my project folder jarvis')).toMatchObject({ kind: 'find_project_folder', query: 'jarvis' });
    expect(parseFastVoiceIntent('search chrome for William Ruto')).toMatchObject({ kind: 'browser_search', query: 'william ruto' });
    expect(parseFastVoiceIntent('check my computer performance')?.kind).toBe('diagnose_performance');
    expect(parseFastVoiceIntent('check my internet')?.kind).toBe('network_diagnostics');
    expect(parseFastVoiceIntent('take a screenshot')?.kind).toBe('take_screenshot');
    expect(parseFastVoiceIntent('minimize unnecessary windows')).toMatchObject({ kind: 'cleanup_windows', mode: 'minimize' });
  });

  it('marks destructive or sensitive voice commands as requiring explicit approval', () => {
    expect(parseFastVoiceIntent('close chrome')).toMatchObject({ kind: 'close_app', target: 'chrome', requiresApproval: true });
    expect(parseFastVoiceIntent('close all unnecessary windows')).toMatchObject({ kind: 'cleanup_windows', mode: 'close', requiresApproval: true });
    expect(parseFastVoiceIntent('lock my computer')).toMatchObject({ kind: 'lock_pc', requiresApproval: true });
  });

  it('hands off complex multi-step requests to AI/Live Voice instead of oversimplifying', () => {
    expect(parseFastVoiceIntent('open notepad and type 2 paragraphs about Kenya')).toBeNull();
    expect(parseFastVoiceIntent('open chrome and search for William Ruto then prepare a report')).toBeNull();
    expect(parseFastVoiceIntent('open this document')).toBeNull();
  });
});

describe('Fast voice-to-PC executor safety & honest offline reporting', () => {
  it('blocks close_app and lock_pc without explicit approval', async () => {
    const closeRes = await executeFastVoiceCommand('close chrome', { approved: false });
    expect(closeRes.matched).toBe(true);
    expect(closeRes.requiresApproval).toBe(true);
    expect(closeRes.ok).toBe(false);

    const lockRes = await executeFastVoiceCommand('lock my pc', { approved: false });
    expect(lockRes.requiresApproval).toBe(true);
    expect(lockRes.ok).toBe(false);
  });

  it('executes performance diagnosis instantly even without Electron', async () => {
    const diag = await executeFastVoiceCommand('check my computer performance');
    expect(diag.matched).toBe(true);
    expect(diag.ok).toBe(true);
    expect(diag.spokenReply.length).toBeGreaterThan(10);
  });

  it('reports honestly when Windows Electron bridge is unavailable', async () => {
    const vol = await executeFastVoiceCommand('volume up');
    expect(vol.matched).toBe(true);
    expect(vol.ok).toBe(false);
    expect(vol.spokenReply).toContain('Windows desktop app');
  });
});
