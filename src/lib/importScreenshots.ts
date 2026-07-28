export const SCREENSHOT_IMPORT_CONCURRENCY = 4;

type ScreenshotImporter = (path: string) => Promise<void>;

export const importScreenshotsBounded = async (
  paths: readonly string[],
  importScreenshot: ScreenshotImporter
) => {
  let nextIndex = 0;
  const failures: Array<{ error: unknown } | undefined> = new Array(
    paths.length
  );

  const worker = async () => {
    while (nextIndex < paths.length) {
      const index = nextIndex++;
      try {
        await importScreenshot(paths[index]);
      } catch (error) {
        failures[index] = { error };
      }
    }
  };

  const workerCount = Math.min(
    SCREENSHOT_IMPORT_CONCURRENCY,
    paths.length
  );
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  const firstFailure = failures.find(
    (failure): failure is { error: unknown } => failure !== undefined
  );
  if (firstFailure) {
    throw firstFailure.error;
  }
};
