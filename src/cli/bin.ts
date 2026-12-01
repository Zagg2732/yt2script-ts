#!/usr/bin/env node
import { clearLine, cursorTo } from 'node:readline'
import { createInterface, type Interface } from 'node:readline/promises'
import { fileURLToPath } from 'node:url'
import {
  createFfmpegWavConverter,
  createOllamaGenerator,
  createOllamaModelCheck,
  createWhisperModelCheck,
  createWhisperTranscriber,
  createYtDlpAudioDownloader,
  createYtDlpVideoInfoFetcher,
  listOllamaModels,
} from '../lib/index.js'
import { runCli } from './run.js'

const projectPath = (name: string) => fileURLToPath(new URL(`../../${name}`, import.meta.url))

let readline: Interface | undefined
const closed = new AbortController()

async function ask(question: string): Promise<string | undefined> {
  if (!readline) {
    readline = createInterface({ input: process.stdin, output: process.stdout })
    readline.once('close', () => closed.abort())
  }
  try {
    return await readline.question(question, { signal: closed.signal })
  } catch (error) {
    if (closed.signal.aborted) {
      return undefined
    }
    throw error
  }
}

process.exitCode = await runCli(process.argv.slice(2), {
  interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY),
  ask,
  print: (line) => console.log(line),
  printError: (line) => console.error(line),
  updateLine: (line) => {
    clearLine(process.stdout, 0)
    cursorTo(process.stdout, 0)
    if (line) {
      process.stdout.write(line)
    }
  },
  dependencies: {
    checkModel: createWhisperModelCheck(projectPath('models')),
    fetchVideoInfo: createYtDlpVideoInfoFetcher(),
    downloadAudio: createYtDlpAudioDownloader(),
    convertToWav: createFfmpegWavConverter(),
    transcribe: createWhisperTranscriber(projectPath('models')),
    checkSummaryModel: createOllamaModelCheck(),
    generate: createOllamaGenerator(),
    now: () => new Date(),
  },
  defaultOutputDir: projectPath('output'),
  logsDir: projectPath('logs'),
  platform: process.platform,
  listSummaryModels: () => listOllamaModels(),
  envPath: projectPath('.env'),
  configPath: projectPath('config.json'),
  environmentVariables: process.env,
})

readline?.close()
