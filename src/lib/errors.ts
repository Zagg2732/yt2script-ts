export type FailureKind =
  | 'invalid-input'
  | 'video-unavailable'
  | 'live-stream'
  | 'tool-missing'
  | 'transcription-failed'
  | 'unexpected'

export class ProcessingError extends Error {
  override readonly name = 'ProcessingError'
  readonly kind: FailureKind

  constructor(kind: FailureKind, message: string, options?: ErrorOptions) {
    super(message, options)
    this.kind = kind
  }
}
