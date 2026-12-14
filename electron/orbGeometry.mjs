/**
 * @typedef {{ x: number; y: number; displayId?: string }} OrbPositionDoc
 * @typedef {{
 *   enabled: boolean;
 *   sizePx: number;
 *   position: OrbPositionDoc | null;
 *   alwaysOnTop: boolean;
 *   quality: 'LOW' | 'BALANCED' | 'HIGH';
 *   intensity: number;
 *   reducedMotion: boolean;
 *   warningSoundEnabled: boolean;
 *   warningVolume: number;
 *   webPreviewVisible: boolean;
 * }} OrbSettingsDoc
 */

/** @type {OrbSettingsDoc} */
export const DEFAULT_ORB_SETTINGS = {
  enabled: true,
  sizePx: 75,
  position: null,
  alwaysOnTop: true,
  quality: 'BALANCED',
  intensity: 1.0,
  reducedMotion: false,
  warningSoundEnabled: true,
  warningVolume: 0.35,
  webPreviewVisible: false,
};

export const ORB_GLOW_PADDING_PX = 36;

export function clampNumber(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

/**
 * @param {Partial<OrbSettingsDoc>} [input]
 * @param {OrbSettingsDoc} [base]
 * @returns {OrbSettingsDoc}
 */
export function sanitizeOrbSettings(input = {}, base = DEFAULT_ORB_SETTINGS) {
  const src = input && typeof input === 'object' ? input : {};
  const fallback = base && typeof base === 'object' ? base : DEFAULT_ORB_SETTINGS;
  const qualityRaw = typeof src.quality === 'string' ? src.quality.toUpperCase() : fallback.quality;
  /** @type {'LOW' | 'BALANCED' | 'HIGH'} */
  const quality =
    qualityRaw === 'LOW' || qualityRaw === 'BALANCED' || qualityRaw === 'HIGH'
      ? qualityRaw
      : 'BALANCED';

  /** @type {OrbPositionDoc | null} */
  let position = fallback.position ?? null;
  if (src.position === null) {
    position = null;
  } else if (
    src.position &&
    typeof src.position === 'object' &&
    Number.isFinite(Number(src.position.x)) &&
    Number.isFinite(Number(src.position.y))
  ) {
    position = {
      x: Math.round(Number(src.position.x)),
      y: Math.round(Number(src.position.y)),
      displayId:
        typeof src.position.displayId === 'string' ? src.position.displayId : undefined,
    };
  }

  return {
    enabled: typeof src.enabled === 'boolean' ? src.enabled : Boolean(fallback.enabled),
    sizePx: Math.round(clampNumber(src.sizePx ?? fallback.sizePx, 56, 112, 75)),
    position,
    alwaysOnTop:
      typeof src.alwaysOnTop === 'boolean' ? src.alwaysOnTop : Boolean(fallback.alwaysOnTop),
    quality,
    intensity: Number(clampNumber(src.intensity ?? fallback.intensity, 0.4, 1.5, 1.0).toFixed(2)),
    reducedMotion:
      typeof src.reducedMotion === 'boolean' ? src.reducedMotion : Boolean(fallback.reducedMotion),
    warningSoundEnabled:
      typeof src.warningSoundEnabled === 'boolean'
        ? src.warningSoundEnabled
        : Boolean(fallback.warningSoundEnabled),
    warningVolume: Number(
      clampNumber(src.warningVolume ?? fallback.warningVolume, 0, 1, 0.35).toFixed(2),
    ),
    webPreviewVisible:
      typeof src.webPreviewVisible === 'boolean'
        ? src.webPreviewVisible
        : Boolean(fallback.webPreviewVisible),
  };
}

export function computeOrbWindowSize(orbSizePx = 75) {
  const size = Math.round(clampNumber(orbSizePx, 56, 112, 75));
  return size + ORB_GLOW_PADDING_PX;
}

export function getDisplayWorkArea(display) {
  if (!display) {
    return { x: 0, y: 0, width: 1280, height: 720 };
  }
  return display.workArea || display.bounds || { x: 0, y: 0, width: 1280, height: 720 };
}

export function computeDefaultOrbPosition(displays = [], windowSize = 111, margin = 20) {
  const primary = displays.find((d) => d.isPrimary) || displays[0];
  const area = getDisplayWorkArea(primary);
  const x = Math.round(area.x + Math.max(8, area.width - windowSize - margin));
  const y = Math.round(area.y + Math.max(8, area.height - windowSize - margin));
  return {
    x,
    y,
    displayId: primary?.id ? String(primary.id) : undefined,
  };
}

export function pickTargetDisplay(position, displays = []) {
  if (!Array.isArray(displays) || displays.length === 0) return null;
  if (!position || !Number.isFinite(position.x) || !Number.isFinite(position.y)) {
    return displays.find((d) => d.isPrimary) || displays[0];
  }

  const cx = position.x;
  const cy = position.y;
  const containing = displays.find((d) => {
    const b = getDisplayWorkArea(d);
    return cx >= b.x && cx <= b.x + b.width && cy >= b.y && cy <= b.y + b.height;
  });
  if (containing) return containing;

  if (position.displayId) {
    const byId = displays.find((d) => String(d.id) === String(position.displayId));
    if (byId) return byId;
  }

  let best = displays[0];
  let bestDist = Infinity;
  for (const d of displays) {
    const b = getDisplayWorkArea(d);
    const dx = Math.max(b.x - cx, 0, cx - (b.x + b.width));
    const dy = Math.max(b.y - cy, 0, cy - (b.y + b.height));
    const dist = dx * dx + dy * dy;
    if (dist < bestDist) {
      bestDist = dist;
      best = d;
    }
  }
  return best;
}

export function clampOrbPositionToDisplays(position, displays = [], windowSize = 111) {
  if (!Array.isArray(displays) || displays.length === 0) {
    return position || { x: 1100, y: 580 };
  }
  if (!position || !Number.isFinite(position.x) || !Number.isFinite(position.y)) {
    return computeDefaultOrbPosition(displays, windowSize);
  }

  const half = Math.round(windowSize / 2);
  const display = pickTargetDisplay(
    { x: position.x + half, y: position.y + half, displayId: position.displayId },
    displays,
  );
  const area = getDisplayWorkArea(display);
  const minX = area.x + 4;
  const minY = area.y + 4;
  const maxX = Math.max(minX, area.x + area.width - windowSize - 4);
  const maxY = Math.max(minY, area.y + area.height - windowSize - 4);

  return {
    x: Math.round(Math.max(minX, Math.min(maxX, position.x))),
    y: Math.round(Math.max(minY, Math.min(maxY, position.y))),
    displayId: display?.id ? String(display.id) : undefined,
  };
}

export function computeCompactMenuBounds(
  orbBounds,
  menuWidth = 256,
  menuHeight = 310,
  displays = [],
) {
  const halfX = orbBounds.x + Math.round(orbBounds.width / 2);
  const halfY = orbBounds.y + Math.round(orbBounds.height / 2);
  const display = pickTargetDisplay({ x: halfX, y: halfY }, displays);
  const area = getDisplayWorkArea(display);

  // Prefer opening above and left-aligned cleanly to the orb; flip below/right if near edge
  let x = orbBounds.x + orbBounds.width - menuWidth;
  if (x < area.x + 8) {
    x = orbBounds.x;
  }
  let y = orbBounds.y - menuHeight - 8;
  if (y < area.y + 8) {
    y = orbBounds.y + orbBounds.height + 8;
  }

  const maxX = Math.max(area.x + 8, area.x + area.width - menuWidth - 8);
  const maxY = Math.max(area.y + 8, area.y + area.height - menuHeight - 8);

  return {
    x: Math.round(Math.max(area.x + 8, Math.min(maxX, x))),
    y: Math.round(Math.max(area.y + 8, Math.min(maxY, y))),
    width: menuWidth,
    height: menuHeight,
  };
}
