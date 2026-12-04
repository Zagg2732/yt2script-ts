import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { runCommand } from '../../../src/lib/tools/run-command.js'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'yt2script-run-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const node = (script: string, stdinPath: string) =>
  runCommand(process.execPath, ['-e', script], { stdinPath })

describe('하위 프로세스의 stdin 입력', () => {
  it('파일 내용을 stdin으로 넘긴다', async () => {
    const path = join(dir, '한글과 이모티콘 입력 💀.txt')
    await writeFile(path, 'hello')

    const { stdout } = await node('process.stdin.pipe(process.stdout)', path)

    expect(stdout).toBe('hello')
  })

  it('프로세스가 실패하면 그 종료 코드를 알린다', async () => {
    const path = join(dir, 'big.bin')
    await writeFile(path, Buffer.alloc(8 * 1024 * 1024))

    await expect(node('process.exit(3)', path)).rejects.toMatchObject({ code: 3 })
  })

  it('프로세스가 입력을 다 읽지 않고 성공해도 출력을 돌려준다', async () => {
    const path = join(dir, 'big.bin')
    await writeFile(path, Buffer.alloc(8 * 1024 * 1024))

    const { stderr } = await node("process.stderr.write('bye')", path)

    expect(stderr).toBe('bye')
  })

  it('실행 중의 stdout을 줄 단위로도 알린다', async () => {
    const lines: string[] = []

    const { stdout } = await runCommand(
      process.execPath,
      ['-e', "process.stdout.write('a 1\\nb 2\\n')"],
      { onStdoutLine: (line) => lines.push(line) },
    )

    expect(lines).toEqual(['a 1', 'b 2'])
    expect(stdout).toBe('a 1\nb 2\n')
  })

  it('실행 중의 stderr를 줄 단위로도 알린다', async () => {
    const lines: string[] = []

    const { stderr } = await runCommand(
      process.execPath,
      ['-e', "process.stderr.write('x 10%\\nx 20%\\n')"],
      { onStderrLine: (line) => lines.push(line) },
    )

    expect(lines).toEqual(['x 10%', 'x 20%'])
    expect(stderr).toBe('x 10%\nx 20%\n')
  })

  it('입력 파일이 없으면 프로세스가 성공해도 실패한다', async () => {
    await expect(node('process.stdin.resume()', join(dir, 'missing'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })
})
