import { join } from 'node:path'
import { type Dependencies, ProcessingError, processVideo, summarizeSaved } from '../lib/index.js'
import { type Arguments, readArguments, USAGE } from './args.js'
import { completeProcessRequest } from './commands/process.js'
import { completeSumRequest } from './commands/sum.js'
import { saveRecentSummaryModel } from './config.js'
import type { CliEnvironment } from './environment.js'
import { toErrorEntry } from './error-entry.js'
import { type LogFile, writeLog } from './logger.js'
import { missingModelGuide } from './model-guide.js'
import { progressPrinter } from './progress.js'
import { Cancelled } from './prompt.js'

export type { CliEnvironment } from './environment.js'

export async function runCli(argv: string[], environment: CliEnvironment): Promise<number> {
  const { print, printError, logsDir, configPath } = environment
  // 요약 모델이 확인된 직후에 최근 모델로 기억한다. 뒤 단계가 실패해도 선택은 남는다.
  const dependencies: Dependencies = {
    ...environment.dependencies,
    checkSummaryModel: async (model) => {
      await environment.dependencies.checkSummaryModel(model)
      await saveRecentSummaryModel(configPath, model).catch((error) => {
        printError(`최근 요약 모델을 저장하지 못했습니다: ${String(error)}`)
      })
    },
  }
  const log = async (file: LogFile, entry: Record<string, unknown>) => {
    try {
      await writeLog(logsDir, file, dependencies.now(), entry)
    } catch (error) {
      printError(`로그를 기록하지 못했습니다: ${String(error)}`)
    }
  }

  let command: Arguments['command']
  let attempted: Record<string, unknown> = {
    arguments: argv,
  }
  try {
    const args = readArguments(argv)
    if (args.help) {
      print(USAGE)
      return 0
    }
    command = args.command
    const onProgress = progressPrinter({
      interactive: environment.interactive,
      print,
      updateLine: environment.updateLine,
      now: dependencies.now,
    })

    if (command === 'sum') {
      attempted = {
        folder: args.folder,
        whisperModel: args.whisperModel,
        summaryModel: args.summaryModel,
      }
      const request = await completeSumRequest(args, environment)
      attempted = { ...request }
      await log('app.log', { event: 'summarize-started', ...attempted })
      const { resultPath } = await summarizeSaved(request, dependencies, onProgress)
      await log('app.log', { event: 'summarize-succeeded', ...attempted, resultPath })
      print(`저장했습니다: ${resultPath}`)
      return 0
    }
    attempted = {
      link: args.link,
      whisperModel: args.whisperModel,
      language: args.language,
      summaryModel: args.summaryModel,
    }

    const request = await completeProcessRequest(args, environment)
    attempted = {
      ...request,
    }
    await log('app.log', {
      event: 'run-started',
      ...attempted,
    })
    const { resultPath, summaryError } = await processVideo(request, dependencies, onProgress)
    if (summaryError) {
      await log('app.log', { event: 'run-partial', ...attempted, resultPath })
      await log('error.log', { ...toErrorEntry(summaryError, attempted), event: 'summary-failed' })
      printError(`대본은 저장했지만 요약에 실패했습니다. ${summaryError.message}`)
      printError(`에러 로그: ${join(logsDir, 'error.log')}`)
      print(`저장했습니다: ${resultPath}`)
      return 2
    }
    await log('app.log', {
      event: 'run-succeeded',
      ...attempted,
      resultPath,
    })
    print(`저장했습니다: ${resultPath}`)
    return 0
  } catch (error) {
    if (error instanceof Cancelled) {
      printError('\n취소했습니다.')
      await log('app.log', {
        event: 'run-cancelled',
      })
      return 1
    }
    const entry = toErrorEntry(error, attempted)
    const missing = error instanceof ProcessingError ? error.missingModel : undefined
    printError(missing ? missingModelGuide(missing, environment.platform) : entry.handled.message)
    // Whisper 모델은 있는데 시작 전 확인에서 걸렸다면 요약 쪽 문제다.
    if (
      command === 'run' &&
      !missing &&
      entry.handled.stage === 'check-model' &&
      attempted.summary
    ) {
      printError('요약 없이 대본만 만들려면 --no-summary를 붙여 주세요.')
    }
    printError(`에러 로그: ${join(logsDir, 'error.log')}`)
    await log('error.log', command === 'sum' ? { ...entry, event: 'summarize-failed' } : entry)
    return 1
  }
}
