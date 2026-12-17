// Sources copied verbatim from codex/session-all-screens@7812784.
// Rebuild the portable CSS after editing the versioned source snapshots.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import sass from 'sass';
import postcss from 'postcss';
const directory = fileURLToPath(new URL('../src/lib/designSamples/', import.meta.url));
const compile = file => postcss.parse(sass.compileString(readFileSync(directory + file, 'utf8'), {style:'compressed'}).css);
const base = compile('design.scss');
const variables = compile('base-colors.scss');
for (const layout of ['glass','gallery','atelier','orbit','index']) {
  const root = variables.clone();
  root.append(base.clone().nodes);
  if (['atelier','orbit','index'].includes(layout)) root.append(compile(layout + '.scss').nodes);
  root.walkRules(rule => {
    if (rule.selector.includes('html[data-design=') && !rule.selector.includes(`html[data-design=${layout}]`)) { rule.remove(); return; }
    rule.selector = rule.selector.replace(/html\[data-design=[^\]]+\]/g, ':host').replace(/html\[data-theme=light\]/g, ':host([data-theme=light])').replace(/:host\[data-theme=light\]/g, ':host([data-theme=light])').replace(/\bhtml\b/g, ':host');
    rule.selector = rule.selector.replace(/\.i-material-symbols\\:([\w-]+)/g, '[class~="i-material-symbols:$1"]');
  });
  root.walkComments(comment => comment.remove());
  const hosts = new Map();
  for (const rule of [...root.nodes]) {
    if (rule.type !== 'rule' || ![':host', ':host([data-theme=light])'].includes(rule.selector)) continue;
    const previous = hosts.get(rule.selector);
    if (!previous) { hosts.set(rule.selector, rule); continue; }
    for (const declaration of [...rule.nodes]) {
      previous.walkDecls(declaration.prop, old => old.remove());
      previous.append(declaration);
    }
    rule.remove();
  }
  const titlebar = root.clone();
  titlebar.walkRules(rule => {
    if (!rule.selector.startsWith(':host') || rule.selector.includes(' ')) {
      if (!/\.desktop-titlebar|\.desktop-brand/.test(rule.selector)) rule.remove();
    }
  });
  titlebar.walkAtRules(rule => { if (!rule.nodes?.length) rule.remove(); });
  // Only variables used by the titlebar belong in its 8KiB payload. Native
  // screens keep the entire original palette, including editor/graph colors.
  const used = new Set(['--color-bg-primary','--color-bg-secondary','--color-bg-tertiary','--color-text-primary','--color-text-secondary','--color-text-tertiary','--color-accent-primary','--color-border-primary']);
  titlebar.walkDecls(declaration => {
    if (!declaration.prop.startsWith('--')) for (const match of declaration.value.matchAll(/var\((--[\w-]+)/g)) used.add(match[1]);
  });
  titlebar.walkDecls(declaration => { if (declaration.prop.startsWith('--') && !used.has(declaration.prop)) declaration.remove(); });
  writeFileSync(directory + layout + '-titlebar.css', titlebar.toString());
  // Utility classes in the standard card remain untouched; this scoped CSS
  // restores the final historical card's always-visible title/launch behavior.
  root.append(postcss.parse('.game-card-link{transform:none!important}.game-card-art{transform:none!important}.game-card-shade,.game-card-caption,.game-card-meta{opacity:1!important;transform:none!important}.game-card-launch button{pointer-events:auto!important;opacity:1!important}.game-card-brand{display:none}.native-content{height:100%;min-height:0}.desktop-layout{height:100%;min-height:0}:host{display:block;height:100%;min-height:0;background:rgb(var(--color-bg-primary));color:rgb(var(--color-text-primary))}').nodes);
  writeFileSync(directory + layout + '.css', root.toString());
}
// Folio combines the original Atelier home with Session's work geometry.
// Keep only detail rules so the ordinary pack stays within the CSS limit.
const detail = postcss.parse(readFileSync(fileURLToPath(new URL('../src/lib/sessionExtension.css', import.meta.url)), 'utf8'));
detail.walkRules(rule => { if (!/\.session-work|\.session-art-backdrop|\.session-hero-overlay/.test(rule.selector)) rule.remove(); });
detail.walkRules(rule => { rule.selector = rule.selector.replace('.session-layout .desktop-content:has(.session-hero-overlay)', '.desktop-layout .desktop-content:has(.session-hero-overlay)'); });
detail.walkAtRules(rule => { if (!rule.nodes?.length) rule.remove(); });
const folio = postcss.parse(readFileSync(directory + 'atelier.css', 'utf8'));
folio.append(detail.nodes);
folio.append(postcss.parse(':host{--session-action-text:255,255,255;--folio-record-ink:235,166,130}:host([data-theme=light]){--session-action-text:255,255,255;--folio-record-ink:139,61,35}.session-work{width:100%;min-width:0}.folio-bulk .bulk-game-tile{position:relative;transform:none;border-radius:6px}.folio-bulk .bulk-game-row{position:relative;text-align:left;border-radius:6px}.folio-bulk :is(.bulk-game-tile,.bulk-game-row)[aria-pressed=true]::after{content:"選択中";position:absolute;top:6px;right:6px;padding:4px 7px;background:rgb(var(--folio-record-ink));color:rgb(var(--color-bg-primary));border-radius:3px;font-size:10px}.stats-page.folio-records{background:rgb(var(--color-bg-primary))}.folio-records .stats-panel{background:rgb(var(--color-bg-secondary));box-shadow:none}.folio-records .stats-analysis>.stats-shell>header{display:none}.folio-records .stats-shell{padding:24px 0;min-height:0}.folio-records .stats-panel--interactive:hover{transform:none;box-shadow:none}.folio-records .stats-analysis{max-width:1440px;margin:0 auto;padding:0 36px 40px}.folio-records .stats-analysis>summary{padding:18px 0;border-top:1px solid var(--color-border-primary);font-size:14px;color:rgb(var(--color-text-secondary));cursor:pointer}.folio-records .session-stats-summary{grid-column:1/-1;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:20px}.folio-records .session-stats-summary dt{font-size:12px;color:rgb(var(--color-text-tertiary))}.folio-records .session-stats-summary dd{font-size:24px;margin-top:8px;color:rgb(var(--color-text-primary))}.shortcut-settings{max-width:1200px;margin:auto;padding:32px 36px}.shortcut-settings-fields{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:20px}.shortcut-settings-fields>*{margin-top:0!important}.shortcut-settings .ui-card{border:1px solid var(--color-border-primary);transform:none!important}.shortcut-settings>div:first-child{border-bottom:1px solid var(--color-border-primary);padding-bottom:20px}.shortcut-settings .ui-card{box-shadow:none;border-radius:8px;background:rgb(var(--color-bg-secondary))}@media(max-width:700px){.shortcut-settings{padding:24px 16px}.shortcut-settings-fields{grid-template-columns:1fr}.folio-records .session-stats-summary{grid-template-columns:repeat(2,minmax(0,1fr))}.folio-records .stats-analysis{padding:0 16px 24px}}').nodes);
// Replace Atelier's warm palette in Folio only; historical snapshots stay intact.
const palette = postcss.parse(readFileSync(directory + 'folio-palette.css', 'utf8'));
palette.walkComments(comment => comment.remove());
palette.walkRules(rule => {
  const props = new Set(rule.nodes.filter(node => node.type === 'decl').map(node => node.prop));
  folio.walkRules(old => {
    if (old.selector === rule.selector) old.walkDecls(decl => { if (props.has(decl.prop)) decl.remove(); });
  });
});
folio.append(palette.nodes);
folio.append(compile('folio-detail.css').nodes);
writeFileSync(directory + 'folio.css', folio.toString());
// Keep native foundations and AI anatomy in sync with the same source snapshot.
await import('./build-design-authoring.mjs');
