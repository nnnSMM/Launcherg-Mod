import {
  commandDeleteCollectionElement,
  commandUpsertCollectionElement,
} from "@/lib/command";
import { registerCollectionElementDetails } from "@/lib/registerCollectionElementDetails";
import type { AllGameCacheOne } from "@/lib/types";

export type CollectionElementRegistration = {
  exePath: string | null;
  lnkPath: string | null;
  gameCache: AllGameCacheOne;
};

export const replaceCollectionElementRegistration = async (
  currentId: number,
  replacement: CollectionElementRegistration,
) => {
  const created = await commandUpsertCollectionElement(replacement);
  const isReplacement = currentId !== replacement.gameCache.id;
  try {
    await registerCollectionElementDetails();
    if (isReplacement) {
      await commandDeleteCollectionElement(currentId);
    }
  } catch (error) {
    if (isReplacement && created) {
      try {
        await commandDeleteCollectionElement(replacement.gameCache.id);
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          "ゲーム差替えの失敗後に新しい登録を元に戻せませんでした",
        );
      }
    }
    throw error;
  }
};
