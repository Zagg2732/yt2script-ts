// 유닉스 계열 OS(macOS/Linux)에서 이 파일을 Node.js로 직접 실행하도록 지정하는 셔뱅(Shebang)
// (Windows에서도 npm link로 전역 명령어를 만들 때 이 줄을 보고 Node 실행 래퍼를 생성함)
#!/usr/bin/env node
// 터미널에서 사용자에게 질문을 던지고 답변을 비동기(Promise)로 입력받기 위한 Node.js 내장 모듈
import { createInterface, type Interface } from 'node:readline/promises';
// file:// 형태의 URL을 운영체제에 맞는 일반 파일 경로 문자열로 변환하는 유틸리티
import { fileURLToPath } from 'node:url';
// 실제 yt-dlp 프로그램을 실행해 유튜브 영상 정보를 가져오는 함수를 라이브러리 배럴 파일에서 임포트
import { createYtDlpVideoInfoFetcher } from '../lib/index.js';
// 실제 CLI 인자 파싱 및 전체 실행 흐름을 담당하는 핵심 함수 임포트
import { runCli } from './run.js';

// 현재 파일 위치(import.meta.url, 빌드 후 기준 dist/cli/index.js)에서 두 단계 상위(프로젝트 루트) 기준 경로를 구하는 헬퍼 함수
const projectPath = (name: string) => fileURLToPath(new URL(`../../${name}`, import.meta.url));

// 터미널 입력 인터페이스(필요할 때만 생성하기 위해 처음엔 undefined로 둠)
let readline: Interface | undefined;
// 사용자가 입력 도중 Ctrl+C나 Ctrl+D로 입력을 강제 종료했을 때 이를 감지하기 위한 중단 컨트롤러
const closed = new AbortController();

// 대화형 모드에서 사용자에게 질문을 출력하고 입력값을 문자열로 받아오는 함수
async function ask(question: string): Promise<string | undefined> {
  // 아직 readline 인터페이스가 만들어지지 않았다면 최초 1회만 생성 (지연 초기화)
  // (비대화형 실행일 때는 불필요하게 표준 입력을 열어두지 않기 위함)
  if (!readline) {
    // 표준 입력(stdin)과 표준 출력(stdout)을 연결해 인터페이스 생성
    readline = createInterface({ input: process.stdin, output: process.stdout });
    // 터미널 입력이 닫히면(예: Ctrl+C) closed 신호를 중단(abort) 상태로 전환
    readline.once('close', () => closed.abort());
  }
  try {
    // 터미널에 질문을 띄우고 사용자 입력을 기다림 (입력 중 닫히면 signal을 통해 즉시 중단됨)
    return await readline.question(question, { signal: closed.signal });
  } catch (error) {
    // 사용자가 Ctrl+C 등으로 입력을 취소해서 발생한 에러라면 예외를 던지지 않고 undefined 반환
    if (closed.signal.aborted) {
      return undefined;
    }
    // 그 외 예상치 못한 에러는 그대로 상위로 전달
    throw error;
  }
}

// runCli를 실행하고 반환된 종료 코드(성공 시 0, 실패 시 1 등)를 프로세스 종료 코드로 설정
// process.argv.slice(2)는 ['node', '스크립트경로', ...실제인자]에서 앞의 2개를 뺀 사용자 입력 인자 배열
process.exitCode = await runCli(process.argv.slice(2), {
  // 입력과 출력이 모두 실제 터미널(TTY)에 연결되어 있는지 확인해 대화형 모드 여부 결정 (파이프나 리다이렉션 시 false)
  interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY),
  // 위에서 정의한 터미널 질문 함수 주입
  ask,
  // 일반 메시지 출력 함수 주입
  print: (line) => console.log(line),
  // 에러 메시지 출력 함수 주입
  printError: (line) => console.error(line),
  // 실제 운영 환경용 의존성 주입 (실제 yt-dlp 실행기 및 현재 시스템 시각 함수)
  dependencies: { fetchVideoInfo: createYtDlpVideoInfoFetcher(), now: () => new Date() },
  // 기본 결과 저장 폴더 경로 (프로젝트 루트/output)
  defaultOutputDir: projectPath('output'),
  // 에러 로그 저장 폴더 경로 (프로젝트 루트/logs)
  logsDir: projectPath('logs'),
});

// ask()가 한 번이라도 호출되어 readline이 열려 있었다면, 프로그램이 깔끔하게 종료되도록 인터페이스를 닫음
readline?.close();