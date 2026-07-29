import type { AllGameCacheOne } from "@/lib/types";
import { showInfoToast } from "@/lib/toast";
import { push } from "svelte-spa-router";

export function showGameRegistrationToast(
  game: Pick<AllGameCacheOne, "id" | "gamename">,
) {
  showInfoToast(`${game.gamename}を登録しました。`, 3000, () => {
    void push(
      `/works/${game.id}?gamename=${encodeURIComponent(game.gamename)}`,
    );
  });
}
