import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { createYtDlpVideoInfoFetcher, parseVideoLink } from '../src/lib/index.js'

const id = parseVideoLink('https://youtu.be/Mfr8_YSO4U4')
const fixture = (name: string) => readFile(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')

function failingWith(properties: { code?: string | number; stderr?: string }) {
  return createYtDlpVideoInfoFetcher(async () => {
    throw Object.assign(new Error('command failed'), properties)
  })
}

function printing(stdout: string) {
  return createYtDlpVideoInfoFetcher(async () => ({ stdout }))
}

describe('yt-dlp 출력 해석', () => {
  it('출력에서 한글 제목과 방송 상태를 읽는다', async () => {
    const fetchVideoInfo = printing(await fixture('video-info.json'))

    expect(await fetchVideoInfo(id)).toEqual({
      title: `클로드 코드 의 새 기능 Code Mode - 완전 이해 해보기`,
      liveStatus: 'not_live',
    })
  })

  it.each(['unavailable', 'age-restricted', 'removed'])(
    '%s 오류는 볼 수 없는 영상이다',
    async (name) => {
      const fetchVideoInfo = failingWith({ code: 1, stderr: await fixture(`${name}.stderr.txt`) })

      await expect(fetchVideoInfo(id)).rejects.toMatchObject({ kind: 'video-unavailable' })
    },
  )

  it('접근이 제한된 영상은 수집하지 않는다', async () => {
    const stdout = JSON.stringify({ title: '회원 전용 영상', availability: 'subscriber_only' })

    await expect(printing(stdout)(id)).rejects.toMatchObject({ kind: 'video-unavailable' })
  })

  it('yt-dlp가 설치되어 있지 않으면 진행할 수 없다', async () => {
    await expect(failingWith({ code: 'ENOENT' })(id)).rejects.toMatchObject({
      kind: 'tool-missing',
    })
  })

  it('모르는 오류는 볼 수 없는 영상으로 단정하지 않고 원본을 남긴다', async () => {
    const stderr = 'ERROR: 알 수 없는 오류가 발생했습니다.'

    await expect(failingWith({ code: 1, stderr })(id)).rejects.toMatchObject({
      kind: 'unexpected',
      cause: stderr,
    })
  })
})
