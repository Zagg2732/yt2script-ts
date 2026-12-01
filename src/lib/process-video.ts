import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { ProcessingError } from './errors.js'
import { parseLanguage } from './language.js'
import { findWhisperModel, type WhisperModelName } from './models.js'
import { dateFolderName, folderName, localIsoString } from './output-names.js'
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

export interface Dependencies {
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

export interface ResultDocument {
  formatVersion: 1
  status: 'success' | 'partial' | 'failed'
  video: { id: string; title: string; url: string }
  processedAt: string
  models: { whisper: WhisperModelName }
  transcript: TranscriptDocument
}

export interface TranscriptDocument extends Transcript {
  source: 'whisper'
  model: WhisperModelName
}

export interface ProcessOutcome {
  result: ResultDocument
  resultPath: string
}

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

  const info = await dependencies.fetchVideoInfo(videoId)
  const rejection = REJECTED_LIVE_STATUS[info.liveStatus]
  if (rejection) {
    throw new ProcessingError('live-stream', rejection)
  }

  const folder = resolve(
    request.outputDir,
    dateFolderName(startedAt),
    folderName(videoId, info.title),
  )
  const resultPath = join(folder, `result-${model.abbreviation}.json`)
  await mkdir(folder, { recursive: true })
  await rm(resultPath, { force: true })
  const audioPath = await dependencies.downloadAudio(videoId, folder)
  // 원본이 audio.wav여도 덮어쓰거나 지우지 않도록 다른 이름을 쓴다.
  const wavPath = join(folder, 'transcription.wav')
  let transcript: TranscriptDocument
  try {
    await dependencies.convertToWav(audioPath, wavPath)
    const transcribed = await dependencies.transcribe(wavPath, model.name, language)
    transcript = { source: 'whisper', model: model.name, ...transcribed }
  } finally {
    await rm(wavPath, { force: true })
  }

  const transcriptPath = join(folder, `transcript-${model.abbreviation}`)
  await writeAtomically(`${transcriptPath}.json`, toJson(transcript))
  await writeAtomically(`${transcriptPath}.txt`, toTimestampedText(transcript.segments))

  // 결과 JSON은 완료 표시이므로 다른 파일을 모두 쓴 뒤 마지막에 저장한다.
  const result: ResultDocument = {
    formatVersion: 1,
    status: 'success',
    video: { id: videoId, title: info.title, url: videoUrl(videoId) },
    processedAt: localIsoString(startedAt),
    models: { whisper: model.name },
    transcript,
  }
  await writeAtomically(resultPath, toJson(result))

  return { result, resultPath }
}

function toJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

function toTimestampedText(segments: TranscriptSegment[]): string {
  return segments.map(({ start, text }) => `[${toClock(start)}] ${text}\n`).join('')
}

function toClock(seconds: number): string {
  const whole = Math.floor(seconds)
  return [Math.floor(whole / 3600), Math.floor(whole / 60) % 60, whole % 60]
    .map((part) => String(part).padStart(2, '0'))
    .join(':')
}

async function writeAtomically(path: string, content: string): Promise<void> {
  const temporaryPath = `${path}.tmp`
  await writeFile(temporaryPath, content, 'utf8')
  await rename(temporaryPath, path)
}
