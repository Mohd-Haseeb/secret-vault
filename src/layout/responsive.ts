import { useWindowDimensions } from 'react-native';

/**
 * Window size classes, following Material's breakpoints (in dp):
 * - compact:  phones in portrait (< 600)
 * - medium:   foldables, small tablets, narrow desktop windows (600–839)
 * - expanded: tablets in landscape and desktop windows (>= 840)
 *
 * Based on the *window* size, not the device, so it adapts live as a
 * desktop-mode window is resized.
 */
export type SizeClass = 'compact' | 'medium' | 'expanded';

export type ResponsiveLayout = {
  width: number;
  sizeClass: SizeClass;
  /** Two-pane layouts (sidebar + content) are used. */
  isExpanded: boolean;
  /** Anything wider than a phone. */
  isWide: boolean;
  /** Columns for the vault entry grid. */
  entryColumns: number;
  /** Max width for single-column content (detail, editor). */
  readableMaxWidth: number;
  /** Max width for full-page layouts (vault list, settings). */
  pageMaxWidth: number;
};

export const MEDIUM_MIN_WIDTH = 600;
export const EXPANDED_MIN_WIDTH = 840;
export const SIDEBAR_WIDTH = 320;

export function resolveLayout(width: number): ResponsiveLayout {
  const sizeClass: SizeClass =
    width >= EXPANDED_MIN_WIDTH
      ? 'expanded'
      : width >= MEDIUM_MIN_WIDTH
        ? 'medium'
        : 'compact';

  let entryColumns = 1;
  if (sizeClass === 'medium') entryColumns = 2;
  if (sizeClass === 'expanded') entryColumns = width >= 1280 ? 3 : 2;

  return {
    width,
    sizeClass,
    isExpanded: sizeClass === 'expanded',
    isWide: sizeClass !== 'compact',
    entryColumns,
    readableMaxWidth: sizeClass === 'compact' ? width : 820,
    pageMaxWidth: 1400,
  };
}

export function useResponsiveLayout(): ResponsiveLayout {
  const { width } = useWindowDimensions();
  return resolveLayout(width);
}

/** Splits items into rows of `columns`, for simple equal-width grids. */
export function chunk<T>(items: T[], columns: number): T[][] {
  const size = Math.max(1, Math.floor(columns));
  const rows: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    rows.push(items.slice(index, index + size));
  }
  return rows;
}
