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

export interface FindReplaceControls {
  window: UiaElement;
  findEdit: UiaElement;
  replaceEdit: UiaElement;
  replaceSplit: UiaElement;
  closeButton: UiaElement;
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

export interface FindReplaceExpectation {
  initialText: string;
  initialBytes: number;
  initialSha256: string;
  bytes: number;
  sha256: string;
  text: string;
}

export interface FindReplaceTimeline {
  openReplaceIndex: number;
  findClickIndex: number;
  findTypeIndex: number;
  replaceClickIndex: number;
  replaceTypeIndex: number;
  tabIndex: number;
  openMenuIndex: number;
  replaceAllIndex: number;
  closeIndex: number;
  saveIndex: number;
}

export interface ForegroundIdentity {
  windowId?: string;
}

export interface PhysicalClick extends Point {
  foreground?: ForegroundIdentity | null;
}

export interface HotkeyDispatch {
  keys: readonly string[];
  foreground?: ForegroundIdentity | null;
  focusAfter?: { control_type?: string | null } | null;
}

export interface TypeDispatch {
  text: string;
  foreground?: ForegroundIdentity | null;
  expectedWindowId?: string;
  value_match?: { available?: boolean; matched?: boolean } | null;
}

export interface TabStateCleanup {
  status: string;
  user_tabs: readonly unknown[];
  remaining_probe_state_files: readonly unknown[];
}

export interface FindReplaceCleanup {
  close: { status: string };
  residualNotepad: readonly unknown[];
  preTabStateCleanup: TabStateCleanup;
  postTabStateCleanup: TabStateCleanup;
}

export function findReplaceFileEvidenceMatches(
  initialRead: DocumentRead | null | undefined,
  finalRead: DocumentRead | null | undefined,
  initialFileState: FileState | null | undefined,
  finalFileState: FileState | null | undefined,
  expected: FindReplaceExpectation | null | undefined,
): boolean;
export function findReplaceActionTimeline(actions: readonly string[] | null | undefined): FindReplaceTimeline;
export function findReplaceControls(tree: UiaTree | null | undefined): FindReplaceControls | null;
export function findReplacePhysicalEvidenceMatches(input: {
  actions?: readonly string[] | null;
  tree?: UiaTree | null;
  clicks?: readonly PhysicalClick[] | null;
  hotkeys?: readonly HotkeyDispatch[] | null;
  types?: readonly TypeDispatch[] | null;
  screenSize?: ImageSize | null;
  targetWindowId?: string | null;
} | null | undefined): boolean;
export function findReplaceVlmScopeMatches(
  images: readonly ImageSize[] | null | undefined,
  windowSize: ImageSize | null | undefined,
  frameSize: ImageSize | null | undefined,
): boolean;
export function findReplaceCleanupMatches(cleanup: FindReplaceCleanup | null | undefined): boolean;
export function findReplaceEvidenceMatches(input: {
  initialRead?: DocumentRead | null;
  finalRead?: DocumentRead | null;
  initialFileState?: FileState | null;
  finalFileState?: FileState | null;
  expected?: FindReplaceExpectation | null;
  actions?: readonly string[] | null;
  tree?: UiaTree | null;
  clicks?: readonly PhysicalClick[] | null;
  hotkeys?: readonly HotkeyDispatch[] | null;
  types?: readonly TypeDispatch[] | null;
  screenSize?: ImageSize | null;
  targetWindowId?: string | null;
  images?: readonly ImageSize[] | null;
  windowSize?: ImageSize | null;
  frameSize?: ImageSize | null;
  cleanup?: FindReplaceCleanup | null;
} | null | undefined): boolean;
