// Shared capability vocabulary. Kept independent from routing execution so
// metadata-only consumers do not import the router's runtime dependencies.
export type CapabilityKind =
  | 'gui' | 'web-dom' | 'file' | 'office'
  | 'semantic' | 'skill' | 'vlm' | 'terminal' | 'mcp' | 'api';

export const CAPABILITY_KINDS: readonly CapabilityKind[] = [
  'gui', 'web-dom', 'file', 'office', 'semantic', 'skill', 'vlm', 'terminal', 'mcp', 'api',
];
