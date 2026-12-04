import type { DiagnosticEvent } from './log';

export type DiagnosticContext = {
  appName: string;
  appId?: string;
  version?: string;
  build?: string;
  os: string;
  device?: string;
  generatedAt: number;
};

function iso(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** Plain-text report for the share sheet (email, messages). Newest event first. */
export function buildDiagnosticReport(events: readonly DiagnosticEvent[], ctx: DiagnosticContext): string {
  const lines: string[] = [
    `${ctx.appName} diagnostic report`,
    `Generated: ${iso(ctx.generatedAt)}`,
    `App: ${ctx.version ?? 'unknown'}${ctx.build ? ` (build ${ctx.build})` : ''}${ctx.appId ? ` · ${ctx.appId}` : ''}`,
    `OS: ${ctx.os}${ctx.device ? ` · ${ctx.device}` : ''}`,
    '',
  ];
  if (events.length === 0) {
    lines.push('No errors recorded.');
  } else {
    lines.push(`Recent errors (${events.length}, newest first):`);
    for (const e of [...events].reverse()) {
      lines.push('');
      const repeat = e.count > 1 ? ` ×${e.count}` : '';
      const where = e.route ? ` · screen ${e.route}` : '';
      lines.push(`[${iso(e.at)}] ${e.level.toUpperCase()} ${e.source}${repeat}${where}`);
      lines.push(e.message);
      for (const frame of e.stack) lines.push(`  at ${frame}`);
    }
  }
  lines.push('', 'This report has no vault entries, usernames, passwords, codes or websites.');
  return lines.join('\n');
}
