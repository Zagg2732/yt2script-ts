import { findWhisperModel, type MissingModel } from '../lib/index.js'
import { quotePath } from './quote.js'

/** 모델 파일이 없을 때, 그대로 붙여 넣어 실행할 수 있는 다운로드 명령을 알려준다. */
export function missingModelGuide(missing: MissingModel, platform: NodeJS.Platform): string {
  // PowerShell의 curl은 다른 명령의 별칭이라 curl.exe로 적는다.
  const curl = platform === 'win32' ? 'curl.exe' : 'curl'
  const size = findWhisperModel(missing.name)?.size
  return `Whisper 모델 파일이 없습니다: ${missing.name}${size ? ` (약 ${formatSize(size)})` : ''}

아래 명령을 실행해 내려받은 뒤 다시 실행해 주세요.
  ${curl} -fL -o ${quotePath(missing.path)} "${missing.url}"`
}

function formatSize(bytes: number): string {
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)}GB` : `${Math.round(bytes / 1e6)}MB`
}
