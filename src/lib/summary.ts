import * as z from 'zod'

// "00:01:23"이 기본 형식이다. 대괄호를 붙이거나 시를 생략한 답도 받는다.
const CLOCK = /^\[?(?:(\d{1,2}):)?(\d{1,3}):([0-5]\d)\]?$/

const text = z.string().trim().min(1)

/** LLM은 시각 글자로 답하고, 우리는 대본과 같은 초 단위로 저장한다. */
const start = z
  .string()
  .regex(CLOCK)
  .describe('대본에 있는 시각. HH:MM:SS 형식')
  .transform(toSeconds)

/**
 * 요약의 형식. 타입, LLM에 보낼 JSON schema, 응답 검사가 모두 이 정의에서 나온다.
 * AI 주제가 아닌 영상에서 기술 이름을 지어내지 않도록 기술 목록 둘만 비울 수 있다.
 */
const summarySchema = z.object({
  oneLine: text.describe('영상 전체를 한 문장으로 줄인 것'),
  keyPoints: z.array(text).min(1).describe('핵심 내용'),
  details: z
    .array(z.object({ start, content: text }))
    .min(1)
    .describe('시간 순서의 세부 정리'),
  terms: z
    .array(z.object({ term: text, description: text }))
    .min(1)
    .describe('영상을 이해하는 데 필요한 주요 용어와 짧은 설명'),
  watchPoints: z
    .array(
      z.object({
        audience: text.describe('누가 보면 좋은지'),
        reason: text.describe('왜 보면 좋은지'),
        scenes: z.array(z.object({ start, description: text })).min(1),
      }),
    )
    .min(1)
    .describe('시청 포인트'),
  aiTech: z.array(text).describe('언급된 AI 모델, 도구, 기법의 이름. 없으면 빈 목록'),
  generalTech: z.array(text).describe('AI 기술이 아닌 기술의 이름. 없으면 빈 목록'),
})

export type Summary = z.output<typeof summarySchema>

/** LLM의 구조화 출력에 지정하는 JSON schema */
export const SUMMARY_JSON_SCHEMA = z.toJSONSchema(summarySchema, { io: 'input' })

export type ParsedSummary =
  | { ok: true; summary: Summary }
  /** problems는 LLM에게 다시 요청할 때와 로그에 쓴다. */
  | { ok: false; problems: string[] }

export function parseSummary(answer: string): ParsedSummary {
  let data: unknown
  try {
    data = JSON.parse(answer)
  } catch {
    return { ok: false, problems: ['답이 JSON이 아닙니다.'] }
  }
  const result = summarySchema.safeParse(data)
  if (result.success) {
    return { ok: true, summary: result.data }
  }
  return {
    ok: false,
    problems: result.error.issues.map(
      (issue) => `${issue.path.join('.') || '(전체)'}: ${issue.message}`,
    ),
  }
}

function toSeconds(clock: string): number {
  const [, hours, minutes, seconds] = CLOCK.exec(clock) ?? []
  return Number(hours ?? 0) * 3600 + Number(minutes) * 60 + Number(seconds)
}
