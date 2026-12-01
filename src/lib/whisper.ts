import { randomUUID } from 'node:crypto'
import { access, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { ProcessingError } from './errors.js'
import type { Transcribe, Transcript } from './process-video.js'
import { type RunCommand, runCommand } from './run-command.js'

export function createWhisperTranscriber(
  modelsDir: string,
  run: RunCommand = runCommand,
): Transcribe {
  return async (wavPath, model, language) => {
    const modelFile = `ggml-${model}.bin`
    await requireModelFile(join(modelsDir, modelFile))

    // Windows의 whisper-cli는 인자에 든 한글과 이모지 경로를 처리하지 못한다.
    // 모델 폴더를 cwd로 두고 WAV는 stdin으로 넣어, 인자를 모두 ASCII로 만든다.
    const outputName = `transcribe-${randomUUID()}`
    const outputPath = join(modelsDir, `${outputName}.json`)
    const args = ['-m', modelFile, '-f', '-', '-l', language ?? 'auto', '-oj', '-of', outputName]
    try {
      const { stderr } = await run('whisper-cli', args, { cwd: modelsDir, stdinPath: wavPath })
      return parseTranscript(await readOutput(outputPath, stderr))
    } catch (error) {
      throw toProcessingError(error)
    } finally {
      await rm(outputPath, { force: true })
    }
  }
}

async function requireModelFile(path: string): Promise<void> {
  try {
    await access(path)
  } catch (error) {
    throw new ProcessingError('tool-missing', `Whisper 모델 파일이 없습니다: ${path}`, {
      cause: error,
    })
  }
}

async function readOutput(path: string, stderr: string | undefined): Promise<string> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    // whisper-cli는 없는 언어 코드를 받아도 종료 코드 0으로 끝나고 출력 파일을 만들지 않는다.
    const unknownLanguage = /unknown language '([^']*)'/.exec(stderr ?? '')
    if (unknownLanguage) {
      throw new ProcessingError(
        'invalid-input',
        `whisper.cpp가 지원하지 않는 언어 코드입니다: ${unknownLanguage[1]}`,
        { cause: stderr },
      )
    }
    throw failed(stderr?.trim() || error)
  }
}

function parseTranscript(output: string): Transcript {
  const data: unknown = JSON.parse(output)
  const { result, transcription } = (data ?? {}) as { result?: unknown; transcription?: unknown }
  const language = (result as { language?: unknown } | undefined)?.language
  if (typeof language !== 'string' || !Array.isArray(transcription)) {
    throw failed('whisper.cpp 출력에 언어나 구간 목록이 없습니다.')
  }

  const segments = transcription.map((item: unknown) => {
    const { offsets, text } = (item ?? {}) as { offsets?: unknown; text?: unknown }
    const { from, to } = (offsets ?? {}) as { from?: unknown; to?: unknown }
    if (typeof from !== 'number' || typeof to !== 'number' || typeof text !== 'string') {
      throw failed('whisper.cpp 출력의 구간 형식이 다릅니다.')
    }
    return { start: from / 1000, end: to / 1000, text: text.trim() }
  })
  return { language, segments: segments.filter((segment) => segment.text !== '') }
}

function failed(cause: unknown): ProcessingError {
  return new ProcessingError(
    'transcription-failed',
    '전사에 실패했습니다. 자세한 내용은 에러 로그를 확인해 주세요.',
    { cause },
  )
}

function toProcessingError(error: unknown): ProcessingError {
  if (error instanceof ProcessingError) {
    return error
  }
  const failure = error as { code?: unknown; syscall?: unknown; stderr?: unknown }
  if (failure.code === 'ENOENT' && String(failure.syscall).startsWith('spawn')) {
    return new ProcessingError(
      'tool-missing',
      'whisper-cli를 찾을 수 없습니다. whisper.cpp를 설치하고 PATH에 등록해 주세요.',
      { cause: error },
    )
  }
  const stderr = typeof failure.stderr === 'string' ? failure.stderr.trim() : ''
  return failed(stderr || error)
}
