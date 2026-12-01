# yt2script

YouTube 영상 링크 하나를 주면 음성을 내려받아 **대본**을 만들고 **한국어 요약**까지 하는 CLI입니다. 전사는 [whisper.cpp](https://github.com/ggml-org/whisper.cpp), 요약은 [Ollama](https://ollama.com)로 내 컴퓨터에서 합니다.

```text
YouTube 링크 → 음성 내려받기 → WAV 변환 → 전사(whisper.cpp) → 요약(Ollama) → 파일 저장
```

요약에는 한 줄 요약, 핵심 내용, 시각이 붙은 세부 정리, 주요 용어, 시청 포인트, AI 기술과 일반 기술 목록이 담깁니다.

## 확인한 환경

| 환경                                       | 상태                     |
| ------------------------------------------ | ------------------------ |
| Windows 11, NVIDIA RTX 5070 Ti (16GB)      | 통과                     |
| macOS (MacBook M4 Pro, 24GB)               | 통과                     |
| Linux/WSL                                  | 통과  |

GitHub Actions에서는 Windows, macOS, Linux의 자동 테스트만 돌립니다.

## 요구사항

| 도구                                                                   | 쓰는 곳                       | 없을 때 보이는 안내              |
| ---------------------------------------------------------------------- | ----------------------------- | -------------------------------- |
| [Node.js](https://nodejs.org) 26 이상                                  | 프로그램 실행                 |                                  |
| [yt-dlp](https://github.com/yt-dlp/yt-dlp)                             | 영상 정보 조회, 음성 내려받기 | `yt-dlp를 찾을 수 없습니다`      |
| [ffmpeg](https://ffmpeg.org)                                           | 전사용 WAV 변환               | `ffmpeg를 찾을 수 없습니다`      |
| [whisper.cpp](https://github.com/ggml-org/whisper.cpp) (`whisper-cli`) | 전사                          | `whisper-cli를 찾을 수 없습니다` |
| Whisper 모델 파일                                                      | 전사                          | `Whisper 모델 파일이 없습니다`   |
| [Ollama](https://ollama.com)와 요약 모델                               | 요약                          | `Ollama에 연결할 수 없습니다`    |

요약 없이 대본만 만들면(`--no-summary`) Ollama는 필요 없습니다.

## 설치

### Windows (PowerShell)

**1. Node.js, Git, yt-dlp, ffmpeg, Ollama**

```powershell
winget install --id OpenJS.NodeJS --exact
winget install --id yt-dlp.yt-dlp --exact
winget install --id Gyan.FFmpeg --exact
winget install --id Ollama.Ollama --exact
```

**2. whisper.cpp**

NVIDIA GPU용 빌드(약 736MB)를 받습니다. 정식 버전 v1.9.6에는 Windows 실행 파일이 없어 nightly 빌드 `b5907`을 씁니다.

```powershell
curl.exe -L -o "$env:USERPROFILE\Downloads\whisper-cuda.zip" https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-win-cuda-12.4.0-x64.zip
```

파일이 온전한지 확인합니다. `True`가 나와야 합니다.

```powershell
(Get-FileHash "$env:USERPROFILE\Downloads\whisper-cuda.zip" -Algorithm SHA256).Hash -eq '34f872ce724ca1ff0a4afca481853e5ee74250f8cb22153e499f953562846039'
```

```powershell
Expand-Archive "$env:USERPROFILE\Downloads\whisper-cuda.zip" -DestinationPath "$env:LOCALAPPDATA\Programs\whisper.cpp"
```

NVIDIA GPU가 없으면 위 대신 CPU 빌드 [`whisper-bin-x64.zip`](https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip)(약 9MB)을 같은 위치에 압축 해제합니다.

**3. PATH 등록**

시작 메뉴에서 **"계정의 환경 변수 편집"** 을 열고, `Path`에 아래 폴더를 추가합니다. 압축 안의 구조가 다르면 `whisper-cli.exe`가 있는 폴더를 추가하세요.

```text
%LOCALAPPDATA%\Programs\whisper.cpp\Release
```

### macOS

[Homebrew](https://brew.sh)가 필요합니다.

```bash
brew install node git yt-dlp ffmpeg whisper.cpp ollama
brew services start ollama
```

### Linux, WSL

Node.js 26은 배포판 저장소의 버전이 낮을 수 있으니 [nodejs.org](https://nodejs.org/en/download)의 안내를 따르세요. 아래는 Ubuntu, Debian 예시입니다.

```bash
sudo apt install git curl ffmpeg cmake build-essential
```

yt-dlp는 배포판 패키지가 오래됐을 수 있어 [공식 설치 안내](https://github.com/yt-dlp/yt-dlp/wiki/Installation)의 실행 파일을 받습니다. `~/.local/bin`이 PATH에 있어야 합니다.

```bash
mkdir -p ~/.local/bin
curl -L https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o ~/.local/bin/yt-dlp
chmod a+rx ~/.local/bin/yt-dlp
```

whisper.cpp는 소스를 빌드합니다. NVIDIA GPU를 쓰려면 CUDA를 먼저 설치하고 첫 `cmake` 줄에 `-DGGML_CUDA=1`을 붙입니다.

```bash
git clone https://github.com/ggml-org/whisper.cpp.git
cd whisper.cpp
cmake -B build
cmake --build build -j --config Release
```

빌드가 끝나면 `build/bin` 폴더를 PATH에 추가합니다.

Ollama는 [공식 설치 스크립트](https://ollama.com/download/linux)로 설치합니다. 프로그램은 `http://localhost:11434`의 Ollama에 접속하므로, WSL에서는 WSL 안에 설치합니다.

```bash
curl -fsSL https://ollama.com/install.sh | sh
```

### 설치 확인

모든 명령이 버전이나 사용법을 출력하면 됩니다.

```bash
node --version
yt-dlp --version
ffmpeg -version
whisper-cli --help
ollama --version
```

## 프로그램 설치

```bash
git clone https://github.com/Zagg2732/yt2script-ts.git
cd yt2script-ts
npm ci
npm run build
npm link
```

`npm link`는 `yt2script` 명령을 이 컴퓨터에 등록합니다. 코드를 새로 받은 뒤에는 `npm ci`와 `npm run build`를 다시 실행합니다.

## 모델 받기

프로그램은 모델을 내려받지 않습니다. 직접 받아 두어야 합니다.

### Whisper 모델 (전사)

저장소의 `models` 폴더에 `ggml-<모델이름>.bin`으로 저장합니다. 하나만 받으면 됩니다. 없는 모델로 실행하면 그 모델을 받는 명령을 알려주고 종료합니다.

| 모델             | 파일 크기 | 필요 메모리    |
| ---------------- | --------- | -------------- |
| `tiny`           | 약 78MB   | 약 273MB       |
| `base`           | 약 148MB  | 약 388MB       |
| `small`          | 약 488MB  | 약 852MB       |
| `medium`         | 약 1.5GB  | 약 2.1GB       |
| `large-v3`       | 약 3.1GB  | 약 3.9GB       |
| `large-v3-turbo` | 약 1.6GB  | 공식 수치 없음 |

메모리는 [whisper.cpp 문서](https://github.com/ggml-org/whisper.cpp#memory-usage)의 값입니다.

아래는 `large-v3`를 받는 예시입니다.

Windows (PowerShell):

```powershell
New-Item -ItemType Directory -Force models
curl.exe -L -C - -o models\ggml-large-v3.bin https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3.bin
```

macOS, Linux:

```bash
mkdir -p models
curl -L -C - -o models/ggml-large-v3.bin https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3.bin
```

### 요약 모델

Ollama에 설치한 모델 가운데 고릅니다. 개발과 확인에는 `gemma4:12b`(약 8GB)를 썼습니다.

```bash
ollama pull gemma4:12b
```

## 사용법

### 영상 처리: `run`

하나씩 물어보게 하려면:

```bash
yt2script run
```

바로 실행하려면:

```bash
yt2script run "https://www.youtube.com/watch?v=<영상ID>" --whisper-model large-v3 --summary-model gemma4:12b
```

`--summary-model`을 생략하면 최근에 쓴 요약 모델을 씁니다.

### 요약만 다시: `sum`

저장된 대본으로 AI요약을 다시 합니다.
```bash
yt2script sum
```

날짜와 영상을 번호로 고릅니다. 폴더를 직접 지정할 수도 있습니다.

```bash
yt2script sum "output/<날짜>/<영상ID>_<제목>" --summary-model gemma4:12b
```

`sum`은 기존 파일을 덮어쓰지 않고, 같은 모델의 결과가 있으면 `_1`, `_2`를 붙입니다. 목록에는 기본 저장 위치(`output`)의 영상만 나옵니다.

### 옵션

| 옵션                           | 설명                                                            | `run` | `sum` |
| ------------------------------ | --------------------------------------------------------------- | :---: | :---: |
| `-w`, `--whisper-model <이름>` | `tiny`, `base`, `small`, `medium`, `large-v3`, `large-v3-turbo` |   ○   |   ○   |
| `--summary-model <이름>`       | Ollama 요약 모델                                                |   ○   |   ○   |
| `--no-summary`                 | 요약 없이 대본만 만듦                                           |   ○   |       |
| `-l`, `--language <코드>`      | 영상에서 말하는 언어(`ko`, `en` 등). 생략하면 자동 감지         |   ○   |       |
| `-o`, `--output <폴더>`        | 저장 위치. 기본은 저장소의 `output`                             |   ○   |       |
| `-h`, `--help`                 | 사용법                                                          |   ○   |   ○   |

`sum`의 `-w`는 대본이 여러 개일 때 어느 것을 요약할지 고릅니다.

종료 코드는 성공 `0`, 실패 `1`, `run`에서 대본은 저장했지만 요약만 실패하면 `2`입니다.

### 설정

저장소 루트에 `.env`를 만들면 기본값을 바꿀 수 있습니다([.env.example](.env.example)). 같은 이름의 환경 변수가 있으면 그 값이 우선합니다.

| 이름                                | 기본값  | 설명                                              |
| ----------------------------------- | ------- | ------------------------------------------------- |
| `YT2SCRIPT_SUMMARY_CONTEXT_LENGTH`  | `98304` | 요약 모델의 context 길이(2048 이상)               |
| `YT2SCRIPT_SUMMARY_RETRIES`         | `2`     | 요약 응답의 형식이 틀렸을 때 다시 요청하는 횟수(0~5) |

context가 클수록 긴 대본이 들어가지만 GPU 메모리를 더 씁니다.

### 결과

```text
output/<처리일 YYYYMMDD>/<영상ID>_<제목>/
├─ audio.<확장자>                  내려받은 원본 음성
├─ transcript-<약어>.txt / .json   시각이 붙은 대본
├─ summary-<약어>-<LLM>.txt / .json  요약
└─ result-<약어>-<LLM>.json        영상 정보, 처리 상태, 대본, 요약
```

- 약어는 `large-v3`가 `large`, `large-v3-turbo`가 `turbo`이고 나머지는 모델 이름과 같습니다.
- 요약 모델 이름의 파일 이름에 쓸 수 없는 글자는 `_`로 바꿉니다(`gemma4:12b` → `gemma4_12b`).
- `--no-summary`면 `result-<약어>.json`만 만듭니다.
- 결과 JSON은 마지막에 저장합니다. 상태는 `success`, `partial`(요약 실패), `failed`입니다.

### 처리하지 않는 영상

- 비공개, 회원 전용, 연령 제한, 삭제된 영상
- 진행 중이거나 예약된 생방송, 방금 끝나 처리 중인 생방송
- 잘못된 링크 (재생목록만 있는 링크, YouTube Music 링크)

## 문제 해결

- 실행 기록은 `logs/app.log`, 실패는 `logs/error.log`에 한 줄에 JSON 하나씩 남습니다.
- `error.log`의 `handled`는 프로그램의 판단, `external`은 yt-dlp, ffmpeg, whisper-cli, Ollama가 실제로 응답한 내용입니다.

## 개발

```bash
npm run lint
npm run typecheck
npm run build
npm test
```

테스트는 외부 도구와 인터넷 없이 실행됩니다. 핵심 로직은 `src/lib`, 명령줄 처리는 `src/cli`에 있습니다. 설계 결정의 이유는 [docs/adr](docs/adr)에 있습니다.

## 라이선스

[MIT](LICENSE)
