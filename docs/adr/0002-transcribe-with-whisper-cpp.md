# 전사는 whisper.cpp 실행 파일을 호출해서 한다

CPU, NVIDIA GPU(CUDA), Apple GPU(Metal)에서 모두 전사해야 하므로 whisper.cpp 실행 파일을 호출한다. faster-whisper는 Metal을 지원하지 않고 Python이 필요하며, 클라우드 음성 인식 API는 비용이 들고 음성을 외부로 보내야 한다. 그 대신 OS와 GPU 조합별로 실행 파일을 구하거나 빌드해야 한다.
