# Environments (Production / Development)

같은 코드베이스를 Production과 Development 두 환경으로 운영한다. 두 환경은 **서로 다른 Neon 프로젝트(DB, Auth)** 를 사용하고, 스키마만 공유한다. Development에는 합성 데이터만 넣는다.

**현재 상태:** Development 접근은 R1~R7 통과 시 허용한다. R8은 별도 연결의 비동기 진단이며 실패하거나 지연되어도 접근을 막지 않는다. 물리 연결별 검증이나 보안 경계가 아니므로 별도 Neon 프로젝트와 자격 증명 격리가 필수다. 기존 개발 서버는 완전히 재시작해야 변경된 정책이 적용된다.

## Development 프로젝트 현황

- 독립 Neon 프로젝트 `kibo-dashboard-dev`와 빈 `kibo_development` DB가 `aws-us-east-1`에 생성되었다. 기존 프로젝트의 데이터를 복사하지 않았다.
- `kibo_admin`은 초기 DB 소유자이며 관리 전용이다. `kibo_migrator`는 Development DB의 스키마 생성과 public 객체 생성 권한이 있다. `kibo_app`에는 public 스키마 사용 권한만 있고 생성 권한은 없다.
- `kibo_migrator`가 public 스키마에 만드는 테이블과 시퀀스에 대한 CRUD 및 시퀀스 사용 기본 권한은 `kibo_app`에 설정되어 있다. 다른 소유자가 만든 객체나 다른 스키마에는 자동 적용되지 않는다.
- `kibo_app`, `kibo_migrator`는 `NOLOGIN` 권한 역할이며 별도 `kibo_app_login`, `kibo_migrator_login`이 각각 상속한다. 두 로그인 역할의 Development DB 인증과 권한은 확인했지만 로컬 연결 문자열의 저장은 확인하지 않았다. 비밀번호를 채팅, 저장소, SQL Editor 기록 또는 로그에 남기지 않는다.
- Neon은 direct 및 `-pooler` 호스트를 표시하지만 endpoint 메타데이터의 `pooler_enabled`는 `false`였다. Pooler 사용 가능 여부는 확인하지 않았다. 추후 migration은 세션 고정 검증을 위해 direct 연결을 우선 검토하고, application pooler는 transaction pooling과 연결별 R8 호환성을 검증한 뒤에만 사용한다. 현재 두 경로 모두 사용이 승인된 상태가 아니다.

## 환경 비교

| 항목 | Production | Development (Preview, Local) |
|---|---|---|
| 브랜치 | `main` | `develop` 및 `feature/*`, `chore/*` |
| `DATABASE_URL` | Production DB (기존 값 유지) | 사용하지 않으며 환경 및 환경 파일에 없어야 함 |
| `DEV_DATABASE_URL` | 사용하지 않음 | Application, seed, Studio (`kibo_app_login`) |
| `DEV_MIGRATION_DATABASE_URL` | 사용하지 않음 | Migration (`kibo_migrator_login`) |
| `APP_ENV` | `production` | `development` |
| `DB_ENV_TAG` | `production` | `development` |
| `PROD_DB_HOST` | Production DB 호스트명 | 동일한 Production DB 호스트명 (차단용) |
| `NEON_AUTH_*` | Production Auth | Development Auth (별도 인스턴스, 별도 secret) |
| `APP_BASE_URL` | Production URL | Development URL |
| `VERCEL_ENV` | `production` (Vercel 자동) | `preview` / `development` (Vercel 자동), 로컬은 없음 |
| 데이터 | 실제 운영 데이터 | 합성 데이터만 (`pnpm db:seed:dev`) |

모든 변수는 서버 전용이다. `NEXT_PUBLIC_` 접두사를 붙이지 않는다. 클라이언트가 보낸 URL, Header, Query, Body로 환경을 결정하지 않는다.

## DB 안전장치

구현: `lib/env-guard.ts`, `lib/db.ts`, `instrumentation.ts`, `drizzle.config.ts`, `scripts/migrate-dev.ts`, `scripts/migration-guard.ts`, `scripts/seed-dev.ts`

