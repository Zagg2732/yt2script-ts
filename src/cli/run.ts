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
  videoUrl,
  WHISPER_MODELS,
  type WhisperModelName,
} from '../lib/index.js'
import { type LogFile, writeLog } from './logger.js'

export interface CliEnvironment {
  interactive: boolean
  /** 입력이 끝나거나 사용자가 취소하면 undefined를 돌려준다. */
  ask: (question: string) => Promise<string | undefined>
  print: (line: string) => void
  printError: (line: string) => void
  dependencies: Dependencies
  defaultOutputDir: string
  logsDir: string
}

interface Arguments {
  help: boolean
  link?: string | undefined
  whisperModel?: string | undefined
  output?: string | undefined
  language?: string | undefined
}

class Cancelled extends Error {}

const MODEL_NAMES = WHISPER_MODELS.map((model) => model.name).join(', ')

const USAGE = `사용법:
  yt2script run <영상링크> --whisper-model <이름> [--language <코드>] [--output <폴더>]
  yt2script run                     하나씩 물어봅니다

옵션:
  -w, --whisper-model <이름>        ${MODEL_NAMES}
  -l, --language <코드>             영상에서 말하는 언어. ko, en 등 (기본: 자동 감지)
  -o, --output <폴더>               저장 위치 (기본: 프로젝트 폴더의 output)
  -h, --help                        이 안내를 보여줍니다`

export async function runCli(argv: string[], environment: CliEnvironment): Promise<number> {
  const { print, printError, dependencies, logsDir } = environment
  const log = async (file: LogFile, entry: Record<string, unknown>) => {
    try {
      await writeLog(logsDir, file, dependencies.now(), entry)
    } catch (error) {
      printError(`로그를 기록하지 못했습니다: ${String(error)}`)
    }
  }

  let attempted: Record<string, unknown> = {
    arguments: argv,
  }
  try {
    const args = readArguments(argv)
    if (args.help) {
      print(USAGE)
      return 0
    }
    attempted = {
      link: args.link,
      whisperModel: args.whisperModel,
      language: args.language,
    }

    const request = await completeRequest(args, environment)
    attempted = {
      ...request,
    }
    await log('app.log', {
      event: 'run-started',
      ...attempted,
    })
    print('음성을 내려받아 전사하는 중입니다.')

    const { resultPath } = await processVideo(request, dependencies)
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
    const known = error instanceof ProcessingError
    const message = known ? error.message : '예상하지 못한 오류가 발생했습니다.'
    printError(message)
    printError(`에러 로그: ${join(logsDir, 'error.log')}`)
    await log('error.log', {
      event: 'run-failed',
      ...attempted,
      kind: known ? error.kind : 'unexpected',
      message,
      detail: describe(known ? error.cause : error),
    })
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
  const [command, link, ...rest] = positionals
  if (values.help) {
    return {
      help: true,
    }
  }
  if (command !== 'run' || rest.length > 0) {
    throw new ProcessingError('invalid-input', `명령이 잘못되었습니다.\n${USAGE}`)
  }
  return {
    help: false,
    link,
    whisperModel: values['whisper-model'],
    output: values.output,
    language: values.language,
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

  if (args.link !== undefined && givenModel !== undefined) {
    return {
      link: args.link,
      whisperModel: givenModel,
      language: givenLanguage,
      outputDir: givenOutput ?? environment.defaultOutputDir,
    }
  }
  if (!environment.interactive) {
    throw new ProcessingError(
      'invalid-input',
      `영상 링크와 --whisper-model을 모두 지정해 주세요.\n${USAGE}`,
    )
  }

  const link = args.link ?? (await askUntilValid(environment, '영상 링크: ', readLink))
  const whisperModel = givenModel ?? (await askModel(environment))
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
  const request = { link, whisperModel, language, outputDir }

  environment.print('\n다음에 바로 실행하려면 아래 명령을 입력해 주세요.')
  environment.print(`  ${directCommand(request, environment.defaultOutputDir)}\n`)
  return request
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
  const command = `yt2script run "${url}" --whisper-model ${request.whisperModel}${language}`
  if (request.outputDir === defaultOutputDir) {
    return command
  }
  const quote = /[$`]/.test(request.outputDir) ? "'" : '"'
  return `${command} --output ${quote}${request.outputDir}${quote}`
}

function describe(cause: unknown): string | undefined {
  if (cause === undefined) {
    return undefined
  }
  return cause instanceof Error ? (cause.stack ?? cause.message) : String(cause)
}
