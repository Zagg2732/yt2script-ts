import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  type Dependencies,
  ProcessingError,
  type ProcessRequest,
  processVideo,
  type VideoInfo,
} from '../../../src/lib/index.js'

let outputDir: string

beforeEach(async () => {
  outputDir = await mkdtemp(join(tmpdir(), 'yt2script-'))
})

afterEach(async () => {
  await rm(outputDir, { recursive: true, force: true })
})

const NOW = new Date(2026, 10, 30, 9, 5, 7)
const ID = 'jNQXAC9IVRw'
const SUMMARY = {
  oneLine: '한 줄',
  keyPoints: ['핵심'],
  details: [{ start: '00:00:00', content: '세부' }],
  terms: [{ term: '용어', description: '설명' }],
  watchPoints: [
    { audience: '대상', reason: '이유', scenes: [{ start: '01:02:05', description: '장면' }] },
  ],
  aiTech: ['Claude'],
  generalTech: [],
}
const ANSWER = JSON.stringify(SUMMARY)
const SUMMARY_OPTIONS = { model: 'gemma4:12b', contextLength: 4096, retries: 1 }

function downloading(content: string): Dependencies['downloadAudio'] {
  return async (_videoId, folder) => {
    const path = join(folder, 'audio.webm')
    await writeFile(path, content)
    return path
  }
}

function dependencies(info: Partial<VideoInfo> = {}): Dependencies {
  return {
    checkModel: async () => {},
    downloadAudio: downloading('audio'),
    convertToWav: async (_audioPath, wavPath) => writeFile(wavPath, 'wav'),
    transcribe: async () => ({
      language: 'ko',
      segments: [
        { start: 0, end: 2.5, text: '첫 문장' },
        { start: 3725.9, end: 3730, text: '한 시간 뒤 문장' },
      ],
    }),
    fetchVideoInfo: async () => ({ title: '유튜브 영상', liveStatus: 'not_live', ...info }),
    checkSummaryModel: async () => {},
    generate: async () => ANSWER,
    now: () => NOW,
  }
}

function request(overrides: Partial<ProcessRequest> = {}): ProcessRequest {
  return {
    link: `https://www.youtube.com/watch?v=${ID}`,
    whisperModel: 'small',
    outputDir,
    ...overrides,
  }
}

async function readResult(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, 'utf8'))
}

