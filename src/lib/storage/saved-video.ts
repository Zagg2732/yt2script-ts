// run이 저장한 영상 폴더를 다시 읽는다. 대본은 transcript 파일에서, 영상 정보는 결과 JSON에서 가져온다.
import { readdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import { ProcessingError } from '../core/errors.js'
import { findWhisperModel, WHISPER_MODELS, type WhisperModelName } from '../core/models.js'
import type { TranscriptDocument } from '../core/types.js'

export interface SavedVideo {
  folder: string
  video: { id: string; title: string; url: string }
  transcripts: SavedTranscript[]
}

/** processedAt은 그 대본을 만든 run의 처리 일시 */
export type SavedTranscript = TranscriptDocument & { processedAt: string }

const TRANSCRIPT = z.object({
  source: z.literal('whisper'),
  model: z.enum(WHISPER_MODELS.map((model) => model.name)),
  language: z.string(),
  segments: z.array(z.object({ start: z.number(), end: z.number(), text: z.string() })),
})

const RESULT_NAME = /^result-.+\.json$/

const VERSIONED = z.object({ formatVersion: z.number() })
const RESULT = z.object({
  video: z.object({ id: z.string(), title: z.string(), url: z.string() }),
  processedAt: z.string(),
})
type Result = z.infer<typeof RESULT> & { name: string }

export interface SavedDate {
  /** 날짜 폴더 이름 YYYYMMDD */
  date: string
  videos: SavedVideoEntry[]
}

/** 목록에서 고를 때 보여주는 내용 */
export interface SavedVideoEntry {
  folder: string
  title: string
  whisperModels: WhisperModelName[]
  hasSummary: boolean
}

const DATE_NAME = /^\d{8}$/

/** outputDir에서 요약을 다시 할 수 있는 영상을 날짜별로, 최신부터 돌려준다. */
export async function listSavedVideos(outputDir: string): Promise<SavedDate[]> {
  const dates: SavedDate[] = []
  const names = (await subfolders(resolve(outputDir))).filter((name) => DATE_NAME.test(name))
  for (const date of names.sort().reverse()) {
    const dateFolder = resolve(outputDir, date)
    const found = []
    for (const name of await subfolders(dateFolder)) {
      const entry = await readEntry(join(dateFolder, name))
      if (entry) {
        found.push(entry)
      }
    }
    if (found.length > 0) {
      found.sort((a, b) => b.processedAt.localeCompare(a.processedAt))
      dates.push({ date, videos: found.map(({ processedAt, ...entry }) => entry) })
    }
  }
  return dates
}

async function subfolders(path: string): Promise<string[]> {
  try {
    const entries = await readdir(path, { withFileTypes: true })
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return []
    }
    throw error
  }
}

/** 대본이나 읽을 수 있는 결과 JSON이 없으면 undefined. 대본 내용은 고른 뒤에 읽는다. */
async function readEntry(
  folder: string,
): Promise<(SavedVideoEntry & { processedAt: string }) | undefined> {
  const names = await readdir(folder)
  const whisperModels = WHISPER_MODELS.filter(({ abbreviation }) =>
    names.includes(`transcript-${abbreviation}.json`),
  ).map((model) => model.name)
  if (whisperModels.length === 0) {
    return undefined
  }
  let results: Result[]
  try {
    results = await readResults(
      folder,
      names.filter((name) => RESULT_NAME.test(name)),
    )
  } catch (error) {
    if (error instanceof ProcessingError) {
      return undefined
    }
    throw error
  }
  const [latest] = results.sort((a, b) => b.processedAt.localeCompare(a.processedAt))
  return latest
    ? {
        folder,
        title: latest.video.title,
        whisperModels,
        hasSummary: names.some((name) => name.startsWith('summary-') && name.endsWith('.json')),
        processedAt: latest.processedAt,
      }
    : undefined
}

export async function readSavedVideo(path: string): Promise<SavedVideo> {
  const folder = resolve(path)
  let names: string[]
  try {
    names = await readdir(folder)
  } catch (error) {
    throw invalid(`영상 폴더를 찾을 수 없습니다: ${folder}`, error)
  }

  const transcripts: TranscriptDocument[] = []
  for (const { abbreviation } of WHISPER_MODELS) {
    const name = `transcript-${abbreviation}.json`
    if (names.includes(name)) {
      transcripts.push(await readTranscript(join(folder, name)))
    }
  }
  if (transcripts.length === 0) {
    throw invalid(`저장된 대본이 없습니다: ${folder}`)
  }

  const [first, ...rest] = await readResults(
    folder,
    names.filter((name) => RESULT_NAME.test(name)),
  )
  return {
    folder,
    video: first.video,
    transcripts: transcripts.map((transcript) => ({
      ...transcript,
      processedAt: processedAt(transcript.model, [first, ...rest]),
    })),
  }
}

/** 같은 Whisper 모델의 결과가 있으면 그 일시를, 없으면 아무 결과의 일시를 쓴다. */
function processedAt(model: WhisperModelName, results: [Result, ...Result[]]): string {
  const abbreviation = findWhisperModel(model)?.abbreviation
  const own = results.find(
    ({ name }) =>
      name === `result-${abbreviation}.json` || name.startsWith(`result-${abbreviation}-`),
  )
  return (own ?? results[0]).processedAt
}

async function readTranscript(path: string): Promise<TranscriptDocument> {
  try {
    return TRANSCRIPT.parse(await readJson(path))
  } catch (error) {
    throw invalid(`대본 파일을 읽을 수 없습니다: ${path}`, error)
  }
}

/** 읽을 수 있는 결과 JSON을 모두 돌려준다. 영상 정보는 어느 것에서나 같다. */
async function readResults(folder: string, names: string[]): Promise<[Result, ...Result[]]> {
  if (names.length === 0) {
    throw invalid(
      `영상 정보가 든 결과 JSON(result-*.json)이 없습니다. run을 다시 실행해 주세요: ${folder}`,
    )
  }
  const results: Result[] = []
  let otherVersion: number | undefined
  let cause: unknown
  for (const name of names.sort()) {
    try {
      const data = await readJson(join(folder, name))
      const { formatVersion } = VERSIONED.parse(data)
      if (formatVersion !== 1) {
        otherVersion = formatVersion
        continue
      }
      results.push({ name, ...RESULT.parse(data) })
    } catch (error) {
      cause = error
    }
  }
  const [first, ...rest] = results
  if (first) {
    return [first, ...rest]
  }
  if (otherVersion !== undefined) {
    throw invalid(`결과 JSON의 형식 버전(${otherVersion})이 달라 읽을 수 없습니다: ${folder}`)
  }
  throw invalid(`결과 JSON을 읽을 수 없습니다: ${folder}`, cause)
}

async function readJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, 'utf8'))
}

function invalid(message: string, cause?: unknown): ProcessingError {
  return new ProcessingError('invalid-input', message, { cause })
}
