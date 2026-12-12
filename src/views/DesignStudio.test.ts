import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { get } from "svelte/store";
import { exampleDesignPack, MAX_DESIGN_LENGTH } from "@/lib/designPack";
const router = vi.hoisted(() => ({ push: vi.fn().mockResolvedValue(undefined) }));
vi.mock("svelte-spa-router", async importOriginal => ({ ...await importOriginal<typeof import("svelte-spa-router")>(), push: router.push }));
const button = (label:string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(el => el.getAttribute('aria-label') === label || el.textContent?.trim() === label)!;
const click = async (label:string) => { button(label).click(); await tick(); };
const input = async (id:string, value:string) => {
  const el = document.getElementById(id) as HTMLTextAreaElement;
  el.value = value; el.dispatchEvent(new Event('input')); await tick(); return el;
};
const colorMethod = async (value: string) => {
  const el = document.getElementById('design-color-method') as HTMLSelectElement;
  el.value = value; el.dispatchEvent(new Event('change')); await tick();
};

describe("デザイン一覧と外部AIの取込", () => {
  let component: { $destroy(): void } | undefined;
  beforeAll(async () => { await import('./DesignStudio.svelte'); }, 15000);
  beforeEach(() => { vi.resetModules(); router.push.mockClear(); localStorage.clear(); document.body.innerHTML = ""; vi.stubGlobal("__PUBLIC_DEMO_BUILD__", false); });
  afterEach(() => { component?.$destroy(); component = undefined; vi.unstubAllGlobals(); vi.restoreAllMocks(); });
  async function mount() {
    const {default:Studio} = await import('./DesignStudio.svelte');
    component = new Studio({target:document.body}); await tick();
    return Studio;
  }
  it("Defaultと2案を同じ一覧に表示し、復元・再有効化の専用操作を出さない", async () => {
    await mount();
    expect(document.querySelector('h1')?.textContent).toBe('デザイン');
    expect(button('AIに作成を依頼')).toBeTruthy();
    expect([...document.querySelectorAll('.design-card')].map(el => el.getAttribute('aria-label'))).toEqual(['Default','Orbit','Folio','Nagi']);
    expect(button('Default').getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelector<HTMLElement>('.design-list')!.hidden).toBe(false);
    expect([...document.querySelectorAll<HTMLElement>('.studio-panel')].every(el => el.hidden)).toBe(true);
    for (const label of ['標準デザインに戻す','前のデザインに戻す','保存したデザインを使う','このデザインを適用','プレビュー']) expect(button(label)).toBeUndefined();
    expect(button('ライブラリを開く')).toBeUndefined();
    expect(document.querySelector('.studio-home, .studio-back')).toBeNull();
    expect([...document.querySelectorAll('nav[aria-label="デザインのメニュー"] button')].map(el => el.textContent)).toEqual(['デザイン一覧','AIに作成を依頼','デザインを追加']);
    expect(button('デザイン一覧').getAttribute('aria-current')).toBe('page');
  });
  it("共通メニューから一覧・AI依頼・取り込みを往復し、現在位置が分かる", async () => {
    await mount();
    for (const [label, panel] of [['AIに作成を依頼','request'], ['デザインを追加','import'], ['デザイン一覧','list']]) {
      await click(label);
      expect(document.querySelectorAll('nav button[aria-current="page"]')).toHaveLength(1);
      expect(button(label).getAttribute('aria-current')).toBe('page');
      const selector = panel === 'list' ? '.design-list' : `section[aria-label="${label}"]`;
      expect(document.querySelector<HTMLElement>(selector)!.hidden).toBe(false);
    }
    expect(router.push).not.toHaveBeenCalled();
  });
  it("AI依頼で制作チェックリストを読め、依頼文表示とは別々に開閉できる", async () => {
    await mount(); await click('AIに作成を依頼');
    const checklist = document.querySelector<HTMLDetailsElement>('.design-checklist')!;
    const preview = document.querySelector<HTMLDetailsElement>('.prompt-preview')!;
    expect(checklist.textContent).toContain('独立したメモ編集');
    expect(checklist.textContent).toContain('スクリーンショット別ウィンドウ');
    checklist.open = true; checklist.dispatchEvent(new Event('toggle')); await tick();
    expect(preview.open).toBe(false);
    preview.open = true; preview.dispatchEvent(new Event('toggle')); await tick();
    expect(document.querySelector<HTMLTextAreaElement>('[aria-label="AIへの依頼文"]')!.value).toContain('要望: おまかせ');
    expect(checklist.open).toBe(true);
  });
  it("明暗の希望色を依頼文と制作資料に揃えて渡し、再生成後も保持する。指定解除では含めない", async () => {
    const kit = await import('@/lib/designAuthoringKit');
    const save = vi.spyOn(kit, 'saveDesignAuthoringKit').mockResolvedValue(true);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText}});
    const m = await import('@/store/customDesign');
    const {designSamples} = await import('@/lib/designSamples');
    m.customDesign.apply(designSamples.find(pack => pack.extension.id === 'folio')!);
    const before = localStorage.getItem(m.CUSTOM_DESIGN_KEY);
    const Studio = await mount(); await click('AIに作成を依頼');
    await colorMethod('detailed');
    expect(document.querySelectorAll('input[type="color"]')).toHaveLength(8);
    expect(document.querySelector<HTMLInputElement>('#design-color-dark-background')!.value).toBe('#121a23');
    await input('design-color-dark-accent', '#ac45ef');
    await input('design-color-light-background', '#fff1e2');
    await click('AIへの依頼文をコピー');
    const copied = writeText.mock.calls.at(-1)![0];
    expect(copied).toContain('テーマカラーの希望');
    expect(copied).toContain('#ac45ef'); expect(copied).toContain('#fff1e2');
    await click('制作資料を保存');
    expect(JSON.parse(save.mock.calls[0][0]).request).toBe(copied);
    const details = document.querySelector('.prompt-preview') as HTMLDetailsElement;
    details.open = true; details.dispatchEvent(new Event('toggle')); await tick();
    expect(document.querySelector<HTMLTextAreaElement>('[aria-label="AIへの依頼文"]')!.value).toBe(copied);
    await click('デザイン一覧');
    component!.$destroy(); document.body.innerHTML = '';
    component = new Studio({target:document.body}); await tick(); await click('AIに作成を依頼');
    expect(document.querySelector<HTMLSelectElement>('#design-color-method')!.value).toBe('detailed');
    expect(document.querySelector<HTMLInputElement>('#design-color-dark-accent')!.value).toBe('#ac45ef');
    expect(document.querySelector<HTMLInputElement>('#design-color-light-background')!.value).toBe('#fff1e2');
    await colorMethod('auto'); await click('AIへの依頼文をコピー');
    expect(writeText.mock.calls.at(-1)![0]).not.toContain('テーマカラーの希望');
    expect(localStorage.getItem(m.CUSTOM_DESIGN_KEY)).toBe(before);
  });
  it("1色とダーク・ライトの希望をコピーと制作資料へ渡し、再生成でも保持する", async () => {
    const kit = await import('@/lib/designAuthoringKit');
    const save = vi.spyOn(kit, 'saveDesignAuthoringKit').mockResolvedValue(true);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText}});
    const { theme } = await import('@/store/theme');
    const initialTheme = get(theme);
    const Studio = await mount(); await click('AIに作成を依頼');
    await colorMethod('single');
    expect(document.querySelectorAll('input[type="color"]')).toHaveLength(1);
    await input('design-single-color', '#548b72');
    for (const [mode, label] of [['dark', 'ダーク'], ['light', 'ライト']]) {
      document.querySelector<HTMLInputElement>(`input[name="design-color-mode"][value="${mode}"]`)!.click(); await tick();
      await click('AIへの依頼文をコピー');
      const copied = writeText.mock.calls.at(-1)![0];
      expect(copied).toContain(`テーマカラーの希望: ${label}、基準色 #548b72`);
      expect(copied).toContain('配色ルールで他の色を導き');
      expect(copied).toContain('複数色のパレット');
      expect(copied).toContain('調和する別の色相も組み合わせてください');
      expect(copied).not.toContain('テーマカラーの希望（#RRGGBB）');
      await click('制作資料を保存');
      expect(JSON.parse(save.mock.calls.at(-1)![0]).request).toBe(copied);
    }
    component!.$destroy(); document.body.innerHTML = '';
    component = new Studio({target:document.body}); await tick();
    expect(document.querySelector<HTMLSelectElement>('#design-color-method')!.value).toBe('single');
    expect(document.querySelector<HTMLInputElement>('#design-single-color')!.value).toBe('#548b72');
    expect(document.querySelector<HTMLInputElement>('input[value="light"][name="design-color-mode"]')!.checked).toBe(true);
    expect(get(theme)).toBe(initialTheme);
    await colorMethod('auto'); await click('AIへの依頼文をコピー');
    expect(writeText.mock.calls.at(-1)![0]).not.toContain('基準色 #548b72');
  });
  it("一覧の選択だけで同梱案を保存・適用し、Defaultも同じ操作で選べる", async () => {
    const {designSamples} = await import('@/lib/designSamples');
    const m = await import('@/store/customDesign');
    m.customDesign.setRenderingEnabled(true); await mount();
    for (const sample of designSamples) {
      await click(sample.name.split(' · ')[0]);
      expect(get(m.effectiveCustomDesign)).toEqual(sample);
      expect(button(sample.name.split(' · ')[0]).getAttribute('aria-pressed')).toBe('true');
    }
    await click('Default');
    expect(get(m.effectiveCustomDesign)).toBeNull();
    expect(button('Default').getAttribute('aria-pressed')).toBe('true');
    expect(get(m.savedDesigns)).toHaveLength(designSamples.length);
    await click('Orbit');
    expect(get(m.customDesignState).pack?.extension.id).toBe('orbit');
    expect(document.querySelectorAll('.design-card')).toHaveLength(designSamples.length + 1);
    expect(router.push).not.toHaveBeenCalled();
  });
  it("CSSだけで配色を定義したデザインも明暗ごとの色を一覧に表示する", async () => {
    await mount();
    const background = (name:string) => button(name).querySelector<HTMLElement>('.design-palette span')!.style.backgroundColor;
    expect(background('Folio')).toBe('rgb(18, 26, 35)');
    const {theme} = await import('@/store/theme');
    // Updating the store precedes optional native persistence in the browser.
    await theme.set('light').catch(() => {}); await tick();
    expect(background('Folio')).not.toBe('rgb(18, 26, 35)');
  });
  it("自作JSONを一覧へ保存し、選んだときに適用する。同じJSONを二重登録しない", async () => {
    const m = await import('@/store/customDesign'); await mount();
    const pack = {...exampleDesignPack,name:'自作の案'};
    const initialCount = document.querySelectorAll('.design-card').length;
    await click('デザインを追加'); await input('design-definition',JSON.stringify(pack)); await click('一覧に追加');
    expect(get(m.customDesignState).active).toBe(false);
    expect(get(m.savedDesigns)).toEqual([pack]);
    expect(document.querySelector<HTMLElement>('.design-list')!.hidden).toBe(false);
    expect(button(pack.name).getAttribute('aria-pressed')).toBe('false');
    await click(pack.name);
    expect(get(m.customDesignState).pack).toEqual(pack);
    await click('デザインを追加'); await input('design-definition',JSON.stringify(pack)); await click('一覧に追加');
    expect(document.querySelectorAll('.design-card')).toHaveLength(initialCount + 1);
    expect(get(m.savedDesigns)).toHaveLength(1);
  });
  it("別画面から戻ると依頼中の画面と入力を復元する", async () => {
    const Studio = await mount();await click('AIに作成を依頼');
    await input('design-request','戻ってから続ける');
    component!.$destroy();document.body.innerHTML="";
    component = new Studio({target:document.body});await tick();
    expect(document.querySelector<HTMLTextAreaElement>('#design-request')?.value).toBe('戻ってから続ける');
    expect(button('AIに作成を依頼').getAttribute('aria-current')).toBe('page');
  });
  it("外部AIへの依頼文をコピーし、コピー失敗でも依頼文を表示できる", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText}});
    await mount(); await click('AIに作成を依頼');
    await input('design-request','寒色のライブラリと新しい記録画面');
    await click('AIへの依頼文をコピー');
    expect(writeText.mock.calls[0][0]).toContain('"launcherg-extension"');
    expect(writeText.mock.calls[0][0]).toContain('寒色のライブラリ');
    await vi.waitFor(() => expect(document.querySelector('[role="status"]')?.textContent).toContain('デザインを追加'));
    writeText.mockRejectedValueOnce(new Error('clipboard'));
    await click('AIへの依頼文をコピー'); await tick();
    await vi.waitFor(() => expect(document.querySelector<HTMLDetailsElement>('.prompt-preview')!.open).toBe(true));
    expect(document.querySelector<HTMLTextAreaElement>('[aria-label="AIへの依頼文"]')!.value).toContain('"launcherg-extension"');
  });
  it("参考なし・各サンプル・自作を選んでコピーでき、使用中のデザインは変更しない", async () => {
    const {designSamples} = await import('@/lib/designSamples');
    const m = await import('@/store/customDesign');
    const custom = {...exampleDesignPack,name:'依頼用の自作'};
    m.customDesign.apply(custom);
    const before = localStorage.getItem(m.CUSTOM_DESIGN_KEY);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText}});
    await mount(); await click('AIに作成を依頼');
    const select = document.getElementById('design-reference') as HTMLSelectElement;
    expect([...select.options].map(option => option.text)).toEqual(['なし','Orbit','Folio','Nagi',custom.name]);
    expect(select.value).toBe('');
    for (const pack of [null,...designSamples,custom]) {
      select.value = pack ? JSON.stringify(pack) : '';
      select.dispatchEvent(new Event('change')); await tick();
      await click('AIへの依頼文をコピー');
      const copied = writeText.mock.calls.at(-1)![0];
      expect(copied).toContain('"launcherg-extension"');
      if (pack) {
        expect(copied).toContain('"name":' + JSON.stringify(pack.name));
        expect(copied).not.toContain(pack.extension.javascript);
      } else expect(copied).not.toContain('参考（');
      expect(get(m.customDesignState).pack).toEqual(custom);
      expect(localStorage.getItem(m.CUSTOM_DESIGN_KEY)).toBe(before);
    }
  });
  it("Defaultの初期値は参考なしで、選択を手動依頼文と画面の再生成に引き継ぐ", async () => {
    const {designSamples} = await import('@/lib/designSamples');
    const m = await import('@/store/customDesign');
    const Studio = await mount(); await click('AIに作成を依頼');
    const select = document.getElementById('design-reference') as HTMLSelectElement;
    expect(select.value).toBe('');
    const orbit = designSamples.find(pack=>pack.extension.id === 'orbit')!;
    select.value = JSON.stringify(orbit); select.dispatchEvent(new Event('change')); await tick();
    const details = document.querySelector('.prompt-preview') as HTMLDetailsElement;
    details.open = true; details.dispatchEvent(new Event('toggle')); await tick();
    expect(document.querySelector<HTMLTextAreaElement>('[aria-label="AIへの依頼文"]')!.value).toContain('"layout":"orbit"');
    component!.$destroy(); component = new Studio({target:document.body}); await tick(); await click('AIに作成を依頼');
    const remounted = document.getElementById('design-reference') as HTMLSelectElement;
    expect(remounted.value).toBe(JSON.stringify(orbit));
    remounted.value = ''; remounted.dispatchEvent(new Event('change')); await tick();
    await click('デザイン一覧'); await click('Folio');
    component!.$destroy(); component = new Studio({target:document.body}); await tick(); await click('AIに作成を依頼');
    expect((document.getElementById('design-reference') as HTMLSelectElement).value).toBe('');
    expect(get(m.customDesignState).pack?.extension.id).toBe('folio');
  });
  it("未保存のJSON・要望は一覧への移動や編集画面の再生成でも保持する", async () => {
    const Studio = await mount();
    await click('デザインを追加'); await input('design-definition','編集中のJSON');
    await click('AIに作成を依頼'); await input('design-request','目標を追加');
    await click('デザイン一覧');
    component!.$destroy(); component = new Studio({target:document.body}); await tick();
    expect(document.querySelector<HTMLElement>('.design-list')!.hidden).toBe(false);
    await click('デザインを追加');
    expect((document.getElementById('design-definition') as HTMLTextAreaElement).value).toBe('編集中のJSON');
    await click('AIに作成を依頼');
    expect((document.getElementById('design-request') as HTMLTextAreaElement).value).toBe('目標を追加');
  });
  it("削除は確認後に行い、キャンセルでは保存と適用を変えない。Defaultは削除しない", async () => {
    const m = await import('@/store/customDesign'); m.customDesign.apply(exampleDesignPack); await mount();
    expect(button('デザイン「Default」を削除')).toBeUndefined();
    const before = localStorage.getItem(m.CUSTOM_DESIGN_KEY);
    await click('デザイン「Lavender Studio」を削除');
    expect(document.querySelector('[aria-label="Lavender Studioの削除確認"]')?.textContent).toContain('Defaultに切り替わります');
    expect(get(m.customDesignState).active).toBe(true); await click('キャンセル');
    expect(document.querySelector('.delete-confirmation')).toBeNull(); expect(localStorage.getItem(m.CUSTOM_DESIGN_KEY)).toBe(before);
    await click('デザイン「Lavender Studio」を削除'); await click('削除する');
    expect(button('Lavender Studio')).toBeUndefined(); expect(get(m.customDesignState).active).toBe(false);
    expect(button('Default').getAttribute('aria-pressed')).toBe('true'); expect(router.push).not.toHaveBeenCalled();
  });
  it("参考に選んだサンプルを削除すると候補から外れ、再追加・再選択できる", async () => {
    const {designSamples} = await import('@/lib/designSamples'); const m = await import('@/store/customDesign');
    const orbit = designSamples.find(pack=>pack.extension.id === 'orbit')!; m.customDesign.apply(orbit);
    const Studio = await mount(); await click('AIに作成を依頼');
    const reference = document.querySelector<HTMLSelectElement>('#design-reference')!;
    reference.value = JSON.stringify(orbit);
    reference.dispatchEvent(new Event('change')); await tick();
    await click('デザイン一覧'); await click('デザイン「Orbit」を削除'); await click('削除する');
    expect(button('Orbit')).toBeUndefined(); expect(get(m.hiddenDesignSamples)).toEqual(['orbit']);
    await click('AIに作成を依頼'); const select = document.getElementById('design-reference') as HTMLSelectElement;
    expect(select.value).toBe(''); expect([...select.options].some(option=>option.text === 'Orbit')).toBe(false);
    component!.$destroy(); component = new Studio({target:document.body}); await tick(); expect(button('Orbit')).toBeUndefined();
    await click('デザインを追加'); await input('design-definition',JSON.stringify(orbit)); await click('一覧に追加');
    expect(button('Orbit')).toBeTruthy(); expect(document.querySelectorAll('.design-card')).toHaveLength(designSamples.length + 1);
    await click('Orbit'); expect(get(m.customDesignState).pack).toEqual(orbit);
  });
  it("未使用の削除は使用中を保持し、失敗時は確認を残して再試行できる", async () => {
    const m = await import('@/store/customDesign'); m.customDesign.apply(exampleDesignPack); await mount();
    const before = localStorage.getItem(m.CUSTOM_DESIGN_KEY);
    const setItem = vi.spyOn(Storage.prototype,'setItem').mockImplementation(() => {throw new Error('quota');});
    await click('デザイン「Orbit」を削除'); await click('削除する');
    expect(button('Orbit')).toBeTruthy(); expect(get(m.customDesignState).pack).toEqual(exampleDesignPack);
    expect(document.querySelector('.delete-confirmation')).not.toBeNull(); expect(document.querySelector('[role="alert"]')?.textContent).toBe('quota');
    expect(localStorage.getItem(m.CUSTOM_DESIGN_KEY)).toBe(before); setItem.mockRestore(); await click('削除する');
    expect(button('Orbit')).toBeUndefined(); expect(document.querySelector('.delete-confirmation')).toBeNull();
    expect(button('Lavender Studio').getAttribute('aria-pressed')).toBe('true');
  });
  it("不正なJSON・CSS・タイトルバーは追加せず、現在のデザインを保持する", async () => {
    const m = await import('@/store/customDesign'); m.customDesign.apply(exampleDesignPack); await mount(); await click('デザインを追加');
    const before = localStorage.getItem(m.CUSTOM_DESIGN_KEY);
    for (const text of [
      '{"css":"bad"}',
      JSON.stringify({...exampleDesignPack,extension:{...exampleDesignPack.extension,css:'@import "https://example.com";'}}),
      JSON.stringify({...exampleDesignPack,extension:{...exampleDesignPack.extension,javascript:'const = ;'}}),
      JSON.stringify({...exampleDesignPack,titlebar:{html:'<script>bad()</script>',css:''}}),
    ]) {
      await input('design-definition',text); await click('一覧に追加');
      expect(document.querySelector('[role="alert"]')).not.toBeNull();
      expect(localStorage.getItem(m.CUSTOM_DESIGN_KEY)).toBe(before);
      expect(get(m.customDesignState).pack).toEqual(exampleDesignPack);
      expect((document.getElementById('design-definition') as HTMLTextAreaElement).value).toBe(text);
    }
  });
  it("ファイル読み込みだけでは保存せず、追加操作後に一覧から使える", async () => {
    const m = await import('@/store/customDesign'); await mount(); await click('デザインを追加');
    const file = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(file,'files',{configurable:true,value:[{name:'design.json',size:1024,text:()=>Promise.resolve(JSON.stringify(exampleDesignPack))}]});
    file.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect((document.getElementById('design-definition') as HTMLTextAreaElement).value).toContain('Lavender Studio'));
    expect(localStorage.getItem(m.CUSTOM_DESIGN_KEY)).toBeNull();
    await click('一覧に追加');
    expect(get(m.savedDesigns)).toEqual([exampleDesignPack]);
    expect(get(m.customDesignState).active).toBe(false);
    await click('Lavender Studio');
    expect(get(m.customDesignState).pack).toEqual(exampleDesignPack);
    await click('デザインを追加');
    Object.defineProperty(file,'files',{value:[{name:'bad.json',size:100,text:()=>Promise.resolve('broken')}]});
    file.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toContain('JSON'));
    expect(get(m.savedDesigns)).toHaveLength(1);
  });
  it.each([[null,"session"],["Orbit","orbit"]])("参考 %s のチャット結果を操作付きのデザインとして保存・適用できる", async (referenceName, layout) => {
    const m = await import('@/store/customDesign');
    const colors = {background:"#23212B",surface:"#2E2930",raised:"#3D3345",accent:"#9030FD"};
    const recipe = {format:"launcherg-design",version:1,id:"violet-archive",name:"Violet Archive",layout,
      density:"compact",corners:"soft",type:"serif",artwork:"full",dark:colors,light:colors};
    await mount(); await click('AIに作成を依頼');
    if (referenceName) {
      const reference = document.querySelector<HTMLSelectElement>('#design-reference')!;
      reference.value = [...reference.options].find(option => option.text === referenceName)!.value;
      reference.dispatchEvent(new Event('change')); await tick();
      expect(document.querySelector('[aria-label="AIに作成を依頼"]')?.textContent).toContain('名前・構成・配色');
    }
    await click('デザインを追加');
    await input('design-definition',JSON.stringify({...recipe, javascript:"app.render('別画面')"})); await click('一覧に追加');
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('javascript');
    expect(get(m.savedDesigns)).toEqual([]);
    await input('design-definition',JSON.stringify(recipe));
    expect(document.querySelector('.import-name')?.textContent).toBe(recipe.name);
    await click('一覧に追加');
    expect(get(m.savedDesigns)[0].format).toBe('launcherg-extension');
    expect(get(m.customDesignState).active).toBe(false);
    await click(recipe.name);
    expect(get(m.customDesignState).pack?.extension.nativeLayout).toBe(layout);
    expect(get(m.customDesignState).pack?.extension.nativeRoutes).toEqual(['/settings/shortcut']);
  });
  it("自由制作のワークスペースと各画面のスタイルをそのまま保存して適用する", async () => {
    const m = await import('@/store/customDesign');
    const pack = {...exampleDesignPack, name:"特集と目録", extension:{
      ...exampleDesignPack.extension, view:"workspace" as const, html:"",
      javascript:"app.render('<section class=\"feature\"><h1>作品特集</h1></section><aside>目録</aside>')",
      css:".feature{display:grid;grid-template-columns:2fr 1fr}",
    }, surfaces:{memo:".CodeMirror{font-size:21px}",portals:".glass-menu-surface{border-radius:2px}"}};
    await mount(); await click('デザインを追加');
    await input('design-definition',JSON.stringify(pack)); await click('一覧に追加');
    await click(pack.name);
    expect(get(m.customDesignState).pack).toEqual(pack);
  });
  it("追加・一覧選択・Defaultの保存失敗では現在の表示と入力を維持する", async () => {
    const m = await import('@/store/customDesign'); m.customDesign.apply(exampleDesignPack); await mount();
    const before = localStorage.getItem(m.CUSTOM_DESIGN_KEY);
    vi.spyOn(Storage.prototype,'setItem').mockImplementation(() => {throw new Error('保存容量が不足しています。');});
    for (const label of ['Default','Folio']) {
      await click(label);
      expect(get(m.customDesignState).pack).toEqual(exampleDesignPack);
      expect(get(m.customDesignState).active).toBe(true);
      expect(button('Lavender Studio').getAttribute('aria-pressed')).toBe('true');
      expect(document.querySelector('[role="alert"]')?.textContent).toContain('保存容量');
    }
    await click('デザインを追加'); const el = await input('design-definition',JSON.stringify({...exampleDesignPack,name:'保存できない案'})); await click('一覧に追加');
    expect(el.value).toContain('保存できない案'); expect(get(m.savedDesigns)).toHaveLength(1);
    expect(localStorage.getItem(m.CUSTOM_DESIGN_KEY)).toBe(before);
    expect(router.push).not.toHaveBeenCalled();
  });
  it("画面を離れた後に古いファイル読み込みが完了しても新しい下書きを変更しない", async () => {
    const Studio = await mount(); await click('デザインを追加');
    let resolve!: (text:string) => void;
    const file = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(file,'files',{configurable:true,value:[{name:'slow.json',size:1024,text:()=>new Promise<string>(done => resolve = done)}]});
    await input('design-definition','現在の下書き');
    file.dispatchEvent(new Event('change')); await tick();
    component!.$destroy(); component = new Studio({target:document.body}); await tick();
    resolve(JSON.stringify(exampleDesignPack)); await tick(); await tick();
    await click('デザインを追加');
    expect((document.getElementById('design-definition') as HTMLTextAreaElement).value).toBe('現在の下書き');
  });
  it("上限近くのコンパクトJSONも追加して一覧から適用できる", async () => {
    const m = await import('@/store/customDesign');
    const pack = JSON.parse(JSON.stringify(exampleDesignPack));
    pack.extension.html = ' '.repeat(39000);
    const baseBytes = new TextEncoder().encode(JSON.stringify(pack)).byteLength;
    pack.extension.javascript = 'x'.repeat(MAX_DESIGN_LENGTH - baseBytes + pack.extension.javascript.length - 32);
    const compact = JSON.stringify(pack);
    expect(new TextEncoder().encode(JSON.stringify(pack,null,2)).byteLength).toBeGreaterThan(MAX_DESIGN_LENGTH);
    await mount(); await click('デザインを追加'); await input('design-definition',compact); await click('一覧に追加'); await click('Lavender Studio');
    expect(get(m.customDesignState).pack).toEqual(pack);
  });
});
