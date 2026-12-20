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

export interface SaveAsControls {
  window: UiaElement;
  fileNameEdit: UiaElement;
  saveButton: UiaElement;
}

export interface ConfirmControls {
  window: UiaElement;
  yesButton: UiaElement;
  noButton: UiaElement;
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

export interface OverwriteExpectation {
  text: string;
  bytes?: number;
  size?: number;
  sha256: string;
}

export interface OverwriteTimeline {
  openSaveAsIndex: number;
  typeIndex: number;
  enterIndex: number;
  confirmIndex: number;
}

export interface ForegroundIdentity {
  windowId?: string;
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

export interface OverwriteCleanup {
  close: { status: string };
  residualNotepad: readonly unknown[];
  preTabStateCleanup: TabStateCleanup;
  postTabStateCleanup: TabStateCleanup;
}

export function overwriteFileEvidenceMatches(
  initialRead: DocumentRead | null | undefined,
  finalRead: DocumentRead | null | undefined,
  initialFileA: FileState | null | undefined,
  finalFileA: FileState | null | undefined,
  initialFileB: FileState | null | undefined,
  finalFileB: FileState | null | undefined,
  expected: OverwriteExpectation | null | undefined,
  initialTarget: OverwriteExpectation | null | undefined,
  targetInitiallyExists: boolean | null | undefined,
): boolean;
export function overwriteActionTimeline(actions: readonly string[] | null | undefined, fileBPath: string | null | undefined): OverwriteTimeline;
export function overwriteControls(
  saveAsTree: UiaTree | null | undefined,
  confirmTree: UiaTree | null | undefined,
): { saveAs: SaveAsControls; confirm: ConfirmControls } | null;
export function overwritePhysicalEvidenceMatches(input: {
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
export function overwriteVlmScopeMatches(
  requests: readonly VlmRequest[] | null | undefined,
  windowSizes: Readonly<Record<string, ImageSize>> | null | undefined,
  frameSize: ImageSize | null | undefined,
  requiredWindowIds?: readonly string[] | null,
): boolean;
export function overwriteCleanupMatches(cleanup: OverwriteCleanup | null | undefined): boolean;
export function overwriteEvidenceMatches(input: {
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
} | null | undefined): boolean;
