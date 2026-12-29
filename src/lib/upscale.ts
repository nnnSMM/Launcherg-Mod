export const upscaleModels = [
  { value: "fast", name: "軽量", detail: "GPUの負荷を抑えたいときに適しています。" },
  { value: "balanced", name: "標準", detail: "文字や線の見やすさと処理速度を両立します。" },
  { value: "quality", name: "高画質", detail: "細い線の再現を優先します。GPUの負荷が高くなります。" },
  { value: "loop", name: "反復", detail: "目標FPSとGPUの処理時間に合わせて画質を自動調整します。完成した画像だけを表示します。" },
  { value: "guide8", name: "低遅延", detail: "guide8 で2倍に補正し、画面に合わせます。負荷に応じた画質の切り替えはありません。" },
];

export const frameRates = [30, 60, 75, 90, 120, 144, 165, 240];
export const upscaleGameKey = (id: number) => `upscale_game_${id}`;
export const findModel = (value: unknown) => upscaleModels.find(item => item.value === value);

export function readUpscaleProfile(raw: string | null, globalModel: string | null, globalFps: string | null) {
  const common = findModel(globalModel) ?? upscaleModels[1];
  const fps = frameRates.includes(Number(globalFps)) ? Number(globalFps) : 60;
  const data = raw ? JSON.parse(raw) : null;
  const model = findModel(data?.model)?.value ?? null;
  return {
    common,
    commonFps: fps,
    model,
    fps: model ? (frameRates.includes(data.fps) ? Number(data.fps) : 60) : fps,
    autoStart: data?.autoStart === true,
  };
}
