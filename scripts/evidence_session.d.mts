export interface EvidenceSessionManifest {
  schema: 2;
  runId: string;
  createdAt: string;
  platforms: string[];
  gates: string[];
  distManifestSha256: string | null;
  evidenceCodeSha256: string | null;
  runnerManifests: Record<string, string | null>;
  status: 'OPEN' | 'FINAL';
  gateStatus: Record<string, Record<string, string>>;
  eventCount: number;
  lastEventHash: string | null;
  finalizedAt?: string;
  finalDigest?: string;
}
export interface EvidenceSessionEvent { sequence: number; eventHash: string; [key: string]: unknown; }
export function createEvidenceSession(options: { directory: string; runId: string; platforms?: string[]; runnerManifests?: Record<string, { evidenceDigest?: string }>; distManifestSha256?: string; evidenceCodeSha256?: string }): EvidenceSessionManifest;
export function readEvidenceSession(directory: string): { dir: string; manifest: EvidenceSessionManifest; events: EvidenceSessionEvent[]; manifestPath: string; eventsPath: string };
export function recordEvidenceGate(directory: string, options: { platform: string; gate: string; status: 'PASS' | 'FAIL' | 'SKIP'; receiptSha256?: string | null; attempt?: number; detail?: string | null }): EvidenceSessionEvent;
export function sessionStatus(directory: string): EvidenceSessionManifest & { pending: string[]; failed: string[]; resumable: boolean };
export function finalizeEvidenceSession(directory: string): EvidenceSessionManifest;
