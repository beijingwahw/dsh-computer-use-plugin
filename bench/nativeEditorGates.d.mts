export const textEditScript: string;
export function hasEditorFocus<T extends { pid: number }>(target: { id: string; name: string; child: T },
  x: (...args: string[]) => string | null, stopped: (child: T) => boolean): boolean;
export function dispatchEditorInput<T extends { pid: number }>(target: { id: string; name: string; child: T },
  x: (...args: string[]) => string | null, stopped: (child: T) => boolean,
  action: 'deny' | 'save' | 'close' | { marker: string }, deadline: number, now?: () => number):
  { sent: true; active: string; startedAt: number } | { sent: false; active: string | null };
export function textEditAutomationPermission(): boolean;
export function textEditGate(editor: string | null, gui: boolean): Record<string, unknown>;
export function parseTextEditReceipt(output: string, marker: string, editor: string, latencyMs: number): Record<string, unknown>;
export function linuxEditorGate(editor: string | null, available: (command: string) => boolean): Record<string, unknown>;
export function stopChildrenBounded<T extends { exitCode: number | null; signalCode: string | null; failed?: boolean; kill: (signal: string) => boolean }>(children: T[], stopped: (child: T) => boolean, graceMs?: number): Promise<boolean>;
