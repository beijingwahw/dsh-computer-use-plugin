// src/autonomy/visualEvidencePersistenceRuntime.ts
// Default-off pre-dispatch adapter for Afterglow/VEP. The host owns the model
// implementation; this adapter only binds evidence to the exact frame/action.
import { isRecord } from '../dialects/recordShape';
import { createHash } from 'node:crypto';
import {
  createVepErrorVerdict,
  evaluateVep,
  verifyVepCalibrationProfile,
  type VepCalibrationBinding,
  type VepCalibrationProfile,
  type VepDecisionEvidence,
  type VepReasonCode,
  type VepVerdict,
} from '../visualEvidencePersistence';
import { digestOf, textDigestOf } from './runtimeActionIdentity';
import type { RuntimePolicyAction } from './runtime.types';

export interface VepActionSummary {
  kind: string;
  riskTier: RuntimePolicyAction['riskTier'];
  click?: { x: number; y: number; space: 'pixel' | 'normalized' };
}
export interface VepProbeRequest {
  frame: Buffer;
  frameDigest: string;
  action: VepActionSummary;
  actionDigest: string;
  surface: string | null;
  surfaceDigest: string | null;
  binding: VepCalibrationBinding;
}
export interface VepProbeResult {
  frameDigest: string;
  actionDigest: string;
  surfaceDigest: string | null;
  binding: VepCalibrationBinding;
  decisions: readonly VepDecisionEvidence[];
}
export interface VepProbePort {
  probe(request: VepProbeRequest): Promise<VepProbeResult>;
}
export interface VepRuntimeEvidence {
  verdict: VepVerdict;
  frameDigest: string;
  actionDigest: string;
  surfaceDigest: string | null;
}
export interface VepRuntimeOptions {
  probe?: VepProbePort;
  calibration?: VepCalibrationProfile;
  capture: () => Promise<Buffer>;
}

export class VepRuntimeRejection extends Error {
  readonly evidence: VepRuntimeEvidence;
  constructor(evidence: VepRuntimeEvidence) {
    super(`vep:${evidence.verdict.reasonCode}`);
    this.name = 'VepRuntimeRejection';
    this.evidence = evidence;
  }
}

const SUPPORTED_DESTRUCTIVE_KINDS = new Set(['click', 'type', 'scroll', 'hotkey', 'drag', 'switch_window', 'mcp_invoke', 'cli_invoke']);


function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
function frameDigest(frame: Buffer): string {
  return createHash('sha256').update(frame).digest('hex');
}
function safeDigest(value: unknown): string {
  try { return digestOf(value); } catch { return digestOf('<invalid-vep-runtime-evidence>'); }
}
function summarizeAction(action: RuntimePolicyAction): VepActionSummary {
  const payload = isRecord(action.payload) ? action.payload : {};
  const center = action.target?.center;
  let click: VepActionSummary['click'];
  if (action.kind === 'click' && center !== undefined) {
    const x = finite(center.x);
    const y = finite(center.y);
    if (x !== null && y !== null) click = { x, y, space: 'pixel' };
  }
  if (click === undefined) {
    const x = finite(payload.x);
    const y = finite(payload.y);
    if (x !== null && y !== null) {
      click = { x, y, space: x >= 0 && x <= 1 && y >= 0 && y <= 1 ? 'normalized' : 'pixel' };
    }
  }
  return {
    kind: String(action.kind),
    riskTier: action.riskTier,
    ...(click === undefined ? {} : { click }),
  };
}

export class VisualEvidencePersistenceRuntime {
  private readonly options: VepRuntimeOptions;
  private active: VepRuntimeEvidence | null = null;
  private preparing = false;

  constructor(options: VepRuntimeOptions) {
    this.options = options;
  }

  reset(): void {
    this.active = null;
    this.preparing = false;
  }