| 규칙 | 내용 |
|---|---|
| R1 | `APP_ENV` 누락 또는 `production`/`development` 외 값이면 실패 |
| R2 | 환경·용도별 URL, `PROD_DB_HOST`, `DB_ENV_TAG` 누락 또는 URL 파싱 불가면 실패 |
| R3 | `DB_ENV_TAG` ≠ `APP_ENV`이면 실패 |
| R4 | `VERCEL_ENV=production`이면 `APP_ENV=production`, `preview`/`development`이면 `APP_ENV=development` |
| R5 | `VERCEL_ENV`가 없으면(로컬, CI) `APP_ENV=development`만 허용 |
| R6 | `APP_ENV=development`에서 DB 호스트가 `PROD_DB_HOST`와 같으면 실패 |
| R7 | `APP_ENV=production`에서 DB 호스트가 `PROD_DB_HOST`와 다르면 실패 |
| R8 | Development DB의 `current_setting('app.db_env_tag', true)`를 별도 연결에서 진단한다. 불일치 또는 조회 실패 시 경고만 한다. |

- 호스트 비교는 대소문자와 Neon `-pooler` 접미사를 정규화한다.
- Development URL은 단일 ASCII DNS 호스트 또는 IPv4, 선택적 포트와 DB 이름이 필요하다. 호스트의 percent encoding, 다중 호스트, 잘못된 percent encoding 및 IPv6는 R2에서 거부한다. 설치된 postgres-js는 일반 IPv6 URL을 올바르게 분해하지 않아 IPv6 지원은 보류한다.
- Development URL query parameter는 정확히 `sslmode`만 허용한다. 대소문자 또는 인코딩된 `options`를 비롯한 다른 startup parameter는 거부한다. 직접 client 설정의 `connection`/`options`도 임의로 전달해서는 안 된다.
- Development에서 `DATABASE_URL`이 존재하면 거부하고 대체 URL로 사용하지 않는다. Application/seed/Studio와 migration URL의 로그인 역할도 각각 확인한다.
- 오류에는 규칙 번호와 호스트명만 표시하고 DB URL과 비밀번호는 출력하지 않는다.
- 어떤 경우에도 다른 DB로 폴백하지 않는다.

### 실행 시점

| 시점 | 동작 |
|---|---|
| 빌드 (`NEXT_PHASE=phase-production-build`) | 환경 검증과 DB 확인을 하지 않고 DB client를 만들지 않는다. DB 접근은 blocker가 거부한다. |
| 런타임, `lib/db.ts` 로드 시 | R1~R7 검증. 실패하면 DB 클라이언트를 만들기 전에 예외를 던진다. |
| 런타임, Development | R1~R7 통과 후 연결한다. 첫 사용에 R8을 별도 연결에서 한 번 비동기 진단하며 쿼리를 기다리게 하지 않는다. |
| 서버 시작 (`instrumentation.ts`, Development만) | R1~R7을 확인한다. |
| Development migration wrapper 및 seed | R1~R7 통과 후 별도 연결에서 R8을 비동기 진단한다. 결과는 실행을 차단하지 않는다. |
| Production | R8을 실행하지 않는다. 추가 DB 쿼리와 `instrumentation.ts` 동작이 없다. |

### Production DB 태그에 대해
Production DB에는 태그를 설정하지 않았다(운영 DB를 변경하지 않기 위해). Production 쪽은 R3, R4, R7(호스트 일치)로 보호한다. Production DB에 태그를 추가하는 것은 별도 승인이 필요한 작업이다.

## 로컬 환경 설정

1. Production 자격 증명이 없는 별도 Development 작업공간과 프로세스 환경을 준비한다. 기존 Production `.env.local`을 복사하거나 변경하지 않는다. 별도 `.env.development.local`만 추가해도 Next.js는 기존 `.env.local`을 함께 읽으므로 격리되지 않는다.
2. 해당 작업공간에 Development 전용 `DEV_DATABASE_URL`, `DEV_MIGRATION_DATABASE_URL`, `APP_ENV=development`, `DB_ENV_TAG=development`, `PROD_DB_HOST`를 설정한다. `DATABASE_URL`은 환경과 모든 Development 환경 파일에서 제외한다.
3. Development DB tag 설정은 별도 승인 후 Development DB에서만 수행한다.

   ```sql
   ALTER DATABASE <development_db_name> SET app.db_env_tag = 'development';
   ```

   확인: `SELECT current_setting('app.db_env_tag', true);`
4. 실제 migration과 seed는 아래 알려진 migration chain 문제를 해결하고 별도 승인한 뒤에만 실행한다.
5. 가드 테스트: `pnpm test:env-guard`

`pnpm dev`, `pnpm db:generate`, `pnpm db:studio`, migration wrapper 및 seed는 실행 전 프로세스 환경과 Next.js Development 환경 파일을 검사해 `DATABASE_URL` 또는 임의 dotenv 경로가 있으면 중단한다. 실행 래퍼는 추가 CLI 인자를 허용하지 않는다. 이 검사는 다른 이름의 Production secret, 직접 CLI 호출, 파일 교체 경쟁 또는 Vercel/CI 설정까지 격리하지 않는다. 별도 작업공간과 secret 접근 제어가 실제 보안 경계다.

