import { randomUUID } from 'node:crypto'
import { access, mkdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { type ExternalFailure, ProcessingError } from '../core/errors.js'
import type { WhisperModelName } from '../core/models.js'
import type { CheckModel, Transcribe, Transcript } from '../core/types.js'
import { type RunCommand, runCommand, toExternalFailure } from './run-command.js'

const MODEL_BASE_URL = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main'

/** --print-progress가 stderr에 내는 줄 */
const PROGRESS_LINE = /whisper_print_progress_callback: progress =\s*(\d+)%/

/** 진행 줄은 원인 추적에 쓸모가 없어 에러 로그에서 뺀다. */
function withoutProgress(stderr: string): string {
  return stderr
    .split('\n')
    .filter((line) => !PROGRESS_LINE.test(line))
    .join('\n')
    .trim()
}

export function createWhisperModelCheck(modelsDir: string): CheckModel {
  return async (model) => {
    const path = join(modelsDir, modelFileName(model))
    try {
      await access(path)
    } catch (error) {
      // 안내한 명령이 바로 저장할 수 있게 폴더를 만든다. Windows의 curl은 한글 경로의 폴더를 만들지 못한다.
      await mkdir(modelsDir, { recursive: true })
      throw new ProcessingError('tool-missing', `Whisper 모델 파일이 없습니다: ${path}`, {
        cause: error,
        missingModel: { name: model, path, url: `${MODEL_BASE_URL}/${modelFileName(model)}` },
      })
    }
  }
}

function modelFileName(model: WhisperModelName): string {
  return `ggml-${model}.bin`
}

export function createWhisperTranscriber(
  modelsDir: string,
  run: RunCommand = runCommand,
): Transcribe {
  const checkModel = createWhisperModelCheck(modelsDir)
  return async (wavPath, model, language, onProgress) => {
    const modelFile = modelFileName(model)
    await checkModel(model)

    // Windows의 whisper-cli는 인자에 든 한글과 이모지 경로를 처리하지 못한다.
    // 모델 폴더를 cwd로 두고 WAV는 stdin으로 넣어, 인자를 모두 ASCII로 만든다.
    const outputName = `transcribe-${randomUUID()}`
    const outputPath = join(modelsDir, `${outputName}.json`)
    const args = [
      '-m',
      modelFile,
      '-f',
      '-',
      '-l',
      language ?? 'auto',
      // 앞 구간의 문장을 다음 구간의 힌트로 넘기면, 한 번 잘못 들은 문장이 끝까지 반복될 수 있다.
      // 실제 영상(bxr03D8lyNc)에서 4분부터 끝까지 같은 문장이 512번 나왔고, 이 옵션으로 사라졌다.
      '--max-context',
      '0',
      '--print-progress',
      '-oj',
      '-of',
      outputName,
    ]
    // 실행은 성공했지만 결과를 쓸 수 없을 때도 외부 응답을 남긴다.
    let ran: ExternalFailure | undefined
    try {
      const { stderr } = await run('whisper-cli', args, {
        cwd: modelsDir,
        stdinPath: wavPath,
        onStderrLine: (line) => {
          const percent = PROGRESS_LINE.exec(line)?.[1]
          if (percent !== undefined) {
            onProgress?.({ percent: Math.min(100, Number(percent)) })
          }
        },
      })
      ran = { tool: 'whisper-cli', args, exitCode: 0, stderr: withoutProgress(stderr ?? '') }
      return parseTranscript(await readOutput(outputPath, ran))
    } catch (error) {
      const external = ran ?? toExternalFailure('whisper-cli', args, error)
      throw toProcessingError(error, { ...external, stderr: withoutProgress(external.stderr) })
    } finally {
      await rm(outputPath, { force: true })
    }
  }
}

async function readOutput(path: string, ran: ExternalFailure): Promise<string> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    // whisper-cli는 없는 언어 코드를 받아도 종료 코드 0으로 끝나고 출력 파일을 만들지 않는다.
    const unknownLanguage = /unknown language '([^']*)'/.exec(ran.stderr)
    if (unknownLanguage) {
      throw new ProcessingError(
        'invalid-input',
        `whisper.cpp가 지원하지 않는 언어 코드입니다: ${unknownLanguage[1]}`,
        { cause: ran.stderr, external: ran },
      )
    }
    throw failed(ran.stderr || error)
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

function failed(cause: unknown, external?: ExternalFailure): ProcessingError {
  return new ProcessingError(
    'transcription-failed',
    '전사에 실패했습니다. 자세한 내용은 에러 로그를 확인해 주세요.',
    { cause, external },
  )
}

function toProcessingError(error: unknown, external: ExternalFailure): ProcessingError {
  if (error instanceof ProcessingError) {
    // 출력 해석에서 던진 오류에는 외부 응답이 아직 없다.
    return error.external
      ? error
      : new ProcessingError(error.kind, error.message, { cause: error.cause, external })
  }
  const failure = error as { code?: unknown; syscall?: unknown }
  if (failure.code === 'ENOENT' && String(failure.syscall).startsWith('spawn')) {
    return new ProcessingError(
      'tool-missing',
      'whisper-cli를 찾을 수 없습니다. whisper.cpp를 설치하고 PATH에 등록해 주세요.',
      { cause: error, external },
    )
  }
  return failed(external.stderr || error, external)
}
