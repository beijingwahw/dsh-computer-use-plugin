export const NETWORK_BOUNDARY_SCHEMA: 1;
export function observeNetworkBoundary(options?: {
  platform?: string;
  interfaces?: Record<string, Array<{ internal?: boolean; address?: string }> | undefined>;
  routeText?: string;
}): {
  schema: 1;
  loopbackOnly: boolean;
  defaultRouteAbsent: boolean;
  networkDisabled: boolean;
  externalNetworkProbed: false;
  evidence: string;
};
