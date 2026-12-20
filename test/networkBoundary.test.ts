import test from 'node:test';
import assert from 'node:assert/strict';
import { observeNetworkBoundary, NETWORK_BOUNDARY_SCHEMA } from '../bench/networkBoundary.mjs';

test('network boundary proves loopback-only isolation without opening a remote socket', () => {
  const result = observeNetworkBoundary({
    platform: 'linux',
    interfaces: { lo: [{ internal: true, address: '127.0.0.1' }] },
    routeText: 'Iface\tDestination\tGateway\tFlags\nlo\t00000000\t00000000\t0001',
  });
  assert.equal(result.schema, NETWORK_BOUNDARY_SCHEMA);
  assert.equal(result.loopbackOnly, true);
  assert.equal(result.defaultRouteAbsent, true);
  assert.equal(result.networkDisabled, true);
  assert.equal(result.externalNetworkProbed, false);
});

test('network boundary stays conservative when a non-loopback interface has a default route', () => {
  const result = observeNetworkBoundary({
    platform: 'linux',
    interfaces: { eth0: [{ internal: false, address: '172.17.0.2' }] },
    routeText: 'Iface\tDestination\tGateway\tFlags\neth0\t00000000\t010011AC\t0003',
  });
  assert.equal(result.loopbackOnly, false);
  assert.equal(result.defaultRouteAbsent, false);
  assert.equal(result.networkDisabled, false);
});

test('network boundary distinguishes loopback-only from unknown route', () => {
  const result = observeNetworkBoundary({
    platform: 'linux',
    interfaces: { lo: [{ internal: true, address: '127.0.0.1' }] },
    routeText: '',
  });
  assert.equal(result.loopbackOnly, true);
  assert.equal(result.defaultRouteAbsent, true);
  assert.equal(result.networkDisabled, true);
});
