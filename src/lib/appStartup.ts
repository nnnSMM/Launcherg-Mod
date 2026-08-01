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
