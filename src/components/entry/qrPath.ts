/** The light border every QR reader expects around the code, in modules. */
export const QR_QUIET_ZONE = 4;

type Modules = { size: number; get: (row: number, col: number) => boolean | number };

/**
 * SVG path for a QR matrix: one rectangle per horizontal run of dark modules
 * (not one per module), offset by the quiet zone. Several times shorter than a
 * per-module path, so it parses and draws faster.
 */
export function qrModulesToPath(modules: Modules, quietZone: number = QR_QUIET_ZONE): string {
  const n = modules.size;
  let d = '';
  for (let r = 0; r < n; r += 1) {
    let c = 0;
    while (c < n) {
      if (!modules.get(r, c)) {
        c += 1;
        continue;
      }
      const start = c;
      while (c < n && modules.get(r, c)) c += 1;
      const run = c - start;
      d += `M${start + quietZone} ${r + quietZone}h${run}v1h-${run}z`;
    }
  }
  return d;
}
