// Preview the plugin's React views (the .ledger dashboard and the add form)
// with the real ledger, in headless Firefox. The obsidian module is the test mock.
// usage: node scripts/preview-react.mjs <out.png> dashboard|form [width] [height]
import esbuild from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync } from 'fs';
import { spawnSync } from 'child_process';
import { resolve, join } from 'path';
import { tmpdir, homedir } from 'os';

const [out, view = 'dashboard', width = '1200', height = '1800'] = process.argv.slice(2);
const vault = process.env.VAULT ?? join(homedir(), 'Documents/Vault');
const ledger = readFileSync(join(vault, 'transactions.ledger'), 'utf8');
const settings = JSON.parse(readFileSync(join(vault, '.obsidian/plugins/ledger-obsidian-pedro/data.json'), 'utf8'));
mkdirSync('.test-build', { recursive: true });

const { outputFiles } = await esbuild.build({
  stdin: {
    contents: `
      import moment from 'moment';
      window.moment = moment;
      import React from 'react';
      import ReactDOM from 'react-dom';
      import { parse } from './src/parser';
      import { settingsWithDefaults } from './src/settings';
      import { LedgerDashboard } from './src/ui/LedgerDashboard';
      import { EditTransaction } from './src/ui/EditTransaction';
      window.show = (view, text, raw) => {
        const settings = settingsWithDefaults({ ...raw, tutorialIndex: -1 });
        const txCache = parse(text, settings);
        const updater = { getTxCache: () => txCache, openExpenseModal() {}, removeTag: async () => true, markPosted: async () => true, deleteTransaction: async () => true, updateTransaction: async () => true, addTransaction: async () => true };
        const root = document.getElementById('root');
        if (view === 'form') {
          root.className = 'modal ledger-modal';
          const c = document.createElement('div'); c.className = 'modal-content'; root.append(c);
          const last = txCache.transactions.filter((t) => /Restaurants/.test(t.block.block)).slice(-1)[0];
          ReactDOM.render(React.createElement(EditTransaction, { displayFileWarning: false, settings, initialState: last, operation: 'clone', updater, txCache, close() {} }), c);
        } else {
          root.className = 'workspace-leaf-content view-content';
          ReactDOM.render(React.createElement(LedgerDashboard, { tutorialIndex: -1, setTutorialIndex() {}, settings, txCache, updater }), root);
        }
      };`,
    resolveDir: process.cwd(), loader: 'tsx',
  },
  bundle: true, format: 'iife', write: false, alias: { obsidian: './tests/__mocks__/obsidian.ts' },
  define: { global: 'globalThis', 'process.env.NODE_ENV': '"production"' }, jsx: 'transform',
});
const vars = '--background-primary:#1e1e1e;--background-primary-alt:#1a1a1a;--background-secondary:#262626;--background-secondary-alt:#2a2a2a;--background-modifier-border:#363636;--background-modifier-hover:rgba(255,255,255,.075);--background-modifier-form-field:#1a1a1a;--text-normal:#dcddde;--text-muted:#a3a3a3;--text-faint:#6f6f6f;--text-error:#fb464c;--text-accent:#a68af9;--text-on-accent:#fff;--interactive-accent:#7f6df2;--interactive-normal:#2a2a2a;--interactive-hover:#303030;--font-monospace:monospace;--radius-s:4px;--radius-m:8px;--input-height:30px;--size-4-2:8px;--size-4-1:4px;--size-4-3:12px;--size-4-4:16px;--color-red:#fb464c;--color-green:#44cf6e;--color-orange:#e9973f;';
const html = `<!doctype html><meta charset="utf-8"><style>body{${vars}--lg-radius:18px;--lg-radius-s:12px;margin:0;padding:24px;background:${view === 'form' ? '#111' : 'var(--background-primary)'};color:var(--text-normal);font-family:Inter,system-ui,sans-serif;font-size:15px}
button{font:inherit;color:var(--text-normal);background:var(--interactive-normal);border:0;border-radius:4px;padding:4px 12px}input,select{font:inherit;color:var(--text-normal);background:var(--background-modifier-form-field);border:1px solid var(--background-modifier-border);border-radius:4px;padding:4px 8px}
select.dropdown{appearance:none;background-image:url("data:image/svg+xml;charset=US-ASCII,%3Csvg xmlns='http://www.w3.org/2000/svg' width='292.4' height='292.4'%3E%3Cpath fill='%23aaa' d='M287 69.4a17.6 17.6 0 0 0-13-5.4H18.4c-5 0-9.3 1.8-12.9 5.4A17.6 17.6 0 0 0 0 82.2c0 5 1.8 9.3 5.4 12.9l128 127.9c3.6 3.6 7.8 5.4 12.8 5.4s9.2-1.8 12.8-5.4L287 95c3.5-3.5 5.4-7.8 5.4-12.8 0-5-1.9-9.2-5.5-12.8z'/%3E%3C/svg%3E");background-repeat:no-repeat;background-position:right .7em top 50%;background-size:.65em auto}
.modal{width:560px;margin:0 auto;padding:20px;border-radius:12px;background:var(--background-primary)}
${readFileSync('styles.css', 'utf8')}</style><div id="root"></div>
<script>window.onerror=(m,s,l,c)=>{document.body.insertAdjacentText('afterbegin',m+' @'+l+':'+c)};</script>
<script>${outputFiles[0].text}</script><script>try{show(${JSON.stringify(view)}, ${JSON.stringify(ledger)}, ${JSON.stringify(settings)})}catch(e){document.body.innerText=e.message+' | '+e.stack}</script>`;
const page = resolve(`.test-build/preview-${view}.html`);
writeFileSync(page, html);
const profile = mkdtempSync(join(tmpdir(), 'ffprev-'));
const r = spawnSync('firefox', ['--headless', '-no-remote', '-profile', profile, '--window-size', `${Number(width) + 48},${height}`, '--screenshot', resolve(out), `file://${page}`], { stdio: 'pipe', timeout: 120000 });
console.log(r.status === 0 ? `wrote ${out}` : r.stderr.toString().slice(-400));
