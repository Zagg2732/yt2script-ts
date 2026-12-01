/** size는 모델 파일의 바이트 수 */
export const WHISPER_MODELS = [
  { name: 'tiny', abbreviation: 'tiny', size: 77691713 },
  { name: 'base', abbreviation: 'base', size: 147951465 },
  { name: 'small', abbreviation: 'small', size: 487601967 },
  { name: 'medium', abbreviation: 'medium', size: 1533763059 },
  { name: 'large-v3', abbreviation: 'large', size: 3095033483 },
  { name: 'large-v3-turbo', abbreviation: 'turbo', size: 1624555275 },
] as const

export type WhisperModel = (typeof WHISPER_MODELS)[number]
export type WhisperModelName = WhisperModel['name']

export function findWhisperModel(name: string): WhisperModel | undefined {
  return WHISPER_MODELS.find((model) => model.name === name)
}
