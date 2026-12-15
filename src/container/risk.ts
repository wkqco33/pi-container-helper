import {
  classifyCommand,
  type CommandClassification,
  type CommandRisk,
  type SafetyRules,
} from 'pi-helper-core';

export const CONTAINER_RUNTIMES = ['docker', 'podman', 'nerdctl'] as const;
export type ContainerRuntimeName = (typeof CONTAINER_RUNTIMES)[number];

const READ_ONLY_SUBCOMMANDS = new Set(['version', 'info', 'images', 'inspect', 'ps', 'logs']);

const MUTATING_SUBCOMMANDS = new Set([
  'run',
  'exec',
  'rm',
  'rmi',
  'stop',
  'kill',
  'build',
  'pull',
  'push',
  'start',
  'restart',
  'compose',
  'create',
  'cp',
  'tag',
  'commit',
  'load',
  'save',
  'import',
  'export',
  'update',
  'pause',
  'unpause',
  'rename',
]);

const RUNTIME_PREFIX = '(?:docker|podman|nerdctl)';
const PARENT_COMMANDS = '(?:image|container|network|volume|system)';
const READ_ONLY_PARENT_SUBCOMMANDS = '(?:ls|list|inspect|ps|logs|df|info)';

/**
 * Read-only subcommand forms the shared classifier may treat as safe overrides.
 * Matched against the command's own option/command text, never quoted data.
 */
export const CONTAINER_READ_ONLY_PATTERN = new RegExp(
  `^${RUNTIME_PREFIX}\\s+(?:version|info|images|inspect|ps|logs|--version|--help|help)\\b`,
);

/**
 * Adapter rules for `classifyCommand`. The core's universal rules still win for
 * genuinely destructive forms (`docker system prune` and friends).
 */
export const CONTAINER_SAFETY_RULES: Partial<SafetyRules> = {
  safeOverrides: [
    CONTAINER_READ_ONLY_PATTERN,
    new RegExp(`^${RUNTIME_PREFIX}\\s+${PARENT_COMMANDS}\\s+${READ_ONLY_PARENT_SUBCOMMANDS}\\b`),
    new RegExp(`^${RUNTIME_PREFIX}\\s+${PARENT_COMMANDS}\\s*$`),
  ],
  patterns: [
    {
      risk: 'irreversible',
      pattern: new RegExp(`^${RUNTIME_PREFIX}\\s+(?:system|volume|image)\\s+(?:prune|rm)\\b`),
      reason: 'Pruning images, volumes, or the container system removes data outside the project.',
    },
    {
      risk: 'mutating',
      pattern: new RegExp(`^${RUNTIME_PREFIX}\\s+(?:${[...MUTATING_SUBCOMMANDS].join('|')})\\b`),
      reason: 'Changes container, image, or local state.',
    },
    {
      risk: 'mutating',
      pattern: new RegExp(`^${RUNTIME_PREFIX}\\s+\\S`),
      reason: 'Container runtime subcommands not on the read-only list are treated as mutating.',
    },
  ],
};

function quoteArgv(argv: string[]): string {
  return argv
    .map((element) =>
      /^[A-Za-z0-9_@%+=:,./-]+$/.test(element) ? element : `'${element.replace(/'/g, `'\\''`)}'`,
    )
    .join(' ');
}

/**
 * Risk of a container runtime argv, where `argv[0]` is the runtime binary and
 * `argv[1]` is the subcommand, for example `['docker', 'run', '--rm', 'img']`.
 *
 * The argv is classified through the shared core `classifyCommand` with the
 * container adapter rules injected, so the helper has exactly one risk
 * classifier. The read-only list is explicit and anything unknown is treated
 * as mutating so a new subcommand cannot silently become safe.
 */
export function containerRisk(argv: string[]): CommandRisk {
  return classifyCommand(quoteArgv(argv), CONTAINER_SAFETY_RULES).risk;
}

/** Classify a shell command string such as `docker run --rm alpine true`. */
export function classifyContainerCommand(command: string): CommandClassification {
  return classifyCommand(command, CONTAINER_SAFETY_RULES);
}

export function isReadOnlySubcommand(subcommand: string): boolean {
  return READ_ONLY_SUBCOMMANDS.has(subcommand);
}
