import { execFile } from 'node:child_process'
import { resolve } from 'node:path'
import { promisify } from 'node:util'
import { ProcessingError } from './errors.js'
import type { DownloadAudio, FetchVideoInfo, LiveStatus, VideoInfo } from './process-video.js'
import { videoUrl } from './video-link.js'

export type RunCommand = (
  command: string,
  args: string[],
  options?: { cwd: string },
) => Promise<{ stdout: string }>

const execFileAsync = promisify(execFile)
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024

const runCommand: RunCommand = (command, args, options) =>
  execFileAsync(command, args, {
    ...options,
    encoding: 'utf8',
    maxBuffer: MAX_OUTPUT_BYTES,
    windowsHide: true,
  })

const LIVE_STATUSES: readonly LiveStatus[] = [
  'not_live',
  'was_live',
  'is_live',
  'is_upcoming',
  'post_live',
]
const RESTRICTED_AVAILABILITY = new Set([
  'private',
  'premium_only',
  'subscriber_only',
  'needs_auth',
])

const UNAVAILABLE_MESSAGES = [
  /video unavailable/i,
  /this video is unavailable/i,
  /this video is not available/i,
  /private video/i,
  /video is private/i,
  /has been removed/i,
  /sign in to confirm your age/i,
  /members[- ]only/i,
  /join this channel to get access/i,
]
const UPCOMING_MESSAGES = [/live event will begin/i, /premieres in/i]

const COMMON_ARGS = [
  '--ignore-config',
  '--no-playlist',
  '--no-warnings',
  '--encoding',
  'utf-8',
  '--js-runtimes',
  `node:${process.execPath}`,
]

const UNAVAILABLE =
  '볼 수 없는 영상입니다. 삭제, 비공개, 연령 제한, 회원 전용, 지역 제한 영상은 처리할 수 없습니다.'

export function createYtDlpVideoInfoFetcher(run: RunCommand = runCommand): FetchVideoInfo {
  return async (videoId) => {
    const args = [...COMMON_ARGS, '--dump-single-json', videoUrl(videoId)]
    let stdout: string
    try {
      ;({ stdout } = await run('yt-dlp', args))
    } catch (error) {
      throw toProcessingError(error, '영상 정보를 가져오지 못했습니다.')
    }
    return parseVideoInfo(stdout)
  }
}

export function createYtDlpAudioDownloader(run: RunCommand = runCommand): DownloadAudio {
  return async (videoId, folder) => {
    // 폴더 이름의 제목에 든 %가 템플릿으로 해석되지 않도록, cwd를 쓰고 파일 이름만 넘긴다.
    const args = [
      ...COMMON_ARGS,
      '--format',
      'bestaudio/best',
      '--force-overwrites',
      '--no-continue',
      '--output',
      'audio.%(ext)s',
      '--print',
      'after_move:filepath',
      videoUrl(videoId),
    ]
    let stdout: string
    try {
      ;({ stdout } = await run('yt-dlp', args, { cwd: folder }))
    } catch (error) {
      throw toProcessingError(error, '음성을 내려받지 못했습니다.')
    }
    const savedPath = stdout.trim()
    if (!savedPath) {
      throw new ProcessingError('unexpected', 'yt-dlp가 내려받은 음성 파일을 알려주지 않았습니다.')
    }
    return resolve(folder, savedPath)
  }
}

function parseVideoInfo(stdout: string): VideoInfo {
  let data: unknown
  try {
    data = JSON.parse(stdout)
  } catch (error) {
    throw new ProcessingError('unexpected', 'yt-dlp의 출력을 읽을 수 없습니다.', { cause: error })
  }
  if (
    typeof data !== 'object' ||
    data === null ||
    !('title' in data) ||
    typeof data.title !== 'string'
  ) {
    throw new ProcessingError('unexpected', 'yt-dlp의 출력에 영상 제목이 없습니다.')
  }
  if ('availability' in data && RESTRICTED_AVAILABILITY.has(String(data.availability))) {
    throw new ProcessingError('video-unavailable', UNAVAILABLE)
  }
  const reported = 'live_status' in data ? data.live_status : undefined
  const liveStatus = LIVE_STATUSES.find((status) => status === reported) ?? 'not_live'
  return { title: data.title, liveStatus }
}

function toProcessingError(error: unknown, fallbackMessage: string): ProcessingError {
  const failure = error as { code?: unknown; stderr?: unknown }
  if (failure.code === 'ENOENT') {
    return new ProcessingError(
      'tool-missing',
      'yt-dlp를 찾을 수 없습니다. 설치한 뒤 다시 실행해 주세요.',
      {
        cause: error,
      },
    )
  }
  const stderr = typeof failure.stderr === 'string' ? failure.stderr.trim() : ''
  const options = { cause: stderr || error }
  if (UPCOMING_MESSAGES.some((pattern) => pattern.test(stderr))) {
    return new ProcessingError(
      'live-stream',
      '아직 시작하지 않은 생방송이나 최초 공개 영상은 처리할 수 없습니다.',
      options,
    )
  }
  if (UNAVAILABLE_MESSAGES.some((pattern) => pattern.test(stderr))) {
    return new ProcessingError('video-unavailable', UNAVAILABLE, options)
  }
  return new ProcessingError(
    'unexpected',
    `${fallbackMessage} 자세한 내용은 에러 로그를 확인해 주세요.`,
    options,
  )
}
