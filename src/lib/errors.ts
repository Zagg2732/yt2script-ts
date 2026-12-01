export type FailureKind =
  | 'invalid-input'
  | 'video-unavailable'
  | 'live-stream'
  | 'tool-missing'
  | 'transcription-failed'
  | 'unexpected'

/** 볼 수 없는 영상의 세부 이유. 호출하는 쪽이 안내 문구를 해석하지 않고 구분한다. */
export type UnavailableReason =
  | 'members-only'
  | 'removed-by-uploader'
  | 'removed-by-youtube'
  | 'private'
  | 'age-restricted'
  | 'other'

/** 처리 흐름에서 실패한 단계. 입력 검사에서 거절하면 단계가 없다. */
export type Stage =
  | 'check-model'
  | 'fetch-video-info'
  | 'download-audio'
  | 'convert-audio'
  | 'transcribe'
  | 'save-result'

/** 외부 프로그램이 실제로 돌려준 내용. 우리가 분류하고 바꾼 것과 섞지 않는다. */
export interface ExternalFailure {
  tool: 'yt-dlp' | 'ffmpeg' | 'whisper-cli'
  args: string[]
  /** 실행하지 못했거나 신호로 끝나면 null */
  exitCode: number | null
  stderr: string
}

export interface ProcessingErrorOptions extends ErrorOptions {
  external?: ExternalFailure | undefined
  reason?: UnavailableReason | undefined
}

export class ProcessingError extends Error {
  override readonly name = 'ProcessingError'
  readonly kind: FailureKind
  readonly external: ExternalFailure | undefined
  readonly reason: UnavailableReason | undefined
  /** processVideo가 채운다. */
  stage: Stage | undefined

  constructor(kind: FailureKind, message: string, options?: ProcessingErrorOptions) {
    super(message, options)
    this.kind = kind
    this.external = options?.external
    this.reason = options?.reason
  }
}