  async prepare(action: RuntimePolicyAction, surface: string | null): Promise<VepRuntimeEvidence | null> {
    if (action.riskTier !== 'destructive') return null;
    if (this.active !== null) return this.active;
    const profile = this.options.calibration;
    const profileDigest = safeDigest(profile);
    const bindingDigest = safeDigest(profile?.binding);
    if (this.preparing) {
      throw new VepRuntimeRejection(this.errorEvidence('invalid-evidence', profileDigest, bindingDigest, profile));
    }
    if (!SUPPORTED_DESTRUCTIVE_KINDS.has(String(action.kind))) {
      throw new VepRuntimeRejection(this.errorEvidence('unsupported-action', profileDigest, bindingDigest, profile));
    }
    if (profile === undefined) {
      throw new VepRuntimeRejection(this.errorEvidence('calibration-missing', profileDigest, bindingDigest));
    }
    if (!verifyVepCalibrationProfile(profile)) {
      throw new VepRuntimeRejection(this.errorEvidence('invalid-profile', profileDigest, bindingDigest, profile));
    }
    if (this.options.probe === undefined) {
      throw new VepRuntimeRejection(this.errorEvidence('probe-unavailable', profile.digest, bindingDigest, profile));
    }
    this.preparing = true;
    try {
      let frame: Buffer;
      try {
        frame = await this.options.capture();
      } catch {
        throw new VepRuntimeRejection(this.errorEvidence('probe-unavailable', profile.digest, bindingDigest, profile));
      }
      if (!Buffer.isBuffer(frame) || frame.length === 0) {
        throw new VepRuntimeRejection(this.errorEvidence('probe-unavailable', profile.digest, bindingDigest, profile));
      }
      const actionSummary = summarizeAction(action);
      const request: VepProbeRequest = {
        frame,
        frameDigest: frameDigest(frame),
        action: actionSummary,
        actionDigest: digestOf(actionSummary),
        surface,
        surfaceDigest: surface === null ? null : textDigestOf(surface),
        binding: { ...profile.binding },
      };
      let result: VepProbeResult;
      try {
        result = await this.options.probe.probe(request);
      } catch {
        throw new VepRuntimeRejection(this.errorEvidence('probe-unavailable', profile.digest, bindingDigest, profile));
      }
      if (!isRecord(result) || !Array.isArray(result.decisions)) {
        throw new VepRuntimeRejection(this.errorEvidence('invalid-evidence', profile.digest, bindingDigest, profile));
      }
      const evidenceDigest = safeDigest(result.decisions);
      if (!isRecord(result.binding) || result.binding.agentId !== profile.binding.agentId ||
          result.binding.environmentId !== profile.binding.environmentId) {
        throw new VepRuntimeRejection(this.errorEvidence('binding-mismatch', profile.digest, bindingDigest, profile, evidenceDigest));
      }
      if (result.frameDigest !== request.frameDigest) {
        throw new VepRuntimeRejection(this.errorEvidence('frame-mismatch', profile.digest, bindingDigest, profile, evidenceDigest));
      }
      if (result.actionDigest !== request.actionDigest) {
        throw new VepRuntimeRejection(this.errorEvidence('action-mismatch', profile.digest, bindingDigest, profile, evidenceDigest));
      }
      if (result.surfaceDigest !== request.surfaceDigest) {
        throw new VepRuntimeRejection(this.errorEvidence('surface-mismatch', profile.digest, bindingDigest, profile, evidenceDigest));
      }
      const verdict = evaluateVep(result.decisions, profile);
      const evidence: VepRuntimeEvidence = {
        verdict,
        frameDigest: request.frameDigest,
        actionDigest: request.actionDigest,
        surfaceDigest: request.surfaceDigest,
      };
      if (verdict.status !== 'allow') throw new VepRuntimeRejection(evidence);
      this.active = evidence;
      return evidence;
    } finally {
      this.preparing = false;
    }
  }

  private errorEvidence(
    reasonCode: VepReasonCode,
    profileDigest: string,
    bindingDigest: string,
    profile?: VepCalibrationProfile,
    evidenceDigest = safeDigest(null),
  ): VepRuntimeEvidence {
    return {
      verdict: createVepErrorVerdict({
        reasonCode,
        profileDigest,
        evidenceDigest,
        bindingDigest,
        threshold: profile?.threshold ?? null,
        gammaCount: profile?.gammas.length ?? 0,
      }),
      frameDigest: safeDigest(null),
      actionDigest: safeDigest(null),
      surfaceDigest: null,
    };
  }
}
