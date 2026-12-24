import { readLocalStorageJson } from "./utils";

export const PLAY_MEMO_TRANSPARENCY_KEY = "launcherg:play-memo-transparency";
export const DEFAULT_PLAY_MEMO_TRANSPARENCY = 26;

export function readPlayMemoTransparency(): number {
  const value = readLocalStorageJson(PLAY_MEMO_TRANSPARENCY_KEY, DEFAULT_PLAY_MEMO_TRANSPARENCY);
  return Number.isInteger(value) && value >= 0 && value <= 100
    ? value
    : DEFAULT_PLAY_MEMO_TRANSPARENCY;
}
