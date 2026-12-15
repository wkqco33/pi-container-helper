---
name: container-development
description: pi-container-helper를 활용한 컨테이너(Docker/Podman) 기반 게이트 실행 및 컨테이너 진단 워크플로. 호스트 SDK 누락 시 컨테이너 대체 실행, 이미지 확인, 컨테이너 상태/로그/원인 진단, 게이트 증거 확인 시 사용합니다.
license: Apache-2.0
---

# pi-container-helper를 활용한 컨테이너 게이트 실행 및 진단 워크플로

원시 쉘 명령어(`docker run`, `docker inspect`, `docker logs`)를 직접 실행하기 전에 컨테이너 전용 도구를 우선 사용하세요.

## 조사 및 작업 순서 (Investigation order)

1. 컨테이너 실행 가능 여부가 불확실할 때 `container_environment`를 실행하세요. 감지된 런타임(`docker`/`podman`/`nerdctl`), 버전, 데몬 연결 가능 여부, 소켓 권한 오류, rootless 여부, 호스트 SDK(`uv`, `uvx`, `cargo`, `go`, `colcon`, `npm`, `python3`) 탐지 표를 보고합니다.
2. 데몬이 연결되지 않거나 소켓 권한 오류(`CONTAINER_SOCKET_PERMISSION_DENIED`)가 발생하면 컨테이너 게이트를 시도하지 말고 원인을 보고하세요. 해결 전까지 해당 검증은 미검증입니다.
3. 호스트에 필요한 SDK가 있으면 호스트 툴체인을 우선 사용하세요. 호스트 SDK가 없어 검증 도구가 검사를 건너뛴 경우, 컨테이너 대체 실행 전에는 그 검사를 **통과로 보고하지 마세요**. `container_environment`의 `hostSdk.missing`이 어떤 SDK가 없는지 알려줍니다.
4. 컨테이너 실행 전 `container_images`로 로컬 이미지와 태그를 확인하세요. `prefix`로 `condev-rust`처럼 저장소 기준 이름 또는 `wkqco33/condev-` 접두 필터를 적용할 수 있습니다. 이미지가 없으면 `container_run`/`container_gate`가 실패하므로 먼저 이미지를 가져오거나 빌드해야 합니다.
5. 일회성 빌드/테스트는 `container_gate`로 실행하세요. 먼저 `execute=false`로 정확한 argv를 미리보기하고, 이미지·마운트 경로(`-v hostPath:hostPath`)·작업 디렉터리(`-w`)·명령 인자를 확인한 뒤 `execute=true`와 확인으로 실행하세요. 호스트 프로젝트가 같은 경로로 마운트되므로 빌드 산출물이 프로젝트에 남을 수 있습니다.
6. 명령 인자는 **반드시 argv 배열**로 전달하세요(예: `["bash", "-lc", "cargo test"]`). 공백이나 세미콜론이 포함된 인자도 하나의 배열 요소로 유지됩니다. 사용자 입력을 셸 문자열로 합쳐 보간하지 마세요.
7. `container_gate` 응답에서는 `ok`만 보지 말고 `data.argv`, `data.exitCode`, `data.timedOut`, `data.truncated`, `data.stdoutTail`, `data.stderrTail`, `data.summaries`를 함께 확인하세요. `summaries`는 pytest/cargo test/go test/colcon/ctest 요약 마커가 있을 때만 채워지며, 파싱되지 않은 출력을 통과로 바꾸지 않습니다.
8. `PREVIEW_ONLY` 또는 확인 취소(`RUN_NOT_CONFIRMED`/`GATE_NOT_CONFIRMED`)는 실행되지 않았다는 뜻이며 통과가 아닙니다. 미리보기를 검증 증거로 인용하지 마세요.
9. 대화형 서버나 노드처럼 오래 유지되는 컨테이너는 `container_run`으로 백그라운드 실행하지 말고, 상태 확인이 필요하면 `container_diagnose`로 이미 존재하는 컨테이너를 진단하세요. `container_diagnose`는 읽기 전용이며 어떤 컨테이너도 재시작·중지·삭제하지 않습니다.
10. `container_diagnose` 결과의 `causes` 코드(`OOM_KILLED`, `NONZERO_EXIT`, `RESTART_LOOP`, `HEALTHCHECK_FAILING`, `IMAGE_MISSING`, `STUCK_TERMINATING`, `NO_ISSUE_DETECTED`)를 해석하세요. `State` 필드만 반환되고 `Config.Env` 값은 응답에 포함되지 않으며, 로그 꼬리의 비밀 값은 마스킹됩니다.
11. `OOM_KILLED`이면 메모리 한도 조정을 제안하세요. `RESTART_LOOP`/`HEALTHCHECK_FAILING`이면 로그 꼬리에서 설정·시작 명령·헬스체크를 확인하세요. `STUCK_TERMINATING`이면 자동으로 강제 삭제하지 말고 명시적 확인 후 제거를 제안하세요.
12. 진단 결과는 원인 가설이며 수정 증명이 아닙니다. 설정을 바꾼 뒤에는 게이트를 다시 실행해 종료 코드 0 증거를 확보하세요.

