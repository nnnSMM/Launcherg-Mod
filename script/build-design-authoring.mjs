// Build authoring material from the same components and CSS used by the app.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'svelte/compiler';
import postcss from 'postcss';
import { build } from 'esbuild';
import { checklistInventory, componentSources } from './design-checklist-inventory.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = root + 'src/lib/designAuthoringAssets/';
mkdirSync(output, { recursive: true });
const read = path => readFileSync(root + path, 'utf8').replace(/\r\n/g, '\n');
const checklist = JSON.parse(read('src/lib/designChecklistCatalog.json'));
const inventory = checklistInventory(root, checklist);
writeFileSync(output + 'checklist-inventory.json', JSON.stringify(inventory, null, 2) + '\n');
const layouts = ['glass', 'gallery', 'atelier', 'orbit', 'index', 'session', 'folio'];
for (const layout of layouts) {
  const css = postcss.parse(read(layout === 'session' ? 'src/lib/sessionExtension.css' : `src/lib/designSamples/${layout}.css`));
  css.walkComments(comment => comment.remove());
  css.walkDecls(decl => {
    // A foundation must inherit the user's palette, rather than replacing it
    // with the historical sample's colors. Keep dimensional custom properties.
    if (decl.prop.startsWith('--') && !['--index-radius', '--orbit-radius'].includes(decl.prop)) { decl.remove(); return; }
    decl.important = false;
    const fallbacks = { '--session-action-text':'--color-bg-primary', '--index-action-text':'--color-bg-primary', '--folio-record-ink':'--color-accent-accent', '--atelier-art-ground':'--color-bg-secondary', '--index-art-ground':'--color-bg-secondary', '--orbit-ink':'--color-bg-primary', '--orbit-stage-bg':'--color-bg-primary', '--orbit-stage-label':'--color-accent-accent', '--orbit-lime':'--color-accent-accent', '--orbit-stage-text':'--color-text-primary', '--orbit-stage-muted':'--color-text-secondary' };
    for (const [property, fallback] of Object.entries(fallbacks)) decl.value = decl.value.replaceAll(`var(${property})`, `var(${property},var(${fallback}))`);
  });
  css.walkRules(rule => { if (!rule.nodes.length || /\.desktop-titlebar|\.desktop-brand/.test(rule.selector)) rule.remove(); });
  css.walkAtRules(rule => { if (rule.nodes && !rule.nodes.length) rule.remove(); });
  if (layout === 'session') {
    // The original Session hero intentionally used a dark photographic field.
    // Neutral defaults let generated palettes work in both themes.
    css.append(postcss.parse(':host .session-work .session-work-hero{background:rgb(var(--color-bg-primary))}:host .session-work h1{color:rgb(var(--color-text-primary))}:host .session-work-brand{color:rgb(var(--color-text-secondary))}:host .session-work .work-hero-heading{background:linear-gradient(transparent,rgb(var(--color-bg-primary)))}:host .session-work .work-hero-heading>.rounded-full{background:rgb(var(--color-bg-secondary));color:rgb(var(--color-text-primary));border-color:var(--color-border-primary)}:host([data-theme=light]) .session-art-backdrop img{filter:blur(28px) brightness(1.12) saturate(.65);opacity:.28}').nodes);
  }
  writeFileSync(output + layout + '.css', `@layer launcherg-native-foundation{${css.toString()}}\n`);
}

