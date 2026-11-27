export interface OptimizationPatch {
  path: string
  format: 'json' | 'properties'
  values: Record<string, unknown>
}

export interface OptimizationProfile {
  id: string
  name: string
  description: string
  required: string[]
  optional: string[]
  excluded: string[]
  patches: OptimizationPatch[]
}

export const BUILTIN_OPTIMIZATION_PROFILES: OptimizationProfile[] = [
  {
    id: 'safe-client',
    name: 'Safe client performance',
    description: 'A conservative client profile. Every mod remains optional until the provider resolver confirms compatibility.',
    required: [],
    optional: ['Sodium', 'Lithium', 'FerriteCore', 'ModernFix', 'ImmediatelyFast', 'Entity Culling'],
    excluded: [],
    patches: []
  },
  {
    id: 'server-balanced',
    name: 'Balanced server performance',
    description: 'Server-side performance candidates with no client-only graphics assumptions.',
    required: [],
    optional: ['Lithium', 'FerriteCore', 'ModernFix', 'Noisium'],
    excluded: ['OptiFine'],
    patches: []
  },
]
