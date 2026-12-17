import { scrapeAllGameCacheOnes } from "./scrapeAllGame";
import { commandGetGameCacheById } from "@/lib/command";
import { showErrorToast } from "@/lib/toast";

export const useImportManually = () => {
  const parseErogameScapeId = (input: string) => {
    {
      const idNumber = +input;
      if (!isNaN(idNumber)) {
        return idNumber;
      }
    }

    try {
      const url = new URL(input);
      const idString = url.searchParams.get("game");
      if (!idString) {
        return;
      }
      const idNumber = +idString;
      if (isNaN(idNumber)) {
        return;
      }
      return idNumber;
    } catch (e) {
      console.warn(e);
    }
  };

  const getNewCollectionElementByInputs = async (
    idInput: string,
    pathInput: string
  ) => {
    const id = parseErogameScapeId(idInput);
    if (!id) {
      return showErrorToast("エロゲー批評空間の ID として解釈できませんでした");
    }

    // The online lookup can return an empty result on a network failure.
    const fresh = await scrapeAllGameCacheOnes([id]).catch(() => []);
    const gameCache = fresh.find((game) => game.id === id) ?? await commandGetGameCacheById(id);
    if (gameCache?.id !== id) {
      return showErrorToast(
        "作品情報を取得できませんでした。作品IDとネットワーク接続を確認してください。"
      );
    }

    if (pathInput.toLowerCase().endsWith(".exe")) {
      return { exePath: pathInput, lnkPath: null, gameCache };
    } else {
      return { exePath: null, lnkPath: pathInput, gameCache };
    }
  };

  return { getNewCollectionElementByInputs };
};
