import { ProcessingError } from './errors.js'
import type { ConvertToWav } from './process-video.js'
import { type RunCommand, runCommand } from './run-command.js'

export function createFfmpegWavConverter(run: RunCommand = runCommand): ConvertToWav {
  return async (audioPath, wavPath) => {
    const args = [
      '-hide_banner',
      '-loglevel',
      'error',
      // 하위 프로세스의 stdin이 열려 있어 ffmpeg가 입력을 기다리지 않게 한다.
      '-nostdin',
      '-y',
      '-i',
      audioPath,
      '-vn',
      // whisper.cpp가 읽는 형식: 16kHz, 모노, 16비트 PCM
      '-ar',
      '16000',
      '-ac',
      '1',
      '-c:a',
      'pcm_s16le',
      wavPath,
    ]
    try {
      await run('ffmpeg', args)
    } catch (error) {
      throw toProcessingError(error)
    }
  }
}

function toProcessingError(error: unknown): ProcessingError {
  const failure = error as { code?: unknown; stderr?: unknown }
  if (failure.code === 'ENOENT') {
    return new ProcessingError(
      'tool-missing',
      'ffmpeg를 찾을 수 없습니다. 설치한 뒤 다시 실행해 주세요.',
      { cause: error },
    )
  }
  const stderr = typeof failure.stderr === 'string' ? failure.stderr.trim() : ''
  return new ProcessingError(
    'unexpected',
    '음성을 변환하지 못했습니다. 자세한 내용은 에러 로그를 확인해 주세요.',
    { cause: stderr || error },
  )
}
