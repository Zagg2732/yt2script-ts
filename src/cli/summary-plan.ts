import { ProcessingError, type SummaryOptions } from '../lib/index.js'
import type { Arguments } from './args.js'
import { loadSummarySettings, readRecentSummaryModel } from './config.js'
import type { CliEnvironment } from './environment.js'
import { askUntilValid } from './prompt.js'

export interface SummaryPlan {
  /** 사용자에게 모델을 물어야 하는지 */
  asks: boolean
  choose: () => Promise<SummaryOptions | undefined>
}

/** 요약 설정과 Ollama는 질문 전에 확인하고, 모델 질문은 choose를 부를 때 한다. */
export async function planSummary(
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
