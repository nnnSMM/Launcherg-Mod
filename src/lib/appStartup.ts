type AppStartupContext = {
  windowLabel: string;
  isLandingRoute: boolean;
  isCompanionRoute: boolean;
  isScreenshotNotification: boolean;
};

export const shouldRunMainAppStartup = ({
  windowLabel,
  isLandingRoute,
  isCompanionRoute,
  isScreenshotNotification,
}: AppStartupContext) =>
  windowLabel === "main" &&
  !isLandingRoute &&
  !isCompanionRoute &&
  !isScreenshotNotification;

// Release the startup snapshot even when an autostart WebView never paints.
export function afterStartupFrame(run: () => void) {
  let finished = false;
  let frame: number | undefined;
  const cancel = () => {
    finished = true;
    if (frame !== undefined) cancelAnimationFrame(frame);
    clearTimeout(timer);
  };
  const finish = () => {
    if (finished) return;
    cancel();
    run();
  };
  let timer = setTimeout(finish, 2000);
  const ready = () => {
    if (finished || frame !== undefined) return;
    if (typeof requestAnimationFrame !== "function") return finish();
    frame = requestAnimationFrame(() => {
      clearTimeout(timer);
      timer = setTimeout(finish, 0);
    });
  };
  return { ready, cancel };
}
