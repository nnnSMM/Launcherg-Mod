import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve, relative } from 'node:path';
import { createRequire } from 'node:module';
const ts = createRequire(import.meta.url)('typescript');

export function localImports(root, path) {
  const raw = readFileSync(resolve(root, path), 'utf8');
  const source = path.endsWith('.svelte') ? [...raw.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map(match => match[1]).join('\n') : raw;
  const ast = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const imports = new Set();
  const add = value => {
    if (!value || value.includes('?') || (!value.startsWith('@/') && !value.startsWith('.'))) return;
    const base = value.startsWith('@/') ? resolve(root, 'src', value.slice(2)) : resolve(root, dirname(path), value);
    const target = [base, base + '.ts', base + '.js', resolve(base, 'index.ts')].find(file => /\.(?:svelte|ts|js)$/.test(file) && existsSync(file));
    if (target) {
      const local = relative(root, target).replaceAll('\\', '/');
      if (local.startsWith('../')) throw new Error(`制作資料の依存がリポジトリ外です: ${path} -> ${value}`);
      imports.add(local);
    } else if (!/\.[a-z0-9]+$/i.test(value) || /\.(?:svelte|ts|js)$/.test(value)) throw new Error(`制作資料の依存を解決できません: ${path} -> ${value}`);
  };
  const walk = node => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) add(node.moduleSpecifier.text);
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      if (!node.arguments[0] || !ts.isStringLiteral(node.arguments[0])) throw new Error(`計算されたimportは制作台帳へ明示登録してください: ${path}`);
      add(node.arguments[0].text);
    }
    ts.forEachChild(node, walk);
  };
  walk(ast);
  return [...imports].sort();
}

export function checklistInventory(root, catalog) {
  const owners = new Map();
  for (const area of catalog) for (const path of area.roots) {
    if (!owners.has(path)) owners.set(path, new Set());
    owners.get(path).add(area.id);
  }
  const components = new Map(), dependencies = new Map();
  for (const area of catalog) {
    const visited = new Set();
    const visit = path => {
      if (visited.has(path) || (owners.has(path) && !owners.get(path).has(area.id))) return;
      visited.add(path);
      if (path.endsWith('.svelte')) {
        if (!components.has(path)) components.set(path, new Set());
        components.get(path).add(area.id);
      }
      if (!dependencies.has(path)) dependencies.set(path, localImports(root, path));
      dependencies.get(path).forEach(visit);
    };
    area.roots.forEach(visit);
  }
  return [...components].sort(([a], [b]) => a.localeCompare(b, 'en')).map(([path, areas]) => ({path, areas:[...areas].sort()}));
}

export function componentSources(root, seeds) {
  const explicit = new Map(seeds), components = new Map(), visited = new Set(), dependencies = new Map();
  const visit = (path, inherited) => {
    const layouts = explicit.get(path) ?? inherited;
    const key = path + ':' + layouts.join(',');
    if (visited.has(key)) return;
    visited.add(key);
    if (path.endsWith('.svelte')) {
      if (!components.has(path)) components.set(path, new Set());
      layouts.forEach(layout => components.get(path).add(layout));
    }
    if (!dependencies.has(path)) dependencies.set(path, localImports(root, path));
    dependencies.get(path).forEach(child => visit(child, layouts));
  };
  seeds.forEach(([path, layouts]) => visit(path, layouts));
  const order = [...explicit.keys()].filter(path => components.has(path));
  order.push(...[...components.keys()].filter(path => !explicit.has(path)).sort());
  return order.map(path => [path, [...components.get(path)].sort()]);
}
