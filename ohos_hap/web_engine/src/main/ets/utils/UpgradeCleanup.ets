// Pre-Chromium upgrade cache cleanup and boot diagnostics for HarmonyOS overwrite installs.

import bundleManager from '@ohos.bundle.bundleManager';
import { common } from '@kit.AbilityKit';
import fs from '@ohos.file.fs';
import LogUtil from './LogUtil';

const TAG: string = 'UpgradeCleanup';
const MARKER_FILE: string = '.vscode2themoon-arkts-version';
const BOOT_LOG_FILE: string = 'arkts-boot.log';
const REGENERABLE_FILES_ENTRIES: string[] = [
  'Cache',
  'Code Cache',
  'GPUCache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
  'GraphiteDawnCache',
  'ShaderCache',
  'Shared Dictionary',
  'Crash Reports',
  'PartCache',
  'SingletonLock',
  'SingletonSocket',
  'SingletonCookie'
];

function removePathRecursive(targetPath: string): void {
  if (!fs.accessSync(targetPath)) {
    return;
  }
  const stat = fs.statSync(targetPath);
  if (stat.isDirectory()) {
    fs.rmdirSync(targetPath);
  } else {
    fs.unlinkSync(targetPath);
  }
}

function clearDirectoryContents(dirPath: string, cleared: string[], errors: string[], labelPrefix: string): void {
  if (!dirPath || !fs.accessSync(dirPath)) {
    return;
  }
  try {
    const entries = fs.listFileSync(dirPath);
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const fullPath = `${dirPath}/${entry}`;
      try {
        removePathRecursive(fullPath);
        cleared.push(`${labelPrefix}/${entry}`);
      } catch (err) {
        errors.push(`${labelPrefix}/${entry}:${JSON.stringify(err)}`);
      }
    }
  } catch (err) {
    errors.push(`${labelPrefix}:${JSON.stringify(err)}`);
  }
}

function writeTextFile(filePath: string, content: string, append: boolean): void {
  const mode = append
    ? (fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.APPEND)
    : (fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC);
  const file = fs.openSync(filePath, mode);
  try {
    fs.writeSync(file.fd, content);
  } finally {
    fs.closeSync(file);
  }
}

function describeFile(filePath: string): string {
  try {
    if (!fs.accessSync(filePath)) {
      return 'missing';
    }
    const stat = fs.statSync(filePath);
    return `ok(${stat.size})`;
  } catch {
    return 'err';
  }
}

export class UpgradeCleanup {
  private static hasRun: boolean = false;

  static prepareForLaunch(context: common.AbilityStageContext): void {
    if (UpgradeCleanup.hasRun) {
      return;
    }
    UpgradeCleanup.hasRun = true;

    try {
      const bundleInfo = bundleManager.getBundleInfoForSelfSync(
        bundleManager.BundleFlag.GET_BUNDLE_INFO_WITH_APPLICATION
      );
      const versionCode: number = bundleInfo.versionCode;
      const versionName: string = bundleInfo.versionName;
      const currentVersion: string = `${versionCode}:${versionName}`;

      const filesDir: string = context.filesDir;
      const cacheDir: string = context.cacheDir;
      const tempDir: string = context.tempDir;
      const resourceDir: string = context.resourceDir;
      const markerPath: string = `${filesDir}/${MARKER_FILE}`;

      let previousVersion: string = 'none';
      if (fs.accessSync(markerPath)) {
        try {
          previousVersion = fs.readTextSync(markerPath).trim();
        } catch {
          previousVersion = 'unreadable';
        }
      }

      const cleared: string[] = [];
      const errors: string[] = [];

      if (previousVersion !== currentVersion) {
        clearDirectoryContents(cacheDir, cleared, errors, 'cache');
        clearDirectoryContents(tempDir, cleared, errors, 'temp');

        for (let i = 0; i < REGENERABLE_FILES_ENTRIES.length; i++) {
          const name = REGENERABLE_FILES_ENTRIES[i];
          const targetPath = `${filesDir}/${name}`;
          try {
            if (fs.accessSync(targetPath)) {
              removePathRecursive(targetPath);
              cleared.push(name);
            }
          } catch (err) {
            errors.push(`${name}:${JSON.stringify(err)}`);
          }
        }

        const cachedDataDir = `${filesDir}/CachedData`;
        try {
          if (fs.accessSync(cachedDataDir)) {
            const entries = fs.listFileSync(cachedDataDir);
            const expectedSuffix = `-${versionName}`;
            for (let i = 0; i < entries.length; i++) {
              const entry = entries[i];
              if (!entry.endsWith(expectedSuffix)) {
                try {
                  removePathRecursive(`${cachedDataDir}/${entry}`);
                  cleared.push(`CachedData/${entry}`);
                } catch (err) {
                  errors.push(`CachedData/${entry}:${JSON.stringify(err)}`);
                }
              }
            }
          }
        } catch (err) {
          errors.push(`CachedData:${JSON.stringify(err)}`);
        }

        try {
          writeTextFile(markerPath, `${currentVersion}\n`, false);
        } catch (err) {
          errors.push(`marker:${JSON.stringify(err)}`);
        }
      }

      const mainJs = describeFile(`${resourceDir}/resources/app/out/main.js`);
      const workbenchJs = describeFile(`${resourceDir}/resources/app/out/vs/workbench/workbench.desktop.main.js`);
      const line = `[${new Date().toISOString()}] boot=${previousVersion}->${currentVersion} resourceDir=${resourceDir} mainJs=${mainJs} workbenchJs=${workbenchJs} cleared=${cleared.length > 0 ? cleared.join(',') : 'none'} errors=${errors.length > 0 ? errors.join(';') : 'none'}\n`;
      LogUtil.info(TAG, line.trim());
      try {
        writeTextFile(`${filesDir}/${BOOT_LOG_FILE}`, line, true);
      } catch {
        // Ignore diagnostic log write failure.
      }
    } catch (err) {
      LogUtil.error(TAG, `UpgradeCleanup failed: ${JSON.stringify(err)}`);
    }
  }
}
