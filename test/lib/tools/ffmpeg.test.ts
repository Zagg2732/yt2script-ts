import { describe, expect, it } from 'vitest'
import { createFfmpegWavConverter } from '../../../src/lib/index.js'

function failingWith(properties: { code?: string | number; stderr?: string }) {
  return createFfmpegWavConverter(async () => {
    throw Object.assign(new Error('command failed'), properties)
  })
}

describe('ffmpeg WAV 변환', () => {
  it('원본을 읽어 16kHz 모노 16비트 WAV를 지정한 경로에 만든다', async () => {
    let command: string | undefined
    let args: string[] = []
    const convert = createFfmpegWavConverter(async (name, given) => {
      command = name
      args = given
      return { stdout: '' }
    })

    await convert('in/audio.webm', 'out/transcription.wav')

    expect(command).toBe('ffmpeg')
    const line = args.join(' ')
    expect(line).toContain('-i in/audio.webm')
    expect(line).toContain('-ar 16000 -ac 1 -c:a pcm_s16le')
    expect(args.at(-1)).toBe('out/transcription.wav')
  })

  it('ffmpeg가 없으면 도구 없음이다', async () => {
    await expect(failingWith({ code: 'ENOENT' })('a', 'b')).rejects.toMatchObject({
      kind: 'tool-missing',
    })
  })

  it('변환 오류는 원본 메시지를 남긴다', async () => {
    const stderr = 'a: Invalid data found when processing input'

    await expect(failingWith({ code: 1, stderr })('a', 'b')).rejects.toMatchObject({
      kind: 'unexpected',
      external: { tool: 'ffmpeg', exitCode: 1, stderr },
    })
  })
})
