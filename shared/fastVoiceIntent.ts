export type FastVoiceIntentKind =
  | 'volume_up'
  | 'volume_down'
  | 'volume_mute'
  | 'media_play_pause'
  | 'media_next'
  | 'media_prev'
  | 'show_desktop'
  | 'open_setting'
  | 'open_user_folder'
  | 'find_project_folder'
  | 'open_app'
  | 'switch_window'
  | 'close_app'
  | 'browser_search'
  | 'diagnose_performance'
  | 'network_diagnostics'
  | 'cleanup_windows'
  | 'take_screenshot'
  | 'open_camera'
  | 'close_camera'
  | 'describe_camera'
  | 'discover_pc_features'
  | 'lock_pc';

export interface ParsedFastVoiceIntent {
  kind: FastVoiceIntentKind;
  target?: string;
  query?: string;
  mode?: 'minimize' | 'close';
  requiresApproval?: boolean;
  raw: string;
}

const KNOWN_USER_FOLDERS: Record<string, string> = {
  downloads: 'Downloads',
  download: 'Downloads',
  documents: 'Documents',
  document: 'Documents',
  docs: 'Documents',
  desktop: 'Desktop',
  pictures: 'Pictures',
  photos: 'Pictures',
  music: 'Music',
  videos: 'Videos',
};

const KNOWN_SETTINGS: Array<{ pattern: RegExp; key: string }> = [
  { pattern: /\b(wifi|wi fi|wireless)\s+settings?\b/, key: 'wifi' },
  { pattern: /\bbluetooth\s+settings?\b/, key: 'bluetooth' },
  { pattern: /\b(display|screen|brightness)\s+settings?\b/, key: 'display' },
  { pattern: /\b(sound|audio|volume)\s+settings?\b/, key: 'sound' },
  { pattern: /\bnetwork\s+settings?\b/, key: 'network' },
  { pattern: /\b(power|battery)\s+settings?\b/, key: 'battery' },
  { pattern: /\b(windows\s+)?update\s+settings?\b/, key: 'update' },
  { pattern: /\btask\s+manager\b/, key: 'taskmgr' },
  { pattern: /\bcontrol\s+panel\b/, key: 'controlpanel' },
  { pattern: /\b(system|windows|pc)?\s*settings\b/, key: 'settings' },
];

function cleanUtterance(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9\s.+_-]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^(?:please|can you|could you|would you|go ahead and|just)\s+/, '')
    .trim();
}

