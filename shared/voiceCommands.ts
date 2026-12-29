export type DesktopVoiceControlAction =
  | 'emergency_stop'
  | 'reset_emergency'
  | 'freeze_screen'
  | 'unfreeze_screen'
  | 'approve_safe_task'
  | 'approve'
  | 'deny'
  | 'pause'
  | 'resume';

export interface WakeMatchResult {
  matched: boolean;
  trailingCommand: string;
}

export interface VoiceControlContext {
  hasPendingApproval?: boolean;
  hasActiveTask?: boolean;
  emergencyStopped?: boolean;
  screenFrozen?: boolean;
}

export function normalizeSpeechText(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildWakeCandidates(assistantName?: string): string[] {
  const candidates = new Set<string>(['jarvis', 'jarvis soul']);
  const custom = normalizeSpeechText(assistantName || '');
  if (custom && custom.length >= 3) {
    candidates.add(custom);
    const firstWord = custom.split(' ')[0];
    if (firstWord && firstWord.length >= 3) {
      candidates.add(firstWord);
    }
  }
  return Array.from(candidates);
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function matchWakePhrase(rawTranscript: string, assistantName?: string): WakeMatchResult {
  const normalized = normalizeSpeechText(rawTranscript);
  if (!normalized) return { matched: false, trailingCommand: '' };

  if (/^(?:wake up|computer)\b/.test(normalized)) {
    const trailing = normalized.replace(/^(?:wake up|computer)\b/, '').trim();
    return { matched: true, trailingCommand: trailing };
  }

  const names = buildWakeCandidates(assistantName);
  for (const name of names) {
    const esc = escapeRegex(name);
    const re = new RegExp(`(?:^|\\b)(?:hey|ok|okay|hi|hello|yo)?\\s*${esc}(?:\\b|$)(.*)$`);
    const m = normalized.match(re);
    if (m) {
      const trailing = (m[1] || '').trim().replace(/^(?:please|can you|could you)\s+/, '').trim();
      return { matched: true, trailingCommand: trailing };
    }
  }

  return { matched: false, trailingCommand: '' };
}

export function isSleepPhrase(rawTranscript: string): boolean {
  const norm = normalizeSpeechText(rawTranscript);
  if (!norm) return false;
  return (
    /\b(?:go to sleep|sleep mode|stand ?by|stop listening|mute mic|goodbye jarvis|bye jarvis|thats all jarvis|end live voice)\b/.test(
      norm,
    )
  );
}

export function matchDesktopVoiceControl(
  rawTranscript: string,
  context: VoiceControlContext = {},
): DesktopVoiceControlAction | null {
  const norm = normalizeSpeechText(rawTranscript);
  if (!norm) return null;

  // 1. Check explicit emergency-stop reset BEFORE emergency_stop so "reset emergency stop" never re-trips stop.
  if (/\b(?:reset emergency stop|clear emergency stop|unlock desktop|reset safety stop)\b/.test(norm)) {
    return context.emergencyStopped === false ? null : 'reset_emergency';
  }

  // 1b. Check unfreeze BEFORE freeze so "unfreeze screen" never activates freeze.
  if (/\b(?:unfreeze screen|unfreeze display|unfreeze my screen|unlock screen|release screen)\b/.test(norm)) {
    return context.screenFrozen === false ? null : 'unfreeze_screen';
  }

  // 2. Emergency stop always takes top priority regardless of task state.
  if (
    /\b(?:emergency stop|stop everything|abort everything|abort desktop|abort task|halt desktop|freeze desktop|kill switch)\b/.test(
      norm,
    )
  ) {
    return 'emergency_stop';
  }

  // 2b. Safe reversible screen-freeze overlay command (distinct from emergency stop).
  if (/\b(?:freeze screen|freeze my screen|freeze the screen|freeze display|lock overlay)\b/.test(norm)) {
    return 'freeze_screen';
  }

  // 3. Approval responses ONLY trigger when a step is genuinely awaiting user confirmation.
  if (context.hasPendingApproval) {
    // Reject negations first so "do not approve" is never misread as approve.
    if (
      /\b(?:do not|dont|never|cannot|cant)\s+(?:approve|allow|confirm|proceed|run|do it)\b/.test(norm) ||
      /\b(?:deny|reject|decline|refuse|disapprove|cancel|cancel action|cancel step|skip it|stop that|no stop|no cancel)\b/.test(
        norm,
      )
    ) {
      return 'deny';
    }

    if (
      /\b(?:approve all safe|approve for this task|approve this task|allow all safe|allow for this task|trust this task)\b/.test(
        norm,
      )
    ) {
      return 'approve_safe_task';
    }

    if (
      /\b(?:approve|approve step|approve it|approve action|allow it|confirm|confirmed|go ahead|yes approve|yes confirm|yes go ahead|yes do it|yes proceed|proceed)\b/.test(
        norm,
      )
    ) {
      return 'approve';
    }
  }

  // 4. Pause / resume controls for active tasks.
  if (
    /\b(?:pause task|pause desktop|pause automation|hold on)\b/.test(norm) ||
    (context.hasActiveTask && /\b(?:pause|wait a second|hold)\b/.test(norm))
  ) {
    return 'pause';
  }

  if (
    /\b(?:resume task|resume desktop|resume automation|continue task|keep going)\b/.test(norm) ||
    (context.hasActiveTask && /\b(?:resume|continue)\b/.test(norm))
  ) {
    return 'resume';
  }

  return null;
}

export function describeApprovalForSpeech(summary: string): string {
  const clean = String(summary || 'Sensitive desktop action')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
  return `Permission required: ${clean}. Say approve, approve for this task, or deny.`;
}
