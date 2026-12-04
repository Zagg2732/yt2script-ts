import { rename, writeFile } from 'node:fs/promises'

export function toJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

/** 임시 파일에 쓴 뒤 이름을 바꿔, 중간에 끊겨도 반쯤 쓴 파일이 남지 않게 한다. */
export async function writeAtomically(path: string, content: string): Promise<void> {
  const temporaryPath = `${path}.tmp`
  await writeFile(temporaryPath, content, 'utf8')
  await rename(temporaryPath, path)
}