export function parseFastVoiceIntent(rawUtterance: string): ParsedFastVoiceIntent | null {
  const s = cleanUtterance(rawUtterance);
  if (!s || s.length < 3) return null;

  // Complex multi-step utterances ("open notepad and type 2 paragraphs about...") belong in the AI planner / Live Voice.
  if (/\b(and then|then |and type |and write |and search |and summarize |and fix |and create |prepare a report)\b/.test(s)) {
    return null;
  }

  // 1. Volume controls
  if (/\b(mute|mute audio|mute volume|mute sound|silence audio|unmute|unmute volume|unmute audio)\b/.test(s)) {
    return { kind: 'volume_mute', raw: rawUtterance };
  }
  if (/\b(volume up|turn up(?: the)? volume|louder|increase volume|raise volume)\b/.test(s)) {
    return { kind: 'volume_up', raw: rawUtterance };
  }
  if (/\b(volume down|turn down(?: the)? volume|quieter|lower volume|decrease volume)\b/.test(s)) {
    return { kind: 'volume_down', raw: rawUtterance };
  }

  // 2. Media controls
  if (/\b(next song|next track|skip song|skip track)\b/.test(s)) {
    return { kind: 'media_next', raw: rawUtterance };
  }
  if (/\b(previous song|previous track|last song|prev track)\b/.test(s)) {
    return { kind: 'media_prev', raw: rawUtterance };
  }
  if (/\b(play music|pause music|play pause|resume music|pause media|play media|stop music)\b/.test(s)) {
    return { kind: 'media_play_pause', raw: rawUtterance };
  }

  // 3. Desktop & window overview
  if (/\b(show desktop|show my desktop|minimize all|minimize all windows|hide all windows)\b/.test(s)) {
    return { kind: 'show_desktop', raw: rawUtterance };
  }
  if (/\b(take a screenshot|capture my screen|screenshot|look at my screen|what is on my screen)\b/.test(s)) {
    return { kind: 'take_screenshot', raw: rawUtterance };
  }
  if (/\b(close|stop|turn off|disable|shut off|hide)\s+(?:the\s+|my\s+)?(camera|webcam)\b/.test(s)) {
    return { kind: 'close_camera', raw: rawUtterance };
  }
  if (/\b(look at what is happening|describe what you (?:can )?see|what do you see|analyze (?:the )?(?:camera|webcam|scene)|look through (?:my |the )?(?:camera|webcam))\b/.test(s)) {
    return { kind: 'describe_camera', raw: rawUtterance };
  }
  if (/\b(open|activate|start|enable|turn on|launch|show)\s+(?:the\s+|my\s+)?(camera|webcam)\b/.test(s)) {
    return { kind: 'open_camera', raw: rawUtterance };
  }
  if (/\b(discover|list|scan|check|what)\b.*\b(installed apps?|pc features?|hardware|audio devices?|bluetooth|devices?|capabilities|storage drives?|system info)\b/.test(s)) {
    return { kind: 'discover_pc_features', raw: rawUtterance };
  }
  if (/\b(lock my computer|lock my pc|lock windows|lock workstation)\b/.test(s)) {
    return { kind: 'lock_pc', requiresApproval: true, raw: rawUtterance };
  }

  // 4. Diagnostics (read-only, ultra-fast)
  if (/\b(check(?: my)?(?: computer| pc)? performance|why is my (?:pc|computer|laptop) slow|system performance|what is using my ram|find performance culprit|check ram|check cpu)\b/.test(s)) {
    return { kind: 'diagnose_performance', raw: rawUtterance };
  }
  if (/\b(check(?: my)? internet|check network|test(?: my)? wifi|am i online|network diagnostics|internet connection)\b/.test(s)) {
    return { kind: 'network_diagnostics', raw: rawUtterance };
  }

  // 5. Window cleanup
  if (/\bminimize\s+(?:all\s+)?unnecessary\s+windows\b/.test(s)) {
    return { kind: 'cleanup_windows', mode: 'minimize', raw: rawUtterance };
  }
  if (/\bclose\s+(?:all\s+)?unnecessary\s+windows\b/.test(s)) {
    return { kind: 'cleanup_windows', mode: 'close', requiresApproval: true, raw: rawUtterance };
  }

  // 6. Browser search
  const searchMatch = s.match(
    /^(?:search|google|look up|find online)(?:\s+(?:on\s+)?(?:chrome|edge|browser|google))?\s+(?:for\s+|about\s+)?(.+)$/,
  );
  if (searchMatch && searchMatch[1].trim().length >= 2) {
    return {
      kind: 'browser_search',
      query: searchMatch[1].trim(),
      raw: rawUtterance,
    };
  }

  // 7. Windows settings & utilities
  for (const item of KNOWN_SETTINGS) {
    if (/^(?:open|launch|show|go to)\s+/.test(s) && item.pattern.test(s)) {
      return { kind: 'open_setting', target: item.key, raw: rawUtterance };
    }
  }

  // 8. Project folder search & open
  const projMatch = s.match(
    /^(?:find|locate|open)\s+(?:my\s+)?project(?:\s+folder)?\s+(.+)$/,
  );
  if (projMatch && projMatch[1].trim().length >= 2) {
    return {
      kind: 'find_project_folder',
      query: projMatch[1].trim(),
      raw: rawUtterance,
    };
  }

  // 9. Standard user folder open
  const folderMatch = s.match(
    /^(?:open|show)\s+(?:my\s+)?(downloads?|documents?|docs|desktop|pictures|photos|music|videos?)(?:\s+folder)?$/,
  );
  if (folderMatch) {
    const mapped = KNOWN_USER_FOLDERS[folderMatch[1]];
    if (mapped) {
      return { kind: 'open_user_folder', target: mapped, raw: rawUtterance };
    }
  }

  // 10. Switch / focus window
  const switchMatch = s.match(/^(?:switch to|focus|bring up|show me)\s+(.+)$/);
  if (switchMatch && switchMatch[1].trim().length >= 2) {
    return { kind: 'switch_window', target: switchMatch[1].trim(), raw: rawUtterance };
  }

  // 11. Close specific application (requires approval so unsaved work is protected)
  const closeMatch = s.match(/^(?:close|quit|exit)\s+(.+)$/);
  if (closeMatch && closeMatch[1].trim().length >= 2) {
    return {
      kind: 'close_app',
      target: closeMatch[1].trim(),
      requiresApproval: true,
      raw: rawUtterance,
    };
  }

  // 12. Launch any installed application
  const openMatch = s.match(/^(?:open|launch|start|run)\s+(.+)$/);
  if (openMatch && openMatch[1].trim().length >= 2 && openMatch[1].trim().length <= 60) {
    const target = openMatch[1].trim();
    // Skip vague references that need screen/AI context
    if (/^(this|that|it|the file|this document|my project)$/.test(target)) {
      return null;
    }
    return { kind: 'open_app', target, raw: rawUtterance };
  }

  return null;
}
