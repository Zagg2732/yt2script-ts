import { copyFile, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  createWhisperModelCheck,
  createWhisperTranscriber,
  type RunCommand,
} from '../../../src/lib/index.js'

const SAMPLE = fileURLToPath(new URL('../../fixtures/whisper-output.json', import.meta.url))
const WAV = join('영상 폴더 💀', 'transcription.wav')

let modelsDir: string

beforeEach(async () => {
  modelsDir = await mkdtemp(join(tmpdir(), 'yt2script-models-'))
  await writeFile(join(modelsDir, 'ggml-large-v3.bin'), 'model')
})

afterEach(async () => {
  await rm(modelsDir, { recursive: true, force: true })
})

/** whisper-cli처럼 -of로 받은 이름의 JSON을 cwd에 만든다. */
function producing(write: (path: string) => Promise<void>): RunCommand {
  return async (_command, args, options) => {
    await write(join(options?.cwd ?? '', `${args[args.indexOf('-of') + 1]}.json`))
    return { stdout: '', stderr: '' }
  }
}

function failingWith(properties: Record<string, unknown>): RunCommand {
  return async () => {
    throw Object.assign(new Error('command failed'), properties)
  }
}

describe('whisper.cpp 전사', () => {
  it('실제 출력에서 언어와 초 단위 구간을 읽는다', async () => {
    const transcribe = createWhisperTranscriber(
      modelsDir,
      producing((path) => copyFile(SAMPLE, path)),
    )

    const transcript = await transcribe(WAV, 'large-v3')

    expect(transcript.language).toBe('ko')
    expect(transcript.segments).toHaveLength(4)
    expect(transcript.segments[1]).toEqual({
      start: 2.86,
      end: 6.1,
      text: '점심에는 김치찌개를 먹었습니다.',
    })
  })

  it('한글 경로를 인자에 넣지 않고 WAV는 stdin으로 넘긴다', async () => {
    let received: { args: string[]; cwd?: string; stdinPath?: string } | undefined
    const run = producing((path) => copyFile(SAMPLE, path))
    const transcribe = createWhisperTranscriber(modelsDir, async (command, args, options) => {
      received = { args, ...options }
      return run(command, args, options)
    })

    await transcribe(WAV, 'large-v3')

    expect(received?.args.every((arg) => /^[ -~]+$/.test(arg))).toBe(true)
    expect(received?.args).toEqual(expect.arrayContaining(['ggml-large-v3.bin', '-', 'auto']))
    expect(received?.cwd).toBe(modelsDir)
    expect(received?.stdinPath).toBe(WAV)
  })

  it('지정한 언어를 whisper.cpp에 넘긴다', async () => {
    let args: string[] = []
    const run = producing((path) => copyFile(SAMPLE, path))
    const transcribe = createWhisperTranscriber(modelsDir, async (command, given, options) => {
      args = given
      return run(command, given, options)
    })

    await transcribe(WAV, 'large-v3', 'en')

    expect(args.join(' ')).toContain('-l en')
  })

  it('앞 구간의 문장을 다음 구간에 넘기지 않아 같은 문장이 끝없이 반복되지 않게 한다', async () => {
    let args: string[] = []
    const run = producing((path) => copyFile(SAMPLE, path))
    const transcribe = createWhisperTranscriber(modelsDir, async (command, given, options) => {
      args = given
      return run(command, given, options)
    })

    await transcribe(WAV, 'large-v3')

    expect(args.join(' ')).toContain('--max-context 0')
  })

  // 진행 줄의 형식은 실제 whisper-cli --print-progress의 출력이다.
  const PROGRESS = [
    'whisper_print_progress_callback: progress =  10%',
    'whisper_print_progress_callback: progress = 100%',
  ]

  it('진행 줄에서 %를 알린다', async () => {
    const percents: unknown[] = []
    let args: string[] = []
    const run = producing((path) => copyFile(SAMPLE, path))
    const transcribe = createWhisperTranscriber(modelsDir, async (command, given, options) => {
      args = given
      for (const line of ['main: processing', ...PROGRESS]) {
        options?.onStderrLine?.(line)
      }
      return run(command, given, options)
    })

    await transcribe(WAV, 'large-v3', undefined, (progress) => percents.push(progress))

    expect(args).toContain('--print-progress')
    expect(percents).toEqual([{ percent: 10 }, { percent: 100 }])
  })

  it('실패했을 때 남기는 원문에서는 진행 줄을 뺀다', async () => {
    const stderr = ['loading model', ...PROGRESS, 'CUDA out of memory'].join('\n')
    const transcribe = createWhisperTranscriber(modelsDir, failingWith({ code: 1, stderr }))

    await expect(transcribe(WAV, 'large-v3')).rejects.toMatchObject({
      external: { stderr: 'loading model\nCUDA out of memory' },
    })
  })

  it('whisper.cpp가 모르는 언어 코드는 잘못된 입력이다', async () => {
    const transcribe = createWhisperTranscriber(modelsDir, async () => ({
      stdout: '',
      stderr: "whisper_lang_id: unknown language 'xx'\nerror: unknown language 'xx'",
    }))

    await expect(transcribe(WAV, 'large-v3', 'xx')).rejects.toMatchObject({
      kind: 'invalid-input',
      message: expect.stringContaining('xx'),
    })
  })

  it('임시 출력 파일을 남기지 않는다', async () => {
    const transcribe = createWhisperTranscriber(
      modelsDir,
      producing((path) => copyFile(SAMPLE, path)),
    )

    await transcribe(WAV, 'large-v3')

    expect(await readdir(modelsDir)).toEqual(['ggml-large-v3.bin'])
  })

  it('모델 파일이 없으면 실행하지 않고 파일 위치를 알린다', async () => {
    const transcribe = createWhisperTranscriber(modelsDir, async () => {
      throw new Error('실행하면 안 됩니다')
    })

    await expect(transcribe(WAV, 'small')).rejects.toMatchObject({
      kind: 'tool-missing',
      message: expect.stringContaining(join(modelsDir, 'ggml-small.bin')),
    })
  })

  it('모델 확인은 파일이 있으면 통과하고 없으면 도구 없음이다', async () => {
    const checkModel = createWhisperModelCheck(modelsDir)

    await expect(checkModel('large-v3')).resolves.toBeUndefined()
    await expect(checkModel('tiny')).rejects.toMatchObject({ kind: 'tool-missing' })
  })

  it('모델이 없으면 받을 위치와 주소를 알리고 models 폴더를 만든다', async () => {
    const missingDir = join(modelsDir, '새 저장소', 'models')

    await expect(createWhisperModelCheck(missingDir)('large-v3-turbo')).rejects.toMatchObject({
      missingModel: {
        name: 'large-v3-turbo',
        path: join(missingDir, 'ggml-large-v3-turbo.bin'),
        url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin',
      },
    })

    expect(await readdir(missingDir)).toEqual([])
  })

  it('whisper-cli가 없으면 도구 없음이다', async () => {
    const transcribe = createWhisperTranscriber(
      modelsDir,
      failingWith({ code: 'ENOENT', syscall: 'spawn whisper-cli' }),
    )

    await expect(transcribe(WAV, 'large-v3')).rejects.toMatchObject({ kind: 'tool-missing' })
  })

  it('입력 WAV가 없는 것은 도구 없음이 아니라 전사 실패다', async () => {
    const transcribe = createWhisperTranscriber(
      modelsDir,
      failingWith({ code: 'ENOENT', syscall: 'open' }),
    )

    await expect(transcribe(WAV, 'large-v3')).rejects.toMatchObject({
      kind: 'transcription-failed',
    })
  })

  it('비정상 종료하면 원본 메시지를 남기고 만들다 만 출력을 지운다', async () => {
    const transcribe = createWhisperTranscriber(modelsDir, async (_command, args, options) => {
      await writeFile(join(options?.cwd ?? '', `${args[args.indexOf('-of') + 1]}.json`), '{')
      throw Object.assign(new Error('crash'), { code: 3221226505, stderr: 'CUDA out of memory' })
    })

    await expect(transcribe(WAV, 'large-v3')).rejects.toMatchObject({
      kind: 'transcription-failed',
      external: { tool: 'whisper-cli', exitCode: 3221226505, stderr: 'CUDA out of memory' },
    })
    expect(await readdir(modelsDir)).toEqual(['ggml-large-v3.bin'])
  })

  it('실행은 성공했지만 출력을 해석하지 못해도 whisper.cpp의 응답을 남긴다', async () => {
    const run = producing((path) => writeFile(path, '{}'))
    const transcribe = createWhisperTranscriber(modelsDir, async (command, args, options) => ({
      ...(await run(command, args, options)),
      stderr: 'whisper log',
    }))

    await expect(transcribe(WAV, 'large-v3')).rejects.toMatchObject({
      external: { tool: 'whisper-cli', exitCode: 0, stderr: 'whisper log' },
    })
  })

  it.each([
    ['출력 파일이 없으면', producing(async () => {})],
    ['출력이 JSON이 아니면', producing((path) => writeFile(path, 'not json'))],
    ['구간 목록이 없으면', producing((path) => writeFile(path, '{"result":{"language":"ko"}}'))],
  ])('%s 전사 실패다', async (_name, run) => {
    const transcribe = createWhisperTranscriber(modelsDir, run)

    await expect(transcribe(WAV, 'large-v3')).rejects.toMatchObject({
      kind: 'transcription-failed',
    })
  })
})
