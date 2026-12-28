// Finance dashboard preview from the real vault, rendered in headless Firefox.
// usage: node scripts/preview-finance.mjs <out.png> [width] [period] [cards preset] [alerts]
//   alerts: render the ```ledger-alerts``` block instead of the dashboard; investments: the Investments tab
import esbuild from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync } from 'fs';
import { spawnSync } from 'child_process';
import { resolve, join } from 'path';
import { tmpdir, homedir } from 'os';

const [out, width = '1000', period = 'month', preset = 'all', mode = 'dashboard'] = process.argv.slice(2);
const vault = process.env.VAULT ?? join(homedir(), 'Documents/Vault');
mkdirSync('.test-build', { recursive: true });

// 1. Model and alerts in node, through ledger-cli.
await esbuild.build({
  stdin: {
    contents: `
      import { load, today } from './cli/load';
      import { buildModel, financeConfig } from './src/finance/model';
      import { financeAlerts } from './src/finance/alerts';
      load(process.argv[2]).then((d) => {
        const m = buildModel(d.valued, d.cache.transactions, d.budgets, financeConfig(d.settings), today(), process.argv[3]);
        const alerts = financeAlerts(m, d.alerts, d.cache.parsingErrors.length);
        const strip = (r) => ({ ...r, tx: null });
        process.stdout.write(JSON.stringify({ model: { ...m, transactions: [], recent: m.recent.map(strip), unreviewed: m.unreviewed.map(strip) }, alerts, ms: d.ms }));
      });`,
    resolveDir: process.cwd(), loader: 'ts',
  },
  bundle: true, platform: 'node', format: 'cjs', outfile: '.test-build/snapshot.cjs', logLevel: 'warning',
});
const snap = spawnSync(process.execPath, ['.test-build/snapshot.cjs', vault, period], { maxBuffer: 256 << 20 });
if (snap.status !== 0) { console.error(snap.stderr.toString()); process.exit(1); }
const data = JSON.parse(snap.stdout.toString());
console.log(`model in ${data.ms} ms, ${data.alerts.length} alerts`);

// 2. The pure DOM view in a page with Obsidian's dark theme variables.
const { outputFiles } = await esbuild.build({
  stdin: { contents: `export { renderFinance } from './src/finance/ui/dashboardView'; export { PRESETS } from './src/finance/cards';`, resolveDir: process.cwd(), loader: 'ts' },
  bundle: true, format: 'iife', globalName: 'F', write: false,
});
const alertsBlock = mode === 'alerts' ? readFileSync(join(vault, 'Atlas/Finance/Alerts.md'), 'utf8') : '';
const vars = '--background-primary:#1e1e1e;--background-secondary:#262626;--background-modifier-border:#363636;--background-modifier-hover:rgba(255,255,255,.075);--text-normal:#dcddde;--text-muted:#a3a3a3;--text-faint:#6f6f6f;--text-error:#fb464c;--interactive-accent:#7f6df2;--font-monospace:monospace;';
const html = `<!doctype html><meta charset="utf-8"><style>body{${vars}margin:0;padding:24px;background:var(--background-primary);color:var(--text-normal);font-family:Inter,system-ui,sans-serif;font-size:16px}
button{font:inherit}${readFileSync('styles.css', 'utf8')}</style><div id="root"></div><script>${outputFiles[0].text}</script>
<script>window.onerror=(m,s,l,c)=>{document.body.insertAdjacentText('afterbegin',m+' @'+l+':'+c)};
const D=${JSON.stringify(data)};const noop=()=>{};
const visible=new Set(F.PRESETS.find((p)=>p.id===${JSON.stringify(preset)}).cards);
F.renderFinance(document.getElementById('root'),{model:D.model,alerts:D.alerts,visible,tab:${JSON.stringify(mode.startsWith('investments') ? 'investments' : 'dashboard')},ticker:${JSON.stringify(mode.split(':')[1])}},{period:noop,tab:noop,ticker:noop,add:noop,edit:noop,review:noop,openLedger:noop,editAlerts:noop,cards:noop,refresh:noop});</script>`;
void alertsBlock;
const page = resolve('.test-build/preview-finance.html');
writeFileSync(page, html);
const profile = mkdtempSync(join(tmpdir(), 'ffprev-'));
const r = spawnSync('firefox', ['--headless', '-no-remote', '-profile', profile, '--window-size', `${Number(width) + 48},${Number(width) < 500 ? 4200 : 2600}`, '--screenshot', resolve(out), `file://${page}`], { stdio: 'pipe', timeout: 120000 });
console.log(r.status === 0 ? `wrote ${out}` : r.stderr.toString().slice(-400));
