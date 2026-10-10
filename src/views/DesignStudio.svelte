<script lang="ts">
  import { onDestroy } from "svelte";
  import { link } from "svelte-spa-router";
  import { get } from "svelte/store";
  import { customDesign, customDesignState, previewDesign, designStudioDraft } from "@/store/customDesign";
  import { designRequestPrompt, exampleDesignPack, MAX_DESIGN_LENGTH, parseDesignPack } from "@/lib/designPack";
  import { exampleExtensionPack } from "@/lib/extensionExample";
  import { extensionNativeView } from "@/store/extensionView";
  import { extensionCss } from "@/lib/extensionRuntime";
  import { push } from "svelte-spa-router";
  import { leaveDesignStudio } from "@/lib/extensionNavigation";
  const draft = get(designStudioDraft);
  let request = "Sessionのサンプルを参考に、作品画像を魅力的に見せる独自のUIを作ってください。ライブラリ・詳細・プレイ記録・状態編集の使いやすさを整え、既存機能を保持してください。必要に応じて標準画面部品を使うか、公開APIで独自の画面を実装してください。";
  const current = get(previewDesign) ?? get(customDesignState).pack;
  let definition = draft?.definition ?? (current ? JSON.stringify(current, null, 2) : "");
  request = draft?.request ?? request;
  let message = "";
  let error = "";
  let reading = false;
  let disposed = false;
  let fileInput: HTMLInputElement;
  $: reference = $previewDesign ?? $customDesignState.pack ?? exampleExtensionPack;
  let inspected = exampleDesignPack.extension;
  let hasDefinition = false;
  $: { try { inspected = parseDesignPack(definition).extension; hasDefinition = true; } catch { hasDefinition = false; } }
  $: prompt = designRequestPrompt(request, reference);
  onDestroy(() => { disposed = true; designStudioDraft.set({ request, definition }); });
  function preview() {
    const pack = parseDesignPack(definition);
    extensionCss(pack.extension.css);
    customDesign.preview(pack);
    void push("/extensions/current");
  }
  const attempt = (action: () => void, success: string) => {
    error = ""; message = "";
    try { action(); message = success; } catch (cause) { error = cause instanceof Error ? cause.message : "操作を完了できませんでした。"; }
  };
  async function copy(text: string, success: string) {
    error = ""; message = "";
    try { await navigator.clipboard.writeText(text); if (!disposed) message = success; }
    catch { if (!disposed) error = "コピーできませんでした。下のテキスト欄を選択してコピーしてください。"; }
  }
  async function readFile(event: Event) {
    const file = (event.currentTarget as HTMLInputElement).files?.[0];
    if (!file) return;
    error = ""; message = ""; reading = true;
    try {
      if (file.size > MAX_DESIGN_LENGTH) throw new Error("デザインファイルは64KB以内で指定してください。");
      const text = await file.text();
      parseDesignPack(text);
      if (!disposed) { definition = text; message = `${file.name}を読み込みました。「プレビュー」で確認できます。`; }
    } catch (cause) { if (!disposed) error = cause instanceof Error ? cause.message : "ファイルを読み込めませんでした。"; }
    finally { if (!disposed) { reading = false; fileInput.value = ""; } }
  }
</script>

