// 저장된 대본으로 요약만 다시 한다. 기존 파일은 바꾸지 않고 새 이름으로 저장한다.
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { ProcessingError } from '../core/errors.js'
import { findWhisperModel, type WhisperModelName } from '../core/models.js'
import type { OnProgress, Step } from '../core/types.js'
import { fileNamePart } from '../storage/output-names.js'
import { readSavedVideo } from '../storage/saved-video.js'
import { toJson, writeAtomically } from '../storage/write-file.js'
import { summaryText } from '../summary/format.js'
import {
  createSummary,
  type Dependencies,
  inStage,
  type SuccessResult,
  type SummaryOptions,
} from './process-video.js'

export type SummarizeSavedDependencies = Pick<
  Dependencies,
  'checkSummaryModel' | 'generate' | 'now'
>

export interface SummarizeSavedRequest {
  /** run이 만든 영상 폴더 */
  folder: string
  whisperModel: WhisperModelName
  summary: SummaryOptions
}

/** 실패하면 파일을 만들지 않고 ProcessingError를 던진다. 대본은 이미 저장되어 있다. */
export async function summarizeSaved(
  request: SummarizeSavedRequest,
  dependencies: SummarizeSavedDependencies,
  onProgress: OnProgress = () => {},
): Promise<{ resultPath: string; result: SuccessResult }> {
  const step: Step = (stage, work) => inStage(stage, work, onProgress)
  const { folder, video, transcripts } = await readSavedVideo(request.folder)
  const saved = transcripts.find((item) => item.model === request.whisperModel)
  const whisper = findWhisperModel(request.whisperModel)
  if (!saved || !whisper) {
    throw new ProcessingError(
      'invalid-input',
      `Whisper 모델 ${request.whisperModel}의 대본이 없습니다: ${folder}`,
    )
  }
  const { processedAt, ...transcript } = saved
  const { model } = request.summary

  await step('check-model', () => dependencies.checkSummaryModel(model))
  const summary = await createSummary(
    video.title,
    transcript,
    request.summary,
    dependencies,
    step,
    onProgress,
  )

  const result: SuccessResult = {
    formatVersion: 1,
    video,
    processedAt,
    models: { whisper: transcript.model, summary: model },
    status: 'success',
    transcript,
    summary,
  }
  return step('save-result', async () => {
    const suffix = `${whisper.abbreviation}-${fileNamePart(model)}`
    const name = await unusedSuffix(folder, suffix)
    const summaryPath = join(folder, `summary-${name}`)
    await writeAtomically(`${summaryPath}.json`, toJson(summary))
    await writeAtomically(`${summaryPath}.txt`, summaryText(summary))
    // 결과 JSON은 완료 표시이므로 마지막에 저장한다.
    const resultPath = join(folder, `result-${name}.json`)
    await writeAtomically(resultPath, toJson(result))
    return { resultPath, result }
  })
}

/**
 * 결과나 요약 파일이 이미 있으면 가장 큰 번호 다음을 붙인다.
 * 중간 번호를 지워도 다시 쓰지 않아, 번호가 클수록 최신이다.
 */
async function unusedSuffix(folder: string, suffix: string): Promise<string> {
  const numbers: number[] = []
  for (const name of await readdir(folder)) {
    for (const prefix of [`result-${suffix}`, `summary-${suffix}`]) {
      const match = name.startsWith(prefix)
        ? /^(?:_(\d+))?\.(?:json|txt)$/.exec(name.slice(prefix.length))
        : null
      if (match) {
        numbers.push(Number(match[1] ?? 0))
      }
    }
  }
  return numbers.length === 0 ? suffix : `${suffix}_${Math.max(...numbers) + 1}`
}
