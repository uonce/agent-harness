# agent-harness

현재 버전: **v2.0.1** ([변경 기록](CHANGELOG.md))

AI 팀장 하나와 워커 여럿이 일하게 하는 개인용 작업 틀입니다. 팀장은 사용자와 이야기하고 결과를 평가합니다. 결과물은 워커가 만듭니다. 코드, 글, 조사, 설계에 씁니다.

이 폴더를 **관제탑**이라고 부릅니다. Claude Code를 여기서 실행하고, 실제 작업은 `projects/<작업명>` 안에서 합니다.

## 작동 순서

```mermaid
flowchart TD
    A["1단계 복창: 팀장이 이해한 것을 말한다"] --> B["2단계 명세: SPEC.md를 쓰고 승인받는다"]
    B --> C["3단계 실행: 실행 워커가 만든다"]
    C --> D["4단계 확인과 평가: 팀장이 검증하고 평가 워커가 본다"]
    D --> E{"5단계 판단: 고칠 것이 있는가"}
    E -- 있다 --> F["6단계 반영: 새 실행 워커가 고친다"]
    F --> G["7단계 재평가"]
    G --> E
    E -- 없다 --> H["8단계 복명: 결과를 증거와 함께 보고한다"]
```

- 파일이 바뀌지 않는 질문은 바로 답합니다.
- 고치는 것이 승인한 범위를 벗어나면 다시 승인받습니다.
- 같은 문제가 두 번 고쳐도 남으면 멈추고 알립니다.

자세한 흐름은 [roles/LEAD.md](roles/LEAD.md)에 있습니다.

## 팀장과 워커

| 이름 | 하는 일 | 쓸 수 있는 곳 | 모델 |
| --- | --- | --- | --- |
| 팀장 | 소통, 지시, 평가, 커밋 | `SPEC*.md`, `HANDOFF*.md`, `me/` | 세션에서 고른 모델 |
| `executor` | 스텝 하나 실행 | 승인한 허용 파일, `HANDOFF.md` | sonnet |
| `reviewer` | 결과 평가 | 읽기 전용 | sonnet |
| `deep-analyst` | 어려운 문제의 대안 비교 | 읽기 전용 | opus |
| `researcher` | 자료 조사 | `projects/<작업명>/research/` | sonnet |

워커는 팀장에게만 보고합니다. 워커의 규칙은 [roles/WORKER.md](roles/WORKER.md), 모두의 규칙은 [AGENTS.md](AGENTS.md)에 있습니다.

## 승인하는 법

팀장이 명세를 보여 주면 채팅의 **첫 줄**에 아래처럼 입력합니다.

| 입력 | 뜻 |
| --- | --- |
| `승인 <작업명>` | 지금의 `SPEC.md`대로 실행해도 됩니다. |
| `승인 취소 <작업명>` | 승인을 되돌립니다. |
| `변경 승인` | 승인 없이 바뀌었다고 린트가 알린 지금 상태를 받아들입니다. |

- "좋아" 같은 답은 승인으로 기록되지 않습니다.
- 승인한 뒤 `SPEC.md`를 바꾸면 다시 승인해야 합니다. 스텝 상태와 `## 결정 기록`만 바꾼 것은 괜찮습니다.

## 훅과 린트

훅(`scripts/guard.mjs`와 git 커밋 훅)은 **미리 막습니다**.

- 팀장이 편집 도구로 결과물을 고치는 것
- 승인 없는 `executor` 호출, 허용 파일 밖의 수정
- `reviewer`, `deep-analyst`의 쓰기, `researcher`가 `research/` 밖에 쓰는 것
- 테스트를 통과하지 않은 커밋, 새 파일을 올리지 않고 남긴 커밋
- `git commit`의 `--no-verify`와 `-n`, `git merge`와 `git pull`의 `--no-verify`

린트(`scripts/lint.mjs`)는 **바뀐 뒤에 알립니다**.

- 팀장이 셸 명령으로 결과물을 고친 것
- 승인받아 맡기지 않은 채 바뀐 파일

**못 잡는 것**도 있습니다.

- 백그라운드 셸이 나중에 고친 파일
- 도는 `executor`에게 맡긴 허용 파일을 팀장이 셸로 고친 것. `TaskStop`이 아닌 방법으로 멈춰 끝남 기록이 없는 `executor`도 도는 것으로 봅니다.
- 위반을 남긴 채 새 세션을 연 경우
- git 별칭이나 스크립트 안의 커밋, Claude Code 밖에서 쓴 `--no-verify`
- `git revert`, `git cherry-pick`, `git rebase`, `git am`이 만드는 커밋과 빨리감기 병합 (커밋 훅이 돌지 않음)
- 자체 저장소가 없는 작업 폴더나 ignore된 파일을 셸로 고친 것
- `executor`의 셸 명령 (미리 막지 못함). `verify.mjs`가 나중에 찾는 것은 커밋되지 않았고 ignore되지 않은 변경뿐입니다.

거꾸로 잘못 알리는 경우도 있습니다. `node scripts/lint.mjs`를 직접 실행하면, 일부만 커밋한 뒤 남은 정상 작업을 위반으로 봅니다.

팀장이 직접 지켜야 할 행동은 [roles/LEAD.md](roles/LEAD.md#훅과-린트)에 있습니다.

## 폴더 구성

| 경로 | 내용 |
| --- | --- |
| `AGENTS.md`, `CLAUDE.md`, `GEMINI.md` | 모든 에이전트의 규칙과 그 연결 |
| `roles/` | 팀장 매뉴얼, 워커 계약 |
| `.claude/` | 워커 정의, 훅 등록 |
| `.githooks/` | 커밋 전 테스트를 부르는 git 훅 |
| `scripts/` | 훅, 린트, 검증, 현황판 |
| `skills/` | 팀장 시작(`lead`), 복창, 설계, 코드, 조사, 리뷰, 인계 방법 |
| `templates/` | 명세, 인계, 조사 문서 양식 |
| `tests/` | 하네스 테스트 |
| `config.json` | 워커 배정, 제한 시간, 커밋 테스트 명령 |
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

`projects/<작업명>`에 git 저장소를 만들면 `config.json`의 `commit_tests`에 테스트 명령을 적고 `node scripts/commit-check.mjs install`을 다시 실행합니다. 명령이 없으면 커밋이 막힙니다.

주의: `config.json`은 git에 올라가는 파일이라, 적은 작업 이름과 명령은 푸시하면 공개됩니다.

## CLI별 지원 상태

| CLI | 규칙 (`AGENTS.md`) | 커밋 훅 | `guard`, `lint` |
| --- | --- | --- | --- |
| Claude Code | 읽음 (`CLAUDE.md`) | 적용 | 작동 |
| Codex | 읽도록 되어 있음 (`AGENTS.md`) | 적용 | 아직 연결하지 않음 |
| Gemini | 읽도록 되어 있음 (`GEMINI.md`) | 적용 | 아직 연결하지 않음 |

- 커밋 훅은 git의 기능이라 어느 CLI에서 커밋해도 돕니다. 다만 `guard`가 없는 곳에서는 `--no-verify`를 막지 못합니다.
- Codex와 Gemini를 이 저장소에서 실제로 실행해 확인하지는 않았습니다.
- **Codex와 Gemini를 워커로 부르는 기능은 아직 없습니다.** `config.json`의 `external_workers`는 자리만 있고, `scripts/dispatch.ps1`은 없습니다.
