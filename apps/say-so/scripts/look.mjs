// The look is Agent-O-Phone's own: its style files and font are taken from packages/ui and apps/web each time, so the
// two can't drift apart. Run by deploy.sh and before the tests.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const at = (p) => fileURLToPath(new URL(p, import.meta.url)), ui = at('../../../packages/ui/'), out = at('../public/ui/');
mkdirSync(out, { recursive: true });
const font = join(dirname(createRequire(join(ui, 'package.json')).resolve('@fontsource-variable/archivo/package.json')), 'files/archivo-latin-wdth-normal.woff2');
copyFileSync(font, join(out, 'archivo.woff2'));
writeFileSync(join(out, 'ui.css'), [`@font-face { font-family: 'Archivo Variable'; src: url('/ui/archivo.woff2') format('woff2'); font-weight: 100 900; font-stretch: 62% 125%; font-display: swap; }`,
  ...['src/tokens.css', 'src/base.css', 'src/components.css'].map((f) => readFileSync(join(ui, f), 'utf8')), readFileSync(at('../../web/src/app/app.css'), 'utf8')].join('\n'));
