import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { type CliEnvironment, runCli } from '../../src/cli/run.js'
import { ProcessingError } from '../../src/lib/index.js'
import { environment, folder, LINK, log, output, root, useSandbox } from './helpers.js'

useSandbox()

const ANSWER = JSON.stringify({
  oneLine: '한 줄',
  keyPoints: ['핵심'],
  details: [{ start: '00:00:00', content: '세부' }],
  terms: [{ term: '용어', description: '설명' }],
  watchPoints: [
    { audience: '대상', reason: '이유', scenes: [{ start: '00:00:00', description: '장면' }] },
  ],
  aiTech: [],
  generalTech: [],
})

describe('yt2script run 요약', () => {
  const summarizing = (
    dependencies: Partial<CliEnvironment['dependencies']> = {},
    overrides: Partial<CliEnvironment> = {},
  ): CliEnvironment => {
    const base = environment(overrides)
    return {
      ...base,
      dependencies: {
        ...base.dependencies,
        transcribe: async () => ({ language: 'ko', segments: [{ start: 0, end: 1, text: '말' }] }),
        generate: async () => ANSWER,
        ...dependencies,
      },
    }
  }
  const run = ['run', LINK, '-w', 'small']
  const recent = async () => JSON.parse(await readFile(join(root, 'config.json'), 'utf8'))

  it('--summary-model로 요약하고 그 모델을 기억한다', async () => {
    const code = await runCli([...run, '--summary-model', 'gemma4:12b'], summarizing())

    expect(code).toBe(0)
    expect(await readdir(folder('output'))).toContain('summary-small-gemma4_12b.txt')
    expect(await recent()).toEqual({ recentSummaryModel: 'gemma4:12b' })
  })

  it('모델을 생략하면 최근 모델과 .env의 설정을 쓴다', async () => {
    await writeFile(join(root, 'config.json'), '{"recentSummaryModel":"qwen3:8b"}')
    await writeFile(join(root, '.env'), 'YT2SCRIPT_SUMMARY_CONTEXT_LENGTH=8192\n')
    let received: { model: string; contextLength: number } | undefined

    const code = await runCli(
      run,
      summarizing({
        generate: async (given) => {
          received = given
          return ANSWER
        },
      }),
    )

    expect(code).toBe(0)
    expect(received).toMatchObject({ model: 'qwen3:8b', contextLength: 8192 })
    expect(output()).toContain('요약 모델: qwen3:8b (최근 사용)')
  })

  it('터미널이 아니고 최근 모델도 없으면 안내하고 끝낸다', async () => {
    const code = await runCli(run, summarizing())

    expect(code).toBe(1)
    expect(output()).toContain('--summary-model <이름>')
    expect(output()).toContain('설치된 모델: gemma4:12b, qwen3:8b')
    expect(output()).toContain('--no-summary')
  })

  /** 질문과 답을 순서대로 기록하는 터미널 */
  const terminal = (answers: string[]) => {
    const questions: string[] = []
    const env = summarizing(
      {},
      {
        interactive: true,
        ask: async (question) => {
          questions.push(question)
          return answers.shift()
        },
      },
    )
    return { questions, env }
  }
  const remember = (model: string) =>
    writeFile(join(root, 'config.json'), JSON.stringify({ recentSummaryModel: model }))

  it('run만 치면 설치 목록에 최근 모델을 기본으로 표시하고 Enter로 고른다', async () => {
    await remember('qwen3:8b')
    const { questions, env } = terminal([LINK, 'small', '', '', ''])

    const code = await runCli(['run'], env)

    expect(code).toBe(0)
    expect(output()).toContain('  1) gemma4:12b\n  2) qwen3:8b [기본]')
    expect(questions.map((question) => question.split(/[:(]/)[0]?.trim())).toEqual([
      '영상 링크',
      '번호 또는 이름',
      '요약 모델 번호 또는 이름',
      '언어 코드',
      '저장 폴더',
    ])
    expect(output()).toContain('--summary-model qwen3:8b')
  })

  it('번호나 이름으로 고르고, 설치되지 않은 답은 다시 묻는다', async () => {
    const { env } = terminal([LINK, 'small', '', '9', 'llama3', '2', '', ''])

    await runCli(['run'], env)

    expect(output()).toContain('설치된 요약 모델이 아닙니다: llama3')
    expect(output()).toContain('설치된 요약 모델이 아닙니다: 9')
    expect(output()).not.toContain('[기본]')
    expect(await recent()).toEqual({ recentSummaryModel: 'qwen3:8b' })
  })

  it('링크와 Whisper 모델을 줬는데 최근 요약 모델이 없으면 목록만 묻는다', async () => {
    const { questions, env } = terminal(['1'])

    const code = await runCli(run, env)

    expect(code).toBe(0)
    expect(questions).toHaveLength(1)
    expect(output()).toContain('--whisper-model small --summary-model gemma4:12b')
  })

  it('링크를 줬고 최근 모델이 있으면 묻지 않는다', async () => {
    await remember('qwen3:8b')
    const { questions, env } = terminal([])

    expect(await runCli(run, env)).toBe(0)
    expect(questions).toEqual([])
  })

  it('설치된 모델이 없으면 질문 전에 받는 법을 알린다', async () => {
    const { questions, env } = terminal([])

    const code = await runCli(['run'], { ...env, listSummaryModels: async () => [] })

    expect(code).toBe(1)
    expect(questions).toEqual([])
    expect(output()).toContain('ollama pull')
  })

  it('--summary-model과 --no-summary는 함께 쓸 수 없다', async () => {
    const code = await runCli([...run, '--summary-model', 'x', '--no-summary'], summarizing())

    expect(code).toBe(1)
    expect(output()).toContain('함께 쓸 수 없습니다')
  })

  it('요약 모델을 쓸 수 없으면 내려받기 전에 실패하고 기억하지 않는다', async () => {
    const code = await runCli(
      [...run, '--summary-model', 'none:1b'],
      summarizing({
        checkSummaryModel: async () => {
          throw new ProcessingError('tool-missing', 'Ollama에 요약 모델이 없습니다: none:1b')
        },
      }),
    )

    expect(code).toBe(1)
    expect(output()).toContain('요약 모델이 없습니다')
    expect(output()).toContain('--no-summary')
    await expect(readdir(join(root, 'output'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(recent()).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('요약만 실패하면 종료 코드 2이고 대본 위치와 원인을 남긴다', async () => {
    const code = await runCli(
      [...run, '--summary-model', 'gemma4:12b'],
      summarizing({ generate: async () => '형식 아님' }),
    )

    expect(code).toBe(2)
    expect(output()).toContain('대본은 저장했지만 요약에 실패했습니다')
    expect(output()).toContain('result-small-gemma4_12b.json')
    expect(await log('app.log')).toContain('run-partial')
    const entry = JSON.parse((await log('error.log')).trim())
    expect(entry).toMatchObject({
      event: 'summary-failed',
      handled: { kind: 'summary-failed', stage: 'summarize' },
    })
    expect(entry.handled.detail).toContain('마지막 답: 형식 아님')
  })

  it('.env 값이 잘못되면 시작하지 않는다', async () => {
    const code = await runCli(
      [...run, '--summary-model', 'gemma4:12b'],
      summarizing({}, { environmentVariables: { YT2SCRIPT_SUMMARY_RETRIES: '9' } }),
    )

    expect(code).toBe(1)
    expect(output()).toContain('YT2SCRIPT_SUMMARY_RETRIES은 0~5')
    await expect(readdir(join(root, 'output'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('--no-summary면 요약 관련 설정과 Ollama를 보지 않는다', async () => {
    const fail = async (): Promise<never> => {
      throw new Error('부르면 안 됩니다')
    }

    const code = await runCli(
      [...run, '--no-summary'],
      summarizing(
        { checkSummaryModel: fail, generate: fail },
        { listSummaryModels: fail, environmentVariables: { YT2SCRIPT_SUMMARY_RETRIES: '9' } },
      ),
    )

    expect(code).toBe(0)
  })

  it('바로 실행 명령에 요약 모델을 담는다', async () => {
    await runCli(
      ['run', LINK, '--summary-model', 'gemma4:12b'],
      summarizing(
        {},
        {
          interactive: true,
          ask: async (question) => (question.startsWith('번호') ? 'small' : ''),
        },
      ),
    )

    expect(output()).toContain('--whisper-model small --summary-model gemma4:12b')
  })
})
