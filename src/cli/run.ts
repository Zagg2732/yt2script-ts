import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import {
  type Dependencies,
  findWhisperModel,
  ProcessingError,
  type ProcessRequest,
  parseLanguage,
  parseVideoLink,
  processVideo,
  readSavedVideo,
  type SavedVideo,
  type SummaryOptions,
  summarizeSaved,
  videoUrl,
  WHISPER_MODELS,
  type WhisperModelName,
} from '../lib/index.js'
import { loadSummarySettings, readRecentSummaryModel, saveRecentSummaryModel } from './config.js'
import { toErrorEntry } from './error-entry.js'
import { type LogFile, writeLog } from './logger.js'
import { missingModelGuide } from './model-guide.js'
import { progressPrinter } from './progress.js'
import { quotePath } from './quote.js'

export interface CliEnvironment {
  interactive: boolean
  /** 입력이 끝나거나 사용자가 취소하면 undefined를 돌려준다. */
  ask: (question: string) => Promise<string | undefined>
  print: (line: string) => void
  printError: (line: string) => void
  updateLine: (line: string | undefined) => void
  dependencies: Dependencies
  defaultOutputDir: string
  logsDir: string
  platform: NodeJS.Platform
  listSummaryModels: () => Promise<string[]>
  envPath: string
  configPath: string
  environmentVariables: Record<string, string | undefined>
}

interface Arguments {
  help: boolean
  command?: 'run' | 'summarize' | undefined
  link?: string | undefined
  /** summarize의 영상 폴더 */
  folder?: string | undefined
  whisperModel?: string | undefined
  output?: string | undefined
  language?: string | undefined
  summaryModel?: string | undefined
  noSummary?: boolean | undefined
}

class Cancelled extends Error {}

const MODEL_NAMES = WHISPER_MODELS.map((model) => model.name).join(', ')

const USAGE = `사용법:
  yt2script run <영상링크> --whisper-model <이름> [--summary-model <이름> | --no-summary]
                [--language <코드>] [--output <폴더>]
  yt2script run                     하나씩 물어봅니다
  yt2script summarize <영상폴더> [--summary-model <이름>] [--whisper-model <이름>]
                                    저장된 대본으로 요약만 다시 합니다

옵션:
  -w, --whisper-model <이름>        ${MODEL_NAMES}
      --summary-model <이름>        Ollama 요약 모델 (생략하면 최근에 쓴 모델)
      --no-summary                  요약 없이 대본만 만듭니다
  -l, --language <코드>             영상에서 말하는 언어. ko, en 등 (기본: 자동 감지)
  -o, --output <폴더>               저장 위치 (기본: 프로젝트 폴더의 output)
  -h, --help                        이 안내를 보여줍니다`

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

    if (command === 'summarize') {
      attempted = {
        folder: args.folder,
        whisperModel: args.whisperModel,
        summaryModel: args.summaryModel,
      }
      const request = await completeSummarizeRequest(args, environment)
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

    const request = await completeRequest(args, environment)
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
    await log(
      'error.log',
      command === 'summarize' ? { ...entry, event: 'summarize-failed' } : entry,
    )
    return 1
  }
}

function parseOptions(argv: string[]) {
  try {
    return parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        'whisper-model': {
          type: 'string',
          short: 'w',
        },
        language: {
          type: 'string',
          short: 'l',
        },
        'summary-model': {
          type: 'string',
        },
        'no-summary': {
          type: 'boolean',
        },
        output: {
          type: 'string',
          short: 'o',
        },
        help: {
          type: 'boolean',
          short: 'h',
        },
      },
    })
  } catch (error) {
    throw new ProcessingError('invalid-input', `옵션이 잘못되었습니다.\n${USAGE}`, {
      cause: error,
    })
  }
}

