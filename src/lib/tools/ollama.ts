import { type ExternalFailure, ProcessingError } from '../core/errors.js'
import type { CheckSummaryModel, GenerateAnswer } from '../core/types.js'

export const OLLAMA_URL = 'http://localhost:11434'

const CONTEXT_EXCEEDED = /exceeds the available context size|longer than the context length/i

/** 요약이 끝난 뒤 모델을 메모리에 남겨 두는 시간. 그사이 다음 요약이 오면 다시 올리지 않는다. */
export const OLLAMA_KEEP_ALIVE = '2m'

export interface OllamaOptions {
  baseUrl?: string
  fetch?: typeof fetch
}

export interface OllamaGeneratorOptions extends OllamaOptions {
  /**
   * 마지막 요청 뒤 모델을 메모리에 남겨 두는 시간. Ollama의 keep_alive 값이다.
   * '30s', '10m' 같은 기간이나 초 단위 숫자. 0이면 바로 내리고, 음수면 계속 남긴다.
   */
  keepAlive?: string | number
}

export async function listOllamaModels(options: OllamaOptions = {}): Promise<string[]> {
  const response = await request(options, '/api/tags', [])
  const data = (await response.json()) as { models?: { name?: unknown }[] }
  return (data.models ?? []).flatMap(({ name }) => (typeof name === 'string' ? [name] : []))
}

export function createOllamaModelCheck(options: OllamaOptions = {}): CheckSummaryModel {
  return async (model) => {
    const installed = await listOllamaModels(options)
    // 태그를 생략한 이름은 Ollama에서 latest를 가리킨다.
    const wanted = model.includes(':') ? model : `${model}:latest`
    if (!installed.includes(wanted)) {
      throw new ProcessingError(
        'tool-missing',
        `Ollama에 요약 모델이 없습니다: ${model}
설치된 모델: ${installed.join(', ') || '없음'}
받으려면: ollama pull ${model}`,
      )
    }
  }
}

export function createOllamaGenerator(options: OllamaGeneratorOptions = {}): GenerateAnswer {
  return async ({ model, prompt, schema, contextLength, onToken }) => {
    const args = [`model=${model}`, `num_ctx=${contextLength}`]
    const body = {
      model,
      messages: [{ role: 'user', content: prompt }],
      format: schema,
      think: false,
      // 긴 생성은 응답 헤더를 기다리는 fetch의 제한 시간을 넘길 수 있어 나눠 받는다.
      stream: true,
      // 입력이 context를 넘으면 잘라서 처리하지 말고 거절하게 한다.
      truncate: false,
      options: { num_ctx: contextLength, temperature: 0.2 },
      keep_alive: options.keepAlive ?? OLLAMA_KEEP_ALIVE,
    }
    const response = await request(options, '/api/chat', args, body, contextLength)
    return readAnswer(response, args, onToken)
  }
}

async function request(
  { baseUrl = OLLAMA_URL, fetch: send = fetch }: OllamaOptions,
  path: string,
  args: string[],
  body?: object,
  contextLength?: number,
): Promise<Response> {
  let response: Response
  try {
    response = await send(
      `${baseUrl}${path}`,
      body ? { method: 'POST', body: JSON.stringify(body) } : undefined,
    )
  } catch (error) {
    throw new ProcessingError(
      'tool-missing',
      `Ollama에 연결할 수 없습니다. 설치하고 실행한 뒤 다시 시도해 주세요: ${baseUrl}`,
      { cause: error, external: external(args, null, '') },
    )
  }
  if (!response.ok) {
    throw httpError(response.status, await response.text(), args, contextLength)
  }
  return response
}

function httpError(
  status: number,
  text: string,
  args: string[],
  contextLength: number | undefined,
): ProcessingError {
  const options = { cause: text, external: external(args, status, text) }
  if (status === 404) {
    return new ProcessingError('tool-missing', 'Ollama에 해당 요약 모델이 없습니다.', options)
  }
  if (CONTEXT_EXCEEDED.test(text)) {
    return new ProcessingError(
      'summary-failed',
      `대본이 context 설정값보다 큽니다.
* 현재 설정값: ${contextLength}`,
      options,
    )
  }
  return failed(options)
}

/** 한 줄에 JSON 하나인 스트림에서 답을 받는 대로 이어 붙인다. */
async function readAnswer(
  response: Response,
  args: string[],
  onToken: ((count: number) => void) | undefined,
): Promise<string> {
  let answer = ''
  let tokens = 0
  let doneReason: unknown
  /** 실패했을 때 로그에 남길 응답의 끝부분 */
  let received = ''

  const consume = (line: string) => {
    if (!line.trim()) {
      return
    }
    received = `${received}${line}\n`.slice(-2000)
    const chunk = JSON.parse(line) as {
      message?: { content?: string }
      done?: boolean
      done_reason?: string
      error?: string
    }
    if (chunk.error) {
      throw new Error(chunk.error)
    }
    if (chunk.message?.content) {
      answer += chunk.message.content
      onToken?.(++tokens)
    }
    if (chunk.done) {
      doneReason = chunk.done_reason
    }
  }

  try {
    const decoder = new TextDecoder()
    let buffer = ''
    for await (const bytes of response.body ?? []) {
      buffer += decoder.decode(bytes, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      lines.forEach(consume)
    }
    consume(buffer + decoder.decode())
  } catch (error) {
    throw failed({ cause: error, external: external(args, response.status, received) })
  }
  if (doneReason !== 'stop') {
    // length면 답이 context 한도에서 끊긴 것이다. 같은 요청을 다시 해도 같다.
    const why = `done_reason=${String(doneReason)}`
    throw failed({ cause: why, external: external(args, response.status, why) })
  }
  return answer
}

function failed(options: { cause: unknown; external: ExternalFailure }): ProcessingError {
  return new ProcessingError(
    'summary-failed',
    '요약에 실패했습니다. 자세한 내용은 에러 로그를 확인해 주세요.',
    options,
  )
}

function external(args: string[], status: number | null, stderr: string): ExternalFailure {
  return { tool: 'ollama', args, exitCode: status, stderr }
}
