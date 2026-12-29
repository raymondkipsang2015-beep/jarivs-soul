import { describe, expect, it } from 'vitest';
import {
  describeApprovalForSpeech,
  isSleepPhrase,
  matchDesktopVoiceControl,
  matchWakePhrase,
} from '../shared/voiceCommands';

describe('Hands-Free Voice Command & Safety Approval Parser', () => {
  it('detects wake phrases and extracts trailing spoken commands', () => {
    expect(matchWakePhrase('Hey Jarvis')).toEqual({
      matched: true,
      trailingCommand: '',
    });
    expect(matchWakePhrase('Okay Jarvis, open Notepad')).toEqual({
      matched: true,
      trailingCommand: 'open notepad',
    });
    expect(matchWakePhrase('Jarvis please check my open browser tabs')).toEqual({
      matched: true,
      trailingCommand: 'check my open browser tabs',
    });
    expect(matchWakePhrase('Hey Friday open Chrome', 'Friday')).toEqual({
      matched: true,
      trailingCommand: 'open chrome',
    });
    expect(matchWakePhrase('The weather looks nice today')).toEqual({
      matched: false,
      trailingCommand: '',
    });
  });

  it('detects sleep phrases to return to wake-word standby', () => {
    expect(isSleepPhrase('go to sleep')).toBe(true);
    expect(isSleepPhrase('okay stop listening')).toBe(true);
    expect(isSleepPhrase('goodbye Jarvis')).toBe(true);
    expect(isSleepPhrase('open calculator')).toBe(false);
  });

  it('always prioritizes emergency stop regardless of task state', () => {
    expect(matchDesktopVoiceControl('emergency stop')).toBe('emergency_stop');
    expect(matchDesktopVoiceControl('stop everything right now')).toBe('emergency_stop');
    expect(
      matchDesktopVoiceControl('abort desktop', { hasPendingApproval: true, hasActiveTask: true }),
    ).toBe('emergency_stop');
  });

  it('requires pending approval state before matching approve or deny commands', () => {
    expect(matchDesktopVoiceControl('approve', { hasPendingApproval: false })).toBeNull();
    expect(matchDesktopVoiceControl('go ahead', { hasPendingApproval: false })).toBeNull();
    expect(matchDesktopVoiceControl('deny', { hasPendingApproval: false })).toBeNull();

    expect(matchDesktopVoiceControl('approve', { hasPendingApproval: true })).toBe('approve');
    expect(matchDesktopVoiceControl('yes go ahead', { hasPendingApproval: true })).toBe('approve');
    expect(matchDesktopVoiceControl('approve for this task', { hasPendingApproval: true })).toBe(
      'approve_safe_task',
    );
    expect(matchDesktopVoiceControl('approve all safe', { hasPendingApproval: true })).toBe(
      'approve_safe_task',
    );
    expect(matchDesktopVoiceControl('deny', { hasPendingApproval: true })).toBe('deny');
    expect(matchDesktopVoiceControl("don't approve that", { hasPendingApproval: true })).toBe('deny');
    expect(matchDesktopVoiceControl('do not allow it', { hasPendingApproval: true })).toBe('deny');
    expect(matchDesktopVoiceControl('cancel action', { hasPendingApproval: true })).toBe('deny');
  });

  it('matches pause, resume, and reset emergency stop safely', () => {
    expect(matchDesktopVoiceControl('pause task')).toBe('pause');
    expect(matchDesktopVoiceControl('pause', { hasActiveTask: false })).toBeNull();
    expect(matchDesktopVoiceControl('pause', { hasActiveTask: true })).toBe('pause');
    expect(matchDesktopVoiceControl('resume', { hasActiveTask: true })).toBe('resume');
    expect(matchDesktopVoiceControl('reset emergency stop', { emergencyStopped: true })).toBe(
      'reset_emergency',
    );
    expect(matchDesktopVoiceControl('reset emergency stop', { emergencyStopped: false })).toBeNull();
  });

  it('formats spoken approval prompts cleanly and concisely', () => {
    const prompt = describeApprovalForSpeech('Delete   old_notes.txt   from Desktop');
    expect(prompt).toBe(
      'Permission required: Delete old_notes.txt from Desktop. Say approve, approve for this task, or deny.',
    );
  });
});
