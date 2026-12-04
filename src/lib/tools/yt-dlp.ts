import { resolve } from 'node:path'
import {
  ProcessingError,
  type ProcessingErrorOptions,
  type UnavailableReason,
} from '../core/errors.js'
import type {
  DownloadAudio,
  FetchVideoInfo,
  LiveStatus,
  StageProgress,
  VideoInfo,
} from '../core/types.js'
import { videoUrl } from '../core/video-link.js'
import { type RunCommand, runCommand, toExternalFailure } from './run-command.js'

const LIVE_STATUSES: readonly LiveStatus[] = [
  'not_live',
  'was_live',
  'is_live',
  'is_upcoming',
  'post_live',
]
/** 볼 수 없는 이유별 yt-dlp 문구와 안내. 위에서부터 처음 맞는 것을 쓴다. */
const UNAVAILABLE: Record<UnavailableReason, { patterns: RegExp[]; message: string }> = {
  'members-only': {
    patterns: [/join this channel to get access/i, /members[- ]only/i],
    message: '채널 회원 전용 영상입니다.',
  },
  'removed-by-uploader': {
    patterns: [/removed by the uploader/i],
    message: '업로더가 삭제한 영상입니다.',
  },
  'removed-by-youtube': {
    patterns: [/has been removed for violating/i],
    message: 'YouTube 정책 위반으로 삭제된 영상입니다.',
  },
  private: {
    patterns: [/private video/i, /video is private/i],
    message: '비공개 영상입니다.',
  },
  'age-restricted': {
    patterns: [/sign in to confirm your age/i],
    message: '연령 제한 영상입니다.',
  },
  other: {
    patterns: [
      /video unavailable/i,
      /this video is unavailable/i,
      /this video is not available/i,
      /has been removed/i,
    ],
    message: '볼 수 없는 영상입니다. 링크를 확인해 주세요.',
  },
}

/** 조회는 성공했지만 yt-dlp가 알려주는 공개 범위가 제한된 경우 */
const RESTRICTED_AVAILABILITY = new Map<string, UnavailableReason>([
  ['private', 'private'],
  ['subscriber_only', 'members-only'],
  ['premium_only', 'other'],
  ['needs_auth', 'other'],
])
const UPCOMING_MESSAGES = [/live event will begin/i, /premieres in/i]

/** 진행 줄을 저장 경로 줄과 구분하는 표시 */
const PROGRESS_MARK = 'YT2SCRIPT'
const PROGRESS_TEMPLATE = `download:${PROGRESS_MARK} %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s`

const COMMON_ARGS = [
  '--ignore-config',
  '--no-playlist',
  '--encoding',
  'utf-8',
  '--js-runtimes',
  `node:${process.execPath}`,
]

export function createYtDlpVideoInfoFetcher(run: RunCommand = runCommand): FetchVideoInfo {
  return async (videoId) => {
    const args = [...COMMON_ARGS, '--dump-single-json', videoUrl(videoId)]
    let stdout: string
    try {
      ;({ stdout } = await run('yt-dlp', args))
    } catch (error) {
      throw toProcessingError(error, args, '영상 정보를 가져오지 못했습니다.')
    }
    return parseVideoInfo(stdout)
  }
}

export function createYtDlpAudioDownloader(run: RunCommand = runCommand): DownloadAudio {
  return async (videoId, folder, onProgress) => {
    // 폴더 이름의 제목에 든 %가 템플릿으로 해석되지 않도록, cwd를 쓰고 파일 이름만 넘긴다.
    const args = [
      ...COMMON_ARGS,
      '--format',
      'bestaudio/best',
      '--force-overwrites',
      '--no-continue',
      '--newline',
      '--progress',
      '--progress-template',
      PROGRESS_TEMPLATE,
      '--output',
      'audio.%(ext)s',
      '--print',
      'after_move:filepath',
      videoUrl(videoId),
    ]
    let stdout: string
    let stderr: string | undefined
    try {
      ;({ stdout, stderr } = await run('yt-dlp', args, {
        cwd: folder,
        onStdoutLine: (line) => {
          const progress = parseProgress(line)
          if (progress) {
            onProgress?.(progress)
          }
        },
      }))
    } catch (error) {
      throw toProcessingError(error, args, '음성을 내려받지 못했습니다.')
    }
    const savedPath = stdout
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith(PROGRESS_MARK))
      .at(-1)
    if (!savedPath) {
      throw new ProcessingError(
        'unexpected',
        'yt-dlp가 내려받은 음성 파일을 알려주지 않았습니다.',
        {
          external: { tool: 'yt-dlp', args, exitCode: 0, stderr: stderr?.trim() ?? '' },
        },
      )
    }
    return resolve(folder, savedPath)
  }
}

/** 진행 줄이면 받은 양과 비율을 돌려준다. 전체 크기를 모르면 yt-dlp는 NA를 낸다. */
function parseProgress(line: string): StageProgress | undefined {
  const [mark, downloaded, total, estimate] = line.trim().split(' ')
  const bytes = Number(downloaded)
  if (mark !== PROGRESS_MARK || !Number.isFinite(bytes)) {
    return undefined
  }
  const size = [Number(total), Number(estimate)].find((value) => value > 0)
  // 추정 크기는 실제보다 작을 수 있어 100을 넘기지 않는다.
  return size ? { bytes, percent: Math.min(100, Math.floor((bytes / size) * 100)) } : { bytes }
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
  const restricted =
    'availability' in data ? RESTRICTED_AVAILABILITY.get(String(data.availability)) : undefined
  if (restricted) {
    throw unavailable(restricted)
  }
  const reported = 'live_status' in data ? data.live_status : undefined
  const liveStatus = LIVE_STATUSES.find((status) => status === reported) ?? 'not_live'
  return { title: data.title, liveStatus }
}

function unavailable(reason: UnavailableReason, options?: ProcessingErrorOptions): ProcessingError {
  return new ProcessingError('video-unavailable', UNAVAILABLE[reason].message, {
    ...options,
    reason,
  })
}

function toProcessingError(
  error: unknown,
  args: string[],
  fallbackMessage: string,
): ProcessingError {
  const failure = error as { code?: unknown }
  const external = toExternalFailure('yt-dlp', args, error)
  if (failure.code === 'ENOENT') {
    return new ProcessingError(
      'tool-missing',
      'yt-dlp를 찾을 수 없습니다. 설치한 뒤 다시 실행해 주세요.',
      {
        cause: error,
        external,
      },
    )
  }
  const { stderr } = external
  const options = { cause: stderr || error, external }
  // 경고에 든 문구로 영상을 잘못 분류하지 않도록 ERROR 줄만 본다.
  const errors = stderr.split('\n').filter((line) => line.startsWith('ERROR:'))
  const matches = (patterns: RegExp[]) =>
    errors.some((line) => patterns.some((pattern) => pattern.test(line)))
  if (matches(UPCOMING_MESSAGES)) {
    return new ProcessingError(
      'live-stream',
      '아직 시작하지 않은 생방송이나 최초 공개 영상은 처리할 수 없습니다.',
      options,
    )
  }
  const reason = (Object.keys(UNAVAILABLE) as UnavailableReason[]).find((key) =>
    matches(UNAVAILABLE[key].patterns),
  )
  if (reason) {
    return unavailable(reason, options)
  }
  return new ProcessingError(
    'unexpected',
    `${fallbackMessage} 자세한 내용은 에러 로그를 확인해 주세요.`,
    options,
  )
}
