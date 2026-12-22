#!/usr/bin/env node
// Fingerprint the source that produces and verifies the real-app evidence set.
// Length-delimited paths and bytes prevent ambiguous concatenation collisions.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export const EVIDENCE_CODE_PATHS = Object.freeze([
  'bench/evidenceCodeFingerprint.mjs',
  'bench/macPreflightFingerprint.mjs',
  'bench/textEditIdentity.mjs',
  'bench/nativeEditorGates.mjs',
  'bench/windowsProcessObserver.mjs',
  'bench/windowsForegroundStress.mjs',
  'bench/probe-linux-long-horizon-stress.mjs',
  'bench/probeCdpSession.mjs',
  'bench/notepad-uia-observer.py',
  'bench/longHorizonApplication.mjs',
  'bench/longHorizonBrowser.mjs',
  'bench/longHorizonClients.mjs',
  'bench/longHorizonPlanner.mjs',
  'bench/longHorizonWorker.mjs',
  'bench/probe-real-app-repetitions.mjs',
  'bench/networkBoundary.mjs',
  'bench/weakEnvironment.mjs',
  'bench/probe-real-app-input-gate-e2e.mjs',
  'bench/probe-cross-platform-real-apps.mjs',
  'bench/probe-linux-native-editor-matrix.mjs',
  'bench/probe-taint-persistence-restart.mjs',
  'bench/probe-long-horizon-recovery-chain.mjs',
  'bench/probe-macos-preflight.mjs',
  'bench/probe-macos-textedit.mjs',
  'src/durableWal.ts',
  'src/taintPersistence.ts',
  'src/stateSignature.ts',
  'src/checkpoint.ts',
  'src/skillLibrary.ts',
  'src/actionLifecycle.ts',
  'src/kernel/causalSpine.ts',
  'src/kernel/causalSpinePersistence.ts',
  'src/kernel/causalSpineFork.ts',
  'src/autonomy/workflowRecoveryDispatch.ts',
  'src/autonomy/causalRun.ts',
  'src/autonomy/causalChoice.ts',
  'src/autonomy/policyEngineUtil.ts',
  'src/autonomy/autoPilot.ts',
  'src/autonomy/policyEngine.ts',
  'src/tools/autonomousRun.ts',
  'src/ioMutex.ts',
  'src/physicalBackend.ts',
  'src/environmentShaper.ts',
  'src/tools/shapeEnvironment.ts',
  'src/system.ts',
  'src/tools/listWindows.ts',
  'src/physicalExecution/adapter.ts',
  'src/physicalExecution/serviceManager.ts',
  'src/physicalExecution/httpClient.ts',
  'src/physicalExecution/contracts.ts',
  'python_service/dsh_physical/auth.py',
  'python_service/dsh_physical/dispatch_budget.py',
  'python_service/dsh_physical/atomic.py',
  'python_service/dsh_physical/input.py',
  'python_service/dsh_physical/hid.py',
  'python_service/dsh_physical/window.py',
  'python_service/dsh_physical/android.py',
  'python_service/dsh_physical/routes.py',
  'python_service/dsh_physical/server.py',
  'src/journal.ts',
  'src/actionLifecycleJournal.ts',
  'src/actionLifecycleRecovery.ts',
  'src/autonomy/webBrowser.ts',
  'src/autonomy/index.ts',
  'src/autonomy/runtime.ts',
  'src/autonomy/runtime.deps.ts',
  'src/autonomy/runtime.surface.ts',
  'src/autonomy/runtime.perceive.ts',
  'src/autonomy/visualFreshness.ts',
  'src/perceptualHash.ts',
  'src/taskDeadline.ts',
  'python_service/dsh_physical/dxgi_capture.py',
  'bench/compare-windows-encoding.py',
  'bench/compare-windows-perception.mjs',
  'src/autonomy/recoveryGate.ts',
  'src/autonomy/browserContactDeadline.ts',
  'src/autonomy/browserChoiceSettlement.ts',
  'python_service/dsh_physical/screen.py',
  'scripts/verify_real_app_input_gate_report.mjs',
  'scripts/verify_cross_platform_real_apps_report.mjs',
  'scripts/verify_linux_native_editor_matrix_report.mjs',
  'scripts/verify_taint_persistence_restart_report.mjs',
  'scripts/verify_long_horizon_recovery_chain_report.mjs',
  'scripts/desktop_evidence.mjs',
  'scripts/runner_manifest.mjs',
  'scripts/desktop_acceptance.mjs',
  'scripts/publish_desktop_evidence.mjs',
  'scripts/verify_current_evidence_set.mjs',
  'scripts/verify_current_host_evidence_set.mjs',
  'scripts/verify_recovery_consistency.mjs',
  'scripts/verify_real_app_repetitions.mjs',
  'scripts/recovery_orchestrator.mjs',
  'scripts/merge_cross_platform_real_apps_reports.mjs',
  'scripts/verify_macos_preflight_report.mjs',
  'scripts/verify_macos_textedit_report.mjs',
  '.github/workflows/real-app-platforms.yml',
]);

export function evidenceCodeSha256(root = ROOT) {
  const hash = createHash('sha256');
  for (const relative of EVIDENCE_CODE_PATHS) {
    const path = join(root, relative);
    const pathBytes = Buffer.from(relative, 'utf8');
    const content = readFileSync(path);
    hash.update(Buffer.from(String(pathBytes.length), 'utf8'));
    hash.update(Buffer.from([0]));
    hash.update(pathBytes);
    hash.update(Buffer.from([0]));
    hash.update(Buffer.from(String(content.length), 'utf8'));
    hash.update(Buffer.from([0]));
    hash.update(content);
  }
  return hash.digest('hex');
}
