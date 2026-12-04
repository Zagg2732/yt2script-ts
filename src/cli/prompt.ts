import { ProcessingError } from '../lib/index.js'
import type { CliEnvironment } from './environment.js'

/** 사용자가 입력을 끝내거나 취소했다. */
export class Cancelled extends Error {}

export async function askUntilValid<T>(
  environment: CliEnvironment,
  question: string,
  read: (answer: string) => T,
): Promise<T> {
  for (;;) {
    const answer = await askOnce(environment, question)
    try {
      return read(answer)
    } catch (error) {
      if (!(error instanceof ProcessingError)) {
        throw error
      }
      environment.printError(error.message)
    }
  }
}

export async function askOnce(environment: CliEnvironment, question: string): Promise<string> {
  const answer = await environment.ask(question)
  if (answer === undefined) {
    throw new Cancelled()
  }
  return answer.trim()
}

export function pickNumbered<T>(items: T[], answer: string): T {
  const item = items[Number(answer) - 1]
  if (item === undefined) {
    throw new ProcessingError('invalid-input', `목록의 번호를 입력해 주세요: ${answer}`)
  }
  return item
}

export function unquote(text: string): string {
  return text.replace(/^(["'])(.*)\1$/, '$2')
}

/** 같은 작업을 질문 없이 다시 실행하는 명령을 알려 준다. */
export function printCommand(command: string, environment: CliEnvironment): void {
  environment.print('\n다음에 바로 실행하려면 아래 명령을 입력해 주세요.')
  environment.print(`  ${command}\n`)
}
