/** 시간대 오프셋을 붙인 로컬 시각. 예: 2026-12-04T16:13:37+09:00 */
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
