import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { type FailureKind, ProcessingError, type Stage } from './errors.js'
import { parseLanguage } from './language.js'
import { findWhisperModel, type WhisperModelName } from './models.js'
import {
  dateFolderName,
  fileNamePart,
  folderName,
  localIsoString,
  toClock,
} from './output-names.js'
import { type RejectedProgress, summarize } from './summarize.js'
import type { Summary } from './summary.js'
import { summaryText } from './summary-text.js'
import { parseVideoLink, type VideoId, videoUrl } from './video-link.js'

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

export interface Dependencies {
  checkModel: CheckModel
  fetchVideoInfo: FetchVideoInfo
  downloadAudio: DownloadAudio
  convertToWav: ConvertToWav
  transcribe: Transcribe
  /** 요약을 요청하지 않으면 아래 둘은 부르지 않는다. */
  checkSummaryModel: CheckSummaryModel
  generate: GenerateAnswer
  now: () => Date
}

export interface ProcessRequest {
  link: string
  whisperModel: WhisperModelName
  outputDir: string
  /** 언어 코드. 없으면 자동 감지한다. */
  language?: string | undefined
  /** 없으면 대본만 만든다. */
  summary?: SummaryOptions | undefined
}

export interface SummaryOptions {
  model: string
  contextLength: number
  /** 형식 검사에 실패했을 때 다시 요청하는 횟수 */
  retries: number
}

interface ResultHeader {
  formatVersion: 1
  video: { id: string; title: string; url: string }
  processedAt: string
  models: { whisper: WhisperModelName; summary?: string }
}

export interface SuccessResult extends ResultHeader {
  status: 'success'
  transcript: TranscriptDocument
  summary?: SummaryDocument
}

/** 대본은 만들었지만 요약에 실패한 결과 */
export interface PartialResult extends ResultHeader {
  status: 'partial'
  transcript: TranscriptDocument
  failure: { kind: FailureKind; message: string }
}

export interface FailedResult extends ResultHeader {
  status: 'failed'
  failure: { kind: FailureKind; message: string }
}

export type ResultDocument = SuccessResult | PartialResult | FailedResult

export interface SummaryDocument extends Summary {
  model: string
  /** 요약을 만든 시각. processedAt은 대본을 만든 처리의 시각이다. */
  createdAt: string
  /** 형식 검사를 통과하기까지 요청한 횟수 */
  attempts: number
}

export interface TranscriptDocument extends Transcript {
  source: 'whisper'
  model: WhisperModelName
}

/**
 * 대본까지 만들었을 때의 결과. 대본을 만들지 못하면 결과 JSON에 기록한 뒤 오류를 던진다.
 * 요약만 실패하면 던지지 않고, 로그에 남길 수 있게 오류를 함께 돌려준다.
 */
export type ProcessOutcome =
  | { resultPath: string; result: SuccessResult; summaryError?: undefined }
  | { resultPath: string; result: PartialResult; summaryError: ProcessingError }

const UNEXPECTED_MESSAGE = '예상하지 못한 오류가 발생했습니다.'

const REJECTED_LIVE_STATUS: Partial<Record<LiveStatus, string>> = {
  is_live: '진행 중인 생방송은 처리할 수 없습니다. 방송이 끝난 뒤에 다시 실행해 주세요.',
  is_upcoming: '아직 시작하지 않은 생방송이나 최초 공개 영상은 처리할 수 없습니다.',
  post_live: '방금 끝난 생방송은 YouTube가 처리 중입니다. 잠시 뒤에 다시 실행해 주세요.',
}

