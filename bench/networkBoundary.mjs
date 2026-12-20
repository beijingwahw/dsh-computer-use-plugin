// Read-only network-boundary preflight. It never opens a remote socket.
// A loopback proxy is useful for a browser fixture, but it does not prove
// that the host has no route to the outside world. We only claim disabled
// networking when both interface and default-route observations support it.
import { networkInterfaces } from 'node:os';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

export const NETWORK_BOUNDARY_SCHEMA = 1;

function hasDefaultRoute(platform, text) {
  const value = String(text ?? '');
  if (platform === 'linux') {
    return value.split(/\r?\n/).some(line => {
      const fields = line.trim().split(/\s+/);
      // /proc/net/route uses a hexadecimal destination. A zero destination
      // with the route-present flag is the default route.
      return fields.length >= 4 && fields[1] === '00000000' && ((Number.parseInt(fields[3], 16) & 0x2) !== 0);
    });
  }
  return value.split(/\r?\n/).some(line => /^\s*(?:default|0\.0\.0\.0\s+0\.0\.0\.0)\b/i.test(line));
}

function readRoute(platform, routeText) {
  if (typeof routeText === 'string') return routeText;
  if (platform === 'linux') {
    try { return readFileSync('/proc/net/route', 'utf8'); } catch { return ''; }
  }
  try {
    const result = spawnSync(platform === 'win32' ? 'route' : 'route', platform === 'win32' ? ['print', '-4'] : ['-n', 'get', 'default'], {
      encoding: 'utf8', timeout: 1000, windowsHide: true,
    });
    return `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
  } catch { return ''; }
}

export function observeNetworkBoundary({
  platform = process.platform,
  interfaces = networkInterfaces(),
  routeText,
} = {}) {
  const addresses = Object.values(interfaces ?? {}).flatMap(rows => Array.isArray(rows) ? rows : [])
    .filter(row => row && row.internal !== true && typeof row.address === 'string');
  const loopbackOnly = addresses.length === 0;
  const defaultRoutePresent = hasDefaultRoute(platform, readRoute(platform, routeText));
  const defaultRouteAbsent = !defaultRoutePresent;
  const networkDisabled = loopbackOnly && defaultRouteAbsent;
  return {
    schema: NETWORK_BOUNDARY_SCHEMA,
    loopbackOnly,
    defaultRouteAbsent,
    networkDisabled,
    externalNetworkProbed: false,
    evidence: networkDisabled ? 'interfaces-and-route' : loopbackOnly ? 'loopback-only-with-route-unknown' : 'non-loopback-interface-or-route',
  };
}