function readArguments(argv: string[]): Arguments {
  const { values, positionals } = parseOptions(argv)
  const [command, target, ...rest] = positionals
  if (values.help) {
    return {
      help: true,
    }
  }
  if ((command !== 'run' && command !== 'summarize') || rest.length > 0) {
    throw new ProcessingError('invalid-input', `명령이 잘못되었습니다.\n${USAGE}`)
  }
  if (command === 'summarize') {
    const unused = (['no-summary', 'language', 'output'] as const).filter(
      (name) => values[name] !== undefined,
    )
    if (unused.length > 0) {
      throw new ProcessingError(
        'invalid-input',
        `summarize에서는 쓸 수 없는 옵션입니다: ${unused.map((name) => `--${name}`).join(', ')}`,
      )
    }
  }
  return {
    help: false,
    command,
    ...(command === 'run' ? { link: target } : { folder: target }),
    whisperModel: values['whisper-model'],
    output: values.output,
    language: values.language,
    summaryModel: values['summary-model'],
    noSummary: values['no-summary'],
  }
}

async function completeRequest(
  args: Arguments,
  environment: CliEnvironment,
): Promise<ProcessRequest> {
  if (args.link !== undefined) {
    parseVideoLink(args.link)
  }
  const givenModel = args.whisperModel === undefined ? undefined : requireModel(args.whisperModel)
  const givenOutput = args.output === undefined ? undefined : resolve(args.output)
  const givenLanguage = parseLanguage(args.language)
  // 질문에 다 답한 뒤에 요약 설정 때문에 실패하지 않도록 먼저 확인한다.
  const summaryPlan = await planSummary(args, args.link !== undefined, NO_SUMMARY_HINT, environment)

  if (args.link !== undefined && givenModel !== undefined) {
    const request = {
      link: args.link,
      whisperModel: givenModel,
      language: givenLanguage,
      outputDir: givenOutput ?? environment.defaultOutputDir,
      summary: await summaryPlan.choose(),
    }
    if (summaryPlan.asks) {
      printDirectCommand(request, environment)
    }
    return request
  }
  if (!environment.interactive) {
    throw new ProcessingError(
      'invalid-input',
      `영상 링크와 --whisper-model을 모두 지정해 주세요.\n${USAGE}`,
    )
  }

  const link = args.link ?? (await askUntilValid(environment, '영상 링크: ', readLink))
  const whisperModel = givenModel ?? (await askModel(environment))
  const summary = await summaryPlan.choose()
  // --language auto처럼 직접 지정한 경우에는 다시 묻지 않는다.
  const language =
    args.language === undefined
      ? await askUntilValid(
          environment,
          '언어 코드 (ko, en 등, Enter = 자동 감지): ',
          parseLanguage,
        )
      : givenLanguage
  const outputDir = givenOutput ?? (await askOutputDir(environment))
  const request = { link, whisperModel, language, outputDir, summary }

  printDirectCommand(request, environment)
  return request
}

function printDirectCommand(request: ProcessRequest, environment: CliEnvironment): void {
  printCommand(directCommand(request, environment.defaultOutputDir), environment)
}

function printCommand(command: string, environment: CliEnvironment): void {
  environment.print('\n다음에 바로 실행하려면 아래 명령을 입력해 주세요.')
  environment.print(`  ${command}\n`)
}

async function completeSummarizeRequest(args: Arguments, environment: CliEnvironment) {
  const givenModel = args.whisperModel === undefined ? undefined : requireModel(args.whisperModel)
  if (args.folder === undefined && !environment.interactive) {
    throw new ProcessingError('invalid-input', `영상 폴더를 지정해 주세요.\n${USAGE}`)
  }
  // 요약 모델을 묻기 전에 폴더와 대본부터 확인한다.
  const saved =
    args.folder === undefined ? await askFolder(environment) : await readSavedVideo(args.folder)
  const plan = await planSummary(args, args.folder !== undefined, '', environment)
  const models = saved.transcripts.map((transcript) => transcript.model)
  const whisperModel = await chooseTranscript(models, givenModel, environment)
  const summary = await plan.choose()
  if (!summary) {
    throw new Error('summarize에는 요약 설정이 있어야 합니다')
  }
  if (args.folder === undefined || plan.asks) {
    printCommand(
      `yt2script summarize ${quotePath(saved.folder)} --whisper-model ${whisperModel} --summary-model ${summary.model}`,
      environment,
    )
  }
  return { folder: saved.folder, whisperModel, summary }
}

