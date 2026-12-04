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

function pad(value: number): string {
  return String(value).padStart(2, '0')
}
