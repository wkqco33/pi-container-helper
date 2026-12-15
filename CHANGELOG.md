# Changelog

All notable changes are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0] - 2026-12-15

### Fixed

- `container_run`/`container_gate`/읽기 전용 도구가 호출자가 넘긴 실행 파일 경로를 확인 전에 실행하던 문제를 수정했습니다. 도구 인자 `runtime`은 `docker`/`podman`/`nerdctl` 이름만 PATH에서 조회하고, 신뢰된 세션 설정인 `PI_CONTAINER_RUNTIME` 환경변수로만 명시적 실행 경로를 허용합니다. 허용되지 않은 경로는 `CONTAINER_RUNTIME_NOT_ALLOWED` 구조화 오류로 거부합니다.
- `container_gate`가 테스트가 없거나 모두 건너뛰어지거나 요약을 파싱할 수 없는 테스트 게이트를 통과로 보고하던 문제를 수정했습니다. 테스트 형태 argv(pytest, cargo test, go test, colcon test, ctest, npm/pnpm/yarn test)는 파싱된 통과 증거(passed > 0, failed == 0)를 요구하고, 없으면 `GATE_NOT_PROVEN` 오류와 `ok: false`를 반환합니다. 일반 명령 게이트는 종료 코드를 증거로 사용합니다.
- `container_diagnose` 실패 경로에서 비밀 값이 노출되던 문제를 수정했습니다. 실패한 `inspect`의 stdout을 반환하지 않고, 로그·`State.Error`·오류 메시지를 자르기 전에 마스킹합니다.
- 버전 출력 파싱 실패를 정상 데몬으로 보고하던 문제를 수정해 `RUNTIME_OUTPUT_UNPARSEABLE` 오류와 `daemonReachable: null`로 구분하고, 이미지 목록 전체를 파싱할 수 없을 때는 `IMAGE_LIST_UNPARSEABLE` 오류로 실제 빈 목록과 구분합니다.
- `container_run`/`container_gate`의 argv 위험도 분류를 `pi-helper-core`의 `classifyCommand`와 컨테이너 어댑터 규칙으로 단일화했습니다.

### Added

- `pi-container-helper` 확장 초기 버전: 공용 `pi-helper-core@^0.2.0` envelope를 사용하는 다섯 개의 `container_*` 도구.
- `container_environment`: `docker`/`podman`/`nerdctl` 바이너리 탐지(파일시스템 PATH 조회), 제한된 `version --format json` 파싱, 데몬 연결 가능 여부와 소켓 권한 오류 구분, rootless 추정, 호스트 SDK(`uv`, `uvx`, `cargo`, `go`, `colcon`, `npm`, `python3`) 탐지 표와 호스트/컨테이너 권장안.
- `container_images`: `images --format '{{json .}}'` NDJSON을 저장소·태그·ID·크기·생성 시각으로 파싱하고 저장소/전체 참조/저장소 기준 이름 접두 필터를 적용.
- `container_run`: `run --rm -v hostPath:hostPath -w workdir`와 선택적 `-e`/`--network`/`--user` argv를 생성하는 미리보기(`ok: false`, 프로세스 미스폰) 및 `execute=true` + 대화형 확인 실행. 제한된 타임아웃과 출력 꼬리 반환.
- `container_diagnose`: `docker inspect`의 허용된 `State` 필드만 추출해 `Config.Env` 누출을 방지하고, `logs --tail N` 꼬리의 비밀 값을 마스킹하며, `OOM_KILLED`/`NONZERO_EXIT`/`RESTART_LOOP`/`HEALTHCHECK_FAILING`/`IMAGE_MISSING`/`STUCK_TERMINATING`/`NO_ISSUE_DETECTED` 원인 코드를 분류.
- `container_gate`: 컨테이너 안 게이트 실행 증거(이미지 참조, argv, 종료 코드, 소요 시간, 잘림 여부, 제한된 stdout/stderr 꼬리)를 반환하고 pytest/cargo test/go test/colcon/ctest 요약 마커를 파싱. 미실행·타임아웃·비정상 종료는 항상 `ok: false`.
- 컨테이너 위험도 규칙: `version`/`info`/`images`/`inspect`/`ps`/`logs`는 읽기 전용, `run`/`exec`/`rm`/`stop`/`kill`/`build`/`pull`/`push`/`start`/`restart`/`compose`는 상태 변경, `system prune`/`image rm`/`volume rm`은 되돌릴 수 없음.
- 컨테이너 런타임이 없는 환경에서도 모든 도구가 예외 없이 구조화된 `CONTAINER_RUNTIME_NOT_FOUND` 오류 envelope를 반환.
- 테스트: NDJSON 이미지 파싱, inspect/로그 원인 분류, 런타임 탐지와 no-runtime 오류, 호스트 SDK 탐지, 위험도 분류, argv 빌더(공백·세미콜론 인자 단일 요소 유지), 미리보기 미스폰 계약, envelope 불변식, 가짜 런타임 스텁 기반 실행 테스트, 실데몬 테스트의 명시적 skip(`PI_CONTAINER_HELPER_NO_RUNTIME=1` 지원).
- 자동 생성 `docs/tools.md`, 한국어 README/AGENTS/스킬 문서, Node 매트릭스 CI와 no-runtime skip 검증 job, npm Trusted Publishing 워크플로.
