import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { registerDiagnoseTools } from './diagnose.ts';
import { registerEnvironmentTools } from './environment.ts';
import { registerGateTools } from './gate.ts';
import { registerImageTools } from './images.ts';
import { registerRunTools } from './run.ts';

export * from './diagnose.ts';
export * from './environment.ts';
export * from './gate.ts';
export * from './images.ts';
export * from './run.ts';
export * from './shared.ts';

/**
 * Tool registration is the helper's own responsibility; the shared core never
 * calls `registerTool`. The list is capped deliberately at five: a new
 * capability should extend an existing tool with a parameter rather than add
 * another name the agent has to choose between.
 */
export function registerAllTools(pi: ExtensionAPI): void {
  registerEnvironmentTools(pi);
  registerImageTools(pi);
  registerRunTools(pi);
  registerDiagnoseTools(pi);
  registerGateTools(pi);
}
