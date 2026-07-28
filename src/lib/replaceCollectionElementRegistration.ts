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
  await commandUpsertCollectionElement(replacement);
  await registerCollectionElementDetails();
  if (currentId !== replacement.gameCache.id) {
    await commandDeleteCollectionElement(currentId);
  }
};
