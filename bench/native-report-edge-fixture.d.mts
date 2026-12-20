export const REPORT_EDGE_MAX_UPLOAD_BYTES: number;
export const REPORT_EDGE_MAX_EVENT_BYTES: number;

export interface ReportEdgeFixtureSnapshot {
  uploadCount: number;
  downloadCount: number;
  uploadSha256: string | null;
  downloadSha256: string | null;
  applied: boolean;
  domMatches: boolean;
  stateDigest: string;
}

export interface ReportEdgeFixture {
  url: string;
  pageTitle: string;
  snapshot(): ReportEdgeFixtureSnapshot;
  close(): Promise<void>;
}

export interface ReportEdgeFixtureOptions {
  sourcePath: string;
  downloadPath: string;
  pageTitle?: string;
}

export function reportEdgeStateDigest(state: Omit<ReportEdgeFixtureSnapshot, 'stateDigest'> | ReportEdgeFixtureSnapshot): string;
export function parseReportEdgeMultipart(
  body: Buffer,
  contentType: string,
): { fileName: string; bytes: Buffer } | null;
export function createReportEdgeFixture(options: ReportEdgeFixtureOptions): Promise<ReportEdgeFixture>;
