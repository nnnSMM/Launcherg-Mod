import { describe, expect, it } from "vitest";
import { shouldRunMainAppStartup } from "./appStartup";

describe("shouldRunMainAppStartup", () => {
  it.each(["overlay", "tray_menu", "screenshot_window"])(
    "%s windowではmain window用の起動処理を実行しない",
    (windowLabel) => {
      expect(
        shouldRunMainAppStartup({
          windowLabel,
          isLandingRoute: false,
          isCompanionRoute: false,
          isScreenshotNotification: false,
        }),
      ).toBe(false);
    },
  );

  it("main windowでは起動処理を実行する", () => {
    expect(
      shouldRunMainAppStartup({
        windowLabel: "main",
        isLandingRoute: false,
        isCompanionRoute: false,
        isScreenshotNotification: false,
      }),
    ).toBe(true);
  });
});