export async function processVideo(
  request: ProcessRequest,
  dependencies: Dependencies,
  onProgress: OnProgress = () => {},
): Promise<ProcessOutcome> {
  const step: Step = (stage, work) => inStage(stage, work, onProgress)
  const model = findWhisperModel(request.whisperModel)
  if (!model) {
    throw new ProcessingError(
      'invalid-input',
      `지원하지 않는 Whisper 모델입니다: ${request.whisperModel}`,
    )
  }
  const videoId = parseVideoLink(request.link)
  const language = parseLanguage(request.language)
  const startedAt = dependencies.now()

  await step('check-model', async () => {
    await dependencies.checkModel(model.name)
    if (request.summary) {
      await dependencies.checkSummaryModel(request.summary.model)
    }
  })

  const info = await step('fetch-video-info', async () => {
    const fetched = await dependencies.fetchVideoInfo(videoId)
    const rejection = REJECTED_LIVE_STATUS[fetched.liveStatus]
    if (rejection) {
      throw new ProcessingError('live-stream', rejection)
    }
    return fetched
  })

  const folder = resolve(
    request.outputDir,
    dateFolderName(startedAt),
    folderName(videoId, info.title),
  )
  const { summary: summaryOptions } = request
  const suffix = summaryOptions
    ? `${model.abbreviation}-${fileNamePart(summaryOptions.model)}`
    : model.abbreviation
  const resultPath = join(folder, `result-${suffix}.json`)
  const summaryPath = join(folder, `summary-${suffix}`)
  await step('save-result', async () => {
    await mkdir(folder, { recursive: true })
    // 이번에 실패해도 이전 완료 표시와 이전 요약이 남지 않게 먼저 지운다.
    await rm(resultPath, { force: true })
    if (summaryOptions) {
      await rm(`${summaryPath}.json`, { force: true })
      await rm(`${summaryPath}.txt`, { force: true })
    }
  })

  const header: ResultHeader = {
    formatVersion: 1,
    video: { id: videoId, title: info.title, url: videoUrl(videoId) },
    processedAt: localIsoString(startedAt),
    models: {
      whisper: model.name,
      ...(summaryOptions ? { summary: summaryOptions.model } : {}),
    },
  }
  try {
    const transcript = await createTranscript(
      videoId,
      folder,
      model.name,
      language,
      dependencies,
      step,
      onProgress,
    )
    await step('save-result', async () => {
      const transcriptPath = join(folder, `transcript-${model.abbreviation}`)
      await writeAtomically(`${transcriptPath}.json`, toJson(transcript))
      await writeAtomically(`${transcriptPath}.txt`, toTimestampedText(transcript.segments))
    })

    // 결과 JSON은 처리가 끝났다는 표시이므로 다른 파일을 모두 쓴 뒤 마지막에 저장한다.
    const finish = <T extends SuccessResult | PartialResult>(result: T) =>
      step('save-result', async () => {
        await writeAtomically(resultPath, toJson(result))
        return result
      })

    if (!summaryOptions) {
      const result = await finish<SuccessResult>({ ...header, status: 'success', transcript })
      return { result, resultPath }
    }

    let summary: SummaryDocument
    try {
      summary = await createSummary(
        info.title,
        transcript,
        summaryOptions,
        dependencies,
        step,
        onProgress,
      )
    } catch (error) {
      // 오래 걸린 대본을 잃지 않도록 실패가 아니라 일부 성공으로 남긴다.
      const summaryError = error as ProcessingError
      const result = await finish<PartialResult>({
        ...header,
        status: 'partial',
        transcript,
        failure: toFailure(summaryError),
      })
      return { result, resultPath, summaryError }
    }

    await step('save-result', async () => {
      await writeAtomically(`${summaryPath}.json`, toJson(summary))
      await writeAtomically(`${summaryPath}.txt`, summaryText(summary))
    })
    const result = await finish<SuccessResult>({
      ...header,
      status: 'success',
      transcript,
      summary,
    })
    return { result, resultPath }
  } catch (error) {
    const failed: FailedResult = { ...header, status: 'failed', failure: toFailure(error) }
    // 기록까지 실패하면(디스크 부족 등) 원래 오류를 알리는 쪽이 낫다.
    await writeAtomically(resultPath, toJson(failed)).catch(() => {})
    throw error
  }
}

async function createTranscript(
  videoId: VideoId,
  folder: string,
  model: WhisperModelName,
  language: string | undefined,
  dependencies: Dependencies,
  step: Step,
  onProgress: OnProgress,
): Promise<TranscriptDocument> {
  const audioPath = await step('download-audio', () =>
    dependencies.downloadAudio(videoId, folder, (progress) =>
      onProgress({ stage: 'download-audio', state: 'running', ...progress }),
    ),
  )
  // 원본이 audio.wav여도 덮어쓰거나 지우지 않도록 다른 이름을 쓴다.
  const wavPath = join(folder, 'transcription.wav')
  try {
    await step('convert-audio', () => dependencies.convertToWav(audioPath, wavPath))
    const transcribed = await step('transcribe', () =>
      dependencies.transcribe(wavPath, model, language, (progress) =>
        onProgress({ stage: 'transcribe', state: 'running', ...progress }),
      ),
    )
    return { source: 'whisper', model, ...transcribed }
  } finally {
    await rm(wavPath, { force: true })
  }
}

/** 어떤 이유로 실패하든 ProcessingError를 던진다. */
export function createSummary(
  title: string,
  { segments }: Transcript,
  options: SummaryOptions,
  { generate, now }: Pick<Dependencies, 'generate' | 'now'>,
  step: Step,
  onProgress: OnProgress,
): Promise<SummaryDocument> {
  return step('summarize', async () => {
    if (segments.length === 0) {
      throw new ProcessingError('summary-failed', '대본이 비어 있어 요약할 수 없습니다.')
    }
    const { summary, attempts } = await summarize(
      { title, segments, ...options },
      generate,
      ({ type, ...progress }) =>
        onProgress(
          type === 'generating'
            ? { stage: 'summarize', state: 'running', ...progress }
            : { stage: 'summarize', state: 'retry', ...(progress as RejectedProgress) },
        ),
    )
    return { model: options.model, createdAt: localIsoString(now()), attempts, ...summary }
  })
}

/** 단계의 진행을 알리고 실패에 단계를 붙인다. 분류하지 않은 오류는 원인을 보존해 감싼다. */
export async function inStage<T>(
  stage: Stage,
  work: () => Promise<T>,
  onProgress: OnProgress,
): Promise<T> {
  onProgress({ stage, state: 'started' })
  try {
    const result = await work()
    onProgress({ stage, state: 'done' })
    return result
  } catch (error) {
    onProgress({ stage, state: 'failed' })
    const failure =
      error instanceof ProcessingError
        ? error
        : new ProcessingError('unexpected', UNEXPECTED_MESSAGE, { cause: error })
    failure.stage ??= stage
    throw failure
  }
}

function toFailure(error: unknown): FailedResult['failure'] {
  return error instanceof ProcessingError
    ? { kind: error.kind, message: error.message }
    : { kind: 'unexpected', message: UNEXPECTED_MESSAGE }
}

export function toJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

function toTimestampedText(segments: TranscriptSegment[]): string {
  return segments.map(({ start, text }) => `[${toClock(start)}] ${text}\n`).join('')
}

export async function writeAtomically(path: string, content: string): Promise<void> {
  const temporaryPath = `${path}.tmp`
  await writeFile(temporaryPath, content, 'utf8')
  await rename(temporaryPath, path)
}
