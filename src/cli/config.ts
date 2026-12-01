// 설정은 두 곳이다. 사람이 정하는 값은 .env, 프로그램이 기록하는 값은 config.json.
// 라이브러리는 둘 다 읽지 않고 CLI가 읽어 값으로 넘긴다.
import { readFile, rename, writeFile } from 'node:fs/promises'
import { parseEnv } from 'node:util'
import { ProcessingError } from '../lib/index.js'

export interface SummarySettings {
  retries: number
  contextLength: number
}

const RETRIES = { name: 'YT2SCRIPT_SUMMARY_RETRIES', fallback: 2, min: 0, max: 5 }

const CONTEXT_LENGTH = {
  name: 'YT2SCRIPT_SUMMARY_CONTEXT_LENGTH',
  fallback: 98304,
  min: 2048, // Ollama는 context를 최소 2048로 올려서 적재하는것 확인
  max: Number.MAX_SAFE_INTEGER,
}

/** 셸의 환경 변수가 .env 파일보다 우선한다. */
export async function loadSummarySettings(
  envPath: string,
  environment: Record<string, string | undefined>,
): Promise<SummarySettings> {
  const file = parseEnv((await readIfExists(envPath)) ?? '')
  const read = ({ name, fallback, min, max }: typeof RETRIES): number => {
    const text = (environment[name] ?? file[name])?.trim()
    if (!text) {
      return fallback
    }
    const value = Number(text)
    if (!/^\d+$/.test(text) || value < min || value > max) {
      const range = max === Number.MAX_SAFE_INTEGER ? `${min} 이상` : `${min}~${max}`
      throw new ProcessingError('invalid-input', `${name}은 ${range}의 정수여야 합니다: ${text}`)
    }
    return value
  }
  return { retries: read(RETRIES), contextLength: read(CONTEXT_LENGTH) }
}

/** 읽을 수 없거나 형식이 다른 config.json은 기록이 없는 것으로 본다. */
export async function readRecentSummaryModel(configPath: string): Promise<string | undefined> {
  const { recentSummaryModel } = await readConfig(configPath)
  return typeof recentSummaryModel === 'string' && recentSummaryModel
    ? recentSummaryModel
    : undefined
}

export async function saveRecentSummaryModel(configPath: string, model: string): Promise<void> {
  const config = { ...(await readConfig(configPath)), recentSummaryModel: model }
  const temporaryPath = `${configPath}.tmp`
  await writeFile(temporaryPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8')
  await rename(temporaryPath, configPath)
}

async function readConfig(path: string): Promise<Record<string, unknown>> {
  try {
    const data: unknown = JSON.parse(await readFile(path, 'utf8'))
    return typeof data === 'object' && data !== null && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

async function readIfExists(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if ((error as { code?: unknown }).code === 'ENOENT') {
      return undefined
    }
    throw error
  }
}
