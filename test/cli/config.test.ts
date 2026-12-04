import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  loadSummarySettings,
  readRecentSummaryModel,
  saveRecentSummaryModel,
} from '../../src/cli/config.js'

let dir: string
let envPath: string
let configPath: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'yt2script-config-'))
  envPath = join(dir, '.env')
  configPath = join(dir, 'config.json')
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const DEFAULTS = { retries: 2, contextLength: 98304 }

describe('요약 설정 (.env)', () => {
  it('.env가 없으면 기본값이다', async () => {
    expect(await loadSummarySettings(envPath, {})).toEqual(DEFAULTS)
  })

  it('.env의 값을 읽고, 셸의 환경 변수가 있으면 그것을 쓴다', async () => {
    await writeFile(
      envPath,
      '# 주석\nYT2SCRIPT_SUMMARY_RETRIES=0\nYT2SCRIPT_SUMMARY_CONTEXT_LENGTH="8192"\n',
    )

    expect(await loadSummarySettings(envPath, {})).toEqual({ retries: 0, contextLength: 8192 })
    expect(await loadSummarySettings(envPath, { YT2SCRIPT_SUMMARY_RETRIES: '5' })).toEqual({
      retries: 5,
      contextLength: 8192,
    })
  })

  it('값이 비면 기본값이다', async () => {
    await writeFile(envPath, 'YT2SCRIPT_SUMMARY_RETRIES=\n')

    expect(await loadSummarySettings(envPath, {})).toEqual(DEFAULTS)
  })

  it('저장소의 .env.example은 기본값과 같다', async () => {
    const example = fileURLToPath(new URL('../../.env.example', import.meta.url))

    expect(await loadSummarySettings(example, {})).toEqual(DEFAULTS)
  })

  it.each([
    ['YT2SCRIPT_SUMMARY_RETRIES', '6', '0~5'],
    ['YT2SCRIPT_SUMMARY_RETRIES', '-1', '0~5'],
    ['YT2SCRIPT_SUMMARY_RETRIES', '두번', '0~5'],
    ['YT2SCRIPT_SUMMARY_CONTEXT_LENGTH', '2047', '2048 이상'],
    ['YT2SCRIPT_SUMMARY_CONTEXT_LENGTH', '32k', '2048 이상'],
  ])('%s=%s 는 이름과 범위를 알리며 거절한다', async (name, value, range) => {
    await expect(loadSummarySettings(envPath, { [name]: value })).rejects.toMatchObject({
      kind: 'invalid-input',
      message: `${name}은 ${range}의 정수여야 합니다: ${value}`,
    })
  })
})

describe('최근 요약 모델 (config.json)', () => {
  it('기록이 없으면 없다', async () => {
    expect(await readRecentSummaryModel(configPath)).toBeUndefined()
  })

  it('저장한 모델을 다시 읽고, 새로 저장하면 바뀐다', async () => {
    await saveRecentSummaryModel(configPath, 'gemma4:12b')
    await saveRecentSummaryModel(configPath, 'qwen3:8b')

    expect(await readRecentSummaryModel(configPath)).toBe('qwen3:8b')
    expect(await readdir(dir)).toEqual(['config.json'])
  })

  it('다른 설정 값은 지우지 않는다', async () => {
    await writeFile(configPath, '{"other": 1}')

    await saveRecentSummaryModel(configPath, 'gemma4:12b')

    expect(JSON.parse(await readFile(configPath, 'utf8'))).toEqual({
      other: 1,
      recentSummaryModel: 'gemma4:12b',
    })
  })

  it.each(['{깨진', '[1]', 'null', '{"recentSummaryModel": 3}'])(
    '읽을 수 없는 config.json %s 은 기록이 없는 것으로 보고 새로 저장한다',
    async (content) => {
      await writeFile(configPath, content)
      expect(await readRecentSummaryModel(configPath)).toBeUndefined()

      await saveRecentSummaryModel(configPath, 'gemma4:12b')
      expect(await readRecentSummaryModel(configPath)).toBe('gemma4:12b')
    },
  )
})
