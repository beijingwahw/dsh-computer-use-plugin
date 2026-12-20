export type PointerModifier = 'ctrl' | 'alt' | 'shift' | 'cmd';

const MODIFIER_ALIASES: Readonly<Record<string, PointerModifier>> = {
  ctrl: 'ctrl',
  control: 'ctrl',
  alt: 'alt',
  option: 'alt',
  shift: 'shift',
  cmd: 'cmd',
  command: 'cmd',
  meta: 'cmd',
  super: 'cmd',
  win: 'cmd',
  windows: 'cmd',
};

const MODIFIER_ORDER: readonly PointerModifier[] = ['ctrl', 'alt', 'shift', 'cmd'];

export const POINTER_MODIFIERS_SCHEMA = {
  type: 'array',
  items: { type: 'string' },
  description: 'Modifier keys held during the pointer action. Accepts ctrl/control, alt/option, shift, and cmd/command/meta/super/win/windows; case-insensitive, trimmed, deduplicated, at most 4 entries. Order does not change the action. Android surfaces reject modified pointers.',
} as const;

export type PointerModifierNormalization =
  | { ok: true; modifiers: PointerModifier[] | undefined }
  | { ok: false; reason: string };

export function normalizePointerModifiers(value: unknown): PointerModifierNormalization {
  if (value === undefined) return { ok: true, modifiers: undefined };
  if (!Array.isArray(value)) {
    return { ok: false, reason: 'modifiers must be an array of modifier names' };
  }
  if (value.length > 4) {
    return { ok: false, reason: 'modifiers accepts at most 4 entries' };
  }
  const selected = new Set<PointerModifier>();
  for (const item of value) {
    if (typeof item !== 'string') {
      return { ok: false, reason: 'modifiers entries must be strings' };
    }
    const modifier = MODIFIER_ALIASES[item.trim().toLowerCase()];
    if (modifier === undefined) {
      return { ok: false, reason: `unknown pointer modifier: ${JSON.stringify(item)}` };
    }
    selected.add(modifier);
  }
  return { ok: true, modifiers: MODIFIER_ORDER.filter(modifier => selected.has(modifier)) };
}
