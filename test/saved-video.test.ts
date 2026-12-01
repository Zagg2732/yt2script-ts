import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type Dependencies, processVideo, readSavedVideo } from '../src/lib/index.js'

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
