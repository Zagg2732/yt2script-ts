import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { progressPrinter } from '../../src/cli/progress.js'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

/** 갱신하는 줄과 남는 줄을 순서대로 기록하는 화면 */
function screen(interactive: boolean) {
  const lines: string[] = []
  const report = progressPrinter({
    interactive,
    print: (line) => lines.push(`남김|${line}`),
    updateLine: (line) => lines.push(line === undefined ? '지움' : `갱신|${line}`),
    now: () => new Date(),
  })
  return { lines, report }
}

describe('진행 줄', () => {
  it('전사는 %와 흐르는 경과 시간을 보여주고, 끝나면 시간 갱신을 멈춘다', () => {
    const { lines, report } = screen(true)

    report({ stage: 'transcribe', state: 'started' })
    vi.advanceTimersByTime(2000)
    report({ stage: 'transcribe', state: 'running', percent: 45 })
    vi.advanceTimersByTime(63_000)
    report({ stage: 'transcribe', state: 'done' })
    vi.advanceTimersByTime(10_000)

    expect(lines.slice(0, 4)).toEqual([
      '갱신|  전사 중… (경과 0초)',
      '갱신|  전사 중… (경과 1초)',
      '갱신|  전사 중… (경과 2초)',
      '갱신|  전사 중… 45% (경과 2초)',
    ])
    expect(lines.slice(-3)).toEqual([
      '갱신|  전사 중… 45% (경과 1분 5초)',
      '지움',
      '남김|✓ 전사 (1분 5초)',
    ])
  })

  it('요약은 % 없이 시도와 생성량을 보여주고, 재요청 이유를 남긴다', () => {
    const { lines, report } = screen(true)
    const running = (attempt: number, tokens: number) =>
      report({ stage: 'summarize', state: 'running', attempt, attempts: 3, tokens })

    report({ stage: 'summarize', state: 'started' })
    running(1, 0)
    running(1, 1240)
    report({
      stage: 'summarize',
      state: 'retry',
      attempt: 1,
      attempts: 3,
      problems: [`keyPoints: ${'x'.repeat(100)}`, 'terms: y'],
    })
    running(2, 0)
    report({ stage: 'summarize', state: 'failed' })

    expect(lines).toEqual([
      '갱신|  AI 요약 중… (경과 0초)',
      '갱신|  AI 요약 중… 시도 1/3 · 대본 읽는 중 (경과 0초)',
      '갱신|  AI 요약 중… 시도 1/3 · 1,240토큰 작성 (경과 0초)',
      '지움',
      `남김|  형식이 맞지 않아 다시 요청합니다 (1/3): keyPoints: ${'x'.repeat(69)}… 외 1건`,
      '갱신|  AI 요약 중… 시도 2/3 · 대본 읽는 중 (경과 0초)',
      '지움',
      '남김|✗ AI 요약 (0초)',
    ])
  })

  it('터미널이 아니면 갱신 없이 재요청 이유와 끝난 단계만 남기고 타이머도 돌리지 않는다', () => {
    const { lines, report } = screen(false)

    report({ stage: 'summarize', state: 'started' })
    report({ stage: 'summarize', state: 'running', attempt: 1, attempts: 2, tokens: 9 })
    expect(vi.getTimerCount()).toBe(0)
    report({ stage: 'summarize', state: 'retry', attempt: 1, attempts: 2, problems: ['답이 아님'] })
    report({ stage: 'summarize', state: 'done' })

    expect(lines).toEqual([
      '남김|  형식이 맞지 않아 다시 요청합니다 (1/2): 답이 아님',
      '남김|✓ AI 요약 (0초)',
    ])
  })
})
