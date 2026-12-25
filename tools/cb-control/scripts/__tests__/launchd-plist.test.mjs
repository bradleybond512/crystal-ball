import assert from 'node:assert/strict';
import test from 'node:test';
import { buildPlist } from '../launchd-plist.mjs';

const options = {
  label: 'com.example', node: '/bin/node', entry: '/app/launch.mjs', host: '127.0.0.1', port: '1',
  path: '/a&b:/bin', root: '/app', stdoutPath: '/out', stderrPath: '/err',
};

test('limits how often launchd restarts a crashing daemon', () => {
  assert.match(buildPlist(options), /<key>ThrottleInterval<\/key><integer>60<\/integer>/);
});

test('is private to this Mac unless a host is chosen', () => {
  for (const host of [undefined, '']) {
    assert.ok(buildPlist({ ...options, host }).includes('<key>CB_CONTROL_HOST</key><string>127.0.0.1</string>'));
  }
  assert.ok(buildPlist({ ...options, host: '10.0.0.5' }).includes('<string>10.0.0.5</string>'));
});

test('runs the launcher and escapes XML in values', () => {
  const plist = buildPlist(options);
  assert.ok(plist.includes('<string>/app/launch.mjs</string>'));
  assert.ok(plist.includes('<string>/a&amp;b:/bin</string>'));
});

test('tells the launcher which log files are its own', () => {
  const plist = buildPlist(options);
  assert.ok(plist.includes('<key>CB_CONTROL_STDOUT_LOG</key><string>/out</string>'));
  assert.ok(plist.includes('<key>CB_CONTROL_STDERR_LOG</key><string>/err</string>'));
});
