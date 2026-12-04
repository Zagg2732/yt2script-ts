import { execFile } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import type { ExternalFailure } from '../core/errors.js'

export type RunCommand = (
  command: string,
  args: string[],
  options?: {
    cwd?: string
    stdinPath?: string
    /** 진행 상황을 보여줄 수 있게 실행 중에 줄마다 알린다. */
    onStdoutLine?: (line: string) => void
    onStderrLine?: (line: string) => void
  },
) => Promise<{ stdout: string; stderr?: string }>

const execFileAsync = promisify(execFile)
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024

export const runCommand: RunCommand = async (command, args, options) => {
  const running = execFileAsync(command, args, {
    ...(options?.cwd === undefined ? {} : { cwd: options.cwd }),
    encoding: 'utf8',
    maxBuffer: MAX_OUTPUT_BYTES,
    windowsHide: true,
  })
  if (options?.onStdoutLine && running.child.stdout) {
    createInterface({ input: running.child.stdout }).on('line', options.onStdoutLine)
  }
  if (options?.onStderrLine && running.child.stderr) {
    createInterface({ input: running.child.stderr }).on('line', options.onStderrLine)
  }
  const { stdin } = running.child
  if (options?.stdinPath === undefined || !stdin) {
    return running
  }

  const [ran, fed] = await Promise.allSettled([
    running,
    pipeline(createReadStream(options.stdinPath), stdin),
  ])
  // 프로세스가 먼저 실패하면 입력 파이프도 끊기므로, 프로세스의 오류를 우선한다.
  if (ran.status === 'rejected') {
    throw ran.reason
  }
  // 입력을 다 읽지 않고 성공한 프로세스는 실패가 아니다. 파일을 열거나 읽지 못한 오류만 알린다.
  if (fed.status === 'rejected' && isFileReadError(fed.reason)) {
    throw fed.reason
  }
  return ran.value
}

function isFileReadError(error: unknown): boolean {
  const { syscall } = error as { syscall?: unknown }
  return syscall === 'open' || syscall === 'read'
}

/** 실행 오류에서 종료 코드와 stderr를 뽑는다. */
export function toExternalFailure(
  tool: ExternalFailure['tool'],
  args: string[],
  error: unknown,
): ExternalFailure {
  const { code, stderr } = error as { code?: unknown; stderr?: unknown }
  return {
    tool,
    args,
    exitCode: typeof code === 'number' ? code : null,
    stderr: typeof stderr === 'string' ? stderr.trim() : '',
  }
}
