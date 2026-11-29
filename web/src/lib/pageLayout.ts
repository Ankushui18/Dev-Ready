import type { DevReadyBundle } from '../types';

export interface PageArtboardPlacement {
  screen: DevReadyBundle;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PageArtboardLayout {
  items: PageArtboardPlacement[];
  bounds: {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    width: number;
    height: number;
  };
  usedFigmaCoords: boolean;
}

const DEFAULT_GAP_X = 80;
const DEFAULT_GAP_Y = 120;
const MAX_ROW_WIDTH = 3600;
const MAX_FIGMA_SPAN = 24000;

/**
 * Computes Figma-style 2D canvas positions for all artboards on the active page.
 * Preserves authentic Figma (canvasX, canvasY) spatial layout whenever every screen
 * provides valid non-overlapping coordinates; otherwise arranges them cleanly in rows.
 */
export function computePageArtboardLayout(screens: DevReadyBundle[]): PageArtboardLayout {
  if (screens.length === 0) {
    return {
      items: [],
      bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 },
      usedFigmaCoords: false
    };
  }

  if (screens.length === 1) {
    const s = screens[0];
    return {
      items: [{ screen: s, x: 0, y: 0, width: s.width, height: s.height }],
      bounds: { minX: 0, minY: 0, maxX: s.width, maxY: s.height, width: s.width, height: s.height },
      usedFigmaCoords: typeof s.canvasX === 'number' && typeof s.canvasY === 'number'
    };
  }

  const allHaveCoords = screens.every(
    s => typeof s.canvasX === 'number' && Number.isFinite(s.canvasX) && typeof s.canvasY === 'number' && Number.isFinite(s.canvasY)
  );

  if (allHaveCoords) {
    // Ensure coordinates are distinct and within a reasonable spatial span
    const coordKeys = new Set(screens.map(s => `${Math.round(s.canvasX!)}:${Math.round(s.canvasY!)}`));
    if (coordKeys.size === screens.length) {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const s of screens) {
        const cx = s.canvasX!;
        const cy = s.canvasY!;
        if (cx < minX) minX = cx;
        if (cy < minY) minY = cy;
        if (cx + s.width > maxX) maxX = cx + s.width;
        if (cy + s.height > maxY) maxY = cy + s.height;
      }
      const spanW = maxX - minX;
      const spanH = maxY - minY;
      if (spanW > 0 && spanH > 0 && spanW <= MAX_FIGMA_SPAN && spanH <= MAX_FIGMA_SPAN) {
        const items: PageArtboardPlacement[] = screens.map(s => ({
          screen: s,
          x: Math.round((s.canvasX! - minX) * 100) / 100,
          y: Math.round((s.canvasY! - minY) * 100) / 100,
          width: s.width,
          height: s.height
        }));
        return {
          items,
          bounds: { minX: 0, minY: 0, maxX: spanW, maxY: spanH, width: spanW, height: spanH },
          usedFigmaCoords: true
        };
      }
    }
  }

  // Fallback: clean Figma-style horizontal rows with 80px horizontal gap
  const items: PageArtboardPlacement[] = [];
  let cursorX = 0;
  let cursorY = 0;
  let rowMaxH = 0;
  let maxX = 0;
  let maxY = 0;

  for (let i = 0; i < screens.length; i++) {
    const s = screens[i];
    if (i > 0 && cursorX + s.width > MAX_ROW_WIDTH) {
      cursorX = 0;
      cursorY += rowMaxH + DEFAULT_GAP_Y;
      rowMaxH = 0;
    }
    items.push({
      screen: s,
      x: cursorX,
      y: cursorY,
      width: s.width,
      height: s.height
    });
    if (cursorX + s.width > maxX) maxX = cursorX + s.width;
    if (cursorY + s.height > maxY) maxY = cursorY + s.height;
    if (s.height > rowMaxH) rowMaxH = s.height;
    cursorX += s.width + DEFAULT_GAP_X;
  }

  return {
    items,
    bounds: { minX: 0, minY: 0, maxX, maxY, width: maxX, height: maxY },
    usedFigmaCoords: false
  };
}
