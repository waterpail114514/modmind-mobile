export const androidJavaThermalProfile = { processors: 1, compilerThreads: 1, tieredStopAtLevel: 1, collector: 'serial' } as const

export const androidJavaThermalArguments = [
  '-XX:ActiveProcessorCount=' + androidJavaThermalProfile.processors,
  '-XX:TieredStopAtLevel=' + androidJavaThermalProfile.tieredStopAtLevel,
  '-XX:CICompilerCount=' + androidJavaThermalProfile.compilerThreads,
  '-XX:+UseSerialGC'
] as const
