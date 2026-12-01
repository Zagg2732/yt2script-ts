import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  createYtDlpAudioDownloader,
  createYtDlpVideoInfoFetcher,
  parseVideoLink,
} from '../src/lib/index.js'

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

  it.each(['unavailable', 'age-restricted', 'removed', 'members-only'])(
    '%s 오류는 볼 수 없는 영상이다',
    async (name) => {
      const fetchVideoInfo = failingWith({ code: 1, stderr: await fixture(`${name}.stderr.txt`) })

      await expect(fetchVideoInfo(id)).rejects.toMatchObject({ kind: 'video-unavailable' })
    },
  )

  it('우리가 분류해도 yt-dlp가 돌려준 내용을 그대로 담는다', async () => {
    const stderr = await fixture('members-only.stderr.txt')

    await expect(failingWith({ code: 1, stderr })(id)).rejects.toMatchObject({
      kind: 'video-unavailable',
      external: {
        tool: 'yt-dlp',
        exitCode: 1,
        stderr: stderr.trim(),
        args: expect.arrayContaining(['--dump-single-json']),
      },
    })
  })

  it('접근이 제한된 영상은 수집하지 않는다', async () => {
    const stdout = JSON.stringify({ title: '회원 전용 영상', availability: 'subscriber_only' })

    await expect(printing(stdout)(id)).rejects.toMatchObject({ kind: 'video-unavailable' })
  })

  it('yt-dlp가 설치되어 있지 않으면 진행할 수 없다', async () => {
    await expect(failingWith({ code: 'ENOENT' })(id)).rejects.toMatchObject({
      kind: 'tool-missing',
    })
  })

  it('경고 문구로는 분류하지 않고, 경고도 원문에 남긴다', async () => {
    const stderr = [
      'WARNING: [youtube] Some formats have been skipped. The player client has been removed.',
      'WARNING: [youtube] Premieres in the manifest could not be parsed',
      'ERROR: unable to download video data: HTTP Error 403: Forbidden',
    ].join('\n')

    await expect(failingWith({ code: 1, stderr })(id)).rejects.toMatchObject({
      kind: 'unexpected',
      external: { stderr },
    })
  })

  it('경고가 섞여 있어도 오류 줄로 분류한다', async () => {
    const stderr = `WARNING: something\n${await fixture('members-only.stderr.txt')}`

    await expect(failingWith({ code: 1, stderr })(id)).rejects.toMatchObject({
      kind: 'video-unavailable',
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

describe('yt-dlp 음성 내려받기', () => {
  it('영상 폴더에서 실행하고 내려받은 파일 경로를 돌려준다', async () => {
    let ranIn: string | undefined
    const downloadAudio = createYtDlpAudioDownloader(async (_command, _args, options) => {
      ranIn = options?.cwd
      return { stdout: 'audio.webm\n' }
    })

    expect(await downloadAudio(id, 'video-folder')).toBe(resolve('video-folder', 'audio.webm'))
    expect(ranIn).toBe('video-folder')
  })

  it('받은 파일을 알 수 없으면 실패한다', async () => {
    const downloadAudio = createYtDlpAudioDownloader(async () => ({ stdout: '\n' }))

    await expect(downloadAudio(id, 'video-folder')).rejects.toMatchObject({ kind: 'unexpected' })
  })

  it('내려받기 오류도 종류를 구분한다', async () => {
    const downloadAudio = createYtDlpAudioDownloader(async () => {
      throw Object.assign(new Error('command failed'), { code: 'ENOENT' })
    })

    await expect(downloadAudio(id, 'video-folder')).rejects.toMatchObject({ kind: 'tool-missing' })
  })
})
