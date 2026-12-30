# agent-harness

현재 버전: **v3.0.0** ([변경 기록](CHANGELOG.md))

AI 팀장 하나와 워커 여럿이 일하게 하는 개인용 작업 틀입니다. 팀장은 사용자와 이야기하고 작은 수정은 직접 합니다. 큰 일의 구현은 워커가 맡습니다. 만든 쪽이 아닌 평가 워커가 본 뒤에 커밋합니다. 코드, 글, 조사, 설계에 씁니다.

이 폴더를 **관제탑**이라고 부릅니다. Claude Code를 여기서 실행하고, 실제 작업은 `projects/<작업명>` 안에서 합니다.

## 작동 순서

```mermaid
flowchart TD
    A["복창: 팀장이 이해한 것을 말한다"] --> B{"큰 일인가"}
    B -- 작은 수정 --> C["팀장이 고친다"]
    B -- 큰 일 --> D["설계 대화와 명세, 승인 한 번"]
    D --> E["실행 워커가 끝까지 만든다"]
    C --> F["평가 워커가 본다"]
    E --> F
    F -- 고칠 것이 있다 --> G["고친다"]
    G --> F
    F -- 통과 --> H["커밋하고 결과를 보고한다"]
```

- **작은 수정:** 복창 한 줄 → 팀장이 고침 → 평가 → 커밋. 명세와 승인은 없습니다. 요청이 분명하면 확인을 기다리지 않고, 뜻이 갈리거나 범위가 애매할 때만 묻습니다.
- **큰 일:** 새 기능, 여러 스텝, 설계 변경입니다. 애매하면 큰 일로 봅니다. 로그인, 결제, 개인정보, 배포, 데이터 삭제는 항상 큰 일입니다. 범위가 바뀔 때만 다시 승인받습니다.
- **글과 세계관:** 팀장이 바로 씁니다. git 저장소가 없는 폴더는 평가가 강제되지 않습니다.
- 파일이 바뀌지 않는 질문은 바로 답합니다.
- 같은 문제가 두 번 고쳐도 남으면 멈추고 알립니다.

자세한 흐름은 [roles/LEAD.md](roles/LEAD.md)에 있습니다.

## 팀장과 워커

| 이름 | 하는 일 | 쓸 수 있는 곳 | 모델 |
| --- | --- | --- | --- |
| 팀장 | 소통, 작은 수정, 지시, 커밋 | 검사 장치와 `.runtime/`을 뺀 곳 | 세션에서 고른 모델 |
| `executor` | 스텝 하나 실행 | 승인한 허용 파일, `HANDOFF.md` | sonnet |
| `reviewer` | 결과 평가와 통과 기록 | 읽기 전용 | sonnet |
| `deep-analyst` | 어려운 문제의 대안 비교 | 읽기 전용 | opus |
| `researcher` | 자료 조사 | `projects/<작업명>/research/` | sonnet |

워커는 팀장에게만 보고합니다. 워커의 규칙은 [roles/WORKER.md](roles/WORKER.md), 모두의 규칙은 [AGENTS.md](AGENTS.md)에 있습니다.

## 사용자가 입력하는 것

채팅의 **첫 줄**에 아래처럼 입력합니다.

| 입력 | 뜻 |
| --- | --- |
| `승인 <작업명>` | 지금의 `SPEC.md`대로 실행해도 됩니다. |
| `승인 취소 <작업명>` | 승인을 되돌립니다. |
| `평가 생략 <작업명>` | 지금 내용은 평가 없이 커밋해도 됩니다. 뒤에 고치면 통하지 않습니다. |

- "좋아" 같은 답은 승인으로 기록되지 않습니다.
- 승인한 뒤 `SPEC.md`를 바꾸면 다시 승인해야 합니다. 스텝 상태와 `## 결정 기록`만 바꾼 것은 괜찮습니다.
- 평가 워커의 지적에 팀장이 동의하지 않으면 지적과 이유를 보여 줍니다. 생략할지는 사용자가 정합니다.

## 평가 확인

`config.json`의 `commit_review`에 적힌 저장소는, 커밋하는 파일의 내용이 모두 통과 기록(또는 `평가 생략`)과 같아야 커밋됩니다. 평가 뒤에 고치면 다시 평가받아야 합니다. 목록에 없는 저장소와 저장소가 없는 폴더는 확인하지 않습니다.

## 훅

훅(`scripts/guard.mjs`와 git 커밋 훅)은 아래를 **미리 막습니다**.

- 승인 없는 `executor` 호출, 허용 파일 밖의 수정
- `reviewer`, `deep-analyst`의 쓰기, `researcher`가 `research/` 밖에 쓰는 것
- `reviewer`가 아닌 쪽의 평가 통과 기록
- 팀장이 편집 도구로 `scripts/`, `.githooks/`, `.claude/settings.json`, `config.json`을 고치는 것
- 평가받지 않은 커밋(`commit_review`에 적힌 저장소), 테스트를 통과하지 않은 커밋, 새 파일을 올리지 않고 남긴 커밋
- `git commit`의 `--no-verify`와 `-n`, `git merge`와 `git pull`의 `--no-verify`

**못 잡는 것**도 있습니다.

