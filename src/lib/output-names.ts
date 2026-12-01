const FORBIDDEN_OR_SPACE = /[<>:"/\\|?*\s\p{Cc}]/gu
const MAX_TITLE_LENGTH = 50

export function folderName(videoId: string, title: string): string {
  const safeTitle = Array.from(title.replace(FORBIDDEN_OR_SPACE, '_'))
    .slice(0, MAX_TITLE_LENGTH)
    .join('')
    .replace(/\.+$/, '')
  return `${videoId}_${safeTitle}`
}

/** LLM 이름처럼 파일 이름에 넣을 글자에서 금지 문자와 공백을 바꾼다. */
export function fileNamePart(name: string): string {
  return name.replace(FORBIDDEN_OR_SPACE, '_')
}

export function dateFolderName(date: Date): string {
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`
}

export function localIsoString(date: Date): string {
  const offset = -date.getTimezoneOffset()
  const sign = offset < 0 ? '-' : '+'
  const hours = pad(Math.floor(Math.abs(offset) / 60))
  const minutes = pad(Math.abs(offset) % 60)
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  return `${day}T${time}${sign}${hours}:${minutes}`
}

/** 대본과 요약의 시각 표기 HH:MM:SS */
export function toClock(seconds: number): string {
  const whole = Math.floor(seconds)
  return [Math.floor(whole / 3600), Math.floor(whole / 60) % 60, whole % 60].map(pad).join(':')
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}
