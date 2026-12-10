// Deteksi WiFi kampus: alamat internet pengunjung = alamat internet server (satu blok /24), atau daftar manual
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { isCampusVisitor, _test } from '../src/campus.js';

const fakeFetch = ip => async () => ({ ok: true, text: async () => ip + '\n' });
beforeEach(() => _test.reset());

test('alamat sama atau satu blok dengan server → kampus; lainnya bukan', async () => {
  const o = { fetchImpl: fakeFetch('103.20.30.40'), env: {} };
  assert.equal(await isCampusVisitor('103.20.30.40', o), true);
  assert.equal(await isCampusVisitor('103.20.30.7', o), true);
  assert.equal(await isCampusVisitor('103.20.31.7', o), false);
  assert.equal(await isCampusVisitor('114.5.6.7', o), false);
  assert.equal(await isCampusVisitor('', o), false);
  assert.equal(await isCampusVisitor('10.4.130.2', o), true); // langsung dari LAN kampus
});

test('server tidak tahu alamatnya → hanya daftar manual CAMPUS_PUBLIC_IPS', async () => {
  const fail = async () => { throw new Error('offline'); };
  assert.equal(await isCampusVisitor('103.20.30.40', { fetchImpl: fail, env: {} }), false);
  const env = { CAMPUS_PUBLIC_IPS: '180.1.2.3, 36.10.0.0/16' };
  assert.equal(await isCampusVisitor('180.1.2.3', { fetchImpl: fail, env }), true);
  assert.equal(await isCampusVisitor('36.10.99.1', { fetchImpl: fail, env }), true);
  assert.equal(await isCampusVisitor('36.11.0.1', { fetchImpl: fail, env }), false);
});

test('inRange', () => {
  assert.equal(_test.inRange('::ffff:10.1.2.3', '10.0.0.0/8'), true);
  assert.equal(_test.inRange('1.2.3.4', 'bukan-ip'), false);
});