const all = [...layouts, 'pulse', 'shiori'];
// Pulse has no historical CSS foundation. Keep the generated contract explicit.
writeFileSync(output + 'pulse.css', '');
writeFileSync(output + 'shiori.css', '@layer launcherg-native-foundation{:host{display:block;height:100%;min-height:0}.native-content{height:100%;min-height:0;min-width:0}}\n');
const seeds = [
  ...['BigPicture','Overlay','ScreenshotWindow','ScreenshotNotification','TrayMenu','MobileCompanion'].map(name => [`src/views/${name}.svelte`, []]),
  ['src/components/UI/NativeWorkspace.svelte', layouts.filter(id => id !== 'session')],
  ['src/components/UI/PulseWorkspace.svelte', ['pulse']],
  ['src/views/PulseLibrary.svelte', ['pulse']],
  ['src/components/UI/ShioriWorkspace.svelte', ['shiori']],
  ['src/views/ShioriLibrary.svelte', ['shiori']],
  ['src/components/Home/SessionLibrary.svelte', ['session']],
  ['src/components/Home/SessionPlayer.svelte', ['session', 'folio']],
  ['src/views/RestoredLibrary.svelte', layouts.filter(id => id !== 'session')],
  ...['AtelierFeature','AtelierShelf','OrbitStage','OrbitList','IndexDesk','IndexCatalogue'].map(name => [`src/components/Home/${name}.svelte`, name.startsWith('Atelier') ? ['atelier','folio'] : name.startsWith('Orbit') ? ['orbit'] : ['index']]),
  ...['Hero','GlassInfo','WorkLayout','Info','Detail','Actions','PlayButton','ScreenshotGallery','PlayHeatmap'].map(name => [`src/components/Work/${name}.svelte`, all]),
  ['src/views/Stats.svelte', all], ['src/components/Stats/PlayJournal.svelte', ['folio', 'pulse', 'shiori']],
  ['src/views/PlayStatusBulkEditor.svelte', all],
  ['src/components/PlayStatusBulkEditor/GameListItemSelectable.svelte', all],
  ['src/components/UI/GameTileSelectable.svelte', all],
  ['src/views/Settings.svelte', all], ['src/views/DesignStudio.svelte', all],
  ...['Button','ButtonBase','ButtonIcon','Input','Select','Card','GameCard'].map(name => [`src/components/UI/${name}.svelte`, all]),
  ['src/components/Sidebar/Search.svelte', all], ['src/components/Tab/ATabList.svelte', all],
  ['src/components/Tab/ATab.svelte', all], ['src/components/TitleBar.svelte', all],
  ['src/components/Sidebar/Sidebar.svelte', all.filter(id => id !== 'session')],
  ['src/components/Sidebar/DesktopNavigation.svelte', all.filter(id => id !== 'session')],
];
const sources = componentSources(root, [...seeds, ...checklist.flatMap(area => area.roots.filter(path => !seeds.some(([seed]) => seed === path)).map(path => [path, []]))]);
const semantic = /^(?:shiori|pulse|session|desktop|native|work|stats|heatmap|journal|folio|atelier|orbit|index|library|home|resume|bulk|game-card|ui|shortcut|design|studio|copy|delete|tab|simplebar)-|^(?:selected|chosen)$/;
const materials = sources.map(([path, supportedLayouts]) => {
  const original = read(path);
  const style = [...original.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)].map(match => match[1].trim()).join('\n');
  const source = original.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '').replace(/<style\b[^>]*>[\s\S]*?<\/style>/g, '').trim();
  const ast = parse(source);
  const lines = [];
  const classText = part => {
    if (part.type === 'Text') return [part.data];
    const values = [];
    const scan = expression => {
      if (!expression || typeof expression !== 'object') return;
      if (expression.type === 'Literal' && typeof expression.value === 'string') values.push(expression.value);
      if (expression.type === 'TemplateElement') values.push(expression.value.raw);
      for (const value of Object.values(expression)) if (Array.isArray(value)) value.forEach(scan); else if (value && typeof value === 'object') scan(value);
    };
    scan(part.expression);
    return values;
  };
  const text = attribute => attribute.value === true ? '' : attribute.value.map(part => part.type === 'Text' ? part.data : `{${source.slice(part.expression.start, part.expression.end)}}`).join('');
  const walk = (node, depth = 0) => {
    if (node.type === 'Element' || node.type === 'InlineComponent') {
      if (['path','rect','line','circle','polyline','polygon'].includes(node.name)) return;
      const attributes = (node.attributes ?? []).filter(attribute => attribute.type === 'Attribute');
      const classes = [...new Set(attributes.filter(attribute => attribute.name === 'class').flatMap(attribute => attribute.value === true ? [] : attribute.value.flatMap(classText)).flatMap(value => value.split(/\s+/)).filter(value => semantic.test(value)))];
      const classDirectives = (node.attributes ?? []).filter(attribute => attribute.type === 'Class' && semantic.test(attribute.name)).map(attribute => `.${attribute.name}{conditional}`);
      const states = attributes.filter(attribute => ['id','role','disabled','hidden','open'].includes(attribute.name) || attribute.name.startsWith('aria-') || attribute.name.startsWith('data-')).map(attribute => `[${attribute.name}${text(attribute) ? '=' + text(attribute) : ''}]`);
      const inline = attributes.filter(attribute => attribute.name === 'style').map(attribute => ` inline:${text(attribute)}`);
      lines.push('  '.repeat(depth) + node.name + classes.map(value => '.' + value).join('') + classDirectives.join('') + states.join('') + inline.join(''));
      depth++;
    }
    if (node.type === 'IfBlock') { lines.push('  '.repeat(depth) + `if {${source.slice(node.expression.start,node.expression.end)}}`); depth++; }
    if (node.type === 'EachBlock') { lines.push('  '.repeat(depth) + 'repeat'); depth++; }
    for (const child of node.children ?? []) walk(child, depth);
    if (node.else) { lines.push('  '.repeat(Math.max(0,depth - 1)) + 'else'); walk(node.else, depth); }
  };
  walk(ast.html);
  // Templates are source anatomy, not executed HTML. Never export scripts,
  // runtime DOM, stores, library data, memo values or local file paths.
  return { path, layouts:supportedLayouts, structure:lines.join('\n'), template:source.slice(ast.html.start, ast.html.end).trim(), style };
});
writeFileSync(output + 'components.json', JSON.stringify(materials, null, 2) + '\n');

const validator = await build({
  absWorkingDir: root, entryPoints: ['script/design-validator.ts'], bundle: true, write: false,
  platform: 'browser', format: 'iife', target: 'es2022', minify: true, legalComments: 'inline',
});
const validatorHtml = `<!doctype html><html lang="ja"><meta charset="utf-8"><title>Launcherg デザイン検査</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>body{font:16px system-ui;max-width:960px;margin:24px auto;padding:0 16px}textarea{box-sizing:border-box;width:100%;height:240px}button,input{font:inherit;margin:12px 8px 12px 0}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f2f4f6;padding:16px}</style>
<h1>デザインの静的検査</h1><p>生成コードは実行しません。合格後も実アプリで作品詳細への移動・ボタンの表示と操作・スクロールを確認してください。</p>
<label for="design-file">完成JSONファイル</label><input id="design-file" type="file" accept=".json,application/json"><br>
<label for="design-json">完成JSONを貼り付け</label><textarea id="design-json" spellcheck="false"></textarea>
<button id="check" type="button">検査する</button><pre id="result" role="status">未検査</pre>
<script>${validator.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')}</script></html>\n`;
writeFileSync(output + 'design-validator.html', validatorHtml);
