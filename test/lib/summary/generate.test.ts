import { describe, expect, it } from 'vitest'
import {
  type GenerateRequest,
  ProcessingError,
  type SummarizeRequest,
  summarize,
} from '../../../src/lib/index.js'

const valid = JSON.stringify({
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

const request = (retries: number): SummarizeRequest => ({
  title: '영상 제목',
  segments: [{ start: 0, end: 2, text: '대본 문장' }],
  model: 'gemma4:12b',
  contextLength: 4096,
  retries,
})

/** 정해진 답을 차례로 돌려주고, 받은 요청을 기록하는 가짜 LLM */
function llm(...answers: string[]) {
  const received: GenerateRequest[] = []
  const generate = async (given: GenerateRequest) => {
    received.push(given)
    return answers[received.length - 1] ?? answers.at(-1) ?? ''
  }
  return { received, generate }
}

describe('summarize', () => {
  it('통과하면 한 번만 요청한다', async () => {
    const { received, generate } = llm(valid)

    const outcome = await summarize(request(2), generate)

    expect(outcome).toMatchObject({ attempts: 1, summary: { oneLine: '한 줄' } })
    expect(received).toHaveLength(1)
    expect(received[0]).toMatchObject({ model: 'gemma4:12b', contextLength: 4096 })
    expect(received[0]?.prompt).toContain('대본 문장')
    expect(received[0]?.prompt).not.toContain('통과하지 못했습니다')
  })

  it('통과하지 못하면 틀린 이유를 알려 다시 요청한다', async () => {
    const { received, generate } = llm('{"oneLine":""}', valid)

    const outcome = await summarize(request(2), generate)

    expect(outcome.attempts).toBe(2)
    const [first, second] = received.map((item) => item.prompt)
    expect(second?.startsWith(first ?? '')).toBe(true)
    expect(second).toContain('통과하지 못했습니다')
    expect(second).toContain('- oneLine: ')
    expect(second).toContain('- keyPoints: ')
  })

  it('이전 시도의 이유를 쌓지 않고 마지막 이유만 덧붙인다', async () => {
    const { received, generate } = llm('첫 번째 답', '{"oneLine":""}', valid)

    await summarize(request(2), generate)

    expect(received[2]?.prompt).toContain('- oneLine: ')
    expect(received[2]?.prompt).not.toContain('답이 JSON이 아닙니다')
  })

  it.each([
    [0, 1],
    [2, 3],
    [5, 6],
  ])('재시도 %i번이면 %i번 요청하고 실패한다', async (retries, calls) => {
    const { received, generate } = llm('형식이 아닌 답')

    await expect(summarize(request(retries), generate)).rejects.toMatchObject({
      kind: 'summary-failed',
      message: expect.stringContaining(`${calls}번`),
      cause: expect.stringContaining('마지막 답: 형식이 아닌 답'),
    })
    expect(received).toHaveLength(calls)
  })

  it('시도와 생성한 조각 수를 알리고, 다시 요청할 때만 이유를 알린다', async () => {
    const events: unknown[] = []
    const answers = ['{"oneLine":""}', '여전히 틀림']
    const generate = async (given: GenerateRequest) => {
      given.onToken?.(7)
      return answers.shift() ?? ''
    }

    await expect(
      summarize(request(1), generate, (event) => events.push(event)),
    ).rejects.toMatchObject({ kind: 'summary-failed' })

    expect(events).toEqual([
      { type: 'generating', attempt: 1, attempts: 2, tokens: 0 },
      { type: 'generating', attempt: 1, attempts: 2, tokens: 7 },
      {
        type: 'rejected',
        attempt: 1,
        attempts: 2,
        problems: expect.arrayContaining([expect.stringMatching(/^oneLine: /)]),
      },
      { type: 'generating', attempt: 2, attempts: 2, tokens: 0 },
      { type: 'generating', attempt: 2, attempts: 2, tokens: 7 },
    ])
  })

  it('LLM 호출이 실패하면 다시 요청하지 않고 그 오류를 알린다', async () => {
    let calls = 0
    const generate = async () => {
      calls++
      throw new ProcessingError('tool-missing', 'Ollama에 연결할 수 없습니다.')
    }

    await expect(summarize(request(5), generate)).rejects.toMatchObject({ kind: 'tool-missing' })
    expect(calls).toBe(1)
  })
})
