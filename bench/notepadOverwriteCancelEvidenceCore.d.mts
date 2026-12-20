export interface NormalizedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ImageSize {
  width: number;
  height: number;
}

export interface UiaElement {
  role: string;
  name?: string;
  rect: NormalizedRect;
}

export interface UiaTree {
  fault: unknown;
  elements: readonly UiaElement[];
}

export interface DocumentRead {
  status: string;
  document_name?: string;
  text?: string;
}

export interface FileState {
  text: string;
  size: number;
  sha256: string;
  mtimeMs: number;
}

export interface OverwriteCancelExpectation {
  text: string;
  bytes?: number;
  size?: number;
  sha256: string;
}

export interface OverwriteCancelTimeline {
  openSaveAsIndex: number;
  typeIndex: number;
  enterIndex: number;
  cancelIndex: number;
}

export interface ForegroundIdentity {
  windowId?: string;
  title?: string | null;
}

export interface DialogIdentity {
  mainWindowId: string;
  dialogWindowId: string;
  mainPid: number;
  dialogPid: number;
  ownerWindowId: string;
  isModal: boolean;
}

export interface HotkeyDispatch {
  keys: readonly string[];
  foreground?: ForegroundIdentity | null;
}

export interface TypeDispatch {
  text: string;
  foreground?: ForegroundIdentity | null;
  expectedWindowId?: string;
  value_match?: { available?: boolean; matched?: boolean } | null;
}

export interface ClickDispatch {
  x: number;
  y: number;
  normalized?: { x: number; y: number } | null;
  foreground?: ForegroundIdentity | null;
}

export interface VlmRequest {
  windowId: string;
  image: ImageSize;
}

export interface TabStateCleanup {
  status: string;
  user_tabs: readonly unknown[];
  remaining_probe_state_files: readonly unknown[];
}

export interface OverwriteCancelCleanup {
  close: { status: string };
  residualNotepad: readonly unknown[];
  preTabStateCleanup: TabStateCleanup;
  postTabStateCleanup: TabStateCleanup;
}

export interface WindowRow {
  window_id: string;
  process_id: number;
  title?: string | null;
}

export function overwriteCancelFileEvidenceMatches(
  initialRead: DocumentRead | null | undefined,
  finalRead: DocumentRead | null | undefined,
  initialFileA: FileState | null | undefined,
  finalFileA: FileState | null | undefined,
  initialFileB: FileState | null | undefined,
  finalFileB: FileState | null | undefined,
  expected: OverwriteCancelExpectation | null | undefined,
  initialTarget: OverwriteCancelExpectation | null | undefined,
  targetInitiallyExists: boolean | null | undefined,
): boolean;
export function overwriteCancelActionTimeline(actions: readonly string[] | null | undefined, fileBPath: string | null | undefined): OverwriteCancelTimeline;
export function overwriteCancelPhysicalEvidenceMatches(input: {
  actions?: readonly string[] | null;
  fileBPath?: string | null;
  saveAsTree?: UiaTree | null;
  confirmTree?: UiaTree | null;
  saveAsIdentity?: DialogIdentity | null;
  confirmIdentity?: DialogIdentity | null;
  hotkeys?: readonly HotkeyDispatch[] | null;
  types?: readonly TypeDispatch[] | null;
  clicks?: readonly ClickDispatch[] | null;
} | null | undefined): boolean;
export function overwriteCancelDialogStateMatches(input: {
  finalForeground?: ForegroundIdentity | null;
  finalWindows?: readonly WindowRow[] | null;
  targetPid?: number | null;
  saveAsIdentity?: DialogIdentity | null;
  confirmIdentity?: DialogIdentity | null;
} | null | undefined): boolean;
export function overwriteCancelVlmScopeMatches(
  requests: readonly VlmRequest[] | null | undefined,
  windowSizes: Readonly<Record<string, ImageSize>> | null | undefined,
  frameSize: ImageSize | null | undefined,
  requiredWindowIds?: readonly string[] | null,
): boolean;
export function overwriteCancelCleanupMatches(cleanup: OverwriteCancelCleanup | null | undefined): boolean;
export function overwriteCancelEvidenceMatches(input: {
  initialRead?: DocumentRead | null;
  finalRead?: DocumentRead | null;
  initialFileA?: FileState | null;
  finalFileA?: FileState | null;
  initialFileB?: FileState | null;
  finalFileB?: FileState | null;
  expected?: OverwriteCancelExpectation | null;
  initialTarget?: OverwriteCancelExpectation | null;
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
  cleanup?: OverwriteCancelCleanup | null;
  finalForeground?: ForegroundIdentity | null;
  finalWindows?: readonly WindowRow[] | null;
  targetPid?: number | null;
  finalSelectedTab?: string | null;
  finalMainTitle?: string | null;
} | null | undefined): boolean;
