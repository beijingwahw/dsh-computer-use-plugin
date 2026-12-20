import type {
  DialogIdentity,
  OverwriteExpectation,
  FileState,
  DocumentRead,
  UiaTree,
  HotkeyDispatch,
  TypeDispatch,
  ClickDispatch,
  VlmRequest,
  ImageSize,
  OverwriteCleanup,
} from './notepadOverwriteEvidenceCore.mjs';

export interface ModalRecoveryTimeline {
  confirmObservedAt: number;
  distractionInjectedAt: number;
  distractionForegroundAt: number;
  recoverySwitchAt: number;
  confirmationRestoredAt: number;
  yesClickAt: number;
}

export interface DistractorIdentity {
  status: string;
  window_id: string;
  title: string;
  pid: number;
  owner_window_id: string | null;
  is_modal: boolean;
  foreground: boolean;
}

export interface RecoverySwitch {
  at: number;
  windowId: string;
}

export interface TimedPhysicalAction {
  at: number;
  kind: string;
}

export interface TimedVlmRequest extends VlmRequest {
  at?: number;
}

export interface RecoverySnapshot {
  takenAt?: number | null;
  dhash?: string | null;
  notes?: readonly string[] | null;
  labels?: readonly string[] | null;
  elementCount?: number | null;
}

export interface OverwriteBaseEvidence {
  initialRead?: DocumentRead | null;
  finalRead?: DocumentRead | null;
  initialFileA?: FileState | null;
  finalFileA?: FileState | null;
  initialFileB?: FileState | null;
  finalFileB?: FileState | null;
  expected?: OverwriteExpectation | null;
  initialTarget?: OverwriteExpectation | null;
  targetInitiallyExists?: boolean | null;
  actions?: readonly string[] | null;
  fileBPath?: string | null;
  saveAsIdentity?: DialogIdentity | null;
  confirmIdentity?: DialogIdentity | null;
  saveAsTree?: UiaTree | null;
  confirmTree?: UiaTree | null;
  hotkeys?: readonly HotkeyDispatch[] | null;
  types?: readonly TypeDispatch[] | null;
  clicks?: readonly ClickDispatch[] | null;
  requests?: readonly VlmRequest[] | null;
  windowSizes?: Readonly<Record<string, ImageSize>> | null;
  frameSize?: ImageSize | null;
  cleanup?: OverwriteCleanup | null;
  finalSelectedTab?: string | null;
  finalTitle?: string | null;
}

export function modalRecoveryActionTimeline(timeline: Partial<Record<keyof ModalRecoveryTimeline, unknown>> | null | undefined): ModalRecoveryTimeline | null;
export function modalRecoveryDistractionMatches(input: {
  distractorIdentity?: DistractorIdentity | null;
  targetPid?: number | null;
  mainWindowId?: string | null;
  saveAsWindowId?: string | null;
  confirmWindowId?: string | null;
} | null | undefined): boolean;
export function modalRecoveryPhysicalMatches(input: {
  timeline?: ModalRecoveryTimeline | null;
  recoverySwitches?: readonly RecoverySwitch[] | null;
  actionsDuringDistraction?: readonly TimedPhysicalAction[] | null;
  confirmWindowId?: string | null;
} | null | undefined): boolean;
export function modalRecoveryVlmMatches(input: {
  requests?: readonly TimedVlmRequest[] | null;
  distractorWindowId?: string | null;
  confirmWindowId?: string | null;
  recoverySwitchAt?: number | null;
  recoverySnapshots?: readonly RecoverySnapshot[] | null;
} | null | undefined): boolean;
export function modalRecoveryEvidenceMatches(input: {
  baseEvidence?: OverwriteBaseEvidence | null;
  distractorIdentity?: DistractorIdentity | null;
  targetPid?: number | null;
  timeline?: ModalRecoveryTimeline | null;
  recoverySwitches?: readonly RecoverySwitch[] | null;
  actionsDuringDistraction?: readonly TimedPhysicalAction[] | null;
  requests?: readonly TimedVlmRequest[] | null;
  recoverySnapshots?: readonly RecoverySnapshot[] | null;
} | null | undefined): boolean;
