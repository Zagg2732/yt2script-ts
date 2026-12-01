import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

export type RunCommand = (
  command: string,
  args: string[],
  options?: { cwd: string },
) => Promise<{ stdout: string }>

const execFileAsync = promisify(execFile)
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024

export const runCommand: RunCommand = (command, args, options) =>
  execFileAsync(command, args, {
    ...options,
    encoding: 'utf8',
    maxBuffer: MAX_OUTPUT_BYTES,
    windowsHide: true,
  })
