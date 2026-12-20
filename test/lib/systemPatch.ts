import { system } from '../../src/system.ts';

// Keep each test's original key constraints and reset timing. Restore the exact
// own descriptors so inherited methods and absent keys never leak across cases.
export function patchSystem<T extends object>(overrides: T): () => void {
  const host = system as unknown as Record<string, unknown>;
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const restore = () => {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(host, key, descriptor);
      else delete host[key];
    }
    saved.clear();
  };
  try {
    for (const [key, value] of Object.entries(overrides)) {
      saved.set(key, Object.getOwnPropertyDescriptor(host, key));
      host[key] = value;
    }
  } catch (error) {
    restore();
    throw error;
  }
  return restore;
}