describe('processVideo', () => {
  it('날짜와 영상 폴더에 결과 JSON을 저장한다', async () => {
    const { result, resultPath } = await processVideo(request(), dependencies())

    expect(resultPath).toBe(join(outputDir, '20261130', `${ID}_유튜브_영상`, 'result-small.json'))
    expect(JSON.parse(await readFile(resultPath, 'utf8'))).toEqual(result)
    expect(result).toEqual({
      formatVersion: 1,
      status: 'success',
      video: { id: ID, title: '유튜브 영상', url: `https://www.youtube.com/watch?v=${ID}` },
      processedAt: expect.stringMatching(/^2026-11-30T09:05:07[+-]\d{2}:\d{2}$/),
      models: { whisper: 'small' },
      transcript: {
        source: 'whisper',
        model: 'small',
        language: 'ko',
        segments: [
          { start: 0, end: 2.5, text: '첫 문장' },
          { start: 3725.9, end: 3730, text: '한 시간 뒤 문장' },
        ],
      },
    })
    expect(await readdir(dirname(resultPath))).toEqual([
      'audio.webm',
      'result-small.json',
      'transcript-small.json',
      'transcript-small.txt',
    ])
  })

  it('다시 실행하면 음성도 새로 받는다', async () => {
    await processVideo(request(), { ...dependencies(), downloadAudio: downloading('first') })
    const { resultPath } = await processVideo(request(), {
      ...dependencies(),
      downloadAudio: downloading('second'),
    })

    expect(await readFile(join(dirname(resultPath), 'audio.webm'), 'utf8')).toBe('second')
  })

  it('내려받은 음성을 변환한 뒤 WAV는 지우고 원본은 남긴다', async () => {
    let converted: string | undefined
    const { resultPath } = await processVideo(request(), {
      ...dependencies(),
      convertToWav: async (audioPath, wavPath) => {
        converted = await readFile(audioPath, 'utf8')
        await writeFile(wavPath, 'wav')
      },
    })

    expect(converted).toBe('audio')
    expect(await readdir(dirname(resultPath))).toEqual([
      'audio.webm',
      'result-small.json',
      'transcript-small.json',
      'transcript-small.txt',
    ])
  })

  it('원본이 WAV여도 지우지 않는다', async () => {
    const { resultPath } = await processVideo(request(), {
      ...dependencies(),
      downloadAudio: async (_videoId, folder) => {
        const path = join(folder, 'audio.wav')
        await writeFile(path, 'original')
        return path
      },
    })

    expect(await readFile(join(dirname(resultPath), 'audio.wav'), 'utf8')).toBe('original')
  })

  it('변환에 실패하면 만들다 만 WAV를 지우고 실패로 기록한다', async () => {
    const { resultPath } = await processVideo(request(), dependencies())
    const failing: Dependencies = {
      ...dependencies(),
      convertToWav: async (_audioPath, wavPath) => {
        await writeFile(wavPath, 'partial')
        throw new Error('broken audio')
      },
    }

    await expect(processVideo(request(), failing)).rejects.toMatchObject({
      cause: { message: 'broken audio' },
    })

    expect(await readdir(dirname(resultPath))).not.toContain('transcription.wav')
    expect(await readResult(resultPath)).toMatchObject({ status: 'failed' })
  })

  it('음성을 내려받지 못하면 이전 성공 결과를 실패 기록으로 바꾼다', async () => {
    const { resultPath } = await processVideo(request(), dependencies())
    const failing: Dependencies = {
      ...dependencies(),
      downloadAudio: async () => {
        throw new Error('network down')
      },
    }

    await expect(processVideo(request(), failing)).rejects.toMatchObject({
      cause: { message: 'network down' },
    })

    expect(await readResult(resultPath)).toEqual({
      formatVersion: 1,
      status: 'failed',
      video: { id: ID, title: '유튜브 영상', url: `https://www.youtube.com/watch?v=${ID}` },
      processedAt: expect.stringContaining('2026-11-30T09:05:07'),
      models: { whisper: 'small' },
      failure: { kind: 'unexpected', message: '예상하지 못한 오류가 발생했습니다.' },
    })
  })

  it('저장 폴더가 없으면 만든다', async () => {
    const missing = join(outputDir, 'a', 'b')

    const { resultPath } = await processVideo(request({ outputDir: missing }), dependencies())

    expect(await readFile(resultPath, 'utf8')).toContain(ID)
  })

  it.each([
    ['tiny', 'tiny'],
    ['base', 'base'],
    ['small', 'small'],
    ['medium', 'medium'],
    ['large-v3', 'large'],
    ['large-v3-turbo', 'turbo'],
  ] as const)('모델 %s의 결과 파일 약어는 %s이다', async (whisperModel, abbreviation) => {
    const { resultPath } = await processVideo(request({ whisperModel }), dependencies())

    expect(resultPath.endsWith(`result-${abbreviation}.json`)).toBe(true)
  })

  it('제목의 금지 문자와 공백을 _로 바꾼다', async () => {
    const { resultPath } = await processVideo(
      request(),
      dependencies({ title: 'a<b>c:d"e/f\\g|h?i*j k\tl' }),
    )

    expect(dirname(resultPath)).toBe(join(outputDir, '20261130', `${ID}_a_b_c_d_e_f_g_h_i_j_k_l`))
  })

  it('제목을 50자에서 자르고 끝의 마침표를 지운다', async () => {
    const title = `${'가'.repeat(48)}..나다`

    const { resultPath } = await processVideo(request(), dependencies({ title }))

    expect(dirname(resultPath)).toBe(join(outputDir, '20261130', `${ID}_${'가'.repeat(48)}`))
  })

  it.each([
    `https://www.youtube.com/watch?v=${ID}&list=PL123&index=2`,
    `https://youtube.com/watch?v=${ID}`,
    `https://m.youtube.com/watch?v=${ID}`,
    `https://youtu.be/${ID}?si=abc`,
    `https://www.youtube.com/shorts/${ID}`,
    `https://www.youtube.com/live/${ID}`,
    `https://www.youtube.com/embed/${ID}`,
  ])('링크 %s 는 표준화된 링크로 변환된다', async (link) => {
    const { result } = await processVideo(request({ link }), dependencies())

    expect(result.video.url).toBe(`https://www.youtube.com/watch?v=${ID}`)
  })

  it.each([
    ['링크가 아닌 글', 'hello', /링크가 아닙니다/],
    ['다른 사이트', `https://example.com/watch?v=${ID}`, /링크가 아닙니다/],
    ['재생목록만 있는 링크', 'https://www.youtube.com/playlist?list=PL123', /재생목록/],
    ['v 없는 watch 링크', 'https://www.youtube.com/watch?list=PL123', /재생목록/],
    ['YouTube Music', `https://music.youtube.com/watch?v=${ID}`, /Music/],
    ['짧은 ID', 'https://youtu.be/abc', /영상 ID/],
  ])('잘못된 링크 %s 는 이유를 알리고 아무것도 만들지 않는다', async (_name, link, message) => {
    await expect(processVideo(request({ link }), dependencies())).rejects.toMatchObject({
      kind: 'invalid-input',
      message: expect.stringMatching(message),
    })
    expect(await readdir(outputDir)).toEqual([])
  })

  it.each(['is_live', 'is_upcoming', 'post_live'] as const)(
    '라이브 스트리밍 상태 %s 는 거절한다',
    async (liveStatus) => {
      await expect(processVideo(request(), dependencies({ liveStatus }))).rejects.toMatchObject({
        kind: 'live-stream',
      })
      expect(await readdir(outputDir)).toEqual([])
    },
  )

  it('끝난 라이브 스트리밍은 처리한다', async () => {
    const { result } = await processVideo(request(), dependencies({ liveStatus: 'was_live' }))

    expect(result.status).toBe('success')
  })

  it('같은 이름으로 다시 실행하면 새로 처리한다', async () => {
    await processVideo(request(), dependencies())
    const { resultPath } = await processVideo(request(), {
      ...dependencies(),
      now: () => new Date(2026, 10, 30, 23, 0, 0),
    })

    expect(await readFile(resultPath, 'utf8')).toContain('T23:00:00')
  })

  it('대본을 시각이 붙은 txt와 출처가 있는 json으로 저장한다', async () => {
    const { result, resultPath } = await processVideo(request(), dependencies())
    const folder = dirname(resultPath)

    expect(await readFile(join(folder, 'transcript-small.txt'), 'utf8')).toBe(
      '[00:00:00] 첫 문장\n[01:02:05] 한 시간 뒤 문장\n',
    )
    expect(JSON.parse(await readFile(join(folder, 'transcript-small.json'), 'utf8'))).toEqual(
      result.transcript,
    )
  })

  it('변환한 WAV를 요청한 모델로 전사한다', async () => {
    let received: string[] = []
    await processVideo(request({ whisperModel: 'large-v3' }), {
      ...dependencies(),
      transcribe: async (wavPath, model) => {
        received = [await readFile(wavPath, 'utf8'), model]
        return { language: 'ko', segments: [] }
      },
    })

    expect(received).toEqual(['wav', 'large-v3'])
  })

  it('모델이 다르면 대본과 결과 JSON이 따로 남고, 같으면 덮어쓴다', async () => {
    const saying = (text: string): Dependencies => ({
      ...dependencies(),
      transcribe: async () => ({ language: 'ko', segments: [{ start: 0, end: 1, text }] }),
    })

    await processVideo(request(), saying('처음'))
    await processVideo(request({ whisperModel: 'large-v3' }), saying('큰 모델'))
    const { resultPath } = await processVideo(request(), saying('다시'))
    const read = (name: string) => readFile(join(dirname(resultPath), name), 'utf8')

    expect(await read('transcript-small.txt')).toBe('[00:00:00] 다시\n')
    expect(await read('transcript-large.txt')).toBe('[00:00:00] 큰 모델\n')
    expect(await read('result-large.json')).toContain('큰 모델')
  })

  it('전사에 실패하면 WAV를 지우고 종류와 이유를 결과 JSON에 기록한다', async () => {
    const failing: Dependencies = {
      ...dependencies(),
      transcribe: async () => {
        throw new ProcessingError('transcription-failed', '전사에 실패했습니다.', {
          cause: 'CUDA out of memory',
        })
      },
    }

    await expect(processVideo(request(), failing)).rejects.toMatchObject({
      kind: 'transcription-failed',
    })

    const folder = join(outputDir, '20261130', `${ID}_유튜브_영상`)
    expect(await readdir(folder)).toEqual(['audio.webm', 'result-small.json'])
    expect(await readResult(join(folder, 'result-small.json'))).toMatchObject({
      status: 'failed',
      failure: { kind: 'transcription-failed', message: '전사에 실패했습니다.' },
    })
  })

  it('언어 코드 형식이 잘못되면 아무것도 만들지 않는다', async () => {
    await expect(
      processVideo(request({ language: '--help' }), dependencies()),
    ).rejects.toMatchObject({ kind: 'invalid-input' })

    expect(await readdir(outputDir)).toEqual([])
  })

  const boom = async (): Promise<never> => {
    throw new Error('boom')
  }

  it.each([
    ['fetch-video-info', { fetchVideoInfo: boom }],
    ['download-audio', { downloadAudio: boom }],
    ['convert-audio', { convertToWav: boom }],
    ['transcribe', { transcribe: boom }],
  ] as const)('%s 단계의 실패를 알 수 있게 알린다', async (stage, broken) => {
    await expect(processVideo(request(), { ...dependencies(), ...broken })).rejects.toMatchObject({
      stage,
      kind: 'unexpected',
      cause: { message: 'boom' },
    })
  })

  it('분류된 오류는 종류를 유지한 채 단계가 붙는다', async () => {
    await expect(
      processVideo(request(), dependencies({ liveStatus: 'is_live' })),
    ).rejects.toMatchObject({ kind: 'live-stream', stage: 'fetch-video-info' })
  })

  it('저장에 실패하면 저장 단계다', async () => {
    const { resultPath } = await processVideo(request(), dependencies())
    await mkdir(`${resultPath}.tmp`)

    await expect(processVideo(request(), dependencies())).rejects.toMatchObject({
      stage: 'save-result',
    })
  })

  it('모델이 없으면 영상 조회나 내려받기 전에 끝나고 아무것도 만들지 않는다', async () => {
    const called: string[] = []
    const processing = processVideo(request({ whisperModel: 'large-v3' }), {
      ...dependencies(),
      checkModel: async (model) => {
        throw new ProcessingError('tool-missing', `${model} 없음`)
      },
      fetchVideoInfo: async () => {
        called.push('fetch')
        return { title: 't', liveStatus: 'not_live' }
      },
    })

    await expect(processing).rejects.toMatchObject({
      kind: 'tool-missing',
      message: 'large-v3 없음',
      stage: 'check-model',
    })
    expect(called).toEqual([])
    expect(await readdir(outputDir)).toEqual([])
  })

  const summarized = () => request({ summary: SUMMARY_OPTIONS })
  const VIDEO_FOLDER = `${ID}_유튜브_영상`

  it('요약까지 요청하면 모델 이름이 붙은 요약 파일과 결과를 저장한다', async () => {
    const { result, resultPath } = await processVideo(summarized(), dependencies())
    const folder = dirname(resultPath)

    expect(resultPath).toBe(
      join(outputDir, '20261130', VIDEO_FOLDER, 'result-small-gemma4_12b.json'),
    )
    expect(await readdir(folder)).toEqual([
      'audio.webm',
      'result-small-gemma4_12b.json',
      'summary-small-gemma4_12b.json',
      'summary-small-gemma4_12b.txt',
      'transcript-small.json',
      'transcript-small.txt',
    ])
    expect(result).toMatchObject({
      status: 'success',
      models: { whisper: 'small', summary: 'gemma4:12b' },
      summary: { model: 'gemma4:12b', attempts: 1, oneLine: '한 줄', details: [{ start: 0 }] },
    })
    expect(await readResult(resultPath)).toEqual(result)
    expect(await readResult(join(folder, 'summary-small-gemma4_12b.json'))).toEqual(
      result.status === 'success' ? result.summary : undefined,
    )
    expect(await readFile(join(folder, 'summary-small-gemma4_12b.txt'), 'utf8')).toBe(
      `## 한 줄 요약
한 줄

## 핵심 내용
- 핵심

## 세부 정리
[00:00:00] 세부

## 주요 용어
- 용어: 설명

## 시청 포인트
- 대상: 이유
  [01:02:05] 장면

## AI 기술
Claude

## 일반 기술
없음
`,
    )
  })

  it('영상의 원래 제목과 대본을 지정한 모델에 보낸다', async () => {
    let received: { model: string; prompt: string; contextLength: number } | undefined
    await processVideo(summarized(), {
      ...dependencies({ title: '원래 제목: 100% / 공백' }),
      generate: async (given) => {
        received = given
        return ANSWER
      },
    })

    expect(received).toMatchObject({ model: 'gemma4:12b', contextLength: 4096 })
    expect(received?.prompt).toContain('원래 제목: 100% / 공백')
    expect(received?.prompt).toContain('[01:02:05] 한 시간 뒤 문장')
  })

  it('요약을 요청하지 않으면 LLM을 부르지 않는다', async () => {
    let called = false
    const { result, resultPath } = await processVideo(request(), {
      ...dependencies(),
      generate: async () => {
        called = true
        return ANSWER
      },
    })

    expect(called).toBe(false)
    expect(result.models).toEqual({ whisper: 'small' })
    expect(await readdir(dirname(resultPath))).not.toContain('summary-small.json')
  })

  it.each([
    ['형식이 끝내 맞지 않으면', async () => '형식 아님', 'summary-failed'],
    [
      'Ollama에 연결할 수 없으면',
      async () => {
        throw new ProcessingError('tool-missing', '연결 실패')
      },
      'tool-missing',
    ],
    [
      '예상 못한 오류가 나면',
      async (): Promise<string> => Promise.reject(new Error('x')),
      'unexpected',
    ],
  ])('요약 %s 대본을 남긴 일부 성공이다', async (_name, generate, kind) => {
    await processVideo(summarized(), dependencies())
    const outcome = await processVideo(summarized(), { ...dependencies(), generate })
    const folder = dirname(outcome.resultPath)

    expect(outcome.summaryError).toMatchObject({ kind, stage: 'summarize' })
    expect(await readResult(outcome.resultPath)).toMatchObject({
      status: 'partial',
      failure: { kind },
      transcript: { language: 'ko' },
    })
    // 이전에 성공한 요약이 이번 결과처럼 남지 않는다.
    expect(await readdir(folder)).toEqual([
      'audio.webm',
      'result-small-gemma4_12b.json',
      'transcript-small.json',
      'transcript-small.txt',
    ])
  })

  it('대본이 비면 LLM을 부르지 않고 일부 성공이다', async () => {
    let called = false
    const outcome = await processVideo(summarized(), {
      ...dependencies(),
      transcribe: async () => ({ language: 'ko', segments: [] }),
      generate: async () => {
        called = true
        return ANSWER
      },
    })

    expect(called).toBe(false)
    expect(outcome.result.status).toBe('partial')
  })

  it('요약 모델이 없으면 내려받기 전에 끝나고 아무것도 만들지 않는다', async () => {
    const asked: string[] = []
    await expect(
      processVideo(summarized(), {
        ...dependencies(),
        checkSummaryModel: async (model) => {
          asked.push(model)
          throw new ProcessingError('tool-missing', '요약 모델 없음')
        },
      }),
    ).rejects.toMatchObject({ stage: 'check-model', message: '요약 모델 없음' })

    expect(asked).toEqual(['gemma4:12b'])
    expect(await readdir(outputDir)).toEqual([])
  })

  it('전사에 실패하면 요약하지 않고 모델 이름이 붙은 결과에 실패를 남긴다', async () => {
    await expect(
      processVideo(summarized(), {
        ...dependencies(),
        transcribe: async () => {
          throw new Error('gpu lost')
        },
      }),
    ).rejects.toMatchObject({ stage: 'transcribe' })

    const path = join(outputDir, '20261130', VIDEO_FOLDER, 'result-small-gemma4_12b.json')
    expect(await readResult(path)).toMatchObject({ status: 'failed' })
  })

  const recording = () => {
    const events: string[] = []
    const record = ({ stage, state }: { stage: string; state: string }) => {
      // 시작과 끝만 본다. 저장 단계는 파일 묶음마다 반복되므로 뺀다.
      if (stage !== 'save-result' && state !== 'running') {
        events.push(`${stage}:${state}`)
      }
    }
    return { events, record }
  }

  it('단계의 시작과 끝을 순서대로 알린다', async () => {
    const { events, record } = recording()

    await processVideo(summarized(), dependencies(), record)

    expect(events).toEqual(
      [
        'check-model',
        'fetch-video-info',
        'download-audio',
        'convert-audio',
        'transcribe',
        'summarize',
      ].flatMap((stage) => [`${stage}:started`, `${stage}:done`]),
    )
  })

  it('실패한 단계를 알리고 뒤 단계는 시작하지 않는다', async () => {
    const { events, record } = recording()
    const failing: Dependencies = {
      ...dependencies(),
      downloadAudio: async () => {
        throw new Error('network down')
      },
    }

    await expect(processVideo(summarized(), failing, record)).rejects.toThrow()

    expect(events.slice(-2)).toEqual(['download-audio:started', 'download-audio:failed'])
  })

  it('내려받기의 진행을 그 단계의 알림으로 전한다', async () => {
    const running: unknown[] = []
    await processVideo(
      request(),
      {
        ...dependencies(),
        downloadAudio: async (videoId, folder, onProgress) => {
          onProgress?.({ percent: 40, bytes: 400 })
          return downloading('audio')(videoId, folder)
        },
      },
      (event) => {
        if (event.state === 'running') {
          running.push(event)
        }
      },
    )

    expect(running).toEqual([
      { stage: 'download-audio', state: 'running', percent: 40, bytes: 400 },
    ])
  })

  it('전사의 %와 요약의 시도, 재요청을 각 단계의 알림으로 전한다', async () => {
    const events: unknown[] = []
    const answers = ['형식 아님', ANSWER]
    await processVideo(
      summarized(),
      {
        ...dependencies(),
        transcribe: async (_wavPath, _model, _language, onProgress) => {
          onProgress?.({ percent: 30 })
          return { language: 'ko', segments: [{ start: 0, end: 1, text: '말' }] }
        },
        generate: async (given) => {
          given.onToken?.(3)
          return answers.shift() ?? ANSWER
        },
      },
      (event) => {
        if (event.state === 'running' || event.state === 'retry') {
          events.push(event)
        }
      },
    )

    expect(events).toEqual([
      { stage: 'transcribe', state: 'running', percent: 30 },
      { stage: 'summarize', state: 'running', attempt: 1, attempts: 2, tokens: 0 },
      { stage: 'summarize', state: 'running', attempt: 1, attempts: 2, tokens: 3 },
      {
        stage: 'summarize',
        state: 'retry',
        attempt: 1,
        attempts: 2,
        problems: ['답이 JSON이 아닙니다.'],
      },
      { stage: 'summarize', state: 'running', attempt: 2, attempts: 2, tokens: 0 },
      { stage: 'summarize', state: 'running', attempt: 2, attempts: 2, tokens: 3 },
    ])
  })

  it('요약을 요청하지 않으면 요약 단계가 없다', async () => {
    const { events, record } = recording()

    await processVideo(request(), dependencies(), record)

    expect(events.some((event) => event.startsWith('summarize'))).toBe(false)
  })

  it('새 결과를 쓰지 못하면 이전 결과 JSON도 남지 않는다', async () => {
    const { resultPath } = await processVideo(request(), dependencies())
    await mkdir(`${resultPath}.tmp`)
    await writeFile(join(`${resultPath}.tmp`, 'blocker'), '')

    await expect(processVideo(request(), dependencies())).rejects.toThrow()

    await expect(readFile(resultPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
