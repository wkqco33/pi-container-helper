import { findExecutable } from './runtime.ts';

export const HOST_SDK_TOOLS = ['uv', 'uvx', 'cargo', 'go', 'colcon', 'npm', 'python3'] as const;
export type HostSdkName = (typeof HOST_SDK_TOOLS)[number];

export interface HostSdkEntry {
  name: HostSdkName;
  detected: boolean;
  path: string | null;
}

export interface HostSdkProbe {
  tools: HostSdkEntry[];
  detected: HostSdkName[];
  missing: HostSdkName[];
  /** `host` when every probed SDK is on PATH, otherwise `container` fallback. */
  recommendation: 'host' | 'container';
  message: string;
}

/**
 * Presence probe for host SDKs via filesystem PATH lookup. No process is
 * spawned, so the probe is read-only and works even when no container runtime
 * is installed.
 */
export function probeHostSdks(pathEnv: string | undefined = process.env.PATH): HostSdkProbe {
  const tools: HostSdkEntry[] = HOST_SDK_TOOLS.map((name) => {
    const found = findExecutable(name, pathEnv) ?? null;
    return { name, detected: found !== null, path: found };
  });
  const detected = tools.filter((entry) => entry.detected).map((entry) => entry.name);
  const missing = tools.filter((entry) => !entry.detected).map((entry) => entry.name);
  const recommendation = missing.length === 0 ? 'host' : 'container';
  const message =
    missing.length === 0
      ? 'Every probed host SDK is on PATH; prefer host toolchains for gates unless isolation is requested.'
      : `Host SDKs not found on PATH: ${missing.join(', ')}. Run gates that need them in a container instead of installing them on the host.`;
  return { tools, detected, missing, recommendation, message };
}
