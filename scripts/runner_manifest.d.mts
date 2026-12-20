export interface RunnerManifest {
  schema: 1;
  runId: string;
  platform: string;
  architecture: string;
  nodeVersion: string;
  runnerClass: string;
  capabilities: {
    textEditor: boolean;
    browser: boolean;
    guiSession: boolean;
    privateDisplay: boolean;
    automationReady: boolean;
  };
  boundary: {
    network: unknown;
    userProfileUntouched: true;
    phasePlan: string[];
  };
  distManifestSha256: string;
  evidenceCodeSha256: string;
  evidenceDigest: string;
}

export function createRunnerManifest(options?: {
  runId?: string;
  platform?: string;
}): RunnerManifest;

export function validateRunnerManifest(manifest: unknown, options?: {
  expectedRunId?: string;
  expectedPlatform?: string;
  root?: string;
}): string[];
