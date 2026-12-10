export {
  type ExternalFailure,
  type FailureKind,
  type MissingModel,
  ProcessingError,
  type Stage,
  type UnavailableReason,
} from './core/errors.js'
export { parseLanguage } from './core/language.js'
export {
  findWhisperModel,
  WHISPER_MODELS,
  type WhisperModel,
  type WhisperModelName,
} from './core/models.js'
export { localIsoString } from './core/time.js'
export type {
  CheckModel,
  CheckSummaryModel,
  ConvertToWav,
  DownloadAudio,
  FetchVideoInfo,
  GenerateAnswer,
  GenerateRequest,
  LiveStatus,
  OnProgress,
  ProgressEvent,
  StageProgress,
  Transcribe,
  Transcript,
  TranscriptDocument,
  TranscriptSegment,
  VideoInfo,
} from './core/types.js'
export { parseVideoLink, type VideoId, videoUrl } from './core/video-link.js'
export {
  type Dependencies,
  type FailedResult,
  type PartialResult,
  type ProcessOutcome,
  type ProcessRequest,
  processVideo,
  type ResultDocument,
  type SuccessResult,
  type SummaryDocument,
  type SummaryOptions,
} from './pipeline/process-video.js'
export {
  type SummarizeSavedDependencies,
  type SummarizeSavedRequest,
  summarizeSaved,
} from './pipeline/summarize-saved.js'
export {
  listSavedVideos,
  readSavedVideo,
  type SavedDate,
  type SavedTranscript,
  type SavedVideo,
  type SavedVideoEntry,
} from './storage/saved-video.js'
export {
  type SummarizeOutcome,
  type SummarizeProgress,
  type SummarizeRequest,
  summarize,
} from './summary/generate.js'
export { summaryPrompt } from './summary/prompt.js'
export {
  type ParsedSummary,
  parseSummary,
  SUMMARY_JSON_SCHEMA,
  type Summary,
} from './summary/schema.js'
export { createFfmpegWavConverter } from './tools/ffmpeg.js'
export {
  createOllamaGenerator,
  createOllamaModelCheck,
  listOllamaModels,
  OLLAMA_KEEP_ALIVE,
  OLLAMA_URL,
  type OllamaGeneratorOptions,
  type OllamaOptions,
} from './tools/ollama.js'
export type { RunCommand } from './tools/run-command.js'
export { createWhisperModelCheck, createWhisperTranscriber } from './tools/whisper.js'
export { createYtDlpAudioDownloader, createYtDlpVideoInfoFetcher } from './tools/yt-dlp.js'
