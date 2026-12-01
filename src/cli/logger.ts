import { appendFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { localIsoString } from '../lib/index.js'

export type LogFile = 'app.log' | 'error.log'

export async function writeLog(
  logsDir: string,
  file: LogFile,
  now: Date,
  entry: Record<string, unknown>,
): Promise<void> {
  await mkdir(logsDir, { recursive: true })
  await appendFile(
    join(logsDir, file),
    `${JSON.stringify({ time: localIsoString(now), ...entry })}\n`,
    'utf8',
  )
}
