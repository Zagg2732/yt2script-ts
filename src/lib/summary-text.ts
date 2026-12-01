import { toClock } from './output-names.js'
import type { Summary } from './summary.js'

/** 사람이 읽는 요약 txt */
export function summaryText(summary: Summary): string {
  const sections: [string, string[]][] = [
    ['한 줄 요약', [summary.oneLine]],
    ['핵심 내용', summary.keyPoints.map((point) => `- ${point}`)],
    ['세부 정리', summary.details.map(({ start, content }) => `[${toClock(start)}] ${content}`)],
    ['주요 용어', summary.terms.map(({ term, description }) => `- ${term}: ${description}`)],
    [
      '시청 포인트',
      summary.watchPoints.flatMap(({ audience, reason, scenes }) => [
        `- ${audience}: ${reason}`,
        ...scenes.map(({ start, description }) => `  [${toClock(start)}] ${description}`),
      ]),
    ],
    ['AI 기술', [summary.aiTech.join(', ') || '없음']],
    ['일반 기술', [summary.generalTech.join(', ') || '없음']],
  ]
  return `${sections.map(([title, lines]) => [`## ${title}`, ...lines].join('\n')).join('\n\n')}\n`
}
