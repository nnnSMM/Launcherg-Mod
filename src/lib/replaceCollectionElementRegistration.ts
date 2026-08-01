import {
  commandFinalizeCollectionElementReplacement,
  commandGetCollectionElementReplacementStatus,
  commandPrepareCollectionElementReplacement,
  commandRollbackCollectionElementReplacement,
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
  const operationId = await commandPrepareCollectionElementReplacement(
    currentId,
    replacement,
  );
  try {
    await registerCollectionElementDetails({
      operationId,
      targetId: replacement.gameCache.id,
    });
    await commandFinalizeCollectionElementReplacement(operationId);
  } catch (error) {
    let status: Awaited<
      ReturnType<typeof commandGetCollectionElementReplacementStatus>
    > | null = null;
    try {
      status = await commandGetCollectionElementReplacementStatus(operationId);
    } catch {
      // A status lookup failure is not proof that finalization failed. Preserve the original
      // compensation path, which is serialized and idempotent on the backend.
    }
    if (status === "committed") {
      return;
    }
    if (status === "rolled_back" || status === "not_found") {
      throw error;
    }
    try {
      await commandRollbackCollectionElementReplacement(operationId);
    } catch (rollbackError) {
      throw new AggregateError(
        [error, rollbackError],
        "ゲーム差替えの失敗後に新しい登録を元に戻せませんでした",
      );
    }
    throw error;
  }
};
