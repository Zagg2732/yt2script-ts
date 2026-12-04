import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { type CliEnvironment, runCli } from '../../src/cli/run.js'
import { environment, LINK, log, output, printed, root, useSandbox } from './helpers.js'

useSandbox()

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