async function askFolder(environment: CliEnvironment): Promise<SavedVideo> {
  for (;;) {
    let path = unquote(await askOnce(environment, '영상 폴더: '))
    // macOS와 Linux 터미널은 끌어다 놓은 경로의 공백과 괄호 앞에 \를 붙인다.
    if (environment.platform !== 'win32') {
      path = path.replace(/\\(.)/g, '$1')
    }
    // 빈 답은 현재 폴더로 해석되므로 받지 않는다.
    if (path === '') {
      continue
    }
    try {
      return await readSavedVideo(path)
    } catch (error) {
      if (!(error instanceof ProcessingError)) {
        throw error
      }
      environment.printError(error.message)
    }
  }
}

async function chooseTranscript(
  models: WhisperModelName[],
  given: WhisperModelName | undefined,
  environment: CliEnvironment,
): Promise<WhisperModelName> {
  const list = models.join(', ')
  if (given !== undefined) {
    if (!models.includes(given)) {
      throw new ProcessingError(
        'invalid-input',
        `Whisper 모델 ${given}의 대본이 없습니다. 저장된 대본: ${list}`,
      )
    }
    return given
  }
  const [only, ...others] = models
  if (only !== undefined && others.length === 0) {
    return only
  }
  if (!environment.interactive) {
    throw new ProcessingError(
      'invalid-input',
      `대본이 여러 개입니다. --whisper-model로 지정해 주세요: ${list}`,
    )
  }
  environment.print('요약할 대본의 Whisper 모델:')
  models.forEach((model, index) => {
    environment.print(`  ${index + 1}) ${model}`)
  })
  return askUntilValid(environment, '번호 또는 이름: ', (answer) => {
    const model = models[Number(answer) - 1] ?? models.find((name) => name === answer)
    if (!model) {
      throw new ProcessingError('invalid-input', `목록에 없는 대본입니다: ${answer}`)
    }
    return model
  })
}

interface SummaryPlan {
  /** 사용자에게 모델을 물어야 하는지 */
  asks: boolean
  choose: () => Promise<SummaryOptions | undefined>
}

const NO_SUMMARY_HINT = '\n요약 없이 대본만 만들려면 --no-summary를 붙여 주세요.'

/** 요약 설정과 Ollama는 질문 전에 확인하고, 모델 질문은 choose를 부를 때 한다. */
async function planSummary(
  args: Arguments,
  targetGiven: boolean,
  hint: string,
  environment: CliEnvironment,
): Promise<SummaryPlan> {
  if (args.noSummary) {
    if (args.summaryModel !== undefined) {
      throw new ProcessingError(
        'invalid-input',
        '--summary-model과 --no-summary는 함께 쓸 수 없습니다.',
      )
    }
    return { asks: false, choose: async () => undefined }
  }
  const settings = await loadSummarySettings(environment.envPath, environment.environmentVariables)
  const use = (model: string): SummaryPlan => ({
    asks: false,
    choose: async () => ({ model, ...settings }),
  })
  const given = args.summaryModel?.trim()
  if (given) {
    return use(given)
  }

  const recent = await readRecentSummaryModel(environment.configPath)
  // 대상까지 준 사람은 바로 실행하길 원하므로, 최근 모델이 있으면 묻지 않는다.
  if (environment.interactive && (!targetGiven || !recent)) {
    const installed = await environment.listSummaryModels()
    if (installed.length === 0) {
      throw new ProcessingError(
        'tool-missing',
        `Ollama에 설치된 모델이 없습니다. ollama pull <모델 이름>으로 받아 주세요.${hint}`,
      )
    }
    return {
      asks: true,
      choose: async () => ({
        model: await askSummaryModel(environment, installed, recent),
        ...settings,
      }),
    }
  }
  if (recent) {
    environment.print(`요약 모델: ${recent} (최근 사용)`)
    return use(recent)
  }
  const installed = await environment.listSummaryModels()
  throw new ProcessingError(
    'invalid-input',
    `요약 모델을 지정해 주세요: --summary-model <이름>
설치된 모델: ${installed.join(', ') || '없음'}${hint}`,
  )
}

