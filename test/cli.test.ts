import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type CliEnvironment, runCli } from '../src/cli/run.js'
import { ProcessingError, WHISPER_MODELS } from '../src/lib/index.js'

const LINK = 'https://youtu.be/jNQXAC9IVRw?si=abc'

let root: string
let printed: string[]

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'yt2script-cli-'))
  printed = []
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function downloadAudio(_videoId: string, folder: string): Promise<string> {
  const path = join(folder, 'audio.webm')
  await writeFile(path, 'audio')
  return path
}

function environment(overrides: Partial<CliEnvironment> = {}): CliEnvironment {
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

function answering(...answers: (string | undefined)[]): CliEnvironment {
  return environment({ interactive: true, ask: async () => answers.shift() })
}

/** 대본만 만드는 실행. 요약과 무관한 동작을 확인할 때 쓴다. */
const transcriptOnly = (argv: string[], given: CliEnvironment) =>
  runCli([...argv, '--no-summary'], given)

const output = () => printed.join('\n')
const log = (file: string) => readFile(join(root, 'logs', file), 'utf8')
const folder = (dir: string) => join(root, dir, '20261130', 'jNQXAC9IVRw_제목')

describe('yt2script run', () => {
  it('링크와 모델을 주면 묻지 않고 저장하고 일반 로그를 남긴다', async () => {
    const code = await transcriptOnly(
      ['run', LINK, '--whisper-model', 'small'],
      environment({ interactive: true }),
    )

    expect(code).toBe(0)
    expect(await readdir(folder('output'))).toContain('result-small.json')
    expect(await log('app.log')).toContain('run-succeeded')
    await expect(log('error.log')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('--output으로 저장 위치를 바꾼다', async () => {
    await transcriptOnly(['run', LINK, '-w', 'tiny', '-o', join(root, 'elsewhere')], environment())

    expect(await readdir(folder('elsewhere'))).toContain('result-tiny.json')
  })

  it('빠진 값을 묻고, 잘못 답하면 다시 묻고, 바로 실행하는 명령을 알려준다', async () => {
    const code = await transcriptOnly(['run'], answering('아무거나', LINK, 'huge', '3', '', ''))

    expect(code).toBe(0)
    expect(await readdir(folder('output'))).toContain('result-small.json')
    for (const model of WHISPER_MODELS) {
      expect(output()).toContain(model.name)
    }
    expect(output()).toContain('링크가 아닙니다')
    expect(output()).toContain('지원하지 않는 Whisper 모델입니다: huge')
    expect(printed).toContain(
      '  yt2script run "https://www.youtube.com/watch?v=jNQXAC9IVRw" --whisper-model small --no-summary\n',
    )
  })

  it('직접 입력한 저장 폴더는 알려주는 명령에도 담는다', async () => {
    const chosen = join(root, '내 폴더')

    await transcriptOnly(['run', LINK], answering('base', '', `"${chosen}"`))

    expect(await readdir(folder('내 폴더'))).toContain('result-base.json')
    expect(output()).toContain(`--whisper-model base --no-summary --output "${chosen}"`)
  })

  it('언어를 묻고, 잘못 답하면 다시 묻고, 알려주는 명령에도 담는다', async () => {
    await transcriptOnly(['run', LINK], answering('base', '한국어', 'KO', ''))

    expect(output()).toContain('언어 코드가 잘못되었습니다')
    expect(output()).toContain('--whisper-model base --language ko')
  })

  it.each([
    [['-l', 'en'], 'en'],
    [['--language', 'auto'], undefined],
    [[], undefined],
  ])('언어 옵션 %j 는 전사에 %s 로 전달된다', async (options, expected) => {
    const languages: (string | undefined)[] = []
    const base = environment()
    const code = await transcriptOnly(['run', LINK, '-w', 'small', ...options], {
      ...base,
      dependencies: {
        ...base.dependencies,
        transcribe: async (_wavPath, _model, language) => {
          languages.push(language)
          return { language: 'ko', segments: [] }
        },
      },
    })

    expect(code).toBe(0)
    expect(languages).toEqual([expected])
  })

  it.each([
    ['win32', 'large-v3', 'curl.exe', '약 3.1GB'],
    ['darwin', 'tiny', 'curl', '약 78MB'],
    ['linux', 'small', 'curl', '약 488MB'],
  ] as const)(
    '%s에서 %s 모델이 없으면 받는 명령을 알려준다',
    async (platform, name, curl, size) => {
      const path = join(root, '모델 폴더', `ggml-${name}.bin`)
      const url = `https://example.test/ggml-${name}.bin`
      const base = environment({ platform })
      const code = await transcriptOnly(['run', LINK, '-w', name], {
        ...base,
        dependencies: {
          ...base.dependencies,
          checkModel: async () => {
            throw new ProcessingError('tool-missing', `Whisper 모델 파일이 없습니다: ${path}`, {
              missingModel: { name, path, url },
            })
          },
        },
      })

      expect(code).toBe(1)
      expect(output()).toContain(`Whisper 모델 파일이 없습니다: ${name} (${size})`)
      expect(output()).toContain(`\n  ${curl} -fL -o "${path}" "${url}"`)
      expect(await log('error.log')).toContain('"kind":"tool-missing"')
    },
  )

  it('입력 도중 취소하면 종료 코드 1이다', async () => {
    expect(await transcriptOnly(['run'], answering(undefined))).toBe(1)
    expect(output()).toContain('취소')
  })

  it('터미널이 아니면 묻지 않고 실패한다', async () => {
    expect(await transcriptOnly(['run', LINK], environment())).toBe(1)
    expect(output()).toContain('모두 지정해 주세요')
  })

  it.each([
    [['run', LINK, '-w', 'huge'], '지원하지 않는 Whisper 모델'],
    [['run', 'https://music.youtube.com/watch?v=jNQXAC9IVRw', '-w', 'small'], 'YouTube Music'],
    [['run', LINK, '--nope'], '옵션이 잘못'],
    [['go'], '명령이 잘못'],
  ])('%j 는 실패하고 에러 로그를 남긴다', async (argv, message) => {
    expect(await transcriptOnly(argv, environment())).toBe(1)
    expect(output()).toContain(message)
    expect(await log('error.log')).toContain('"handled":{"kind":"invalid-input"')
  })

  const failingWith = (stage: 'fetchVideoInfo' | 'transcribe', error: Error): CliEnvironment => {
    const base = environment()
    return {
      ...base,
      dependencies: {
        ...base.dependencies,
        [stage]: async () => {
          throw error
        },
      },
    }
  }

  const errorEntries = async () =>
    (await log('error.log'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))

  it('에러 로그는 우리 판단과 외부 프로그램의 응답을 나눠 담고 쌓인다', async () => {
    const external = { tool: 'yt-dlp' as const, args: ['--x'], exitCode: 1, stderr: 'ERROR: gone' }
    const failing = failingWith(
      'fetchVideoInfo',
      new ProcessingError('video-unavailable', '볼 수 없는 영상입니다.', {
        cause: external.stderr,
        external,
        reason: 'private',
      }),
    )

    await transcriptOnly(['run', LINK, '-w', 'small'], failing)
    await transcriptOnly(['run', LINK, '-w', 'small'], failing)

    const entries = await errorEntries()
    expect(entries).toHaveLength(2)
    expect(entries[0]).toEqual({
      time: expect.any(String),
      event: 'run-failed',
      request: { link: LINK, whisperModel: 'small', outputDir: join(root, 'output') },
      handled: {
        kind: 'video-unavailable',
        reason: 'private',
        message: '볼 수 없는 영상입니다.',
        stage: 'fetch-video-info',
      },
      external,
      stack: expect.stringContaining('ProcessingError'),
    })
  })

  it('외부 프로그램과 무관한 실패는 external이 null이고 원인의 stack을 남긴다', async () => {
    await transcriptOnly(
      ['run', LINK, '-w', 'small'],
      failingWith('transcribe', new TypeError('bug here')),
    )

    const [entry] = await errorEntries()
    expect(entry.handled).toMatchObject({ kind: 'unexpected', stage: 'transcribe' })
    expect(entry.external).toBeNull()
    expect(entry.stack).toContain('TypeError: bug here')
  })

  it('stack의 파일 위치에 든 한글은 읽을 수 있게 남긴다', async () => {
    const error = new Error('bug')
    error.stack = [
      'Error: 100%25 가 아닌 %EA%B8%B0 문구는 그대로',
      '    at run (file:///C:/%EA%B8%B0%EB%B3%B8%20%ED%8F%B4%EB%8D%94/a.js:1:2)',
      '    at bad (file:///C:/%E0%A4/b.js:3:4)',
    ].join('\n')

    await transcriptOnly(['run', LINK, '-w', 'small'], failingWith('transcribe', error))

    const [entry] = await errorEntries()
    expect(entry.stack.split('\n')).toEqual([
      'Error: 100%25 가 아닌 %EA%B8%B0 문구는 그대로',
      '    at run (file:///C:/기본 폴더/a.js:1:2)',
      '    at bad (file:///C:/%E0%A4/b.js:3:4)',
    ])
  })

  it('우리가 붙인 설명은 handled.detail에 남긴다', async () => {
    const error = new ProcessingError('transcription-failed', '전사에 실패했습니다.', {
      cause: '출력의 구간 형식이 다릅니다.',
    })

    await transcriptOnly(['run', LINK, '-w', 'small'], failingWith('transcribe', error))

    const [entry] = await errorEntries()
    expect(entry.handled.detail).toBe('출력의 구간 형식이 다릅니다.')
  })

  it('--help는 사용법을 보여주고 성공한다', async () => {
    expect(await transcriptOnly(['--help'], environment())).toBe(0)
    expect(output()).toContain('yt2script run')
  })
})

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

describe('진행 상황', () => {
  /** 부를 때마다 3초씩 흐르는 시계 */
  const ticking = (
    interactive: boolean,
    overrides: Partial<CliEnvironment['dependencies']> = {},
  ) => {
    let calls = 0
    const base = environment({ interactive })
    return {
      ...base,
      dependencies: {
        ...base.dependencies,
        now: () => new Date(2026, 10, 30, 12, 0, calls++ * 3),
        ...overrides,
      },
    }
  }
  const steps = () => printed.filter((line) => /^(✓|✗| {2}\S.* 중…)/.test(line))

  it('터미널이 아니면 끝난 단계만 걸린 시간과 함께 한 줄씩 남긴다', async () => {
    await transcriptOnly(['run', LINK, '-w', 'small'], ticking(false))

    expect(steps()).toEqual([
      '✓ 영상 정보 조회 (3초)',
      '✓ 음성 내려받기 (3초)',
      '✓ 전사용 변환 (3초)',
      '✓ 전사 (3초)',
    ])
  })

  it('내려받는 동안 값이 바뀔 때만 한 줄을 갱신하고, 끝나면 지운다', async () => {
    const lines: (string | undefined)[] = []
    const env = ticking(true, {
      downloadAudio: async (videoId, folder, onProgress) => {
        for (const progress of [
          { percent: 10 },
          { percent: 10 },
          { percent: 55 },
          { bytes: 2.5e6 },
        ]) {
          onProgress?.(progress)
        }
        return downloadAudio(videoId, folder)
      },
    })

    await transcriptOnly(['run', LINK, '-w', 'small'], {
      ...env,
      updateLine: (line) => lines.push(line),
    })

    expect(lines.slice(2, 8)).toEqual([
      '  음성 내려받기 중…',
      '  음성 내려받기 중… 10%',
      '  음성 내려받기 중… 55%',
      '  음성 내려받기 중… 2.5MB',
      undefined,
      '  전사용 변환 중…',
    ])
  })

  it('터미널이 아니면 갱신하는 줄을 쓰지 않는다', async () => {
    const lines: unknown[] = []

    await transcriptOnly(['run', LINK, '-w', 'small'], {
      ...ticking(false),
      updateLine: (line) => lines.push(line),
    })

    expect(lines).toEqual([])
  })

  it('터미널에서는 시작할 때도 알린다', async () => {
    await transcriptOnly(['run', LINK, '-w', 'small'], ticking(true))

    expect(steps().slice(0, 2)).toEqual(['  영상 정보 조회 중…', '✓ 영상 정보 조회 (3초)'])
  })

  it('조회에 실패하면 그 단계만 실패로 보이고 뒤 단계는 나오지 않는다', async () => {
    await transcriptOnly(
      ['run', LINK, '-w', 'small'],
      ticking(true, {
        fetchVideoInfo: async () => {
          throw new ProcessingError('video-unavailable', '비공개 영상입니다.')
        },
      }),
    )

    expect(steps()).toEqual(['  영상 정보 조회 중…', '✗ 영상 정보 조회 (3초)'])
    expect(output()).not.toContain('전사')
  })
})

describe('yt2script sum', () => {
  const ANSWER = JSON.stringify({
    oneLine: '새 요약',
    keyPoints: ['핵심'],
    details: [{ start: '00:00:00', content: '세부' }],
    terms: [{ term: '용어', description: '설명' }],
    watchPoints: [
      { audience: '대상', reason: '이유', scenes: [{ start: '00:00:00', description: '장면' }] },
    ],
    aiTech: [],
    generalTech: [],
  })
  async function savedFolder(
    models: [string, string][] = [['large-v3', 'large']],
    {
      path = join(root, '저장 폴더'),
      title = '제목',
      processedAt = '2026-11-30T10:00:00+09:00',
    } = {},
  ) {
    await mkdir(path, { recursive: true })
    for (const [model, abbreviation] of models) {
      const segments = [{ start: 0, end: 1, text: '문장' }]
      await writeFile(
        join(path, `transcript-${abbreviation}.json`),
        JSON.stringify({ source: 'whisper', model, language: 'ko', segments }),
      )
      await writeFile(
        join(path, `result-${abbreviation}.json`),
        JSON.stringify({
          formatVersion: 1,
          video: { id: 'jNQXAC9IVRw', title, url: LINK },
          processedAt,
        }),
      )
    }
    return path
  }

  function summarizing(overrides: Partial<CliEnvironment> = {}): CliEnvironment {
    const base = environment(overrides)
    return { ...base, dependencies: { ...base.dependencies, generate: async () => ANSWER } }
  }

  /** 정해진 답을 차례로 하고, 받은 질문을 기록한다. */
  function asking(answers: string[], questions: string[] = []): Partial<CliEnvironment> {
    return {
      interactive: true,
      ask: async (question) => {
        questions.push(question)
        return answers.shift()
      },
    }
  }

  it('폴더와 모델을 주면 묻지 않고 요약만 저장하고, 최근 모델로 기억한다', async () => {
    const path = await savedFolder()

    const code = await runCli(
      ['sum', path, '--summary-model', 'gemma4:12b'],
      summarizing({ interactive: true }),
    )

    expect(code).toBe(0)
    expect(await readdir(path)).toContain('result-large-gemma4_12b.json')
    expect(output()).toContain(`저장했습니다: ${join(path, 'result-large-gemma4_12b.json')}`)
    expect(output()).toContain('AI 요약')
    expect(await log('app.log')).toContain('summarize-succeeded')
    expect(await readFile(join(root, 'config.json'), 'utf8')).toContain('gemma4:12b')
  })

  /** 기본 저장 위치의 두 날짜에 영상 세 개를 만든다. */
  async function savedOutput() {
    const video = (date: string, name: string, title: string, hour: string) =>
      savedFolder([['large-v3', 'large']], {
        path: join(root, 'output', date, name),
        title,
        processedAt: `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}T${hour}:00:00+09:00`,
      })
    return {
      yesterday: await video('20261130', 'a', '어제 영상', '09'),
      morning: await video('20261201', 'b', '아침 영상', '09'),
      evening: await video('20261201', 'c', '저녁 영상', '21'),
    }
  }

  it('폴더를 안 주면 날짜와 영상을 번호로 고르고, 바로 실행하는 명령을 알려준다', async () => {
    const { morning, evening } = await savedOutput()
    await writeFile(join(evening, 'summary-large-g.json'), '{}')

    const code = await runCli(['sum'], summarizing(asking(['1', '2', '2'])))

    expect(code).toBe(0)
    expect(printed).toContain('  1) 2026-12-01 (영상 2개)')
    expect(printed).toContain('  2) 2026-11-30 (영상 1개)')
    expect(printed).toContain('  1) 저녁 영상  large · 요약 있음')
    expect(printed).toContain('  2) 아침 영상  large · 요약 없음')
    expect(await readdir(morning)).toContain('result-large-qwen3_8b.json')
    expect(output()).toContain(
      `  yt2script sum "${morning}" --whisper-model large-v3 --summary-model qwen3:8b\n`,
    )
  })

  it('0이면 날짜 목록으로 돌아가고, 목록에 없는 번호는 다시 묻는다', async () => {
    const { yesterday } = await savedOutput()
    await writeFile(join(root, 'config.json'), '{"recentSummaryModel":"gemma4:12b"}')

    const code = await runCli(['sum'], summarizing(asking(['9', '1', '0', '2', 'x', '1', ''])))

    expect(code).toBe(0)
    expect(output()).toContain('목록의 번호를 입력해 주세요: 9')
    expect(output()).toContain('목록의 번호를 입력해 주세요: x')
    expect(await readdir(yesterday)).toContain('result-large-gemma4_12b.json')
  })

  it('고르는 중에 입력이 끝나면 취소한다', async () => {
    await savedOutput()

    expect(await runCli(['sum'], summarizing(asking(['1'])))).toBe(1)
    expect(output()).toContain('취소했습니다')
  })

  it('고를 영상이 없으면 폴더를 직접 주는 법을 알린다', async () => {
    const questions: string[] = []

    const code = await runCli(['sum'], summarizing(asking([], questions)))

    expect(code).toBe(1)
    expect(questions).toEqual([])
    expect(output()).toContain('요약할 영상이 없습니다')
    expect(output()).toContain('yt2script sum <영상폴더>')
  })

  it('대본이 여러 개면 어느 것인지 묻는다', async () => {
    const path = await savedFolder([
      ['tiny', 'tiny'],
      ['large-v3', 'large'],
    ])

    await runCli(['sum', path, '--summary-model', 'gemma4:12b'], summarizing(asking(['2'])))

    expect(await readdir(path)).toContain('result-large-gemma4_12b.json')
    expect(output()).toContain('1) tiny')
  })

  it('대본이 여러 개이고 터미널이 아니면 -w를 안내한다', async () => {
    const path = await savedFolder([
      ['tiny', 'tiny'],
      ['large-v3', 'large'],
    ])

    expect(await runCli(['sum', path, '--summary-model', 'g'], summarizing())).toBe(1)
    expect(output()).toContain('--whisper-model')
    expect(output()).toContain('tiny, large-v3')
    expect(await runCli(['sum', path, '-w', 'tiny', '--summary-model', 'g'], summarizing())).toBe(0)
    expect(await readdir(path)).toContain('result-tiny-g.json')
  })

  it('대본이 없는 폴더는 모델을 묻기 전에 실패한다', async () => {
    const questions: string[] = []

    const code = await runCli(['sum', root], summarizing(asking([], questions)))

    expect(code).toBe(1)
    expect(questions).toEqual([])
    expect(output()).toContain('저장된 대본이 없습니다')
  })

  it('요약에 실패하면 종료 코드 1이고 에러 로그를 남긴다', async () => {
    const path = await savedFolder()

    const code = await runCli(['sum', path, '--summary-model', 'g'], environment())

    expect(code).toBe(1)
    expect(await log('error.log')).toContain('"event":"summarize-failed"')
    expect(output()).not.toContain('--no-summary')
  })

  it.each([
    [['sum'], '영상 폴더를 지정해 주세요'],
    [['sum', 'x', '--no-summary'], '쓸 수 없는 옵션'],
    [['sum', 'x', '-l', 'ko'], '쓸 수 없는 옵션'],
    [['sum', 'x', '-o', 'y'], '쓸 수 없는 옵션'],
  ])('%j 는 거절한다', async (argv, message) => {
    expect(await runCli(argv, summarizing())).toBe(1)
    expect(output()).toContain(message)
  })
})
