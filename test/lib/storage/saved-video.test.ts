import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  type Dependencies,
  listSavedVideos,
  processVideo,
  readSavedVideo,
} from '../../../src/lib/index.js'

let folder: string

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'yt2script-'))
})

afterEach(async () => {
  await rm(folder, { recursive: true, force: true })
})

const VIDEO = {
  id: 'jNQXAC9IVRw',
  title: '원래 제목: 50자에서 자르지 않은 것',
  url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw',
}
const SEGMENTS = [{ start: 0, end: 2.5, text: '첫 문장' }]

const transcript = (model: string) => ({
  source: 'whisper',
  model,
  language: 'ko',
  segments: SEGMENTS,
})

const result = (overrides: object = {}) => ({
  formatVersion: 1,
  video: VIDEO,
  processedAt: '2026-12-01T10:00:00+09:00',
  status: 'partial',
  ...overrides,
})

async function save(name: string, content: unknown) {
  const text = typeof content === 'string' ? content : JSON.stringify(content)
  await writeFile(join(folder, name), text)
}

describe('readSavedVideo', () => {
  it('저장 폴더에서 영상 정보와 대본을 읽는다', async () => {
    const dependencies: Dependencies = {
      checkModel: async () => {},
      fetchVideoInfo: async () => ({ title: VIDEO.title, liveStatus: 'not_live' }),
      downloadAudio: async (_id, target) => join(target, 'audio.webm'),
      convertToWav: async () => {},
      transcribe: async () => ({ language: 'ko', segments: SEGMENTS }),
      checkSummaryModel: async () => {},
      generate: async () => '',
      now: () => new Date(2026, 11, 1),
    }
    const { resultPath } = await processVideo(
      { link: VIDEO.url, whisperModel: 'large-v3', outputDir: folder },
      dependencies,
    )

    await expect(readSavedVideo(dirname(resultPath))).resolves.toEqual({
      folder: dirname(resultPath),
      video: VIDEO,
      transcripts: [{ ...transcript('large-v3'), processedAt: expect.any(String) }],
    })
  })

  it('Whisper 모델이 다른 대본을 모두 돌려준다', async () => {
    await save('transcript-large.json', transcript('large-v3'))
    await save('transcript-tiny.json', transcript('tiny'))
    await save('result-large.json', result())

    const saved = await readSavedVideo(folder)

    expect(saved.transcripts.map((item) => item.model)).toEqual(['tiny', 'large-v3'])
  })

  it('대본마다 같은 Whisper 모델 결과의 처리 일시를 붙인다', async () => {
    await save('transcript-large.json', transcript('large-v3'))
    await save('transcript-tiny.json', transcript('tiny'))
    await save('result-large-gemma4_12b.json', result({ processedAt: 'large 일시' }))
    await save('result-tiny.json', result({ processedAt: 'tiny 일시' }))

    const saved = await readSavedVideo(folder)

    expect(saved.transcripts.map((item) => item.processedAt)).toEqual(['tiny 일시', 'large 일시'])
  })

  it('읽을 수 없는 결과 JSON이 섞여 있으면 읽을 수 있는 것에서 영상 정보를 가져온다', async () => {
    await save('transcript-tiny.json', transcript('tiny'))
    await save('result-large.json', '{ 깨짐')
    await save('result-tiny.json', result())

    await expect(readSavedVideo(folder)).resolves.toMatchObject({ video: VIDEO })
  })

  it('폴더가 없으면 알린다', async () => {
    await expect(readSavedVideo(join(folder, '없는 폴더'))).rejects.toMatchObject({
      kind: 'invalid-input',
      message: expect.stringContaining('영상 폴더를 찾을 수 없습니다'),
    })
  })

  it('대본이 없으면 알린다', async () => {
    await save('result-large.json', result())

    await expect(readSavedVideo(folder)).rejects.toMatchObject({
      kind: 'invalid-input',
      message: expect.stringContaining('저장된 대본이 없습니다'),
    })
  })

  it('대본 파일이 깨졌으면 어느 파일인지 알린다', async () => {
    await save('transcript-tiny.json', { source: 'whisper' })
    await save('result-tiny.json', result())

    await expect(readSavedVideo(folder)).rejects.toMatchObject({
      kind: 'invalid-input',
      message: expect.stringContaining('transcript-tiny.json'),
    })
  })

  it.each([
    ['없으면', undefined, '결과 JSON(result-*.json)이 없습니다'],
    ['형식 버전이 다르면', result({ formatVersion: 2 }), '형식 버전'],
    ['모두 깨졌으면', '{ 깨짐', '결과 JSON을 읽을 수 없습니다'],
  ])('결과 JSON이 %s 알린다', async (_case, content, message) => {
    await save('transcript-tiny.json', transcript('tiny'))
    if (content !== undefined) {
      await save('result-tiny.json', content)
    }

    await expect(readSavedVideo(folder)).rejects.toMatchObject({
      kind: 'invalid-input',
      message: expect.stringContaining(message),
    })
  })
})

describe('listSavedVideos', () => {
  /** folder를 output으로 보고, 그 아래에 날짜와 영상 폴더를 만든다. */
  async function video(date: string, name: string, files: Record<string, unknown>) {
    const path = join(folder, date, name)
    await mkdir(path, { recursive: true })
    for (const [file, content] of Object.entries(files)) {
      await writeFile(join(path, file), JSON.stringify(content))
    }
    return path
  }

  const saved = (title: string, processedAt: string) => ({
    'transcript-large.json': transcript('large-v3'),
    'result-large.json': result({ video: { ...VIDEO, title }, processedAt }),
  })

  it('날짜와 영상을 최신부터 돌려준다', async () => {
    await video('20261130', 'old', saved('어제', '2026-11-30T09:00:00+09:00'))
    const early = await video('20261201', 'a', saved('아침', '2026-12-01T09:00:00+09:00'))
    const late = await video('20261201', 'b', {
      ...saved('저녁', '2026-12-01T21:00:00+09:00'),
      'transcript-tiny.json': transcript('tiny'),
      'summary-large-gemma4_12b.json': {},
    })

    const dates = await listSavedVideos(folder)

    expect(dates.map((item) => item.date)).toEqual(['20261201', '20261130'])
    expect(dates[0]?.videos).toEqual([
      { folder: late, title: '저녁', whisperModels: ['tiny', 'large-v3'], hasSummary: true },
      { folder: early, title: '아침', whisperModels: ['large-v3'], hasSummary: false },
    ])
  })

  it('요약을 다시 할 수 없는 폴더와 빈 날짜는 뺀다', async () => {
    await video('20261201', '결과 없음', { 'transcript-large.json': transcript('large-v3') })
    await video('20261201', '대본 없음', { 'result-large.json': result() })
    await video('20261201', '버전 다름', {
      'transcript-large.json': transcript('large-v3'),
      'result-large.json': result({ formatVersion: 2 }),
    })
    await video('메모', '날짜 아님', saved('제목', '2026-12-01T09:00:00+09:00'))
    await save('20261130', '폴더가 아닌 파일')

    await expect(listSavedVideos(folder)).resolves.toEqual([])
  })

  it('output 폴더가 없으면 빈 목록이다', async () => {
    await expect(listSavedVideos(join(folder, '없음'))).resolves.toEqual([])
  })
})
