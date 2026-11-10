# Environments (Production / Development)

같은 코드베이스를 Production과 Development 두 환경으로 운영한다. 두 환경은 **서로 다른 Neon 프로젝트(DB, Auth)** 를 사용하고, 스키마만 공유한다. Development에는 합성 데이터만 넣는다.

## 환경 비교

| 항목 | Production | Development (Preview, Local) |
|---|---|---|
| 브랜치 | `main` | `develop` 및 `feature/*`, `chore/*` |
| `DATABASE_URL` | Production DB (기존 값 유지) | Development DB |
| `APP_ENV` | `production` | `development` |
| `DB_ENV_TAG` | `production` | `development` |
| `PROD_DB_HOST` | Production DB 호스트명 | 동일한 Production DB 호스트명 (차단용) |
| `NEON_AUTH_*` | Production Auth | Development Auth (별도 인스턴스, 별도 secret) |
| `APP_BASE_URL` | Production URL | Development URL |
| `VERCEL_ENV` | `production` (Vercel 자동) | `preview` / `development` (Vercel 자동), 로컬은 없음 |
| 데이터 | 실제 운영 데이터 | 합성 데이터만 (`pnpm db:seed:dev`) |

모든 변수는 서버 전용이다. `NEXT_PUBLIC_` 접두사를 붙이지 않는다. 클라이언트가 보낸 URL, Header, Query, Body로 환경을 결정하지 않는다.

## DB 안전장치 (fail-closed)

구현: `lib/env-guard.ts`, `lib/db.ts`, `instrumentation.ts`, `drizzle.config.ts`, `scripts/seed-dev.ts`

| 규칙 | 내용 |
|---|---|
| R1 | `APP_ENV` 누락 또는 `production`/`development` 외 값이면 실패 |
| R2 | `DATABASE_URL`, `PROD_DB_HOST`, `DB_ENV_TAG` 누락 또는 URL 파싱 불가면 실패 |
| R3 | `DB_ENV_TAG` ≠ `APP_ENV`이면 실패 |
| R4 | `VERCEL_ENV=production`이면 `APP_ENV=production`, `preview`/`development`이면 `APP_ENV=development` |
| R5 | `VERCEL_ENV`가 없으면(로컬, CI) `APP_ENV=development`만 허용 |
| R6 | `APP_ENV=development`에서 DB 호스트가 `PROD_DB_HOST`와 같으면 실패 |
| R7 | `APP_ENV=production`에서 DB 호스트가 `PROD_DB_HOST`와 다르면 실패 |
| R8 | Development DB의 `current_setting('app.db_env_tag', true)`가 `development`가 아니면 실패 |

- 호스트 비교는 대소문자와 Neon `-pooler` 접미사를 정규화한다.
- 오류에는 규칙 번호와 호스트명만 표시하고 DB URL과 비밀번호는 출력하지 않는다.
- 어떤 경우에도 다른 DB로 폴백하지 않는다.

### 실행 시점

| 시점 | 동작 |
|---|---|
| 빌드 (`NEXT_PHASE=phase-production-build`) | 검증과 DB 확인을 하지 않는다. 기존 build-safe 동작을 유지한다. |
| 런타임, `lib/db.ts` 로드 시 | R1~R7 검증. 실패하면 DB 클라이언트를 만들기 전에 예외를 던진다. |
| 런타임, Development의 모든 쿼리/트랜잭션 | R8을 첫 사용 전에 확인한다. 통과 전에는 어떤 쿼리도 시작되지 않는다. 불일치 결과는 프로세스 동안 유지되고, 태그 조회 자체가 실패하면 다음 호출에서 재시도한다. DB 태그를 수정해도 불일치 결과가 캐시된 프로세스는 계속 거부하므로 재시작해야 한다. |
| 서버 시작 (`instrumentation.ts`, Development만) | R1~R8을 조기에 확인한다. 보조 수단이며 유일한 보호 장치가 아니다. |
| Production | R8을 실행하지 않는다. 추가 DB 쿼리와 `instrumentation.ts` 동작이 없다. |

### Production DB 태그에 대해
Production DB에는 태그를 설정하지 않았다(운영 DB를 변경하지 않기 위해). Production 쪽은 R3, R4, R7(호스트 일치)로 보호한다. Production DB에 태그를 추가하는 것은 별도 승인이 필요한 작업이다.

## 로컬 환경 설정

1. 기존 `.env.local`을 Git 밖의 안전한 위치에 백업한다.
2. `.env.example`을 참고해 `.env.local`에 **Development 값만** 넣는다. `DATABASE_URL`이 Production을 가리키면 R6로 차단된다.
3. Development DB에 한 번만 태그를 설정한다. 이 명령은 **Development DB에서만** 실행한다.

   ```sql
   ALTER DATABASE <development_db_name> SET app.db_env_tag = 'development';
   ```

   확인: `SELECT current_setting('app.db_env_tag', true);`
4. 스키마 적용: `pnpm db:migrate` (Development 대상만 가능, Production은 코드에서 차단됨). `drizzle.config.ts`는 `.env.local`을 명시적으로 읽는다.
5. 합성 데이터: `pnpm db:seed:dev`
6. 실행: `pnpm dev`
7. 가드 테스트: `pnpm test:env-guard`

