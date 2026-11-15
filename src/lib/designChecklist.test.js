import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
const ts = createRequire(import.meta.url)("typescript");
import { checklistInventory, componentSources, localImports } from "../../script/design-checklist-inventory.mjs";
import { designChecklist, designChecklistGuide } from "./designChecklist";
import { DESIGN_SURFACES, NATIVE_LAYOUTS, designRequestPrompt, exampleDesignPack } from "./designPack";
import { titlebarActions } from "./designTitlebar";
import { designAuthoringKit } from "./designAuthoringKit";
import { designComponentSources } from "./designAnatomy";

const root = process.cwd();
const source = path => ts.createSourceFile(path, readFileSync(join(root, path), "utf8"), ts.ScriptTarget.Latest, true);
const literals = node => {
  const values = [];
  const visit = child => { if (ts.isStringLiteral(child)) values.push(child.text); ts.forEachChild(child, visit); };
  visit(node); return values;
};
const typeLiterals = (path, name) => {
  const declaration = source(path).statements.find(node => ts.isTypeAliasDeclaration(node) && node.name.text === name);
  expect(declaration, `型${name}が見つからないため台帳を検査できません`).toBeDefined();
  return literals(declaration);
};
const allSvelte = directory => readdirSync(join(root, directory), {withFileTypes:true}).flatMap(entry => entry.isDirectory() ? allSvelte(directory + "/" + entry.name) : entry.name.endsWith('.svelte') ? [directory + "/" + entry.name] : []);
let fixture;
afterEach(() => { if (fixture) { expect(fixture.startsWith(join(tmpdir(), 'launcherg-checklist-'))).toBe(true); rmSync(fixture, {recursive:true, force:true}); } fixture = undefined; });

describe("制作チェックリストの網羅と出力", () => {
  it("全画面入口・全部品を台帳または理由付き除外へ登録し、除外部品の再接続も検出する", () => {
    const inventory = checklistInventory(root, designChecklist.areas);
    expect(inventory).toEqual(designChecklist.components);
    const paths = inventory.map(component => component.path);
    const excluded = designChecklist.exclusions.map(entry => entry.path);
    expect([...paths, ...excluded].sort()).toEqual(allSvelte('src').filter(path => !path.startsWith('src/test/')).sort());
    for (const entry of designChecklist.exclusions) {
      expect(entry.reason.trim()).not.toBe('');
      expect(paths).not.toContain(entry.path);
    }
    const viewRoots = designChecklist.areas.flatMap(area => area.roots).filter(path => path.startsWith('src/views/'));
    expect(viewRoots.sort()).toEqual(allSvelte('src/views').sort());
    expect(new Set(designChecklist.areas.map(area => area.id)).size).toBe(designChecklist.areas.length);
    for (const area of designChecklist.areas) { expect(area.scope).toBeTruthy(); expect(area.checks.length).toBeGreaterThan(0); }
  });
  it("ルート・標準画面型・別画面CSS・タイトルバー操作・layoutの追加時に対応項目の不足を検出する", () => {
    const declaration = source('src/router/route.ts').statements.filter(ts.isVariableStatement).flatMap(node => [...node.declarationList.declarations]).find(node => node.name.getText() === 'routes');
    expect(declaration).toBeDefined();
    const routes = declaration.initializer.properties.map(property => property.name.text);
    const catalog = designChecklist.areas;
    expect(catalog.flatMap(area => area.routes).sort()).toEqual(routes.sort());
    expect(catalog.flatMap(area => area.nativeViews).sort()).toEqual(typeLiterals('src/lib/extensionNativeViews.ts', 'NativeViewName').sort());
    expect(catalog.flatMap(area => area.surfaces).sort()).toEqual([...DESIGN_SURFACES].sort());
    const shell = catalog.find(area => area.id === 'shell');
    expect([...shell.actions].sort()).toEqual([...Object.keys(titlebarActions), ...typeLiterals('src/lib/designTitlebar.ts', 'TitlebarAction')].sort());
    expect([...shell.layouts].sort()).toEqual([...NATIVE_LAYOUTS].sort());
  });
  it("依頼文・制作資料が共通のチェック項目を使い、追跡した全対象の実テンプレートを添付する", () => {
    const kit = JSON.parse(designAuthoringKit('全体を刷新', exampleDesignPack));
    expect(kit.checklist).toEqual(designChecklist);
    expect(kit.request).toBe(designRequestPrompt('全体を刷新', exampleDesignPack));
    expect(kit.request).toContain(designChecklistGuide);
    expect(kit.request).toContain('Windows通知領域');
    expect(kit.request).toContain('最近遊んだ最大8作品');
    for (const area of designChecklist.areas) for (const check of area.checks) expect(kit.request).toContain(check);
    expect(designComponentSources.map(entry => entry.path).sort()).toEqual(designChecklist.components.map(entry => entry.path).sort());
    for (const path of ['src/components/Work/SettingPopover.svelte', 'src/components/Work/DeleteElement.svelte', 'src/components/Update/UpdateDialog.svelte', 'src/components/UI/Modal.svelte', 'src/views/Memo.svelte']) expect(kit.components.some(entry => entry.path === path && entry.template.length > 0)).toBe(true);
  });
  it("新しい遅延部品・再export・循環依存を追跡し、未解決/計算importは黙って省かない", () => {
    fixture = mkdtempSync(join(tmpdir(), 'launcherg-checklist-'));
    mkdirSync(join(fixture, 'src'));
    writeFileSync(join(fixture, 'src/Root.svelte'), '<script lang="ts">import {load} from "./loader";</script><h1>Root</h1>');
    writeFileSync(join(fixture, 'src/loader.ts'), 'export {load} from "./later";');
    writeFileSync(join(fixture, 'src/later.ts'), 'import "./loader";export const load = () => import("./NewDialog.svelte");');
    writeFileSync(join(fixture, 'src/NewDialog.svelte'), '<dialog>New</dialog>');
    const areas = [{id:'root', roots:['src/Root.svelte']}];
    expect(checklistInventory(fixture, areas).map(entry => entry.path)).toEqual(['src/NewDialog.svelte','src/Root.svelte']);
    expect(componentSources(fixture, [['src/Root.svelte',['folio']]])).toContainEqual(['src/NewDialog.svelte',['folio']]);
    writeFileSync(join(fixture, 'src/later.ts'), 'export const load = () => import("./Missing.svelte");');
    expect(() => checklistInventory(fixture, areas)).toThrow('依存を解決できません');
    writeFileSync(join(fixture, 'src/later.ts'), 'export const load = (name:string) => import(name);');
    expect(() => checklistInventory(fixture, areas)).toThrow('計算されたimport');
    expect(() => localImports(fixture, 'src/Missing.ts')).toThrow();
  });
});
