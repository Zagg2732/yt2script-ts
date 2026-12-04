import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  localIsoString,
  ProcessingError,
  type SummarizeSavedDependencies,
  type SummarizeSavedRequest,
  summarizeSaved,
} from '../../../src/lib/index.js'

let folder: string

const VIDEO = {
  id: 'jNQXAC9IVRw',
  title: '원래 제목',
  url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw',
}
const PROCESSED_AT = '2026-11-30T10:00:00+09:00'
const NOW = new Date(2026, 11, 1, 9, 5, 7)
const SEGMENTS = [{ start: 0, end: 2.5, text: '첫 문장' }]
const TRANSCRIPT = { source: 'whisper', model: 'large-v3', language: 'ko', segments: SEGMENTS }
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

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'yt2script-'))
  await save('transcript-large.json', TRANSCRIPT)
  await save('result-large.json', { formatVersion: 1, video: VIDEO, processedAt: PROCESSED_AT })
})

afterEach(async () => {
  await rm(folder, { recursive: true, force: true })
})

async function save(name: string, content: unknown) {
  await writeFile(join(folder, name), JSON.stringify(content))
}

const read = async (name: string) => JSON.parse(await readFile(join(folder, name), 'utf8'))

const summaryFiles = async () =>
  (await readdir(folder)).filter((name) => /^(summary|result)-large-/.test(name)).sort()

const dependencies = (
  overrides: Partial<SummarizeSavedDependencies> = {},
): SummarizeSavedDependencies => ({
  checkSummaryModel: async () => {},
  generate: async () => ANSWER,
  now: () => NOW,
  ...overrides,
})

const request = (overrides: Partial<SummarizeSavedRequest> = {}): SummarizeSavedRequest => ({
  folder,
  whisperModel: 'large-v3',
  summary: { model: 'gemma4:12b', contextLength: 4096, retries: 0 },
  ...overrides,
})

describe('summarizeSaved', () => {
  it('저장된 대본을 요약해 요약 파일과 결과 JSON을 만든다', async () => {
    let prompt = ''

    const { result, resultPath } = await summarizeSaved(
      request(),
      dependencies({
        generate: async (given) => {
          prompt = given.prompt
          return ANSWER
        },
      }),
    )

    expect(prompt).toContain('원래 제목')
    expect(prompt).toContain('첫 문장')
    expect(resultPath).toBe(join(folder, 'result-large-gemma4_12b.json'))
    expect(await read('result-large-gemma4_12b.json')).toEqual(result)
    expect(result).toMatchObject({
      formatVersion: 1,
      video: VIDEO,
      // 처리 일시는 원래 run의 것이고, 요약한 시각은 따로 남긴다.
      processedAt: PROCESSED_AT,
      models: { whisper: 'large-v3', summary: 'gemma4:12b' },
      status: 'success',
      transcript: TRANSCRIPT,
      summary: { oneLine: '새 요약', createdAt: localIsoString(NOW) },
    })
    expect(await read('summary-large-gemma4_12b.json')).toEqual(result.summary)
    expect(await readFile(join(folder, 'summary-large-gemma4_12b.txt'), 'utf8')).toContain(
      '새 요약',
    )
  })

  it('같은 이름이 있으면 덮어쓰지 않고 가장 큰 번호 다음을 붙인다', async () => {
    await save('result-large-gemma4_12b.json', { old: 'result' })
    await save('summary-large-gemma4_12b_3.json', { old: 'summary' })

    const { resultPath } = await summarizeSaved(request(), dependencies())

    expect(resultPath).toBe(join(folder, 'result-large-gemma4_12b_4.json'))
    expect(await summaryFiles()).toEqual([
      'result-large-gemma4_12b.json',
      'result-large-gemma4_12b_4.json',
      'summary-large-gemma4_12b_3.json',
      'summary-large-gemma4_12b_4.json',
      'summary-large-gemma4_12b_4.txt',
    ])
    expect(await read('result-large-gemma4_12b.json')).toEqual({ old: 'result' })
    expect(await read('summary-large-gemma4_12b_3.json')).toEqual({ old: 'summary' })
  })

  it('요약 파일만 있어도 번호를 붙인다', async () => {
    await save('summary-large-gemma4_12b.json', { old: 'summary' })

    const { resultPath } = await summarizeSaved(request(), dependencies())

    expect(resultPath).toBe(join(folder, 'result-large-gemma4_12b_1.json'))
  })

  it('다른 LLM의 파일은 번호에 영향을 주지 않는다', async () => {
    await save('result-large-gemma4_12b-it.json', {})
    await save('result-large-qwen3.5_9b.json', {})

    const { resultPath } = await summarizeSaved(request(), dependencies())

    expect(resultPath).toBe(join(folder, 'result-large-gemma4_12b.json'))
  })

  it('요약에 실패하면 아무 파일도 만들지 않고 오류를 알린다', async () => {
    await expect(
      summarizeSaved(request(), dependencies({ generate: async () => '형식이 아닌 답' })),
    ).rejects.toMatchObject({ kind: 'summary-failed', stage: 'summarize' })

    expect(await summaryFiles()).toEqual([])
  })

  it('모델을 쓸 수 없으면 요약을 요청하지 않는다', async () => {
    let called = false

    await expect(
      summarizeSaved(
        request(),
        dependencies({
          checkSummaryModel: async () => {
            throw new ProcessingError('tool-missing', '모델이 없습니다.')
          },
          generate: async () => {
            called = true
            return ANSWER
          },
        }),
      ),
    ).rejects.toMatchObject({ kind: 'tool-missing', stage: 'check-model' })
    expect(called).toBe(false)
  })

  it('지정한 Whisper 모델의 대본이 없으면 알린다', async () => {
    await expect(
      summarizeSaved(request({ whisperModel: 'tiny' }), dependencies()),
    ).rejects.toMatchObject({
      kind: 'invalid-input',
      message: expect.stringContaining('tiny'),
    })
  })

  it('단계의 시작과 끝을 알린다', async () => {
    const events: string[] = []

    await summarizeSaved(request(), dependencies(), (event) => {
      if (event.state === 'started' || event.state === 'done') {
        events.push(`${event.stage} ${event.state}`)
      }
    })

    expect(events).toEqual([
      'check-model started',
      'check-model done',
      'summarize started',
      'summarize done',
      'save-result started',
      'save-result done',
    ])
  })
})
