// Bundles each extension entry point with esbuild and copies static files into dist/.
// Load dist/ as an unpacked extension (chrome://extensions → Developer mode → Load unpacked).
import { build, context } from 'esbuild';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

const watch = process.argv.includes('--watch');
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));

rmSync('dist', { recursive: true, force: true });
mkdirSync('dist', { recursive: true });
cpSync('static', 'dist', { recursive: true });

// The manifest version follows package.json so there is one place to bump it.
const manifest = JSON.parse(readFileSync('static/manifest.json', 'utf8'));
manifest.version = pkg.version;
writeFileSync('dist/manifest.json', `${JSON.stringify(manifest, null, 2)}\n`);

const options = {
  entryPoints: {
    background: 'src/background/index.ts',
    popup: 'src/popup/index.ts',
    manager: 'src/manager/index.ts',
    offscreen: 'src/offscreen/index.ts',
    unlock: 'src/unlock/index.ts',
  },
  outdir: 'dist',
  bundle: true,
  // ES modules for the service worker ("type": "module") and pages (<script type="module">).
  format: 'esm',
  // Chrome only, and modern enough that no helpers are injected: the fill function is
  // serialized with Function.prototype.toString(), so it must not reference module helpers.
  target: 'chrome120',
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
