# AGENTS.md — pi-container-helper 개발 가이드

글로벌 지침이나 루트 `AGENTS.md`보다 이 문서가 우선합니다(현재 세션의 사용자 직접 지시는 최우선). 패키지 매니저는 `npm`을 사용합니다.

## 적용 범위

`pi-container-helper`는 `pi-helper-core` 기반의 컨테이너(Docker/Podman) 게이트 실행·진단 pi 확장입니다. 컨테이너 런타임이 설치되지 않은 환경에서도 확장 로드 시 예외를 던지지 않고 구조화된 오류 envelope를 반환해야 합니다.

## 구조

- `extensions/` — 도구 등록 진입점 및 도구 정의(정확히 5개 도구)
- `src/core/` — `pi-helper-core` shim(`result.ts`, `version.ts`, `git.ts`)
- `src/container/` — 런타임 탐지(`runtime.ts`), 이미지 NDJSON 파싱(`images.ts`), argv 빌더(`commands.ts`), 위험도 규칙(`risk.ts`), inspect/로그 진단(`diagnostics.ts`), 호스트 SDK 탐지(`sdk-probe.ts`), 게이트 증거·요약 파서(`gate.ts`)
- `skills/` — 컨테이너 개발 스킬
- `docs/tools.md` — 자동 생성되는 도구 파라미터/스키마 문서

## 구현 규칙

1. **코어 재구현 금지**: 응답 envelope와 범위 제한 실행기는 `pi-helper-core`를 그대로 사용하고, 컨테이너 어댑터 규칙만 주입하세요.
2. **미리보기는 프로세스를 스폰하지 않음**: `container_run`/`container_gate`의 `execute=false` 미리보기는 파일시스템 PATH 조회(`locateRuntimeBinary`)만 사용하고 정확한 argv를 반환합니다. `ok: false`와 `PREVIEW_ONLY` 경고를 포함해야 합니다. 호출자가 넘긴 `runtime` 인자는 `docker`/`podman`/`nerdctl` 이름만 PATH에서 조회하며, 명시적 실행 경로는 신뢰된 세션 설정인 `PI_CONTAINER_RUNTIME` 환경변수로만 허용합니다.
3. **안전한 실행**: 사용자 입력을 셸 문자열에 보간하지 말고 인자 배열로 넘기세요. 공백·세미콜론이 포함된 명령 인자도 하나의 argv 요소로 유지되어야 합니다.
4. **화이트리스트 진단**: `docker inspect` 응답에서는 `Name`과 `State`의 허용 필드만 추출해 `Config.Env` 같은 잠재적 비밀 값이 응답에 새지 않게 하세요. `State.Error`, 로그 꼬리, 오류 메시지는 자르기 전에 `maskSecrets`로 마스킹하고 실패한 `inspect` stdout은 반환하지 않습니다.
5. **거짓 성공 금지**: 게이트 `ok`는 실제 실행 + 종료 코드 0일 때만 `true`입니다. 추가로 테스트 형태 argv(pytest/cargo test/go test/colcon test/ctest/npm·pnpm·yarn test)는 파싱된 통과 증거(`passed > 0`, `failed == 0`)가 없으면 `GATE_NOT_PROVEN`으로 `ok: false`를 반환합니다. 미실행·타임아웃·비정상 종료를 통과로 바꾸지 마세요. SDK 누락으로 건너뛴 검증을 통과로 보고하지 마세요.
6. **런타임 부재 시 구조화 오류**: 모든 도구는 런타임이 없을 때 던지지 않고 `CONTAINER_RUNTIME_NOT_FOUND` 오류 envelope를 반환합니다.

## 검증 및 문서

```bash
npm install
npm run check      # test + typecheck + format:check + docs:check + pack-check
npm run docs       # 도구 설명·스키마·반환 형태 변경 시 docs/tools.md 재생성
npm run test:e2e   # 실제 컨테이너 런타임 대상 E2E 검증
```

- 도구 메타데이터·설명·스키마를 바꾸면 반드시 `npm run docs`를 실행하세요(`docs:check`가 `npm run check`에 포함됨).
- 실데몬이 필요한 테스트는 런타임이 없을 때 명시적으로 skip해야 하며, 조용히 통과시켜서는 안 됩니다. `PI_CONTAINER_HELPER_NO_RUNTIME=1`은 CI의 skip 경로 검증용 환경변수입니다.
- 실행 테스트는 PATH 맨 앞에 둔 가짜 런타임 스텁으로 결정적으로 검증합니다.
- 커밋 전 `npm run check`를 통과해야 합니다. 커밋 메시지는 영어 Conventional Commits 접두사(`feat:`, `fix:`, `test:`, `docs:`, `chore:`) + 한국어 설명을 사용합니다.
