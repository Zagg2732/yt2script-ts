import {
  findWhisperModel,
  listSavedVideos,
  ProcessingError,
  readSavedVideo,
  type SavedDate,
  type SavedVideoEntry,
  type SummarizeSavedRequest,
  type WhisperModelName,
} from '../../lib/index.js'
import { type Arguments, requireModel, USAGE } from '../args.js'
import type { CliEnvironment } from '../environment.js'
import { askUntilValid, pickNumbered, printCommand } from '../prompt.js'
import { quotePath } from '../quote.js'
import { planSummary } from '../summary-plan.js'

export async function completeSumRequest(
  args: Arguments,
  environment: CliEnvironment,
): Promise<SummarizeSavedRequest> {
  const givenModel = args.whisperModel === undefined ? undefined : requireModel(args.whisperModel)
  if (args.folder === undefined && !environment.interactive) {
    throw new ProcessingError('invalid-input', `영상 폴더를 지정해 주세요.\n${USAGE}`)
  }
  // 요약 모델을 묻기 전에 폴더와 대본부터 확인한다.
  const saved = await readSavedVideo(args.folder ?? (await chooseVideoFolder(environment)))
  const plan = await planSummary(args, args.folder !== undefined, '', environment)
  const models = saved.transcripts.map((transcript) => transcript.model)
  const whisperModel = await chooseTranscript(models, givenModel, environment)
  const summary = await plan.choose()
  if (!summary) {
    throw new Error('sum에는 요약 설정이 있어야 합니다')
  }
  if (args.folder === undefined || plan.asks) {
    printCommand(
      `yt2script sum ${quotePath(saved.folder)} --whisper-model ${whisperModel} --summary-model ${summary.model}`,
      environment,
    )
  }
  return { folder: saved.folder, whisperModel, summary }
}

/** 기본 저장 위치의 영상을 날짜, 영상 순서로 고른다. */
async function chooseVideoFolder(environment: CliEnvironment): Promise<string> {
  const dates = await listSavedVideos(environment.defaultOutputDir)
  if (dates.length === 0) {
    throw new ProcessingError(
      'invalid-input',
      `요약할 영상이 없습니다: ${environment.defaultOutputDir}
다른 곳에 저장했다면 폴더를 직접 지정해 주세요: yt2script sum <영상폴더>`,
    )
  }
  for (;;) {
    const date = await chooseDate(dates, environment)
    environment.print('\n영상 (0 = 뒤로):')
    date.videos.forEach((video, index) => {
      environment.print(`  ${index + 1}) ${describeVideo(video)}`)
    })
    const video = await askUntilValid(environment, '번호: ', (answer) =>
      answer === '0' ? null : pickNumbered(date.videos, answer),
    )
    if (video) {
      return video.folder
    }
  }
}

function chooseDate(dates: SavedDate[], environment: CliEnvironment): Promise<SavedDate> {
  environment.print('\n날짜:')
  dates.forEach(({ date, videos }, index) => {
    const label = `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}`
    environment.print(`  ${index + 1}) ${label} (영상 ${videos.length}개)`)
  })
  return askUntilValid(environment, '번호: ', (answer) => pickNumbered(dates, answer))
}

function describeVideo({ title, whisperModels, hasSummary }: SavedVideoEntry): string {
  const models = whisperModels.map((name) => findWhisperModel(name)?.abbreviation).join(', ')
  return `${title}  ${models} · ${hasSummary ? '요약 있음' : '요약 없음'}`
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
