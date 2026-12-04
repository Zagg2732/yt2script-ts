import { parseArgs } from 'node:util'
import {
  findWhisperModel,
  ProcessingError,
  WHISPER_MODELS,
  type WhisperModelName,
} from '../lib/index.js'

export interface Arguments {
  help: boolean
  command?: 'run' | 'sum' | undefined
  link?: string | undefined
  /** sum의 영상 폴더 */
  folder?: string | undefined
  whisperModel?: string | undefined
  output?: string | undefined
  language?: string | undefined
  summaryModel?: string | undefined
  noSummary?: boolean | undefined
}

const MODEL_NAMES = WHISPER_MODELS.map((model) => model.name).join(', ')

export const USAGE = `사용법:
  yt2script run <영상링크> --whisper-model <이름> [--summary-model <이름> | --no-summary]
                [--language <코드>] [--output <폴더>]
  yt2script run                     하나씩 물어봅니다
  yt2script sum [<영상폴더>] [--summary-model <이름>] [--whisper-model <이름>]
                                    저장된 대본으로 요약만 다시 합니다 (폴더를 생략하면 목록에서 고름)

옵션:
  -w, --whisper-model <이름>        ${MODEL_NAMES}
      --summary-model <이름>        Ollama 요약 모델 (생략하면 최근에 쓴 모델)
      --no-summary                  요약 없이 대본만 만듭니다
  -l, --language <코드>             영상에서 말하는 언어. ko, en 등 (기본: 자동 감지)
  -o, --output <폴더>               저장 위치 (기본: 프로젝트 폴더의 output)
  -h, --help                        이 안내를 보여줍니다`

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

export function readArguments(argv: string[]): Arguments {
  const { values, positionals } = parseOptions(argv)
  const [command, target, ...rest] = positionals
  if (values.help) {
    return {
      help: true,
    }
  }
  if ((command !== 'run' && command !== 'sum') || rest.length > 0) {
    throw new ProcessingError('invalid-input', `명령이 잘못되었습니다.\n${USAGE}`)
  }
  if (command === 'sum') {
    const unused = (['no-summary', 'language', 'output'] as const).filter(
      (name) => values[name] !== undefined,
    )
    if (unused.length > 0) {
      throw new ProcessingError(
        'invalid-input',
        `sum에서는 쓸 수 없는 옵션입니다: ${unused.map((name) => `--${name}`).join(', ')}`,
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

export function requireModel(name: string): WhisperModelName {
  const model = findWhisperModel(name)
  if (!model) {
    throw new ProcessingError(
      'invalid-input',
      `지원하지 않는 Whisper 모델입니다: ${name}\n사용할 수 있는 모델: ${MODEL_NAMES}`,
    )
  }
  return model.name
}
