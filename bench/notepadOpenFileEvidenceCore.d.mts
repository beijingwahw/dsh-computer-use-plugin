export interface Point {
  x: number;
  y: number;
}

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

export interface OpenFileControls {
  window: UiaElement;
  fileNameEdit: UiaElement;
  openButton: UiaElement;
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

export interface OpenFileExpectation {
  initialText: string;
  initialBytes: number;
  initialSha256: string;
  bytes: number;
  sha256: string;
  text: string;
}

export interface OpenFileTimeline {
  openIndex: number;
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

export interface PhysicalClick extends Point {
  foreground?: ForegroundIdentity | null;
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

export interface OpenFileCleanup {
  close: { status: string };
  residualNotepad: readonly unknown[];
  preTabStateCleanup: TabStateCleanup;
  postTabStateCleanup: TabStateCleanup;
}

export function openFileFileEvidenceMatches(
  initialRead: DocumentRead | null | undefined,
  finalRead: DocumentRead | null | undefined,
  initialFileA: FileState | null | undefined,
  finalFileA: FileState | null | undefined,
  initialFileB: FileState | null | undefined,
  finalFileB: FileState | null | undefined,
  expected: OpenFileExpectation | null | undefined,
): boolean;
export function openFileActionTimeline(actions: readonly string[] | null | undefined, fileBPath: string | null | undefined): OpenFileTimeline;
export function openFileControls(tree: UiaTree | null | undefined): OpenFileControls | null;
export function openFilePhysicalEvidenceMatches(input: {
  actions?: readonly string[] | null;
  fileBPath?: string | null;
  tree?: UiaTree | null;
  clicks?: readonly PhysicalClick[] | null;
  hotkeys?: readonly HotkeyDispatch[] | null;
  types?: readonly TypeDispatch[] | null;
  screenSize?: ImageSize | null;
  dialogIdentity?: DialogIdentity | null;
} | null | undefined): boolean;
export function openFileVlmScopeMatches(
  requests: readonly VlmRequest[] | null | undefined,
  windowSizes: Readonly<Record<string, ImageSize>> | null | undefined,
  frameSize: ImageSize | null | undefined,
): boolean;
export function openFileCleanupMatches(cleanup: OpenFileCleanup | null | undefined): boolean;
export function openFileEvidenceMatches(input: {
  initialRead?: DocumentRead | null;
  finalRead?: DocumentRead | null;
  initialFileA?: FileState | null;
  finalFileA?: FileState | null;
  initialFileB?: FileState | null;
  finalFileB?: FileState | null;
  expected?: OpenFileExpectation | null;
  actions?: readonly string[] | null;
  fileBPath?: string | null;
  dialogIdentity?: DialogIdentity | null;
  tree?: UiaTree | null;
  clicks?: readonly PhysicalClick[] | null;
  hotkeys?: readonly HotkeyDispatch[] | null;
  types?: readonly TypeDispatch[] | null;
  screenSize?: ImageSize | null;
  requests?: readonly VlmRequest[] | null;
  windowSizes?: Readonly<Record<string, ImageSize>> | null;
  frameSize?: ImageSize | null;
  cleanup?: OpenFileCleanup | null;
  finalSelectedTab?: string | null;
  finalTitle?: string | null;
} | null | undefined): boolean;
