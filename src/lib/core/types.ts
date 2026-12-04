// 파이프라인과 외부 도구 어댑터가 함께 쓰는 도메인 타입과 포트(함수 타입).
import type { Stage } from '../errors.js'
import type { WhisperModelName } from '../models.js'
import type { VideoId } from '../video-link.js'

export type LiveStatus = 'not_live' | 'was_live' | 'is_live' | 'is_upcoming' | 'post_live'

export interface VideoInfo {
  title: string
  liveStatus: LiveStatus
}

export type FetchVideoInfo = (videoId: VideoId) => Promise<VideoInfo>

/** 진행 중인 단계의 값. 전체를 알 수 없으면 percent가 없다. */
export interface StageProgress {
  percent?: number
  bytes?: number
  /** 요약: 몇 번째 요청인지와 허용된 전체 횟수 */
  attempt?: number
  attempts?: number
  /** 요약: 지금까지 생성한 조각 수. 토큰 수에 가깝다. */
  tokens?: number
}

/** 원본 음성을 folder에 새로 내려받고 그 파일 경로를 돌려준다. */
export type DownloadAudio = (
  videoId: VideoId,
  folder: string,
  onProgress?: (progress: StageProgress) => void,
) => Promise<string>

/** audioPath의 음성을 전사용 WAV로 wavPath에 만든다. */
export type ConvertToWav = (audioPath: string, wavPath: string) => Promise<void>

export interface TranscriptSegment {
  /** 초 단위 */
  start: number
  end: number
  text: string
}

export interface Transcript {
  language: string
  segments: TranscriptSegment[]
}

/** wavPath의 16kHz 모노 WAV를 지정한 모델로 전사한다. language가 없으면 자동 감지한다. */
export type Transcribe = (
  wavPath: string,
  model: WhisperModelName,
  language?: string,
  onProgress?: (progress: StageProgress) => void,
) => Promise<Transcript>

/** 모델을 쓸 수 없으면 ProcessingError를 던진다. */
export type CheckModel = (model: WhisperModelName) => Promise<void>

/** 요약 모델을 쓸 수 없으면 ProcessingError를 던진다. */
export type CheckSummaryModel = (model: string) => Promise<void>

export interface GenerateRequest {
  model: string
  prompt: string
  /** 답이 따라야 하는 JSON schema */
  schema: object
  contextLength: number
  /** 답을 생성하는 동안 지금까지의 조각 수를 알린다. */
  onToken?: (count: number) => void
}

/** LLM에 한 번 요청하고 답 글자를 돌려준다. */
export type GenerateAnswer = (request: GenerateRequest) => Promise<string>

/** 처리 단계의 시작, 진행, 끝. 같은 단계가 여러 번 올 수 있다. */
export type ProgressEvent =
  | { stage: Stage; state: 'started' | 'done' | 'failed' }
  | ({ stage: Stage; state: 'running' } & StageProgress)
  /** 형식 검사에 실패해 다시 요청한다. */
  | { stage: Stage; state: 'retry'; attempt: number; attempts: number; problems: string[] }

export type OnProgress = (event: ProgressEvent) => void

export type Step = <T>(stage: Stage, work: () => Promise<T>) => Promise<T>

export interface TranscriptDocument extends Transcript {
  source: 'whisper'
  model: WhisperModelName
}
