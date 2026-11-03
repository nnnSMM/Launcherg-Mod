<script lang="ts">
  import { onDestroy } from "svelte";
  import { get } from "svelte/store";
  import { customDesign, customDesignState, savedDesigns, hiddenDesignSamples, designStudioDraft, type DesignColorRequest } from "@/store/customDesign";
  import { designRequestPrompt, MAX_DESIGN_LENGTH, parseDesignPack, type DesignPack } from "@/lib/designPack";
  import { designSamples } from "@/lib/designSamples";
  import { theme } from "@/store/theme";
  import { designAuthoringKit, saveDesignAuthoringKit } from "@/lib/designAuthoringKit";
  import { designChecklist } from "@/lib/designChecklist";
  const draft = get(designStudioDraft);
  let request = draft?.request ?? "作品画像を魅力的に見せる独自のUIを作ってください。ライブラリ・詳細・プレイ記録・状態編集の使いやすさを整え、既存機能を保持してください。";
  let definition = draft?.definition ?? "";
  const current = get(customDesignState);
  let referenceValue = draft?.reference ?? (current.active && current.pack ? JSON.stringify(current.pack) : "");
  let mode: "list" | "import" | "request" = draft?.mode ?? "list";
  let colorRequest: DesignColorRequest | null = draft?.colorRequest ?? null;
  const colorFields = [
    { key: "background", label: "背景" }, { key: "surface", label: "パネル" },
    { key: "raised", label: "重なった面" }, { key: "accent", label: "アクセント" },
  ] as const;
  const colorModes = [{ key: "dark", label: "ダーク" }, { key: "light", label: "ライト" }] as const;
  let message = "", error = "";
  let reading = false, disposed = false, showPrompt = false;
  let fileInput: HTMLInputElement;
  let inspected: DesignPack | null = null;
  let pendingRemoval: {key:string; name:string; pack:DesignPack; sampleId?:string} | null = null;
  $: { try { inspected = parseDesignPack(definition); } catch { inspected = null; } }
  $: reference = referenceOptions.find(option => option.value === referenceValue)?.pack ?? null;
  $: colorGuide = colorRequest?.kind === "single"
    ? `\nテーマカラーの希望: ${colorRequest.mode === "dark" ? "ダーク" : "ライト"}、基準色 ${colorRequest.color}。この色を起点に、色相・彩度・明度の調整や配色ルールで他の色を導き、背景・パネル・アクセント・文字色に役割を持たせた複数色のパレットを設計してください。指定色だけ、またはその濃淡だけに限定せず、調和する別の色相も組み合わせてください。指定した明暗を主に使い、反対の明暗の配色も整えてください。`
    : colorRequest?.kind === "detailed" ? `\nテーマカラーの希望（#RRGGBB）:\n${JSON.stringify(colorRequest.colors, null, 2)}\nbackgroundは背景、surfaceはパネル、raisedは重なった面、accentはアクセントです。` : "";
  $: requestedUI = request + colorGuide + (colorRequest ? "\n配色の希望を参考デザインより優先してください。文字色・境界線・操作の文字色は読みやすく設計し、コントラスト基準を満たすために必要なら希望色も調整してください。" : "");
  $: prompt = showPrompt ? designRequestPrompt(requestedUI, reference) : "";
  $: catalog = [
    {key:"default", name:"Default", pack:null as DesignPack | null},
    ...designSamples.filter(pack => !$hiddenDesignSamples.includes(pack.extension.id)).map(pack => ({key:"sample:" + pack.extension.id, name:pack.name.split(" · ")[0], pack})),
    ...$savedDesigns.filter(pack => !designSamples.some(sample => JSON.stringify(sample) === JSON.stringify(pack)))
      .map((pack, index) => ({key:"saved:" + index, name:pack.name, pack})),
  ];
  $: referenceOptions = catalog.filter(item => item.pack !== null).map(item => ({name:item.name, pack:item.pack!, value:JSON.stringify(item.pack)}));
  $: if (referenceValue && !referenceOptions.some(option => option.value === referenceValue)) referenceValue = "";
  onDestroy(() => { disposed = true; designStudioDraft.set({request, definition, reference:referenceValue, mode, colorRequest}); });
  function open(next: typeof mode) { mode = next; error = ""; message = ""; pendingRemoval = null; }
  function selected(pack: DesignPack | null, active: boolean, current: DesignPack | null) {
    return pack ? active && JSON.stringify(pack) === JSON.stringify(current) : !active || !current;
  }
  function swatches(pack: DesignPack | null, mode: "dark" | "light") {
    const palette = pack?.palettes?.[mode];
    const defaults = mode === "dark" ? ["#161b22", "#21262d", "#30363d", "#487af9"] : ["#f6f8fa", "#ffffff", "#eaeef2", "#2f6feb"];
    if (palette) return [palette.background, palette.surface, palette.raised, palette.accent];
    const colors: Record<string, string> = {};
    // CSS-only packs expose their colors in host rules. Read numeric RGB values
    // without executing the design or inserting its CSS into the catalog.
    for (const rule of (pack?.extension.css ?? "").matchAll(/:host(?:\(\[data-theme\s*=\s*["']?(dark|light)["']?\]\))?\s*\{([^{}]*)\}/g)) {
      if (rule[1] && rule[1] !== mode) continue;
      for (const color of rule[2].matchAll(/--color-(bg-primary|bg-secondary|bg-tertiary|accent-accent)\s*:\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:;|$)/g)) {
        if (color.slice(2).every(value => Number(value) <= 255)) colors[color[1]] = `rgb(${color[2]}, ${color[3]}, ${color[4]})`;
      }
    }
    return ["bg-primary", "bg-secondary", "bg-tertiary", "accent-accent"].map((key, index) => colors[key] ?? defaults[index]);
  }
  function choose(pack: DesignPack | null) {
    error = ""; message = ""; pendingRemoval = null;
    // Applying a different shell recreates this editor; keep its drafts first.
    designStudioDraft.set({request, definition, reference:referenceValue, mode, colorRequest});
    try { if (pack) customDesign.apply(pack); else customDesign.useDefault(); }
    catch (cause) { error = cause instanceof Error ? cause.message : "デザインを切り替えられませんでした。"; }
  }
  function useColors(pack: DesignPack | null) {
    const palette = (mode: "dark" | "light") => {
      const [background, surface, raised, accent] = swatches(pack, mode).map(color => color.startsWith("#") ? color :
        "#" + (color.match(/\d+/g) ?? []).map(value => Number(value).toString(16).padStart(2, "0")).join(""));
      return { background, surface, raised, accent };
    };
    colorRequest = { kind: "detailed", colors: { dark: palette("dark"), light: palette("light") } };
  }
  function setColorMethod(method: string) {
    const pack = reference ?? ($customDesignState.active ? $customDesignState.pack : null);
    if (method === "single") {
      useColors(pack);
      if (colorRequest?.kind === "detailed") colorRequest = { kind: "single", mode: $theme, color: colorRequest.colors[$theme].accent };
    } else if (method === "detailed") useColors(pack);
    else colorRequest = null;
  }
  function add() {
    error = ""; message = "";
    try {
      const pack = parseDesignPack(definition);
      const sample = designSamples.find(candidate => JSON.stringify(candidate) === JSON.stringify(pack));
      customDesign.add(pack, sample?.extension.id); definition = ""; mode = "list";
    }
    catch (cause) { error = cause instanceof Error ? cause.message : "デザインを追加できませんでした。"; }
  }
  function requestRemoval(key: string, name: string, pack: DesignPack | null) {
    error = ""; message = "";
    if (pack) pendingRemoval = {key, name, pack, sampleId:key.startsWith("sample:") ? pack.extension.id : undefined};
  }
  function remove() {
    if (!pendingRemoval) return;
    error = ""; message = "";
    try { customDesign.remove(pendingRemoval.pack, pendingRemoval.sampleId); pendingRemoval = null; }
    catch (cause) { error = cause instanceof Error ? cause.message : "デザインを削除できませんでした。"; }
  }
  async function copyPrompt() {
    error = ""; message = "";
    try { await navigator.clipboard.writeText(designRequestPrompt(requestedUI, reference)); if (!disposed) message = "依頼文をコピーしました。外部AIへ渡し、返ってきたJSONを「デザインを追加」から取り込んでください。"; }
    catch { if (!disposed) { showPrompt = true; error = "コピーできませんでした。依頼文の欄からコピーしてください。"; } }
  }
  async function saveMaterials() {
    error = ""; message = "";
    try {
      const saved = await saveDesignAuthoringKit(designAuthoringKit(requestedUI, reference));
      if (saved && !disposed) message = "制作資料を保存しました。依頼文と一緒に外部AIへ添付してください。";
    } catch (cause) { if (!disposed) error = cause instanceof Error ? cause.message : "制作資料を保存できませんでした。"; }
  }
  async function readFile(event: Event) {
    const file = (event.currentTarget as HTMLInputElement).files?.[0];
    if (!file) return;
    error = ""; message = ""; reading = true;
    try {
      if (file.size > MAX_DESIGN_LENGTH) throw new Error("デザインファイルは64KB以内で指定してください。");
      const text = await file.text(); parseDesignPack(text);
      if (!disposed) definition = text;
    } catch (cause) { if (!disposed) error = cause instanceof Error ? cause.message : "ファイルを読み込めませんでした。"; }
    finally { if (!disposed) { reading = false; fileInput.value = ""; } }
  }
</script>

<div class="design-studio">
  <div class="studio-content">
    <header>
      <div><h1>デザイン</h1><p>デザインを選んだり、AIに作成を依頼したりできます。</p></div>
    </header>
    <nav class="studio-navigation" aria-label="デザインのメニュー">
      <button aria-current={mode === "list" ? "page" : undefined} on:click={() => open("list")}>デザイン一覧</button>
      <button aria-current={mode === "request" ? "page" : undefined} on:click={() => open("request")}>AIに作成を依頼</button>
      <button aria-current={mode === "import" ? "page" : undefined} on:click={() => open("import")}>デザインを追加</button>
    </nav>
    <section class="design-list" aria-label="デザイン一覧" hidden={mode !== "list"}>
      {#each catalog as item (item.key)}
        {@const colors = swatches(item.pack, $theme)}
        <div class="design-entry">
        <button class="design-card" aria-label={item.name} aria-pressed={selected(item.pack, $customDesignState.active, $customDesignState.pack)} disabled={reading} on:click={() => choose(item.pack)}>
          <span class="design-palette" aria-hidden="true">
            {#each colors as color}<span style:background-color={color} />{/each}
          </span>
          <span class="design-card-label"><span>{item.name}</span>{#if selected(item.pack, $customDesignState.active, $customDesignState.pack)}<span class="design-check" aria-hidden="true">✓</span>{/if}</span>
        </button>
        {#if item.pack}
          <button class="design-remove" aria-label={'デザイン「' + item.name + '」を削除'} title="削除" disabled={reading} on:click={() => requestRemoval(item.key, item.name, item.pack)}><span class="i-material-symbols-delete-outline-rounded" aria-hidden="true" /></button>
          {#if pendingRemoval?.key === item.key}
            <div class="delete-confirmation" role="group" aria-label={item.name + 'の削除確認'}>
              <p>「{item.name}」を一覧から削除します。{#if selected(item.pack, $customDesignState.active, $customDesignState.pack)}Defaultに切り替わります。{/if}</p>
              <div><button on:click={() => pendingRemoval = null}>キャンセル</button><button class="delete-confirm" on:click={remove}>削除する</button></div>
            </div>
          {/if}
        {/if}
        </div>
      {/each}
    </section>
    <section class="studio-panel" aria-label="デザインを追加" hidden={mode !== "import"}>
      <h2>デザインを追加</h2>
      <p>JSONを取り込むと一覧に保存されます。選んだときに適用されます。</p>
      <div class="studio-buttons"><button disabled={reading} on:click={() => fileInput.click()}>{reading ? "読み込み中…" : "JSONファイルを読み込む"}</button></div>
      <label for="design-definition">デザインのJSONを貼り付ける</label>
      <textarea id="design-definition" class="definition-input" bind:value={definition} disabled={reading} maxlength={MAX_DESIGN_LENGTH} spellcheck="false" placeholder={'{ "format": "launcherg-extension", ... }'} />
      <input hidden tabindex="-1" type="file" accept=".json,application/json" bind:this={fileInput} on:change={readFile} aria-label="デザインJSONファイル" disabled={reading} />
      {#if inspected}<p class="import-name">{inspected.name}</p>{/if}
      <button class="studio-primary" disabled={!definition.trim() || reading} on:click={add}>一覧に追加</button>
    </section>
    <section class="studio-panel" aria-label="AIに作成を依頼" hidden={mode !== "request"}>
      <h2>AIに作成を依頼</h2>
      <p>依頼文と制作資料をChatGPTやCodexへ渡してください。資料には部品構造・スタイル・検査ツールが入っています。AIには検査ツールで完成JSONを確認してもらい、受け取ったJSONは「デザインを追加」から取り込めます。</p>
      <label for="design-request">どんなUIにしたいですか？</label>
      <textarea id="design-request" class="request-input" bind:value={request} maxlength="4000" />
      <label for="design-reference">参考デザイン</label>
      <div class="reference-select">
        <select id="design-reference" bind:value={referenceValue}>
          <option value="">なし</option>
          {#each referenceOptions as option (option.value)}<option value={option.value}>{option.name}</option>{/each}
        </select>
      </div>
      <p>選んだデザインのJSON全文を依頼文に含めます。「なし」では含めません。</p>
      <fieldset class="theme-colors">
        <legend>テーマカラー</legend>
        <label for="design-color-method">配色の決め方</label>
        <select id="design-color-method" value={colorRequest?.kind ?? "auto"} on:change={event => setColorMethod(event.currentTarget.value)}>
          <option value="auto">AIに任せる</option>
          <option value="single">1色から決める</option>
          <option value="detailed">色ごとに指定する</option>
        </select>
        {#if colorRequest?.kind === "single"}
          <div class="single-color-options">
            <fieldset class="color-appearance"><legend>仕上がりの明暗</legend>
              <label><input type="radio" name="design-color-mode" value="dark" bind:group={colorRequest.mode} />ダーク</label>
              <label><input type="radio" name="design-color-mode" value="light" bind:group={colorRequest.mode} />ライト</label>
            </fieldset>
            <label class="color-field single-color" for="design-single-color"><span>基準色</span>
              <input id="design-single-color" type="color" bind:value={colorRequest.color} />
              <code>{colorRequest.color}</code>
            </label>
          </div>
          <p>基準色を1色選ぶと、AIが配色ルールに沿って他の色を導き、背景・パネル・アクセントなどの複数色を組み合わせます。</p>
        {:else if colorRequest?.kind === "detailed"}
          {#each colorModes as colorMode}
            <div class="color-mode">
              <h3>{colorMode.label}</h3>
              <div class="color-inputs">
                {#each colorFields as field}
                  <label class="color-field" for={'design-color-' + colorMode.key + '-' + field.key}>
                    <input id={'design-color-' + colorMode.key + '-' + field.key} type="color" bind:value={colorRequest.colors[colorMode.key][field.key]} aria-label={colorMode.label + 'の' + field.label} />
                    <span>{field.label}</span><code>{colorRequest.colors[colorMode.key][field.key]}</code>
                  </label>
                {/each}
              </div>
            </div>
          {/each}
          {#if reference}<button on:click={() => useColors(reference)}>参考デザインの配色を使う</button>{/if}
        {/if}
        {#if colorRequest}<p>色は希望としてAIへ渡します。読みやすさに合わせてAIが調整する場合があります。</p>{/if}
      </fieldset>
      <div class="copy-actions">
        <button class="studio-primary" on:click={() => void copyPrompt()}>AIへの依頼文をコピー</button>
        <button on:click={() => void saveMaterials()}>制作資料を保存</button>
        {#if message}<div class="studio-message" role="status">{message}</div>{/if}
      </div>
      <p>作品情報やメモは依頼文に自動で含めません。</p>
      <details class="design-checklist">
        <summary>制作チェックリスト（{designChecklist.areas.length}分類・共通の確認条件）</summary>
        <p>依頼文と制作資料に含まれます。静的検査と実画面での確認を分け、確認できない項目は未確認として扱います。</p>
        <h3>すべての対象で確認する条件</h3>
        <ul>{#each designChecklist.axes as axis}<li>{axis}</li>{/each}</ul>
        {#each designChecklist.areas as area}
          <h3>{area.title}</h3><p>{area.scope}</p>
          <ul>{#each area.checks as check}<li>{check}</li>{/each}</ul>
        {/each}
      </details>
      <details class="prompt-preview" open={showPrompt} on:toggle={event => showPrompt = event.currentTarget.open}>
        <summary>依頼文を表示</summary>
        {#if showPrompt}<textarea aria-label="AIへの依頼文" readonly value={prompt} />{/if}
      </details>
    </section>
    {#if error}<div class="studio-error" role="alert">{error}</div>{/if}
  </div>
</div>

<style>
  .design-studio { height: 100%; overflow-y: auto; background: rgb(var(--color-bg-primary)); color: rgb(var(--color-text-primary)); font: 14px/1.7 system-ui, sans-serif; }
  .design-studio::-webkit-scrollbar, textarea::-webkit-scrollbar { width: .55rem; height: .3rem; }
  .design-studio::-webkit-scrollbar-track, textarea::-webkit-scrollbar-track { background: transparent; }
  .design-studio::-webkit-scrollbar-thumb, textarea::-webkit-scrollbar-thumb { background-color: rgb(var(--color-scrollbar-thumb)); border: 1px solid transparent; background-clip: padding-box; border-radius: 999px; }
  .design-studio::-webkit-scrollbar-thumb:hover, textarea::-webkit-scrollbar-thumb:hover { background-color: rgb(var(--color-scrollbar-thumb-hover)); }
  .design-studio::-webkit-scrollbar-button, textarea::-webkit-scrollbar-button { display: none; }
  .design-studio::-webkit-scrollbar-corner, textarea::-webkit-scrollbar-corner { background: transparent; }
  @supports not selector(::-webkit-scrollbar) {
    .design-studio, textarea { scrollbar-width: thin; scrollbar-color: rgb(var(--color-scrollbar-thumb)) transparent; }
  }
  .studio-content { max-width: 1080px; margin: auto; padding: 36px 32px 48px; }
  header { display: flex; align-items: center; justify-content: space-between; gap: 20px; flex-wrap: wrap; margin-bottom: 32px; }
  h1 { margin: 0; font-size: 26px; font-weight: 600; letter-spacing: -.03em; }
  h2 { margin: 0; font-size: 18px; font-weight: 600; }
  p { color: rgb(var(--color-text-secondary)); font-size: 12px; margin: 8px 0 16px; }
  header p { margin-bottom: 0; }
  .studio-navigation { display: flex; flex-wrap: wrap; gap: 4px; margin-bottom: 24px; border-bottom: 1px solid var(--color-border-primary); }
  .studio-navigation button { border: 0; border-bottom: 2px solid transparent; border-radius: 0; background: transparent; padding: 12px 16px; color: rgb(var(--color-text-secondary)); }
  .studio-navigation button[aria-current="page"] { border-bottom-color: rgb(var(--color-accent-accent)); color: rgb(var(--color-text-primary)); font-weight: 600; }
  .design-list { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; }
  .design-list[hidden], .studio-panel[hidden] { display: none; }
  .design-entry { display: grid; min-width: 0; align-self: start; }
  .design-card { grid-area: 1 / 1; width: 100%; min-width: 0; padding: 18px; text-align: left; background: rgb(var(--color-bg-secondary)); transition: border-color .15s, background-color .15s; }
  .design-remove { grid-area: 1 / 1; z-index: 1; align-self: end; justify-self: end; margin: 0 12px 14px 0; padding: 5px; border: 0; background: transparent; color: rgb(var(--color-text-tertiary)); }
  .design-remove span { display: block; width: 18px; height: 18px; }
  .design-remove:hover { color: rgb(var(--color-accent-error)); background: rgb(var(--color-bg-tertiary)); }
  .delete-confirmation { padding: 14px; margin-top: 8px; border: 1px solid var(--color-border-primary); border-radius: 8px; background: rgb(var(--color-bg-secondary)); }
  .delete-confirmation p { margin: 0 0 12px; }
  .delete-confirmation > div { display: flex; justify-content: flex-end; gap: 8px; }
  .delete-confirm { color: rgb(var(--color-text-primary)); background: rgb(var(--color-bg-secondary)); border-color: rgb(var(--color-accent-error)); }
  .delete-confirm:hover { background: rgb(var(--color-bg-tertiary)); }
  .design-card:hover { border-color: rgb(var(--color-accent-accent)); background: rgb(var(--color-bg-tertiary)); }
  .design-card[aria-pressed="true"] { border-color: rgb(var(--color-accent-accent)); box-shadow: inset 0 0 0 1px rgb(var(--color-accent-accent)); }
  .design-palette { display: flex; height: 64px; overflow: hidden; border-radius: 6px; border: 1px solid var(--color-border-primary); }
  .design-palette span { flex: 1; }
  .design-palette span:last-child { flex: .5; }
  .design-card-label { display: flex; gap: 12px; align-items: center; justify-content: space-between; margin-top: 16px; padding-right: 26px; font-size: 14px; font-weight: 500; }
  .design-card-label > span:first-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .design-check { color: rgb(var(--color-accent-accent)); flex-shrink: 0; }
  .theme-colors { min-width: 0; margin: 24px 0; padding: 16px; border: 1px solid var(--color-border-primary); border-radius: 8px; }
  legend { padding: 0 8px; font-size: 13px; font-weight: 500; }
  .theme-colors > label { margin-top: 0; }
  .single-color-options { display: flex; flex-wrap: wrap; align-items: start; gap: 24px; margin-top: 16px; }
  .color-appearance { margin: 0; padding: 8px 0; border: 0; }
  .color-appearance legend { padding: 0; }
  .color-appearance label { display: inline-flex; align-items: center; gap: 6px; margin: 8px 16px 0 0; }
  .single-color { width: 160px; }
  .color-mode { margin: 16px 0; }
  .color-mode h3 { margin: 0 0 8px; font-size: 12px; font-weight: 500; }
  .color-inputs { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; }
  .color-field { display: grid; gap: 4px; min-width: 0; margin: 0; font-size: 12px; }
  .color-field input { width: 100%; height: 48px; padding: 0; border: 1px solid var(--color-border-primary); border-radius: 6px; background: transparent; cursor: pointer; }
  .color-field code { font-size: 11px; color: rgb(var(--color-text-secondary)); }
  .theme-colors p:last-child { margin-bottom: 0; }
  .studio-panel { padding: 24px; border: 1px solid var(--color-border-primary); border-radius: 12px; }
  label { display: block; font-size: 13px; font-weight: 500; margin: 20px 0 12px; }
  textarea { display: block; width: 100%; box-sizing: border-box; padding: 14px; resize: vertical; border: 1px solid var(--color-border-primary); border-radius: 8px; background: rgb(var(--color-bg-secondary)); color: inherit; margin-bottom: 16px; line-height: 1.8; font-size: 13px; }
  .request-input { min-height: 180px; }
  .definition-input { min-height: 240px; font: 12px/1.7 Consolas, monospace; }
  button { padding: 10px 14px; border: 1px solid var(--color-border-primary); border-radius: 8px; background: rgb(var(--color-bg-tertiary)); color: inherit; font: inherit; font-size: 12px; cursor: pointer; }
  .reference-select { position: relative; }
  .reference-select::after { content: ""; position: absolute; right: 16px; top: 50%; border: 4px solid transparent; border-top-color: currentColor; transform: translateY(-25%); pointer-events: none; }
  select { display: block; box-sizing: border-box; width: 100%; min-width: 0; padding: 10px 36px 10px 14px; appearance: none; border: 1px solid var(--color-border-primary); border-radius: 8px; background: rgb(var(--color-bg-secondary)); color: inherit; font: inherit; font-size: 13px; }
  button:disabled { opacity: .5; cursor: not-allowed; }
  .studio-primary { background: rgb(var(--color-text-primary)); color: rgb(var(--color-bg-primary)); }
  .studio-buttons { display: flex; flex-wrap: wrap; gap: 8px; margin: 20px 0 12px; }
  input:focus-visible, textarea:focus-visible, select:focus-visible, button:focus-visible, summary:focus-visible { outline: 2px solid rgb(var(--color-accent-accent)); outline-offset: 3px; }
  details { margin-top: 20px; border-top: 1px solid var(--color-border-primary); padding-top: 16px; }
  summary { cursor: pointer; font-size: 12px; margin-bottom: 12px; }
  details textarea { height: 220px; font: 11px/1.7 Consolas, monospace; }
  .design-checklist h3 { margin: 20px 0 8px; font-size: 13px; }
  .design-checklist ul { margin: 8px 0; padding-left: 20px; font-size: 12px; color: rgb(var(--color-text-secondary)); }
  .design-checklist li { margin: 6px 0; }
  .import-name { font-weight: 600; color: rgb(var(--color-text-primary)); }
  .copy-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; }
  .copy-actions button { flex-shrink: 0; }
  .studio-message { flex: 1 1 240px; color: rgb(var(--color-text-secondary)); font-size: 12px; }
  .studio-error { padding: 14px; margin-top: 16px; border: 1px solid rgb(var(--color-accent-error)); border-radius: 8px; font-size: 12px; }
  @media (max-width: 760px) { .design-list { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
  @media (max-width: 500px) { .studio-content { padding: 24px 16px; } .studio-panel { padding: 16px; } .design-list { grid-template-columns: minmax(0, 1fr); } .color-inputs { grid-template-columns: repeat(2, minmax(0, 1fr)); } .studio-navigation button { padding: 12px 8px; } }
</style>
