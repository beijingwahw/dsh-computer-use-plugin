import type { MacPreflightReport } from '../bench/probe-macos-preflight.mjs';
export type { MacPreflightReport };
export function validateMacPreflightReport(report: unknown, root?: string): string[];
export function readMacPreflightReport(path?: string): MacPreflightReport;
