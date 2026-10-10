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
