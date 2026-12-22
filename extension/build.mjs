// Bundles each extension entry point with esbuild and copies static files into dist/ (Chrome)
// or, with --firefox, dist-firefox/. Load dist/ as an unpacked extension (chrome://extensions →
// Developer mode → Load unpacked), dist-firefox/manifest.json from about:debugging.
import { build, context } from 'esbuild';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { FIREFOX_MIN_VERSION, manifestFor } from './scripts/manifest.mjs';

const watch = process.argv.includes('--watch');
const firefox = process.argv.includes('--firefox');
const outdir = firefox ? 'dist-firefox' : 'dist';
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));

rmSync(outdir, { recursive: true, force: true });
mkdirSync(outdir, { recursive: true });
// Firefox has no offscreen documents.
cpSync('static', outdir, { recursive: true, filter: (src) => !(firefox && src.endsWith('offscreen.html')) });

// The manifest version follows package.json so there is one place to bump it.
const base = JSON.parse(readFileSync('static/manifest.json', 'utf8'));
const manifest = manifestFor(base, { browser: firefox ? 'firefox' : 'chrome', version: pkg.version });
writeFileSync(`${outdir}/manifest.json`, `${JSON.stringify(manifest, null, 2)}\n`);

const options = {
  entryPoints: {
    background: 'src/background/index.ts',
    popup: 'src/popup/index.ts',
    manager: 'src/manager/index.ts',
    ...(firefox ? null : { offscreen: 'src/offscreen/index.ts' }),
    unlock: 'src/unlock/index.ts',
  },
  outdir,
  bundle: true,
  // ES modules for the service worker ("type": "module") and pages (<script type="module">).
  format: 'esm',
  // Modern enough that no helpers are injected: the fill function is serialized with
  // Function.prototype.toString(), so it must not reference module helpers.
  target: firefox ? `firefox${Number.parseInt(FIREFOX_MIN_VERSION, 10)}` : 'chrome120',
  platform: 'browser',
  sourcemap: watch ? 'inline' : false,
  minify: !watch,
  legalComments: 'none',
  logLevel: 'info',
};

// The in-page suggestions script: content scripts can't be ES modules, so it is a classic
// script (IIFE) of its own.
const contentOptions = {
  ...options,
  entryPoints: { inline: 'src/inline/index.ts' },
  format: 'iife',
};

if (watch) {
  const ctx = await context(options);
  const contentCtx = await context(contentOptions);
  await Promise.all([ctx.watch(), contentCtx.watch()]);
} else {
  await Promise.all([build(options), build(contentOptions)]);
}
