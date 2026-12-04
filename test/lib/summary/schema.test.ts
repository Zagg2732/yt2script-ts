import { describe, expect, it } from 'vitest'
import { parseSummary, SUMMARY_JSON_SCHEMA } from '../../../src/lib/index.js'

function answer(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    oneLine: '한 줄 요약',
    keyPoints: ['핵심'],
    details: [{ start: '00:01:23', content: '세부' }],
    terms: [{ term: '용어', description: '설명' }],
    watchPoints: [
      { audience: '개발자', reason: '이유', scenes: [{ start: '01:02:05', description: '장면' }] },
    ],
    aiTech: ['Claude'],
    generalTech: ['TypeScript'],
    ...overrides,
  })
}

const problemsOf = (text: string) => {
  const parsed = parseSummary(text)
  return parsed.ok ? [] : parsed.problems
}

describe('요약 응답 검사', () => {
  it('맞는 답은 시각을 초로 바꿔 돌려준다', () => {
    expect(parseSummary(answer())).toMatchObject({
      ok: true,
      summary: {
        oneLine: '한 줄 요약',
        details: [{ start: 83, content: '세부' }],
        watchPoints: [{ scenes: [{ start: 3725, description: '장면' }] }],
      },
    })
  })

  it.each([
    ['[00:01:23]', 83],
    ['01:23', 83],
    ['75:10', 4510],
    ['1:00:00', 3600],
  ])('시각 %s 도 받아 %i초로 읽는다', (start, seconds) => {
    const parsed = parseSummary(answer({ details: [{ start, content: '세부' }] }))

    expect(parsed).toMatchObject({ ok: true, summary: { details: [{ start: seconds }] } })
  })

  it('AI 주제가 아니면 기술 목록 둘은 비어도 된다', () => {
    expect(parseSummary(answer({ aiTech: [], generalTech: [] })).ok).toBe(true)
  })

  it.each([
    ['oneLine', '   '],
    ['keyPoints', []],
    ['details', []],
    ['terms', []],
    ['watchPoints', []],
  ])('%s 가 비면 그 항목을 문제로 알린다', (field, empty) => {
    expect(problemsOf(answer({ [field]: empty }))).toEqual([
      expect.stringMatching(new RegExp(`^${field}: `)),
    ])
  })

  it('항목이 빠지거나 안쪽 값이 틀리면 위치를 모두 알린다', () => {
    const problems = problemsOf(
      answer({
        aiTech: undefined,
        watchPoints: [{ audience: 'a', reason: 'r', scenes: [] }],
        details: [{ start: '처음쯤', content: '' }],
      }),
    )

    expect(problems.map((problem) => problem.split(':')[0])).toEqual([
      'details.0.start',
      'details.0.content',
      'watchPoints.0.scenes',
      'aiTech',
    ])
  })

  it.each(['요약하면 다음과 같습니다.', '{"oneLine": "끊긴'])('JSON이 아닌 답 %s', (text) => {
    expect(problemsOf(text)).toEqual(['답이 JSON이 아닙니다.'])
  })

  it('LLM에 보내는 schema는 7개 항목을 모두 요구하고 시각을 글자로 받는다', () => {
    expect(SUMMARY_JSON_SCHEMA.required).toEqual([
      'oneLine',
      'keyPoints',
      'details',
      'terms',
      'watchPoints',
      'aiTech',
      'generalTech',
    ])
    expect(SUMMARY_JSON_SCHEMA).toMatchObject({
      properties: {
        keyPoints: { minItems: 1 },
        details: { items: { properties: { start: { type: 'string' } } } },
      },
    })
  })
})
