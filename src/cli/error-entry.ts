import { ProcessingError } from '../lib/index.js'

/**
 * 에러 로그 한 줄의 모양.
 * handled는 우리 코드의 판단이고, external은 외부 프로그램이 실제로 돌려준 내용이다.
 */
export function toErrorEntry(error: unknown, request: Record<string, unknown>) {
  const known = error instanceof ProcessingError ? error : undefined
  const external = known?.external ?? null
  const cause = known ? known.cause : error
  // 외부 응답도 stack도 아닌 설명 문자열은 우리가 붙인 것이다.
  const detail = typeof cause === 'string' && cause !== external?.stderr ? cause : undefined
  const origin = cause instanceof Error ? cause : error

  return {
    event: 'run-failed',
    request,
    handled: {
      kind: known?.kind ?? 'unexpected',
      message: known?.message ?? '예상하지 못한 오류가 발생했습니다.',
      stage: known?.stage ?? null,
      detail,
    },
    external,
    stack: origin instanceof Error ? origin.stack : String(origin),
  }
}
