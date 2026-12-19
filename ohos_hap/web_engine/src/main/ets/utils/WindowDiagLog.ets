// Copyright (c) 2024 Huawei Device Co., Ltd. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import fs from '@ohos.file.fs';
import LogUtil from './LogUtil';

const TAG: string = 'WindowDiagLog';
const WINDOW_DIAG_LOG_FILE: string = 'window-diag.log';

/** Append-only, device-readable diagnostics for multi-window lifecycle failures. */
export class WindowDiagLog {
  static append(filesDir: string | undefined, message: string): void {
    if (!filesDir) {
      return;
    }

    try {
      const filePath = `${filesDir}/${WINDOW_DIAG_LOG_FILE}`;
      const mode = fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.APPEND;
      const file = fs.openSync(filePath, mode);
      try {
        fs.writeSync(file.fd, `[${new Date().toISOString()}] ${message}\n`);
      } finally {
        fs.closeSync(file);
      }
    } catch (err) {
      LogUtil.error(TAG, `Failed to append window diagnostic log: ${JSON.stringify(err)}`);
    }
  }
}
