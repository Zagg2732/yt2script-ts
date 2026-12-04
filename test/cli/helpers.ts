// runCli 테스트가 함께 쓰는 가짜 환경과 임시 폴더.
// root, printed는 export let이라 가져간 쪽에서도 바뀐 값이 보인다.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach } from 'vitest'
import { type CliEnvironment, runCli } from '../../src/cli/run.js'

export const LINK = 'https://youtu.be/jNQXAC9IVRw?si=abc'

export let root: string
export let printed: string[]

/** 테스트마다 임시 폴더를 만들고 지운다. 테스트 파일 맨 위에서 부른다. */
export function useSandbox(): void {
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'yt2script-cli-'))
    printed = []
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })
}

export async function downloadAudio(_videoId: string, folder: string): Promise<string> {
  const path = join(folder, 'audio.webm')
  await writeFile(path, 'audio')
  return path
}

export function environment(overrides: Partial<CliEnvironment> = {}): CliEnvironment {
  return {
    interactive: false,
    ask: async () => {
      throw new Error('묻지 않아야 합니다')
    },
    print: (line) => printed.push(line),
    printError: (line) => printed.push(line),
    updateLine: (line) => {
      if (line !== undefined) {
        printed.push(line)
      }
    },
    dependencies: {
      checkModel: async () => {},
      fetchVideoInfo: async () => ({ title: '제목', liveStatus: 'not_live' }),
      downloadAudio,
      convertToWav: async () => {},
      transcribe: async () => ({ language: 'ko', segments: [] }),
      checkSummaryModel: async () => {},
      generate: async () => '',
      now: () => new Date(2026, 10, 30, 12, 0, 0),
    },
    defaultOutputDir: join(root, 'output'),
    logsDir: join(root, 'logs'),
    platform: 'linux',
    listSummaryModels: async () => ['gemma4:12b', 'qwen3:8b'],
    envPath: join(root, '.env'),
    configPath: join(root, 'config.json'),
    environmentVariables: {},
    ...overrides,
  }
}

export function answering(...answers: (string | undefined)[]): CliEnvironment {
  return environment({ interactive: true, ask: async () => answers.shift() })
}

/** 대본만 만드는 실행. 요약과 무관한 동작을 확인할 때 쓴다. */
export const transcriptOnly = (argv: string[], given: CliEnvironment) =>
  runCli([...argv, '--no-summary'], given)

export const output = () => printed.join('\n')
export const log = (file: string) => readFile(join(root, 'logs', file), 'utf8')
export const folder = (dir: string) => join(root, dir, '20261130', 'jNQXAC9IVRw_제목')
