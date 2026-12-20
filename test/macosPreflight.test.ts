import assert from 'node:assert/strict';
import test from 'node:test';
import { collectMacPreflight } from '../bench/probe-macos-preflight.mjs';
import { validateMacPreflightReport } from '../scripts/verify_macos_preflight_report.mjs';

const allPresent = (path: string) => [
  '/System/Applications/TextEdit.app', '/usr/bin/osascript',
  '/Applications/Google Chrome.app', '/Applications/Chromium.app',
].includes(path);

test('macOS preflight is explicit and side-effect free on non-macOS hosts', () => {
  for (const platform of ['win32', 'linux']) {
    const report = collectMacPreflight({
      platform, exists: () => assert.fail('looked up a Mac application on another host'),
      run: () => assert.fail('ran a command on another host'),
    });
    assert.equal(report.status, 'SKIP');
    assert.equal(report.reason, 'non-darwin-host');
    assert.deepEqual(validateMacPreflightReport(report), []);
  }
});

test('macOS preflight records all read-only prerequisites when they pass', () => {
  const calls: string[] = [];
  const report = collectMacPreflight({
    platform: 'darwin', exists: allPresent, uid: 501,
    run(command, args) {
      calls.push(command);
      if (command === '/usr/bin/stat') {
        assert.deepEqual(args, ['-f', '%u', '/dev/console']);
        return { status: 0, stdout: '501\n' };
      }
      if (command === '/bin/launchctl') {
        assert.deepEqual(args, ['print', 'gui/501']);
        return { status: 0, stdout: '' };
      }
      assert.equal(command, '/usr/bin/osascript');
      assert.equal(args[2], '/System/Applications/TextEdit.app');
      assert.match(args[1], /identity-mismatch[\s\S]*tell application id "com.apple.TextEdit"/);
      assert.doesNotMatch(args[1], /make new|close|keystroke|activate|save/i);
      return { status: 0, stdout: 'TextEdit\n' };
    },
  });
  assert.deepEqual(calls, ['/usr/bin/stat', '/bin/launchctl', '/usr/bin/osascript']);
  assert.equal(report.status, 'PASS');
  assert.deepEqual(validateMacPreflightReport(report), []);
  assert.deepEqual(report.checks, {
    kernel: true, textEditor: true, osascript: true, automationPermission: true,
    graphicalSession: true, browser: true,
  });
  assert.equal(report.status, 'PASS');
});

test('macOS preflight distinguishes denied Apple Events from missing apps', () => {
  const report = collectMacPreflight({
    platform: 'darwin', exists: allPresent, uid: 501, consoleOwner: '501',
    run: (command: string) => command === '/usr/bin/osascript'
      ? { status: 1, stdout: '', denied: true } : { status: 0, stdout: '' },
  });
  assert.equal(report.status, 'FAIL');
  assert.equal(report.reason, 'textedit-automation-denied');
  assert.equal(report.checks.textEditor, true);
  assert.equal(report.checks.browser, true);
  assert.deepEqual(validateMacPreflightReport(report), []);
});

test('macOS preflight never sends Apple Events to an unverified GUI session', () => {
  const attempts = [
    { uid: null }, { uid: 0 }, { uid: -1 }, { uid: 501.5 },
    { uid: 501, owner: '502' }, { uid: 501, owner: '501\n502\n' },
    { uid: 501, statStatus: 1 }, { uid: 501, sessionStatus: 1 },
  ];
  for (const attempt of attempts) {
    const report = collectMacPreflight({
      platform: 'darwin', exists: allPresent, uid: attempt.uid,
      run(command) {
        assert.equal(attempt.uid, 501);
        if (command === '/usr/bin/stat')
          return { status: attempt.statStatus ?? 0, stdout: attempt.owner ?? '501\n' };
        assert.equal(command, '/bin/launchctl');
        return { status: attempt.sessionStatus ?? 0, stdout: '' };
      },
    });
    assert.equal(report.status, 'FAIL');
    assert.equal(report.reason, 'no-graphical-session');
    assert.equal(report.checks.automationPermission, false);
    assert.deepEqual(validateMacPreflightReport(report), []);
  }
});

test('macOS preflight checks TextEdit dependencies before contacting TextEdit', () => {
  for (const [missing, reason] of [[/TextEdit/, 'no-textedit'], [/osascript/, 'no-osascript']] as const) {
    const report = collectMacPreflight({
      platform: 'darwin', uid: 501, consoleOwner: '501',
      exists: path => allPresent(path) && !missing.test(path),
      run(command) {
        assert.equal(command, '/bin/launchctl');
        return { status: 0, stdout: '' };
      },
    });
    assert.equal(report.reason, reason);
    assert.deepEqual(validateMacPreflightReport(report), []);
  }
  const withoutBrowser = collectMacPreflight({
    platform: 'darwin', uid: 501, consoleOwner: '501',
    exists: path => allPresent(path) && !/Chrome|Chromium/.test(path),
    run: command => command === '/usr/bin/osascript' ? { status: 0, stdout: 'TextEdit\n' } : { status: 0, stdout: '' },
  });
  assert.equal(withoutBrowser.status, 'PASS');
  assert.equal(withoutBrowser.checks.browser, false);
  assert.deepEqual(validateMacPreflightReport(withoutBrowser), []);
});

test('macOS preflight rejects partial, ambiguous or failed automation receipts', () => {
  for (const response of [
    { status: 0, stdout: 'TextEdit\nother\n' }, { status: 0, stdout: 'other\nTextEdit\n' },
    { status: 0, stdout: 'identity-mismatch\n' }, { status: 0, stdout: 'TextEdit\n\n' },
    { status: null, stdout: 'TextEdit\n' }, { status: 1, stdout: 'TextEdit\n' },
  ]) {
    const report = collectMacPreflight({
      platform: 'darwin', exists: allPresent, uid: 501, consoleOwner: '501',
      run: command => command === '/usr/bin/osascript' ? response : { status: 0, stdout: '' },
    });
    assert.equal(report.status, 'FAIL');
    assert.equal(report.reason, response.status === 0 ? 'textedit-identity-mismatch' : 'textedit-automation-failed');
    assert.deepEqual(validateMacPreflightReport(report), []);
  }
});

test('macOS preflight classifies an Apple Events timeout as a hard timeout reason', () => {
  const report = collectMacPreflight({
    platform: 'darwin', exists: allPresent, uid: 501, consoleOwner: '501',
    run: command => command === '/usr/bin/osascript'
      ? { status: null, stdout: '', timedOut: true } : { status: 0, stdout: '' },
  });
  assert.equal(report.status, 'FAIL');
  assert.equal(report.reason, 'textedit-automation-timeout');
  assert.deepEqual(validateMacPreflightReport(report), []);
});