- `git cherry-pick`, `git revert`, `git rebase`, `git am`이 바로 만드는 커밋과 빨리감기 병합. 커밋 훅이 돌지 않아 평가도 테스트도 안 합니다.
- 평가받지 않은 브랜치의 병합. 충돌 없는 병합은 테스트만 합니다. 충돌을 푼 병합도 그 브랜치 내용 그대로 들어오는 파일은 평가를 확인하지 않습니다.
- 예약 기능이 보내는 메시지의 첫 줄로 승인이나 평가 생략이 기록될 가능성(확인하지 못함)
- 셸 명령으로 검사 파일이나 평가 기록을 바꾸는 것
- 변수나 `node -e`를 써서 평가 통과를 기록하는 것
- 팀장이 평가 워커 정의(`reviewer.md`), `tests/`, `projects/*/.githooks`를 고치는 것
- 한 번 통과한 것과 똑같은 변경(같은 이전 내용에서 같은 새 내용)은 다시 평가 없이 통과합니다.
- git 별칭이나 스크립트 안의 커밋, Claude Code 밖에서 쓴 `--no-verify`
- `executor`의 셸 명령. `verify.mjs`가 나중에 찾는 것은 커밋되지 않았고 ignore되지 않은 변경뿐입니다.
- 도는 `executor`에게 맡긴 파일을 팀장이 함께 고치는 것
- 평가를 제대로 했는지. 훅은 통과 기록이 있는지만 봅니다.

팀장이 직접 지켜야 할 행동은 [roles/LEAD.md](roles/LEAD.md#훅)에 있습니다.

## 폴더 구성

| 경로 | 내용 |
| --- | --- |
| `AGENTS.md`, `CLAUDE.md`, `GEMINI.md` | 모든 에이전트의 규칙과 그 연결 |
| `roles/` | 팀장 매뉴얼, 워커 계약 |
| `.claude/` | 워커 정의, 훅 등록 |
| `.githooks/` | 커밋 전 테스트를 부르는 git 훅 |
| `scripts/` | 훅, 평가 기록, 검증, 현황판 |
| `skills/` | 팀장 시작(`lead`), 복창, 설계, 코드, 조사, 리뷰, 인계 방법 |
| `templates/` | 명세, 인계, 조사 문서 양식 |
| `tests/` | 하네스 테스트 |
| `config.json` | 워커 배정, 제한 시간, 커밋 테스트 명령, 평가를 확인할 저장소 |
| `projects/`, `me/`, `.runtime/` | 작업, 개인 기록, 실행 기록 (git에 올리지 않음) |

현황판은 Claude Code가 작동하면서 `.runtime/status.html`에 만듭니다. 이 파일을 브라우저로 여세요. 직접 만들려면 `node scripts/agent-status.mjs --publish`를 실행합니다.

## 설치

### 필요한 프로그램

- Git (git 사용자 이름과 이메일을 설정해 두세요)
- Node.js
- Claude Code
- Google Chrome: 현황판 화면 테스트가 씁니다. 기본 설치 경로 `C:/Program Files/Google/Chrome/Application/chrome.exe`에 없으면 전체 테스트와 이 저장소의 커밋이 통과하지 않습니다.

Windows의 PowerShell에서 Node `v26.15.1`, git `2.56.1.windows.2`, Claude Code `2.1.358`인 환경에서, 새로 내려받은 폴더의 설치와 테스트까지 확인했습니다. 그 폴더에서 `claude`를 실행해 보지는 않았습니다. 더 낮은 버전과 macOS, Linux는 확인하지 않았습니다.

### 내려받고 준비하기

```powershell
git clone https://github.com/uonce/agent-harness.git
cd agent-harness
New-Item -ItemType Directory -Force .agents | Out-Null
New-Item -ItemType Junction -Path .claude\skills -Target "$PWD\skills" | Out-Null
New-Item -ItemType Junction -Path .agents\skills -Target "$PWD\skills" | Out-Null
node scripts/commit-check.mjs install
node tests/run.mjs
```

- 링크(정션)는 `skills/`를 CLI가 찾는 위치에 연결합니다. 관리자 권한이 필요 없습니다.
- `commit-check.mjs install`은 이 저장소와 `projects/` 안의 git 저장소에 커밋 훅을 설치합니다.
- 테스트는 몇 분 걸릴 수 있습니다. 마지막 줄이 `ALL_OK`면 됩니다.

그다음 이 폴더에서 `claude`를 실행합니다.

### 새 작업 저장소를 만들 때

`projects/<작업명>`에 git 저장소를 만들면 `config.json`의 `commit_tests`에 테스트 명령을, `commit_review`에 작업명을 적고 `node scripts/commit-check.mjs install`을 다시 실행합니다. 테스트 명령이 없으면 커밋이 막히고, `commit_review`에 없으면 평가를 확인하지 않습니다.

주의: `config.json`은 git에 올라가는 파일이라, 적은 작업 이름과 명령은 푸시하면 공개됩니다.

## CLI별 지원 상태

| CLI | 규칙 (`AGENTS.md`) | 커밋 훅 | `guard` |
| --- | --- | --- | --- |
| Claude Code | 읽음 (`CLAUDE.md`) | 적용 | 작동 |
| Codex | 읽도록 되어 있음 (`AGENTS.md`) | 적용 | 아직 연결하지 않음 |
| Gemini | 읽도록 되어 있음 (`GEMINI.md`) | 적용 | 아직 연결하지 않음 |

- 커밋 훅은 git의 기능이라 어느 CLI에서 커밋해도 돕니다. 다만 `guard`가 없는 곳에서는 `--no-verify`를 막지 못합니다.
- Codex와 Gemini를 이 저장소에서 실제로 실행해 확인하지는 않았습니다.
- **Codex와 Gemini를 워커로 부르는 기능은 아직 없습니다.** `config.json`의 `external_workers`는 자리만 있고, `scripts/dispatch.ps1`은 없습니다.
