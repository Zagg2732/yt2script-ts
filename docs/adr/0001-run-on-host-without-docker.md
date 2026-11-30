# Docker를 지원하지 않고 호스트에서 직접 실행한다

Windows, macOS, Linux에서 음성 인식에 GPU를 쓰려 한다. macOS의 Docker 컨테이너는 Linux 가상 머신에서 돌아 Apple GPU(Metal)에 접근할 수 없고, Linux와 Windows(WSL2)에서 NVIDIA GPU를 쓰려면 OS별 컨테이너 설정이 필요하다. 그래서 Docker는 지원 대상에서 제외하고 호스트에서 직접 실행한다. 컨테이너를 감지해 실행을 막지는 않는다. 나중에 만들 워커도 호스트에서 직접 실행한다. 메인 서버의 Docker 사용은 이 결정과 별개다.
