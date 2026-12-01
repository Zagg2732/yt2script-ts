import { ProcessingError } from './errors.js'

// 지원 언어 목록은 whisper.cpp가 판단한다. 여기서는 언어 코드 형식만 검사한다.
const LANGUAGE_CODE = /^[a-z]{2,3}$/

/** 지정하지 않았거나 auto이면 undefined(자동 감지)를 돌려준다. */
export function parseLanguage(input: string | undefined): string | undefined {
  const code = input?.trim().toLowerCase()
  if (!code || code === 'auto') {
    return undefined
  }
  if (!LANGUAGE_CODE.test(code)) {
    throw new ProcessingError(
      'invalid-input',
      `언어 코드가 잘못되었습니다: ${input}\nko, en처럼 2~3자 코드를 넣거나 비워 두면 자동으로 감지합니다.`,
    )
  }
  return code
}
