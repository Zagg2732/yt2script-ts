/** 사용자가 붙여 넣을 명령에 경로를 넣는다. PowerShell과 POSIX 셸은 큰따옴표 안의 $와 백틱을 해석한다. */
export function quotePath(path: string): string {
  const quote = /[$`]/.test(path) ? "'" : '"'
  return `${quote}${path}${quote}`
}
