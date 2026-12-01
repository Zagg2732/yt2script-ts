// run이 저장한 영상 폴더를 다시 읽는다. 대본은 transcript 파일에서, 영상 정보는 결과 JSON에서 가져온다.
import { readdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import { ProcessingError } from './errors.js'
import { WHISPER_MODELS } from './models.js'
import type { TranscriptDocument } from './process-video.js'

export interface SavedVideo {
  folder: string
  video: { id: string; title: string; url: string }
  transcripts: TranscriptDocument[]
}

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
})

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

  const video = await readVideo(
    folder,
    names.filter((name) => RESULT_NAME.test(name)),
  )
  return { folder, video, transcripts }
}

async function readTranscript(path: string): Promise<TranscriptDocument> {
  try {
    return TRANSCRIPT.parse(await readJson(path))
  } catch (error) {
    throw invalid(`대본 파일을 읽을 수 없습니다: ${path}`, error)
  }
}

/** 영상 정보는 어느 결과 JSON에서나 같으므로, 읽을 수 있는 것 하나면 된다. */
async function readVideo(folder: string, names: string[]): Promise<SavedVideo['video']> {
  if (names.length === 0) {
    throw invalid(
      `영상 정보가 든 결과 JSON(result-*.json)이 없습니다. run을 다시 실행해 주세요: ${folder}`,
    )
  }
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
      return RESULT.parse(data).video
    } catch (error) {
      cause = error
    }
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
