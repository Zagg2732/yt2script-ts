import type { ProgressEvent, Stage } from '../lib/index.js'

/** 화면에 보여주는 단계. 순식간에 끝나는 모델 확인과 저장은 보여주지 않는다. */
const STAGE_LABELS: Partial<Record<Stage, string>> = {
  'fetch-video-info': '영상 정보 조회',
  'download-audio': '음성 내려받기',
  'convert-audio': '전사용 변환',
  transcribe: '전사',
  summarize: 'AI 요약',
}

export interface ProgressOutput {
  interactive: boolean
  print: (line: string) => void
  now: () => Date
}

export function progressPrinter({ interactive, print, now }: ProgressOutput) {
  const startedAt = new Map<Stage, number>()
  return ({ stage, state }: ProgressEvent): void => {
    const label = STAGE_LABELS[stage]
    if (!label) {
      return
    }
    if (state === 'started') {
      startedAt.set(stage, now().getTime())
      // 파일이나 스크립트로 받을 때는 끝난 단계만 남긴다.
      if (interactive) {
        print(`  ${label} 중…`)
      }
      return
    }
    const elapsed = formatDuration(now().getTime() - (startedAt.get(stage) ?? now().getTime()))
    print(`${state === 'done' ? '✓' : '✗'} ${label} (${elapsed})`)
  }
}

export function formatDuration(milliseconds: number): string {
  const seconds = Math.round(milliseconds / 1000)
  const minutes = Math.floor(seconds / 60)
  return minutes > 0 ? `${minutes}분 ${seconds % 60}초` : `${seconds}초`
}
