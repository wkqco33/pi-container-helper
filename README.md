# pi-container-helper

[pi](https://github.com/earendil-works/pi) 코딩 에이전트용 컨테이너(Docker/Podman) 게이트 실행·진단 도우미입니다. 공용 [`pi-helper-core`](../pi-helper-core) 계약을 기반으로 합니다.

기존 `condev-runner` 스킬 워크플로를 구조화된 도구로 대체하고, `docker-local-diag`의 읽기 전용 진단을 흡수합니다. 호스트 SDK가 없어 건너뛴 검증을 "통과"로 보고하지 않도록, 컨테이너 게이트 실행을 미리보기/확인/증거 계약으로 감쌉니다.

## 도구

| 도구 | 하는 일 |
|---|---|
| `container_environment` | 컨테이너 런타임(`docker`/`podman`/`nerdctl`), 데몬 연결 가능 여부, 소켓 권한 오류, rootless 여부, 호스트 SDK(`uv`, `uvx`, `cargo`, `go`, `colcon`, `npm`, `python3`) 탐지 결과와 권장 실행 위치를 보고합니다. 읽기 전용. |
| `container_images` | 로컬 컨테이너 이미지(저장소/태그/ID/크기/생성 시각)를 나열하고 선택적 접두 필터(`condev-rust`, `wkqco33/condev-`)를 적용합니다. 읽기 전용. |
| `container_run` | 일회성 컨테이너 명령(`run --rm`, 호스트 경로 동일 경로 마운트)을 미리보기하거나 `execute=true`와 대화형 확인 후 실행합니다. 상태 변경 도구입니다. |
| `container_diagnose` | `docker inspect`의 화이트리스트 상태 필드(`Status`, `ExitCode`, `OOMKilled`, `RestartCount`, `Health.Status`, `Error`), 비밀 마스킹된 로그 꼬리, 원인 코드 분류를 반환합니다. 읽기 전용. |
| `container_gate` | 컨테이너 안에서 검증 게이트 명령을 미리보기/확인 후 실행하고 이미지 참조, argv, 종료 코드, 소요 시간, 잘림 여부, 제한된 출력 꼬리, 파싱된 통과/실패 요약 마커를 증거로 반환합니다. |

전체 파라미터 스키마는 [`docs/tools.md`](./docs/tools.md)에 생성되며 CI에서 검사합니다.

## 감지하는 원인 코드

| 코드 | 의미 |
|---|---|
| `CONTAINER_RUNTIME_NOT_FOUND` | `docker`, `podman`, `nerdctl` 중 PATH에 있는 실행 파일이 없습니다. |
| `CONTAINER_RUNTIME_NOT_ALLOWED` | `runtime` 인자가 허용된 이름이 아니거나 `PI_CONTAINER_RUNTIME`이 허용되지 않은 경로입니다. |
| `RUNTIME_OUTPUT_UNPARSEABLE` | 런타임 버전 출력을 파싱할 수 없어 데몬 상태를 확인할 수 없습니다. |
| `CONTAINER_DAEMON_UNREACHABLE` | 런타임은 있지만 데몬에 연결할 수 없습니다. |
| `CONTAINER_SOCKET_PERMISSION_DENIED` | 데몬 소켓 접근 권한이 없습니다(docker 그룹 등). |
| `IMAGE_LIST_UNPARSEABLE` | 이미지 목록 출력을 전혀 파싱할 수 없어 빈 목록과 구분합니다. |
| `GATE_NOT_PROVEN` | 테스트 형태 게이트가 종료 코드 0이지만 통과 증거(passed > 0, failed == 0)를 파싱하지 못했습니다. |
| `HOST_SDKS_MISSING` | 호스트 PATH에 없는 SDK 목록(정보성). 컨테이너 대체 실행을 권장합니다. |
| `OOM_KILLED` | 메모리 한도 초과로 종료되었습니다(exit 137 / `OOMKilled`). |
| `NONZERO_EXIT` | 컨테이너가 0이 아닌 코드로 종료되었습니다. |
| `RESTART_LOOP` | 재시작 상태이거나 `RestartCount`가 반복 임계값(3) 이상입니다. |
| `HEALTHCHECK_FAILING` | 헬스체크가 `unhealthy`입니다. |
| `IMAGE_MISSING` | 이미지가 로컬에 없거나 가져올 수 없습니다. |
| `STUCK_TERMINATING` | 컨테이너가 `dead`/`removing` 등 종료 정체 상태입니다. |
| `NO_ISSUE_DETECTED` | 검사한 상태에서 실패 조건이 발견되지 않았습니다(정보성). |
| `PREVIEW_ONLY` | 실행되지 않았으므로 증거가 아닙니다. |

## 설치

```bash
pi install npm:pi-container-helper
```

`pi-helper-core`는 공개 레지스트리의 `^0.2.0`을 사용합니다.

## 개발

```bash
npm install
npm test              # 단위·도구·회귀 테스트 (실데몬 테스트는 런타임 없으면 명시적 skip)
npm run typecheck
npm run check         # test + typecheck + format + docs + pack
npm run docs          # docs/tools.md 재생성
npm run test:e2e      # 실제 컨테이너 런타임 대상 E2E 검증
```

실데몬이 필요한 테스트는 런타임이 없을 때 명시적으로 skip하며 조용히 통과하지 않습니다. `PI_CONTAINER_HELPER_NO_RUNTIME=1`은 CI에서 skip 경로를 강제하는 용도입니다. 실행 테스트는 PATH 맨 앞에 둔 가짜 런타임 스텁으로 결정적으로 검증합니다.

## 설계 노트

- **미리보기는 프로세스를 실행하지 않습니다.** `container_run`/`container_gate`의 미리보기는 파일시스템 PATH 조회만으로 정확한 argv를 만들며, 어떤 프로세스도 스폰하지 않습니다.
- **런타임 선택은 신뢰 경계를 지킵니다.** 도구 인자 `runtime`은 `docker`/`podman`/`nerdctl` 이름만 PATH에서 조회하며, 호출자가 넘긴 실행 파일 경로는 확인 전에 실행되지 않습니다. 명시적 실행 경로는 신뢰된 세션 설정인 `PI_CONTAINER_RUNTIME` 환경변수로만 허용합니다.
- **argv 배열만 사용합니다.** 사용자 입력을 셸 문자열에 보간하지 않으며, 공백이나 세미콜론이 포함된 명령 인자도 하나의 argv 요소로 유지됩니다.
- **inspect 출력은 화이트리스트만 반환합니다.** `Config.Env` 등은 진단 응답에 절대 포함되지 않고, `State.Error`와 로그 꼬리, 오류 메시지는 자르기 전에 비밀 값을 마스킹합니다.
- **요약 마커는 증거일 뿐입니다.** `pytest`/`cargo test`/`go test`/`colcon`/`ctest` 요약 마커를 파싱해 보고하고, 테스트 형태 게이트는 `passed > 0`·`failed == 0` 통과 증거가 없으면 `GATE_NOT_PROVEN`으로 실패 처리합니다. 실행되지 않았거나 종료 코드가 0이 아니면 `ok`는 항상 `false`입니다.
- **코어가 envelope를 소유합니다.** 도구는 `pi-helper-core` 형태를 반환하며 `ok`/`attention`을 재정의하지 않습니다.

## 릴리스

`package.json` 버전을 올리고 CHANGELOG 항목을 이동한 뒤 `v<version>` 태그를 푸시합니다. 게시 워크플로가 태그와 패키지 버전을 확인하고 npm provenance로 배포합니다. `pi-helper-core`와 마찬가지로 새 패키지의 첫 배포는 신뢰 게시를 사용할 수 없으므로 한 번 수동으로 올린 뒤 신뢰 게시자를 설정해야 합니다.

## 라이선스

Apache-2.0.