## Migration 실행과 제한

- `pnpm db:migrate`는 `scripts/migrate-dev.ts` wrapper를 실행한다. 인자를 거부하며 `DEV_MIGRATION_DATABASE_URL`과 migration 로그인 역할을 검증한다. 오류에 URL이나 원본 오류를 출력하지 않는다.
- Migration 로그인 역할로 생성한 객체에는 `kibo_migrator`의 기본 권한이 자동 적용되지 않는다. 같은 세션에서 `SET ROLE kibo_migrator`를 적용하는 절차는 아직 구현·검증되지 않았으므로 실제 migration을 실행하지 않는다.
- Wrapper는 Drizzle Kit CLI가 아니라 `drizzle-orm/postgres-js/migrator`를 사용한다. R8 진단은 별도 연결에서 진행되므로 migration 연결 검증을 보장하지 않는다. 실제 migration은 검증하지 않았다.
- 기본 `drizzle.config.ts`를 사용하는 직접 `drizzle-kit migrate`, `push`는 차단한다. `ALLOW_PROD_MIGRATION=true`도 Production을 허용하지 않는다. Production migration은 별도 승인과 별도 절차 및 코드 변경이 필요하다.
- **보안 경계:** Drizzle Kit은 별도 설정 파일 또는 CLI 자격 증명으로 기본 설정을 건너뛸 수 있다. 저장소 코드는 임의의 직접 CLI 또는 별도 프로그램 실행을 차단할 수 없다. 직접 CLI 실행을 금지하고 wrapper만 사용하며 DB 자격 증명 권한, CI 및 운영 접근 통제로 이를 강제해야 한다. 이 통제는 이 저장소에서 검증되지 않았다.
- R8은 Production DB에서 설정하거나 조회하지 않는다. `current_setting`은 세션 또는 role 설정으로 위조될 수 있다. 별도 연결에서 최초 한 번만 진단하며 실패를 캐시하고 재시도하지 않는다. 개별 물리 연결 및 재연결 검증은 구현되거나 실제 DB에서 검증되지 않았다.
- Production credential은 로컬 Development, Preview 및 Development CI에 제공하지 않는다. 별도 DB 프로젝트, 계정, 네트워크 및 CI/CD 권한 통제로 격리한다. 호스트 문자열 비교만으로 DNS alias나 잘못된 `PROD_DB_HOST`를 방어할 수 없다.

## Development HMR과 연결 수명

- 동일 URL의 Development client를 재사용한다. 이전 프로세스의 client에 새 정책이 적용되도록 개발 서버를 완전히 재시작한다.
- Development 풀은 설정에 따라 유휴 연결이 닫힐 수 있지만, 이전 코드 참조와 예약 연결까지 회수한다고 보장하지 않는다. 실행 중 query나 transaction을 강제 종료하는 HMR cleanup은 구현하지 않았다.
- 이전 버전에서 이미 생성한 client나 legacy `globalThis.sql`의 연결 종료는 보장하지 않는다. 배포 전 개발 서버를 재시작해 이전 프로세스를 종료한다. Production client 경로와 build blocker는 변경하지 않았다.
- 예약 연결은 `try/finally`에서 `release()`한다. 반환 후 쿼리는 거부하고 중복 반환은 무시한다. 반환되지 않은 예약 연결은 자동으로 회수하지 않는다.

## 로컬 검증과 별도 환경 확인

- DB 없이 `pnpm test:env-guard` 또는 `node --test scripts/env-guard.test.ts scripts/migration-guard.test.ts`를 실행한다. 가상 URL과 fake client만 사용하며 실제 migration을 실행하지 않는다.
- TypeScript는 `node_modules/.bin/tsc --noEmit --incremental false`로 확인한다. 실제 build는 외부 폰트 fetch 등이 가능하므로 네트워크 차단 여부를 확인한 환경에서 별도로 실행한다.
- 별도 승인 후 Development Neon에서 tag 진단 및 pooler 동작, migration 이력과 기존 migration 체인, HMR 재시작/연결 수를 확인해야 한다. 실제 DB 검증은 이번 로컬 테스트에 포함되지 않는다.
- Vercel Preview 환경의 변수 분리와 정상/오류 경로, Production 보호와 배포 전제조건은 별도 승인 후 확인해야 한다. 이번 작업에서 Vercel이나 Production을 검증하지 않았다.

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