<div class="design-studio">
  <nav class="studio-navigation" aria-label="AIデザイン画面の移動">
    <button type="button" on:click={() => void leaveDesignStudio()}><span class="i-material-symbols:arrow-back-rounded" aria-hidden="true" />ライブラリに戻る</button>
    <span>AIデザイン・機能</span>
    {#if $previewDesign || ($customDesignState.active && $customDesignState.pack)}<a href="/extensions/current" on:click={() => extensionNativeView.set(false)} use:link>拡張画面で確認 →</a>{/if}
  </nav>
  <div class="studio-content">
  <header><div><h1>AIで、画面も機能も自分のものに。</h1><p>外部AIが実装したUIと機能を読み込み、プレビューして保存できます。</p></div></header>
  <div class="studio-workflow">
    <section aria-labelledby="design-request-title">
      <h2 id="design-request-title">AIへの依頼を作る</h2>
      <p>デザイン・画面構成・欲しい機能を自由に書いてください。実装APIと動く参考コードを付けた依頼文を作ります。</p>
      <label for="design-request">どんなUIにしたいですか？</label>
      <textarea id="design-request" class="request-input" bind:value={request} maxlength="4000" />
      <button class="studio-primary" on:click={() => void copy(prompt, "AIへの依頼文をコピーしました。外部AIへ貼り付けてください。")}>AIへの依頼文をコピー</button>
      <p class="studio-note">作品名、プレイ履歴、メモ、ファイルの場所を依頼文に自動で含めません。上の要望に書いた内容はコピーされます。</p>
      <details><summary>依頼文と仕様を確認</summary><textarea aria-label="AIへの依頼文" readonly value={prompt} /></details>
      <div class="studio-capabilities"><h3>AIが実装できること</h3><ul><li>HTML・CSS・JavaScriptでナビゲーション、一覧、詳細、記録、状態編集を一から作成</li><li>作品情報・日別記録を使う独自の分析、選択、管理機能</li><li>独自のリスト、目標、タグ、メモなどを端末に保存</li><li>「次に遊ぶ」の追加・並べ替え、起動、状態・お気に入りの編集</li><li>標準画面部品を配置し、既存のメモ・画像・設定も使えるデザインを作成</li></ul><p>自由な画面実装に対応します。Workerからの任意ファイル操作・任意のネイティブAPI・外部通信は提供しません。</p></div>
    </section>
    <section aria-labelledby="design-import-title">
      <h2 id="design-import-title">AIが作ったデザインを試す</h2>
      <p>JSONファイルを読み込むか、返答のJSON全体を貼り付けてください。</p>
      <div class="studio-buttons"><button disabled={reading} on:click={() => fileInput.click()}>{reading ? "読み込み中…" : "JSONファイルを読み込む"}</button><button disabled={reading} on:click={() => { definition = JSON.stringify(exampleExtensionPack, null, 2); error = ""; message = "Sessionの完全再現サンプルを入力しました。プレビューして各画面を確認できます。"; }}>サンプルJSONを入れる</button></div>
      <input class="sr-only" tabindex="-1" type="file" accept=".json,application/json" bind:this={fileInput} on:change={readFile} aria-label="デザインJSONファイル" disabled={reading} />
      <label for="design-definition">デザインのJSON</label>
      <textarea id="design-definition" class="definition-input" bind:value={definition} disabled={reading} maxlength={MAX_DESIGN_LENGTH} spellcheck="false" placeholder={'{ "format": "launcherg-extension", ... }'} />
      {#if hasDefinition}<details class="extension-inspection"><summary>拡張コード・利用する情報と操作を確認</summary><p>{inspected.id} · {inspected.view === "workspace" ? "ワークスペース全体" : "専用画面"}</p><ul>{#each inspected.permissions as permission}<li>{permission}</li>{/each}</ul><textarea aria-label="拡張HTML" readonly value={inspected.html} /><textarea aria-label="拡張CSS" readonly value={inspected.css} /><textarea aria-label="拡張JavaScript" readonly value={inspected.javascript} /></details>{/if}
      <div class="studio-buttons"><button class="studio-primary" disabled={!definition.trim() || reading} on:click={() => attempt(preview, "プレビューを開始しました。上のバーから保存・終了できます。")}>デザインをプレビュー</button><button disabled={!definition.trim() || reading} on:click={() => void copy(definition, "デザインJSONをコピーしました。ファイルに保存して共有・再編集できます。")}>デザインJSONをコピー</button></div>
      <p class="studio-note">プレビューで拡張コードを実行します。状態編集・「次に遊ぶ」・独自データの保存は実データに反映され、プレビュー終了では戻りません。画面のプレビューは再起動すると終了します。</p>
    </section>
  </div>
  {#if error}<div class="studio-error" role="alert">{error}</div>{/if}
  {#if message}<div class="studio-message" role="status">{message}</div>{/if}
  <section class="studio-saved" aria-labelledby="design-saved-title"><div><h2 id="design-saved-title">保存したデザイン</h2><p>{$customDesignState.pack?.name ?? "まだ保存していません"}{$customDesignState.pack ? $customDesignState.active ? " · 使用中" : " · 保存済み" : ""}</p></div><div class="studio-buttons"><button disabled={!$customDesignState.pack} on:click={() => attempt(customDesign.activate, "保存したデザインへ切り替えました。")}>保存したデザインを使う</button><button disabled={!$customDesignState.previous} on:click={() => attempt(customDesign.restorePrevious, "前のデザインに戻しました。")}>前のデザインに戻す</button><button disabled={!$customDesignState.active && !$previewDesign} on:click={() => attempt(customDesign.deactivate, "元の標準デザインに戻しました。")}>標準デザインに戻す</button></div></section>
  </div>
</div>

<style>
  .design-studio { height: 100%; display: flex; flex-direction: column; overflow: hidden; background: rgb(var(--color-bg-primary)); color: rgb(var(--color-text-primary)); font: 14px/1.8 system-ui, sans-serif; }
  .studio-navigation { display: flex; align-items: center; flex-wrap: wrap; flex-shrink: 0; gap: 8px 16px; padding: 12px 16px; border-bottom: 1px solid var(--color-border-primary); }
  .studio-navigation button { display: flex; align-items: center; gap: 8px; }
  .studio-navigation button span { width: 18px; height: 18px; }
  .studio-navigation > span { font-size: 12px; color: rgb(var(--color-text-secondary)); }
  .studio-navigation a { margin-left: auto; padding: 8px 0; color: rgb(var(--color-text-link)); font-size: 12px; }
  .studio-content { flex: 1; min-height: 0; overflow-y: auto; padding: 32px; }
  header { display: flex; justify-content: space-between; flex-wrap: wrap; gap: 16px; max-width: 1280px; margin: 0 auto 28px; }
  h1 { font-size: 28px; line-height: 1.5; font-weight: 600; letter-spacing: -.03em; }
  h2 { font-size: 18px; font-weight: 600; }
  h3 { font-size: 13px; font-weight: 600; }
  p { color: rgb(var(--color-text-secondary)); font-size: 12px; margin: 8px 0 16px; }
  .studio-workflow { display: grid; grid-template-columns: 1fr 1fr; gap: 32px; max-width: 1280px; margin: auto; }
  .studio-workflow > section { min-width: 0; }
  label { display: block; font-size: 12px; margin-bottom: 8px; }
  textarea { display: block; width: 100%; padding: 14px; resize: vertical; border: 1px solid var(--color-border-primary); border-radius: 6px; background: rgb(var(--color-bg-secondary)); color: rgb(var(--color-text-primary)); margin-bottom: 16px; line-height: 1.8; font-size: 13px; }
  .request-input { min-height: 140px; }
  .definition-input { min-height: 280px; font-family: Consolas, monospace; font-size: 12px; }
  textarea:focus-visible, button:focus-visible, a:focus-visible, summary:focus-visible { outline: 2px solid rgb(var(--color-accent-accent)); outline-offset: 3px; }
  button { padding: 10px 14px; border: 1px solid var(--color-border-primary); border-radius: 6px; background: rgb(var(--color-bg-tertiary)); color: rgb(var(--color-text-primary)); font: inherit; font-size: 12px; cursor: pointer; }
  button:disabled { opacity: .5; cursor: not-allowed; }
  .studio-primary { background: rgb(var(--color-text-primary)); color: rgb(var(--color-bg-primary)); }
  .studio-buttons { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 16px; }
  .studio-note { font-size: 11px; }
  details { margin-top: 20px; }
  summary { cursor: pointer; font-size: 12px; margin-bottom: 12px; }
  details textarea { height: 260px; font: 11px/1.7 Consolas, monospace; }
  .studio-capabilities { padding-top: 20px; border-top: 1px solid var(--color-border-primary); margin-top: 24px; }
  ul { margin: 12px 0; padding-left: 18px; font-size: 12px; color: rgb(var(--color-text-secondary)); list-style: disc; }
  .studio-error, .studio-message { padding: 14px; max-width: 1280px; margin: 20px auto; border: 1px solid var(--color-border-primary); border-radius: 6px; }
  .studio-error { border-color: rgb(var(--color-accent-error)); }
  .studio-saved { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 16px; max-width: 1280px; margin: 28px auto 0; border-top: 1px solid var(--color-border-primary); padding-top: 24px; }
  .studio-saved .studio-buttons { margin-bottom: 0; }
  @media (max-width: 900px) { .studio-workflow { grid-template-columns: 1fr; } }
  @media (max-width: 650px) { .studio-content { padding: 20px 16px; } h1 { font-size: 22px; } }
</style>
