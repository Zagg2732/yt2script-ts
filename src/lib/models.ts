export const WHISPER_MODELS = [
  { name: 'tiny', abbreviation: 'tiny' },
  { name: 'base', abbreviation: 'base' },
  { name: 'small', abbreviation: 'small' },
  { name: 'medium', abbreviation: 'medium' },
  { name: 'large-v3', abbreviation: 'large' },
  { name: 'large-v3-turbo', abbreviation: 'turbo' },
] as const;

export type WhisperModel = (typeof WHISPER_MODELS)[number];
export type WhisperModelName = WhisperModel['name'];

export function findWhisperModel(name: string): WhisperModel | undefined {
  return WHISPER_MODELS.find((model) => model.name === name);
}
