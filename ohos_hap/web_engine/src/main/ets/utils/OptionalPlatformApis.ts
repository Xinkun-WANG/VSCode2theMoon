// The Electron 40 template targets API 20, but several optional operations
// were introduced after the API 21 SDK. Probe the device before using them.
import type { PrintJobData } from '../interface/CommonInterface';
import { display } from '@kit.ArkUI';
import { statusBarManager } from '@kit.StatusBarExtensionKit';
import print from '@ohos.print';
import type { image } from '@kit.ImageKit';
import type { runningLock } from '@kit.BasicServicesKit';

export interface BrightnessInfo {
  currentHeadroom: number;
  maxHeadroom: number;
  sdrNits: number;
}

interface DisplayApi {
  getBrightnessInfo?(displayId: number): BrightnessInfo;
}

export function queryBrightness(displayId: number): BrightnessInfo | undefined {
  return (display as unknown as DisplayApi).getBrightnessInfo?.(displayId);
}

interface MissionContext {
  setMissionWindowIcon?(icon: image.PixelMap): Promise<void>;
}

export async function updateMissionIcon(context: Object, icon: image.PixelMap): Promise<void> {
  await (context as MissionContext).setMissionWindowIcon?.(icon);
}

interface StatusBarApi {
  updateStatusBarHoverTips?(context: Object, text: string): void;
}

export function updateHoverTips(context: Object, text: string): void {
  (statusBarManager as unknown as StatusBarApi).updateStatusBarHoverTips?.(context, text);
}

export function userIdleLockType(types: Object): runningLock.RunningLockType | undefined {
  return (types as { BACKGROUND_USER_IDLE?: runningLock.RunningLockType }).BACKGROUND_USER_IDLE;
}

interface DirectPrintApi {
  PrintDocumentFormat?: { DOCUMENT_FORMAT_PDF: number };
  DocFlavor?: { BYTES: number };
  startPrint?(job: Object): Promise<void>;
}

export async function printDirectly(data: PrintJobData): Promise<boolean> {
  const service = print as unknown as DirectPrintApi;
  if (!service.startPrint || !service.PrintDocumentFormat || !service.DocFlavor) {
    return false;
  }
  await service.startPrint({
    printerId: data.printerId,
    jobName: data.jobName,
    documentFormat: service.PrintDocumentFormat.DOCUMENT_FORMAT_PDF,
    docFlavor: service.DocFlavor.BYTES,
    copyNumber: data.copyNumber,
    isLandscape: data.isLandscape,
    colorMode: data.colorMode,
    duplexMode: data.duplexMode,
    pageSize: data.pageSize,
    binaryData: new Uint8Array(data.binaryData)
  });
  return true;
}
