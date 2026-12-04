import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  createYtDlpAudioDownloader,
  createYtDlpVideoInfoFetcher,
  parseVideoLink,
  processVideo,
} from '../../../src/lib/index.js'

const id = parseVideoLink('https://youtu.be/Mfr8_YSO4U4')
const fixture = (name: string) =>
  readFile(new URL(`../../fixtures/${name}`, import.meta.url), 'utf8')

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

  // 저장해 둔 문구는 모두 실제 yt-dlp 2026.11.23이 해당 영상에 돌려준 것이다.
  it.each([
    ['members-only', 'members-only', '채널 회원 전용 영상입니다.'], // g6SUu9Kd6So
    ['removed-by-uploader', 'removed-by-uploader', '업로더가 삭제한 영상입니다.'], // GIE5IlnuQ2Y
    ['private', 'private', '비공개 영상입니다.'], // 3zwzT_uEOf4
    ['removed', 'removed-by-youtube', 'YouTube 정책 위반으로 삭제된 영상입니다.'], // 6SJNVb0GnPI
    ['age-restricted', 'age-restricted', '연령 제한 영상입니다.'], // Tq92D6wQ1mg
    ['unavailable', 'other', '볼 수 없는 영상입니다. 링크를 확인해 주세요.'], // 없는 ID
  ])('%s 원문은 %s 이유로 알리고 아무것도 만들지 않는다', async (name, reason, message) => {
    const stderr = await fixture(`${name}.stderr.txt`)
    const outputDir = await mkdtemp(join(tmpdir(), 'yt2script-unavailable-'))
    const unused = async (): Promise<never> => {
      throw new Error('조회에서 끝나야 합니다')
    }

    const processing = processVideo(
      { link: 'https://youtu.be/Mfr8_YSO4U4', whisperModel: 'small', outputDir },
      {
        checkModel: async () => {},
        fetchVideoInfo: failingWith({ code: 1, stderr }),
        downloadAudio: unused,
        convertToWav: unused,
        transcribe: unused,
        checkSummaryModel: unused,
        generate: unused,
        now: () => new Date(),
      },
    )

    await expect(processing).rejects.toMatchObject({
      kind: 'video-unavailable',
      reason,
      message,
      stage: 'fetch-video-info',
      external: { stderr: stderr.trim() },
    })
    expect(await readdir(outputDir)).toEqual([])
    await rm(outputDir, { recursive: true, force: true })
  })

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

  it.each([
    ['private', 'private'],
    ['subscriber_only', 'members-only'],
    ['premium_only', 'other'],
    ['needs_auth', 'other'],
  ])('조회에 성공해도 공개 범위가 %s 이면 %s 이유로 거절한다', async (availability, reason) => {
    const stdout = JSON.stringify({ title: '제한 영상', availability })

    await expect(printing(stdout)(id)).rejects.toMatchObject({ kind: 'video-unavailable', reason })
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

  it('진행 줄에서 비율과 받은 양을 알리고 저장 경로와 섞지 않는다', async () => {
    // 진행 줄의 형식은 실제 yt-dlp가 progress-template으로 낸 것이다.
    const lines = [
      'YT2SCRIPT 1024 38400078 NA',
      'YT2SCRIPT 19200039 38400078 NA',
      'YT2SCRIPT 500 NA 1000.5',
      'YT2SCRIPT 2000 NA 1000',
      'YT2SCRIPT 700 NA NA',
      'YT2SCRIPT NA NA NA',
      'audio.webm',
    ]
    const received: unknown[] = []
    const downloadAudio = createYtDlpAudioDownloader(async (_command, _args, options) => {
      for (const line of lines) {
        options?.onStdoutLine?.(line)
      }
      return { stdout: `${lines.join('\n')}\n` }
    })

    const path = await downloadAudio(id, 'video-folder', (progress) => received.push(progress))

    expect(path).toBe(resolve('video-folder', 'audio.webm'))
    expect(received).toEqual([
      { bytes: 1024, percent: 0 },
      { bytes: 19200039, percent: 50 },
      { bytes: 500, percent: 49 },
      { bytes: 2000, percent: 100 },
      { bytes: 700 },
    ])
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
