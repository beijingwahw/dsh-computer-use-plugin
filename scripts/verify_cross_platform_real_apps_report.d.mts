export interface CrossPlatformRealAppsReport {
  [key: string]: any;
}

export function readCrossPlatformRealAppsReport(path?: string): CrossPlatformRealAppsReport;
export function validateCrossPlatformRealAppsReport(report: unknown, requireNative?: boolean): string[];
export function validateWindowsInputBinding(report: unknown, native: unknown): string[];
