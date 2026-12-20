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

export interface SaveAsExpectation {
  text: string;
  bytes: number;
  sha256: string;
}

export interface SaveAsTimeline {
  openSaveAsIndex: number;
  typeIndex: number;
  enterIndex: number;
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

export interface VlmRequest {
  windowId: string;
  image: ImageSize;
}

export interface TabStateCleanup {
  status: string;
  user_tabs: readonly unknown[];
  remaining_probe_state_files: readonly unknown[];
}

export interface SaveAsCleanup {
  close: { status: string };
  residualNotepad: readonly unknown[];
  preTabStateCleanup: TabStateCleanup;
  postTabStateCleanup: TabStateCleanup;
}

export function saveAsFileEvidenceMatches(
  initialRead: DocumentRead | null | undefined,
  finalRead: DocumentRead | null | undefined,
  initialFileA: FileState | null | undefined,
  finalFileA: FileState | null | undefined,
  finalFileB: FileState | null | undefined,
  expected: SaveAsExpectation | null | undefined,
  targetInitiallyAbsent: boolean | null | undefined,
): boolean;
export function saveAsActionTimeline(actions: readonly string[] | null | undefined, fileBPath: string | null | undefined): SaveAsTimeline;
export function saveAsControls(tree: UiaTree | null | undefined): SaveAsControls | null;
export function saveAsPhysicalEvidenceMatches(input: {
  actions?: readonly string[] | null;
  fileBPath?: string | null;
  tree?: UiaTree | null;
  hotkeys?: readonly HotkeyDispatch[] | null;
  types?: readonly TypeDispatch[] | null;
  dialogIdentity?: DialogIdentity | null;
} | null | undefined): boolean;
export function saveAsVlmScopeMatches(
  requests: readonly VlmRequest[] | null | undefined,
  windowSizes: Readonly<Record<string, ImageSize>> | null | undefined,
  frameSize: ImageSize | null | undefined,
): boolean;
export function saveAsCleanupMatches(cleanup: SaveAsCleanup | null | undefined): boolean;
export function saveAsEvidenceMatches(input: {
  initialRead?: DocumentRead | null;
  finalRead?: DocumentRead | null;
  initialFileA?: FileState | null;
  finalFileA?: FileState | null;
  finalFileB?: FileState | null;
  expected?: SaveAsExpectation | null;
  targetInitiallyAbsent?: boolean | null;
  actions?: readonly string[] | null;
  fileBPath?: string | null;
  dialogIdentity?: DialogIdentity | null;
  tree?: UiaTree | null;
  hotkeys?: readonly HotkeyDispatch[] | null;
  types?: readonly TypeDispatch[] | null;
  requests?: readonly VlmRequest[] | null;
  windowSizes?: Readonly<Record<string, ImageSize>> | null;
  frameSize?: ImageSize | null;
  cleanup?: SaveAsCleanup | null;
  finalSelectedTab?: string | null;
  finalTitle?: string | null;
} | null | undefined): boolean;