## 안전 규칙 (Safety)

- `container_run`/`container_gate`는 상태를 변경하는(`mutating`) 작업입니다. `execute: true` 없이는 미리보기만 반환하고, 실행 시에도 대화형 확인을 요구합니다. 확인 없이 반복 실행하지 마세요.
- `container_environment`, `container_images`, `container_diagnose`는 읽기 전용입니다.
- 미리보기는 어떤 프로세스도 실행하지 않으며 정확한 argv만 반환합니다.
- 컨테이너는 `--rm`으로 실행되지만 호스트 프로젝트가 같은 경로에 쓰기 가능으로 마운트되므로 게이트 명령이 프로젝트에 산출물을 남길 수 있습니다.
- 다음은 되돌릴 수 없는 작업으로 취급하고 도구로 자동 실행하지 마세요: `docker system prune`, `docker volume prune`, `docker image rm`, `docker push`, 레지스트리 게시, 호스트 패키지 설치.
- 검증 도구가 SDK 누락으로 검사를 건너뛴 것을 컨테이너 실행 없이 "통과"로 보고하지 마세요. 컨테이너 실행도 불가능하면 결과를 `"미검증"`으로 보고하세요.

## 해석 규칙 (Interpretation rules)

- `ok`는 도구의 **판정**이며 "도구가 실행됐다"는 뜻이 아닙니다. 검사/진단 도구는 문제를 찾으면 도구 자체가 실패하지 않았어도 `ok: false`를 반환합니다. 조치 필요 여부는 `attention`으로 판단하세요: `ok: false`이거나 actionable 경고·오류가 있으면 `true`이며 `info`는 아닙니다.
- `ok: false`에는 항상 설명하는 진단이 함께 옵니다. 설명 없는 `ok: false`를 보면 도구 결함이므로 그대로 보고하세요.
- `container_gate`의 `ok: true`는 실제 실행 + 종료 코드 0을 모두 만족했다는 뜻입니다. `timedOut`, `cancelled`, 미실행은 모두 `ok: false`입니다.
- `summaries`가 비어 있어도 종료 코드 0이면 실행 자체는 성공한 것이지만, 테스트가 실제로 수행됐는지는 출력 꼬리로 확인하세요. 반대로 `summaries`에 통과 카운트가 보여도 종료 코드가 0이 아니면 실패입니다.
- `PREVIEW_ONLY`는 실행되지 않았다는 뜻이며 통과가 아닙니다.
- `CONTAINER_RUNTIME_NOT_FOUND`, `CONTAINER_DAEMON_UNREACHABLE`, `CONTAINER_SOCKET_PERMISSION_DENIED`가 보이면 컨테이너 게이트는 실행되지 않았으므로 검증 결과는 미검증입니다.
- `HOST_SDKS_MISSING`은 정보성(`info`) 진단이며 `attention`을 올리지 않습니다. 호스트 SDK 누락 자체는 오류가 아니지만, 그 SDK가 필요한 검증을 건너뛰었다면 컨테이너 대체 실행 또는 미검증 보고가 필요합니다.
- `LOGS_UNAVAILABLE`은 inspect는 성공했지만 로그를 수집하지 못했다는 뜻입니다. 상태 필드만으로 진단하고 로그 기반 원인은 단정하지 마세요.
- `NO_ISSUE_DETECTED`는 검사한 상태 필드에서 실패 조건이 발견되지 않았다는 뜻이며, 컨테이너 내부 애플리케이션의 정상 동작을 보증하지 않습니다.
