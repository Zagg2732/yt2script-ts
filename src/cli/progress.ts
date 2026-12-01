import type { ProgressEvent, Stage, StageProgress } from '../lib/index.js'

/** 화면에 보여주는 단계. 순식간에 끝나는 모델 확인과 저장은 보여주지 않는다. */
const STAGE_LABELS: Partial<Record<Stage, string>> = {
  'fetch-video-info': '영상 정보 조회',
  'download-audio': '음성 내려받기',
  'convert-audio': '전사용 변환',
  transcribe: '전사',
  summarize: 'AI 요약',
}

/** 오래 걸려 경과 시간을 함께 보여주는 단계 */
const TIMED_STAGES = new Set<Stage>(['transcribe', 'summarize'])

const MAX_REASON_LENGTH = 80

export interface ProgressOutput {
  interactive: boolean
  print: (line: string) => void
  /** 터미널의 마지막 한 줄을 바꿔 쓴다. undefined면 지운다. */
  updateLine: (line: string | undefined) => void
  now: () => Date
}

export function progressPrinter({ interactive, print, updateLine, now }: ProgressOutput) {
  const startedAt = new Map<Stage, number>()
  let current: { stage: Stage; label: string; detail: string } | undefined
  let timer: NodeJS.Timeout | undefined
  let shown: string | undefined

  // 같은 내용을 다시 그리지 않아 화면이 깜빡이지 않게 한다.
  const show = (line: string | undefined) => {
    if (interactive && line !== shown) {
      shown = line
      updateLine(line)
    }
  }
  const elapsed = (stage: Stage) =>
    formatDuration(now().getTime() - (startedAt.get(stage) ?? now().getTime()))
  const render = () => {
    if (!interactive || !current) {
      return
    }
    const { stage, label, detail } = current
    const time = TIMED_STAGES.has(stage) ? ` (경과 ${elapsed(stage)})` : ''
    show(`  ${label} 중…${detail && ` ${detail}`}${time}`)
  }

  return (event: ProgressEvent): void => {
    const { stage } = event
    const label = STAGE_LABELS[stage]
    if (!label) {
      return
    }
    // 파일이나 스크립트로 받을 때는 갱신하는 줄 없이 남는 줄만 출력한다.
    switch (event.state) {
      case 'started':
        startedAt.set(stage, now().getTime())
        current = { stage, label, detail: '' }
        render()
        // 도구가 아무것도 알려주지 않는 동안에도 경과 시간은 흐르게 한다.
        if (interactive && TIMED_STAGES.has(stage)) {
          timer = setInterval(render, 1000)
        }
        return
      case 'running':
        current = { stage, label, detail: formatProgress(event) }
        render()
        return
      case 'retry':
        show(undefined)
        print(
          `  형식이 맞지 않아 다시 요청합니다 (${event.attempt}/${event.attempts}): ${formatReason(event.problems)}`,
        )
        return
      default:
        clearInterval(timer)
        current = undefined
        show(undefined)
        print(`${event.state === 'done' ? '✓' : '✗'} ${label} (${elapsed(stage)})`)
    }
  }
}

function formatProgress({ percent, bytes, attempt, attempts, tokens }: StageProgress): string {
  if (attempt !== undefined) {
    const written = tokens ? `${tokens.toLocaleString('en-US')}토큰 작성` : '대본 읽는 중'
    return `시도 ${attempt}/${attempts} · ${written}`
  }
  if (percent !== undefined) {
    return `${percent}%`
  }
  return bytes === undefined ? '' : `${(bytes / 1e6).toFixed(1)}MB`
}

function formatReason([first = '', ...rest]: string[]): string {
  const reason = first.length > MAX_REASON_LENGTH ? `${first.slice(0, MAX_REASON_LENGTH)}…` : first
  return rest.length > 0 ? `${reason} 외 ${rest.length}건` : reason
}

export function formatDuration(milliseconds: number): string {
  const seconds = Math.round(milliseconds / 1000)
  const minutes = Math.floor(seconds / 60)
  return minutes > 0 ? `${minutes}분 ${seconds % 60}초` : `${seconds}초`
}
