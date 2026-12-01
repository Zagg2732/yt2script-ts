import { ProcessingError } from './errors.js'
import type { GenerateAnswer, TranscriptSegment } from './process-video.js'
import { parseSummary, SUMMARY_JSON_SCHEMA, type Summary } from './summary.js'
import { summaryPrompt } from './summary-prompt.js'

const MAX_REPORTED_PROBLEMS = 20
const MAX_LOGGED_ANSWER = 2000

export interface SummarizeRequest {
  title: string
  segments: TranscriptSegment[]
  model: string
  contextLength: number
  /** 형식 검사에 실패했을 때 다시 요청하는 횟수. 0이면 한 번만 요청한다. */
  retries: number
}

export interface RejectedProgress {
  /** 방금 실패한 요청의 순번 */
  attempt: number
  attempts: number
  problems: string[]
}

export type SummarizeProgress =
  | { type: 'generating'; attempt: number; attempts: number; tokens: number }
  /** 실패했고 다시 요청한다. 마지막 시도의 실패는 오류로 알린다. */
  | ({ type: 'rejected' } & RejectedProgress)

export interface SummarizeOutcome {
  summary: Summary
  /** 통과하기까지 요청한 횟수 */
  attempts: number
}

/**
 * 요약을 요청하고, 형식 검사에 실패하면 이유를 알려 다시 요청한다.
 * 연결, 모델 없음, context 초과처럼 generate가 던지는 오류는 다시 해도 같으므로 그대로 던진다.
 */
export async function summarize(
  request: SummarizeRequest,
  generate: GenerateAnswer,
  onProgress: (progress: SummarizeProgress) => void = () => {},
): Promise<SummarizeOutcome> {
  const { title, segments, model, contextLength, retries } = request
  const original = summaryPrompt(title, segments)
  const rejected: string[] = []
  let prompt = original
  let answer = ''

  const attempts = retries + 1

  for (let attempt = 1; attempt <= attempts; attempt++) {
    const generating = (tokens: number) =>
      onProgress({ type: 'generating', attempt, attempts, tokens })
    generating(0)
    answer = await generate({
      model,
      prompt,
      schema: SUMMARY_JSON_SCHEMA,
      contextLength,
      onToken: generating,
    })
    const parsed = parseSummary(answer)
    if (parsed.ok) {
      return { summary: parsed.summary, attempts: attempt }
    }
    const problems = parsed.problems.slice(0, MAX_REPORTED_PROBLEMS)
    rejected.push(`${attempt}번째: ${problems.join(' / ')}`)
    if (attempt < attempts) {
      onProgress({ type: 'rejected', attempt, attempts, problems })
    }
    // 이전 답은 보내지 않는다. context를 아껴 긴 대본이 넘치지 않게 한다.
    prompt = `${original}\n\n${retryNotice(problems)}`
  }

  throw new ProcessingError(
    'summary-failed',
    `요약이 ${rejected.length}번 모두 형식 검사를 통과하지 못했습니다.`,
    { cause: `${rejected.join('\n')}\n마지막 답: ${answer.slice(0, MAX_LOGGED_ANSWER)}` },
  )
}

function retryNotice(problems: string[]): string {
  return `이전에 보낸 답은 정해진 형식을 통과하지 못했습니다. 아래 문제를 고쳐 JSON 객체 하나를 처음부터 다시 답하세요.
${problems.map((problem) => `- ${problem}`).join('\n')}`
}
