/**
 * The printable emergency sheet: how to get the vault back, with blank lines for the passwords to
 * be written by hand. It never holds a secret. Pure: the screen previews the same content.
 */

export type EmergencySheetInput = {
  /** The automatic-backup folder's name, when one is chosen. */
  backupFolder: string | null;
  /** Only then is there a line for the vault password. */
  usesVaultPassword: boolean;
};

export type PaperSize = 'a4' | 'letter';

/** Page size in points, as expo-print expects. */
export const PAPER_POINTS: Record<PaperSize, { width: number; height: number }> = {
  a4: { width: 595, height: 842 },
  letter: { width: 612, height: 792 },
};

/** US Letter where it is the norm, A4 everywhere else. */
export function paperForLocale(locale: string | undefined): PaperSize {
  return /[-_](US|CA|MX|PH|CL|CO|VE)\b/i.test(locale ?? '') ? 'letter' : 'a4';
}

export type EmergencySheetContent = {
  title: string;
  about: string;
  backupsTitle: string;
  backups: string;
  stepsTitle: string;
  steps: string[];
  linesTitle: string;
  lines: string[];
  warningTitle: string;
  warning: string;
};

export function emergencySheetContent({
  backupFolder,
  usesVaultPassword,
}: EmergencySheetInput): EmergencySheetContent {
  const folder = backupFolder?.trim();
  return {
    title: 'Secret Vault emergency sheet',
    about:
      'Secret Vault is an app that keeps passwords, 2FA codes and private notes on one phone. There is no account and no online copy. If the phone is lost or broken, the only way back is a backup file and its password.',
    backupsTitle: 'Where the backups are',
    backups: folder
      ? `Automatic backups are saved in the folder “${folder}”. The files end in .svbackup. Use the newest one.`
      : 'Backup files end in .svbackup. Write below where you keep them, and use the newest one.',
    stepsTitle: 'To restore on a new phone',
    steps: [
      'Install Secret Vault on the new phone.',
      'Get the newest .svbackup file onto that phone (from the folder above, a computer or a cloud drive).',
      'In Secret Vault, open Settings, then Backup & restore.',
      'Under Restore, tap Choose backup file and pick the file.',
      'Type the backup password written below, then tap Restore.',
    ],
    linesTitle: 'Fill in by hand',
    lines: [
      'Backup password',
      ...(usesVaultPassword ? ['Vault password (to open the app)'] : []),
      'Where the backup files are',
      'Who to contact for help',
      'Date filled in',
    ],
    warningTitle: 'Keep this page like a passport',
    warning:
      'Whoever holds this filled-in page and a backup file can open everything. Store it somewhere safe, apart from the phone. Do not photograph it.',
  };
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** One self-contained page: system fonts, black on white, no links or remote resources. */
export function buildEmergencySheetHtml(input: EmergencySheetInput): string {
  const c = emergencySheetContent(input);
  const e = escapeHtml;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${e(c.title)}</title>
<style>
@page { margin: 14mm; }
* { box-sizing: border-box; }
body { margin: 0; color: #000; background: #fff; font: 11pt/1.4 -apple-system, Roboto, Helvetica, Arial, sans-serif; }
h1 { font-size: 18pt; margin: 0 0 8pt; }
h2 { font-size: 12pt; margin: 14pt 0 4pt; }
p { margin: 0; overflow-wrap: anywhere; }
ol { margin: 0; padding-left: 16pt; }
.line { border-bottom: 1pt solid #000; height: 34pt; display: flex; align-items: flex-end; }
.line span { font-size: 9pt; padding-bottom: 1pt; }
.blank { border-bottom: 1pt solid #000; height: 28pt; }
.warning { border: 1.5pt solid #000; padding: 8pt 10pt; margin-top: 16pt; break-inside: avoid; }
</style>
</head>
<body>
<h1>${e(c.title)}</h1>
<p>${e(c.about)}</p>
<h2>${e(c.backupsTitle)}</h2>
<p>${e(c.backups)}</p>
<h2>${e(c.stepsTitle)}</h2>
<ol>${c.steps.map((step) => `<li>${e(step)}</li>`).join('')}</ol>
<h2>${e(c.linesTitle)}</h2>
${c.lines.map((line) => `<div class="line"><span>${e(line)}</span></div><div class="blank"></div>`).join('\n')}
<div class="warning"><p><strong>${e(c.warningTitle)}.</strong> ${e(c.warning)}</p></div>
</body>
</html>`;
}