function askSummaryModel(
  environment: CliEnvironment,
  installed: string[],
  recent: string | undefined,
): Promise<string> {
  // 최근 모델이 지워졌으면 기본이 없는 것으로 본다.
  const fallback = recent !== undefined && installed.includes(recent) ? recent : undefined
  environment.print('요약 모델:')
  installed.forEach((name, index) => {
    environment.print(`  ${index + 1}) ${name}${name === fallback ? ' [기본]' : ''}`)
  })
  const enter = fallback ? ` (Enter = ${fallback})` : ''
  return askUntilValid(environment, `요약 모델 번호 또는 이름${enter}: `, (answer) => {
    const model = answer === '' ? fallback : (installed[Number(answer) - 1] ?? answer)
    if (model === undefined || !installed.includes(model)) {
      throw new ProcessingError('invalid-input', `설치된 요약 모델이 아닙니다: ${answer}`)
    }
    return model
  })
}

function readLink(answer: string): string {
  const link = unquote(answer)
  parseVideoLink(link)
  return link
}

function requireModel(name: string): WhisperModelName {
  const model = findWhisperModel(name)
  if (!model) {
    throw new ProcessingError(
      'invalid-input',
      `지원하지 않는 Whisper 모델입니다: ${name}\n사용할 수 있는 모델: ${MODEL_NAMES}`,
    )
  }
  return model.name
}

function askModel(environment: CliEnvironment): Promise<WhisperModelName> {
  environment.print('Whisper 모델:')
  WHISPER_MODELS.forEach((model, index) => {
    environment.print(`  ${index + 1}) ${model.name}`)
  })
  return askUntilValid(environment, '번호 또는 이름: ', (answer) =>
    requireModel(WHISPER_MODELS[Number(answer) - 1]?.name ?? answer),
  )
}

async function askOutputDir(environment: CliEnvironment): Promise<string> {
  const answer = unquote(
    await askOnce(environment, `저장 폴더 (Enter = ${environment.defaultOutputDir}): `),
  )
  return answer === '' ? environment.defaultOutputDir : resolve(answer)
}

async function askUntilValid<T>(
  environment: CliEnvironment,
  question: string,
  read: (answer: string) => T,
): Promise<T> {
  for (;;) {
    const answer = await askOnce(environment, question)
    try {
      return read(answer)
    } catch (error) {
      if (!(error instanceof ProcessingError)) {
        throw error
      }
      environment.printError(error.message)
    }
  }
}

async function askOnce(environment: CliEnvironment, question: string): Promise<string> {
  const answer = await environment.ask(question)
  if (answer === undefined) {
    throw new Cancelled()
  }
  return answer.trim()
}

function unquote(text: string): string {
  return text.replace(/^(["'])(.*)\1$/, '$2')
}

function directCommand(request: ProcessRequest, defaultOutputDir: string): string {
  const url = videoUrl(parseVideoLink(request.link))
  const language = request.language ? ` --language ${request.language}` : ''
  const summary = request.summary ? ` --summary-model ${request.summary.model}` : ' --no-summary'
  const command = `yt2script run "${url}" --whisper-model ${request.whisperModel}${language}${summary}`
  if (request.outputDir === defaultOutputDir) {
    return command
  }
  return `${command} --output ${quotePath(request.outputDir)}`
}
