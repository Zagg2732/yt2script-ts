import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { type FailureKind, ProcessingError, type Stage } from './errors.js'
import { parseLanguage } from './language.js'
import { findWhisperModel, type WhisperModelName } from './models.js'
import { dateFolderName, folderName, localIsoString, toClock } from './output-names.js'
import { parseVideoLink, type VideoId, videoUrl } from './video-link.js'

export type LiveStatus = 'not_live' | 'was_live' | 'is_live' | 'is_upcoming' | 'post_live'

export interface VideoInfo {
  title: string
  liveStatus: LiveStatus
}

export type FetchVideoInfo = (videoId: VideoId) => Promise<VideoInfo>

/** 원본 음성을 folder에 새로 내려받고 그 파일 경로를 돌려준다. */
export type DownloadAudio = (videoId: VideoId, folder: string) => Promise<string>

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
) => Promise<Transcript>

/** 모델을 쓸 수 없으면 ProcessingError를 던진다. */
export type CheckModel = (model: WhisperModelName) => Promise<void>

export interface GenerateRequest {
  model: string
  prompt: string
  /** 답이 따라야 하는 JSON schema */
  schema: object
  contextLength: number
}

/** LLM에 한 번 요청하고 답 글자를 돌려준다. */
export type GenerateAnswer = (request: GenerateRequest) => Promise<string>

export interface Dependencies {
  checkModel: CheckModel
  fetchVideoInfo: FetchVideoInfo
  downloadAudio: DownloadAudio
  convertToWav: ConvertToWav
  transcribe: Transcribe
  now: () => Date
}

export interface ProcessRequest {
  link: string
  whisperModel: WhisperModelName
  outputDir: string
  /** 언어 코드. 없으면 자동 감지한다. */
  language?: string | undefined
}

interface ResultHeader {
  formatVersion: 1
  video: { id: string; title: string; url: string }
  processedAt: string
  models: { whisper: WhisperModelName }
}

export interface SuccessResult extends ResultHeader {
  status: 'success'
  transcript: TranscriptDocument
}

export interface FailedResult extends ResultHeader {
  status: 'failed'
  failure: { kind: FailureKind; message: string }
}

export type ResultDocument = SuccessResult | FailedResult

export interface TranscriptDocument extends Transcript {
  source: 'whisper'
  model: WhisperModelName
}

/** 성공했을 때의 결과. 실패하면 결과 JSON에 기록한 뒤 오류를 던진다. */
export interface ProcessOutcome {
  result: SuccessResult
  resultPath: string
}

const UNEXPECTED_MESSAGE = '예상하지 못한 오류가 발생했습니다.'

const REJECTED_LIVE_STATUS: Partial<Record<LiveStatus, string>> = {
  is_live: '진행 중인 생방송은 처리할 수 없습니다. 방송이 끝난 뒤에 다시 실행해 주세요.',
  is_upcoming: '아직 시작하지 않은 생방송이나 최초 공개 영상은 처리할 수 없습니다.',
  post_live: '방금 끝난 생방송은 YouTube가 처리 중입니다. 잠시 뒤에 다시 실행해 주세요.',
}

export async function processVideo(
  request: ProcessRequest,
  dependencies: Dependencies,
): Promise<ProcessOutcome> {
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

  await inStage('check-model', () => dependencies.checkModel(model.name))

  const info = await inStage('fetch-video-info', async () => {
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
  const resultPath = join(folder, `result-${model.abbreviation}.json`)
  await inStage('save-result', async () => {
    await mkdir(folder, { recursive: true })
    await rm(resultPath, { force: true })
  })

  const header: ResultHeader = {
    formatVersion: 1,
    video: { id: videoId, title: info.title, url: videoUrl(videoId) },
    processedAt: localIsoString(startedAt),
    models: { whisper: model.name },
  }
  try {
    const transcript = await createTranscript(videoId, folder, model.name, language, dependencies)
    return await inStage('save-result', async () => {
      const transcriptPath = join(folder, `transcript-${model.abbreviation}`)
      await writeAtomically(`${transcriptPath}.json`, toJson(transcript))
      await writeAtomically(`${transcriptPath}.txt`, toTimestampedText(transcript.segments))

      // 결과 JSON은 처리가 끝났다는 표시이므로 다른 파일을 모두 쓴 뒤 마지막에 저장한다.
      const result: SuccessResult = { ...header, status: 'success', transcript }
      await writeAtomically(resultPath, toJson(result))
      return { result, resultPath }
    })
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
): Promise<TranscriptDocument> {
  const audioPath = await inStage('download-audio', () =>
    dependencies.downloadAudio(videoId, folder),
  )
  // 원본이 audio.wav여도 덮어쓰거나 지우지 않도록 다른 이름을 쓴다.
  const wavPath = join(folder, 'transcription.wav')
  try {
    await inStage('convert-audio', () => dependencies.convertToWav(audioPath, wavPath))
    const transcribed = await inStage('transcribe', () =>
      dependencies.transcribe(wavPath, model, language),
    )
    return { source: 'whisper', model, ...transcribed }
  } finally {
    await rm(wavPath, { force: true })
  }
}

/** 실패에 단계를 붙인다. 우리가 분류하지 않은 오류는 원인을 보존해 감싼다. */
async function inStage<T>(stage: Stage, work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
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

function toJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

function toTimestampedText(segments: TranscriptSegment[]): string {
  return segments.map(({ start, text }) => `[${toClock(start)}] ${text}\n`).join('')
}

async function writeAtomically(path: string, content: string): Promise<void> {
  const temporaryPath = `${path}.tmp`
  await writeFile(temporaryPath, content, 'utf8')
  await rename(temporaryPath, path)
}
