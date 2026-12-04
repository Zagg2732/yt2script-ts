import type { Dependencies } from '../lib/index.js'

export interface CliEnvironment {
  interactive: boolean
  /** 입력이 끝나거나 사용자가 취소하면 undefined를 돌려준다. */
  ask: (question: string) => Promise<string | undefined>
  print: (line: string) => void
  printError: (line: string) => void
  updateLine: (line: string | undefined) => void
  dependencies: Dependencies
  defaultOutputDir: string
  logsDir: string
  platform: NodeJS.Platform
  listSummaryModels: () => Promise<string[]>
  envPath: string
  configPath: string
  environmentVariables: Record<string, string | undefined>
}
