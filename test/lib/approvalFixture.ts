import { approval, setConfirmCodeChannel } from '../../src/approval.ts';

// Each suite owns its inbox. Registering the delivery channel remains explicit
// because resetApproval() disconnects it and codes arrive at request time.
export function createApprovalFixture({ resetOnArm = false } = {}) {
  const codes = new Map<string, string>();

  function armOob(): void {
    if (resetOnArm) codes.clear();
    setConfirmCodeChannel(({ token, confirmCode }) => {
      // Keep the first delivery for each token, just like the original find().
      if (!codes.has(token)) codes.set(token, confirmCode);
    });
  }

  function oobCodeOf(token: string): string | undefined {
    return codes.get(token);
  }

  function grantOob(token: string): boolean {
    const confirmCode = oobCodeOf(token);
    return approval.grantDetailed(token, true, confirmCode === undefined ? {} : { confirmCode }).ok;
  }

  return { armOob, grantOob, oobCodeOf };
}