## Vercel 환경변수 설정 절차 (Dashboard에서 직접 수행)

### 1. 현재 상태 확인
- Project, Settings, Environment Variables에서 `DATABASE_URL` 행의 환경 배지를 확인한다. **All Environments**이면 Preview도 Production DB를 쓰고 있다.
- CLI로 확인할 때는 `vercel env ls`만 사용한다(이름과 환경만 표시). `vercel env pull`은 값을 파일로 쓰므로 사용하지 않는다.
- `NEON_AUTH_*`, `SMTP_*`, `UPSTASH_*`도 Preview에 노출되는지 같이 확인한다.

### 2. 안전한 변경 순서
1. 현재 설정을 기록한다(변수 이름과 적용 환경만, 값 제외).
2. Neon Development 프로젝트와 Development Auth를 만든다. Production 브랜치에서 만들지 않는다(데이터 복사 방지).
3. Development DB에 태그(R8)를 설정한다.
4. **Production**에 `APP_ENV=production`, `DB_ENV_TAG=production`, `PROD_DB_HOST`를 추가한다. 기존 코드는 이 변수를 무시하므로 운영에 영향이 없다. 이 작업은 별도 승인 후 수행한다.
5. `DATABASE_URL`이 All Environments라면 **값은 그대로 두고** 적용 환경만 Production 전용으로 줄인다. 삭제 후 재생성하지 않는다.
6. **Preview**에 Development 값을 추가한다: `DATABASE_URL`, `APP_ENV=development`, `DB_ENV_TAG=development`, `PROD_DB_HOST`, `NEON_AUTH_BASE_URL`, `NEON_AUTH_COOKIE_SECRET`, `APP_BASE_URL`. Preview에 Production DB URL과 Production Neon Auth secret을 넣지 않는다.
7. 변수 설정 후 Preview 배포로 검증한다(정상 접속, 변수 하나를 빼면 거부되는지).
8. Production 배포는 4번과 5번이 끝났음을 확인한 뒤 별도 승인으로만 진행한다.

### 3. 이 코드를 Production에 배포하기 전 필수 조건
- Production에 `APP_ENV=production`, `DB_ENV_TAG=production`, `PROD_DB_HOST`가 설정되어 있다.
- `PROD_DB_HOST`가 Production `DATABASE_URL`의 호스트와 같다(`-pooler` 차이는 허용).
- Production `DATABASE_URL`이 Preview와 Development에 노출되지 않는다.
- Preview 배포에서 Development DB 접속과 가드 동작을 확인했다.

이 조건이 하나라도 빠지면 `lib/db.ts` 로드가 실패해 DB를 쓰는 모든 API가 오류를 반환한다.

## DB 격리 원칙
- Production DB와 Development DB는 별도 Neon 프로젝트다. 스키마만 공유하고 연결은 분리한다.
- 운영 데이터를 Development로 복사하지 않는다. Development에는 합성 데이터만 사용한다.
- 개발용 인증이 Production 데이터에 접근할 수 없다. Development Auth와 Production Auth는 별도 인스턴스다.
- Production 마이그레이션은 코드에서 차단된다. 허용하려면 별도 승인과 절차, 코드 변경이 필요하다.

## 롤백
- 코드: Vercel에서 이전 Production 배포로 되돌리거나 `main`에서 해당 커밋을 되돌린다. Production에 추가한 `APP_ENV` 등은 이전 코드에 영향이 없으므로 그대로 둬도 된다.
- 환경변수: `DATABASE_URL`의 적용 환경을 이전 상태(All Environments)로 복원할 수 있다. 값은 바꾸지 않는다.
- Development DB는 프로젝트 단위로 삭제하면 된다. Production에는 영향이 없다.

## 외부 서비스 주의사항
- **SMTP**: 이번 분리에서 SMTP 설정은 바뀌지 않았다. Development가 Production과 같은 SMTP 자격 증명을 쓰면 **Development에서 실제 이메일이 발송될 수 있다** (승인 요청, 비밀번호 재설정, 리포트 메일). Preview와 로컬에는 샌드박스 SMTP를 쓰거나 SMTP 변수를 비워 둔다.
- **챗봇(n8n)**: 웹훅 URL이 코드에 하드코딩되어 있어 Development도 같은 엔드포인트를 호출한다.
- **Upstash**: Production과 같은 키를 쓰면 rate limit 카운터를 공유한다. 환경별 키를 권장한다.
- **Neon Auth 쿠키 secret**: `lib/auth/server.ts`에는 secret이 없을 때의 폴백이 남아 있다(이번 범위 밖). 모든 환경에서 반드시 설정한다.

## 알려진 제약
- `drizzle/` 마이그레이션 체인은 빈 DB에 처음부터 적용하면 실패할 수 있다(`0002`가 제약을 지운 뒤 `0003`이 다시 지우려고 한다). 마이그레이션 파일은 수정하지 않았다. 빈 Development DB의 초기화 방법은 별도로 결정해야 한다.
- `node scripts/*.ts`는 `package.json`에 `"type"`이 없어 Node가 `MODULE_TYPELESS_PACKAGE_JSON` 경고를 출력한다. 동작에는 영향이 없다.
- Demo Admin 계정은 만들지 않았다. Neon Auth 구조를 검토한 뒤 별도로 진행한다.
