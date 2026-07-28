export const SCREENSHOT_IMPORT_CONCURRENCY = 4;

type ScreenshotImporter = (path: string) => Promise<void>;
type ImportFailure = { error: unknown };
type PendingImport = {
  path: string;
  importScreenshot: ScreenshotImporter;
  complete: (failure?: ImportFailure) => void;
};

export const createScreenshotImportQueue = () => {
  const pendingImports: PendingImport[] = [];
  let activeImportCount = 0;
  let isStartingImports = false;

  const runImport = async (pendingImport: PendingImport) => {
    let failure: ImportFailure | undefined;
    try {
      await pendingImport.importScreenshot(pendingImport.path);
    } catch (error) {
      failure = { error };
    } finally {
      activeImportCount -= 1;
      pendingImport.complete(failure);
      startPendingImports();
    }
  };

  const startPendingImports = () => {
    if (isStartingImports) {
      return;
    }

    isStartingImports = true;
    try {
      while (
        activeImportCount < SCREENSHOT_IMPORT_CONCURRENCY
        && pendingImports.length > 0
      ) {
        const pendingImport = pendingImports.shift();
        if (!pendingImport) {
          return;
        }
        activeImportCount += 1;
        void runImport(pendingImport);
      }
    } finally {
      isStartingImports = false;
    }
  };

  return (
    paths: readonly string[],
    importScreenshot: ScreenshotImporter
  ): Promise<void> =>
    new Promise((resolve, reject) => {
      if (paths.length === 0) {
        resolve();
        return;
      }

      const failures: Array<ImportFailure | undefined> = new Array(
        paths.length
      );
      let remainingImportCount = paths.length;

      paths.forEach((path, index) => {
        pendingImports.push({
          path,
          importScreenshot,
          complete: (failure) => {
            failures[index] = failure;
            remainingImportCount -= 1;
            if (remainingImportCount > 0) {
              return;
            }

            const firstFailure = failures.find(
              (candidate): candidate is ImportFailure =>
                candidate !== undefined
            );
            if (firstFailure) {
              reject(firstFailure.error);
            } else {
              resolve();
            }
          },
        });
      });

      startPendingImports();
    });
};

export const importScreenshotsBounded = (
  paths: readonly string[],
  importScreenshot: ScreenshotImporter
) => {
  const importScreenshots = createScreenshotImportQueue();
  return importScreenshots(paths, importScreenshot);
};
