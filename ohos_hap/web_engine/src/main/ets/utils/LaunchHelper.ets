// Copyright (c) 2024 Huawei Device Co., Ltd. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

import { StartOptions, Want } from '@kit.AbilityKit';
import { WindowDiagLog } from '../utils/WindowDiagLog';
import LogUtil from './LogUtil';
import common from '@ohos.app.ability.common';
import { BusinessError } from '@kit.BasicServicesKit';

const TAG: string = 'LaunchHelper';

export default class LaunchHelper {
  static LaunchWithOptions(uiContext: Context | undefined,
                           want: Want,
                           options: StartOptions): boolean {
    try {
      let context = uiContext as common.UIAbilityContext ||
        uiContext as common.UIExtensionContext;
      if (!context) {
        LogUtil.error(TAG, `[ohoswindow] excute failed, want: ${JSON.stringify(want)}, options:  ${JSON.stringify(options)}`);
        return false;
      }
      const filesDir = (context as common.UIAbilityContext).filesDir;
      context.startAbility(want, options)
        .then(() => {
          WindowDiagLog.append(filesDir, 'startAbility success: id=' + (want.parameters?.instanceKey ?? ''));
        })
        .catch((error: BusinessError) => {
          WindowDiagLog.append(filesDir, 'startAbility failed: code=' + error.code + ', message=' + error.message);
          LogUtil.error(TAG, 'startAbility failed: ' + JSON.stringify(error));
        });
    } catch (exception) {
      LogUtil.error(TAG, `[ohoswindow] excute failed exception. Cause: ${JSON.stringify(exception)}`);
      return false;
    }
    return true;
  }

  static async AsyncLaunch(uiContext: Context | undefined,
                           want: Want,
                           options: StartOptions = {}): Promise<boolean> {
    try {
      let context = uiContext as common.UIAbilityContext ||
        uiContext as common.UIExtensionContext;
      if (!context) {
        LogUtil.error(TAG, `excute failed, want: ${JSON.stringify(want)}, options:  ${JSON.stringify(options)}`);
        return false;
      }
      await context.startAbility(want, options);
      return true;
    } catch (exception) {
      LogUtil.error(TAG, `excute failed exception. Cause: ${JSON.stringify(exception)}`);
      return false;
    }
  }

  static Launch(uiContext: Context | undefined, want: Want): boolean {
    return LaunchHelper.LaunchWithOptions(uiContext, want, {});
  }
}
