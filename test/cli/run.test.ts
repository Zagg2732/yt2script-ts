import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { CliEnvironment } from '../../src/cli/run.js'
import { ProcessingError, WHISPER_MODELS } from '../../src/lib/index.js'
import {
  answering,
  downloadAudio,
  environment,
  folder,
  LINK,
  log,
  output,
  printed,
  root,
  transcriptOnly,
  useSandbox,
} from './helpers.js'

useSandbox()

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
