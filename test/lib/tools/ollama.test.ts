import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import {
  createOllamaGenerator,
  createOllamaModelCheck,
  listOllamaModels,
  type OllamaGeneratorOptions,
  summaryPrompt,
} from '../../../src/lib/index.js'

const request = {
  model: 'gemma4:12b',
  prompt: '요약해 주세요',
  schema: { type: 'object' },
  contextLength: 4096,
}

/** Ollama 대신 정해진 응답을 돌려주고, 받은 요청을 기록한다. */
function responding(body: string, status = 200, options: OllamaGeneratorOptions = {}) {
  const sent: { url: string; body: unknown }[] = []
  const send: typeof fetch = async (url, init) => {
    sent.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : undefined })
    return new Response(body, { status })
  }
  return { sent, generate: createOllamaGenerator({ ...options, fetch: send }), fetch: send }
}

const DONE = '{"message":{"content":"{}"},"done":true,"done_reason":"stop"}'

const refused: typeof fetch = async () => {
  throw new TypeError('fetch failed')
}

describe('Ollama 요청', () => {
  it('실제 스트림 응답의 조각을 이어 답을 만든다', async () => {
    const stream = await readFile(
      new URL('../../fixtures/ollama-chat.ndjson', import.meta.url),
      'utf8',
    )

    const answer = await responding(stream).generate(request)

    expect(JSON.parse(answer)).toEqual({ color: '파란색' })
  })

  it('받는 대로 조각 수를 알리고, 글자 중간에서 끊겨 와도 답이 깨지지 않는다', async () => {
    const stream = [
      '{"message":{"content":"{\\"a\\":"},"done":false}',
      '{"message":{"content":"\\"한글\\"}"},"done":false}',
      '{"message":{"content":""},"done":true,"done_reason":"stop"}',
    ].join('\n')
    const bytes = new TextEncoder().encode(stream)
    // 7바이트씩 나눠 보내 줄과 한글의 중간에서 끊기게 한다.
    const send: typeof fetch = async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            for (let at = 0; at < bytes.length; at += 7) {
              controller.enqueue(bytes.slice(at, at + 7))
            }
            controller.close()
          },
        }),
      )
    const counts: number[] = []

    const answer = await createOllamaGenerator({ fetch: send })({
      ...request,
      onToken: (count) => counts.push(count),
    })

    expect(JSON.parse(answer)).toEqual({ a: '한글' })
    expect(counts).toEqual([1, 2])
  })

  it('형식, context 길이를 지정하고 생각 모드와 입력 자르기를 끈다', async () => {
    const { sent, generate } = responding(
      '{"message":{"content":"{}"},"done":true,"done_reason":"stop"}',
    )

    await generate(request)

    expect(sent).toEqual([
      {
        url: 'http://localhost:11434/api/chat',
        body: expect.objectContaining({
          model: 'gemma4:12b',
          messages: [{ role: 'user', content: '요약해 주세요' }],
          format: { type: 'object' },
          think: false,
          truncate: false,
          options: expect.objectContaining({ num_ctx: 4096 }),
        }),
      },
    ])
  })

  it('요약이 끝나도 모델을 2분 동안만 메모리에 남긴다', async () => {
    const { sent, generate } = responding(DONE)

    await generate(request)

    expect(sent[0]?.body).toMatchObject({ keep_alive: '2m' })
  })

  it('모델을 남겨 둘 시간을 바꿀 수 있다', async () => {
    const { sent, generate } = responding(DONE, 200, { keepAlive: 0 })

    await generate(request)

    expect(sent[0]?.body).toMatchObject({ keep_alive: 0 })
  })

  it.each([
    // 두 문구는 실제 Ollama 0.40.19의 HTTP 400 응답이다.
    '{"error":"request (16732 tokens) exceeds the available context size (2048 tokens), try increasing it"}',
    '{"error":"the prompt is longer than the context length currently available to the model"}',
  ])('입력이 context를 넘으면 현재 설정값과 함께 알린다: %s', async (body) => {
    await expect(responding(body, 400).generate(request)).rejects.toMatchObject({
      kind: 'summary-failed',
      message: `대본이 context 설정값보다 큽니다.
* 현재 설정값: ${request.contextLength}`,
      external: { tool: 'ollama', exitCode: 400, stderr: body },
    })
  })

  it('없는 모델은 도구 없음이다', async () => {
    const body = '{"error":"model \'no-such-model:1b\' not found"}'

    await expect(responding(body, 404).generate(request)).rejects.toMatchObject({
      kind: 'tool-missing',
    })
  })

  it('연결할 수 없으면 도구 없음이다', async () => {
    await expect(createOllamaGenerator({ fetch: refused })(request)).rejects.toMatchObject({
      kind: 'tool-missing',
      message: expect.stringContaining('http://localhost:11434'),
    })
    await expect(listOllamaModels({ fetch: refused })).rejects.toMatchObject({
      kind: 'tool-missing',
    })
  })

  it.each([
    ['답이 한도에서 끊기면', '{"message":{"content":"{\\"a"},"done":true,"done_reason":"length"}'],
    ['끝 표시 없이 끊기면', '{"message":{"content":"{"},"done":false}'],
    ['도중에 오류를 보내면', '{"error":"CUDA out of memory"}'],
    ['응답이 JSON이 아니면', '<html>'],
  ])('%s 요약 실패다', async (_name, body) => {
    await expect(responding(body).generate(request)).rejects.toMatchObject({
      kind: 'summary-failed',
      external: { tool: 'ollama' },
    })
  })

  it('설치된 모델 이름 목록을 돌려준다', async () => {
    const { fetch } = responding('{"models":[{"name":"gemma4:12b"},{"name":"qwen3:8b"}]}')

    expect(await listOllamaModels({ fetch })).toEqual(['gemma4:12b', 'qwen3:8b'])
  })
})

describe('요약 모델 확인', () => {
  const { fetch } = responding('{"models":[{"name":"gemma4:12b"},{"name":"llama3:latest"}]}')
  const check = createOllamaModelCheck({ fetch })

  it.each(['gemma4:12b', 'llama3:latest', 'llama3'])('설치된 %s 는 통과한다', async (model) => {
    await expect(check(model)).resolves.toBeUndefined()
  })

  it.each(['gemma4', 'qwen3:8b'])('없는 %s 는 설치된 모델과 받는 법을 알린다', async (model) => {
    await expect(check(model)).rejects.toMatchObject({
      kind: 'tool-missing',
      message: expect.stringContaining(
        `설치된 모델: gemma4:12b, llama3:latest\n받으려면: ollama pull ${model}`,
      ),
    })
  })
})

describe('요약 지시문', () => {
  it('제목, 시각이 붙은 대본, 답의 형식을 담는다', () => {
    const prompt = summaryPrompt('새 기능 소개', [
      { start: 0, end: 2, text: '안녕하세요' },
      { start: 3725.9, end: 3730, text: '마칩니다' },
    ])

    expect(prompt).toContain('<video_title>\n새 기능 소개\n</video_title>')
    expect(prompt).toContain('[00:00:00] 안녕하세요\n[01:02:05] 마칩니다')
    expect(prompt).toContain('"watchPoints"')
  })
})
