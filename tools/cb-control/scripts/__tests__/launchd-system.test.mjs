import assert from 'node:assert/strict';
import test from 'node:test';
import { expectedAddresses, normalizeAddress, parseJob, parseListeners } from '../launchd-system.mjs';

const ok = (stdout) => ({ status: 0, stdout, stderr: '' });

test('parses IPv4, bracketed IPv6 and wildcard lsof listeners with their pids', () => {
  const stdout = 'p54841\nf17\nn127.0.0.1:46987\nf18\nn[::1]:46987\np900\nf3\nn*:46987\nf4\nn[0:0:0:0:0:0:0:1]:46987\n';
  assert.deepEqual(parseListeners(ok(stdout)), [
    { pid: 54841, address: '127.0.0.1' },
    { pid: 54841, address: '::1' },
    { pid: 900, address: '*' },
    { pid: 900, address: '::1' },
  ]);
});

test('an empty lsof match is no listeners, but any lsof failure throws', () => {
  assert.deepEqual(parseListeners({ status: 1, stdout: '', stderr: '' }), []);
  assert.throws(() => parseListeners({ status: 1, stdout: '', stderr: 'lsof: unknown service x for tcp' }), /lsof failed \(1\): lsof: unknown service/);
  assert.throws(() => parseListeners({ status: null, stdout: '', stderr: '', error: new Error('spawnSync lsof ENOENT') }), /lsof could not run/);
  assert.throws(() => parseListeners({ status: 0, stdout: 'f17\nn127.0.0.1:1\n', stderr: '' }), /without a pid/);
});

test('reads the running pid from launchctl print, and 113 as not loaded', () => {
  assert.deepEqual(parseJob(ok('gui/501/com.cb-control = {\n\tstate = running\n\tpid = 54841\n\tendpoints = {\n\t\tpid = 1\n\t}\n}\n')), { loaded: true, pid: 54841 });
  assert.deepEqual(parseJob(ok('gui/501/com.cb-control = {\n\tstate = not running\n}\n')), { loaded: true, pid: null });
  assert.deepEqual(parseJob({ status: 113, stdout: '', stderr: 'Could not find service' }), { loaded: false, pid: null });
});

test('any other launchctl print result throws instead of meaning not loaded', () => {
  assert.throws(() => parseJob({ status: 112, stdout: '', stderr: 'Bad request.' }), /launchctl print failed \(112\): Bad request/);
  assert.throws(() => parseJob({ status: null, stdout: '', stderr: '', error: new Error('ENOENT') }), /could not run/);
});

test('normalizes equivalent addresses', () => {
  assert.equal(normalizeAddress('0:0:0:0:0:0:0:1'), '::1');
  assert.equal(normalizeAddress('[::1]'), '::1');
  assert.equal(normalizeAddress('FE80:0:0:0:0:0:0:1'), 'fe80::1');
  for (const wildcard of ['*', '0.0.0.0', '::', '0:0:0:0:0:0:0:0']) assert.equal(normalizeAddress(wildcard), '*');
});

test('expects normalized addresses for a host', async () => {
  assert.deepEqual(await expectedAddresses('127.0.0.1'), ['127.0.0.1']);
  assert.deepEqual(await expectedAddresses('0.0.0.0'), ['*']);
  assert.deepEqual(await expectedAddresses('0:0:0:0:0:0:0:1'), ['::1']);
});
