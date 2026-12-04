import { resolve } from 'node:path'
import {
  ProcessingError,
  type ProcessRequest,
  parseLanguage,
  parseVideoLink,
  videoUrl,
  WHISPER_MODELS,
  type WhisperModelName,
} from '../../lib/index.js'
import { type Arguments, requireModel, USAGE } from '../args.js'
import type { CliEnvironment } from '../environment.js'
import { askOnce, askUntilValid, printCommand, unquote } from '../prompt.js'
import { quotePath } from '../quote.js'
import { planSummary } from '../summary-plan.js'

const NO_SUMMARY_HINT = '\n요약 없이 대본만 만들려면 --no-summary를 붙여 주세요.'

/** 옵션으로 받지 못한 값은 대화형이면 묻고, 아니면 오류를 낸다. */
export async function completeProcessRequest(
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

function readLink(answer: string): string {
  const link = unquote(answer)
  parseVideoLink(link)
  return link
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
