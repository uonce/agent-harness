---
name: code-review
description: 변경된 코드(git diff)를 SPEC.md 기준으로 검토하고 버그, 엣지 케이스, 규칙 위반 여부를 리포트합니다.
disable-model-invocation: true
---

팀장은 검토를 `reviewer`에게 맡기고, 요청이나 명세와 대상만 주고 의견과 변명은 주지 않는다. 받은 지적은 `roles/LEAD.md`의 흐름 6~7대로 처리한다. 검토하는 쪽은 아래를 따른다. `reviewer`의 시작과 통과 기록 절차는 `.claude/agents/reviewer.md`에 있다.

1. 전체 코드베이스를 읽지 말고 바뀐 내용(`git diff`, 새 파일), `SPEC.md`, `HANDOFF.md`만 확인한다.
   - 작업 대상이 `projects\<작업명>`이면 해당 폴더의 `SPEC.md`·`HANDOFF.md`와 `git -C projects\<작업명> status` / `diff`를 사용한다.
2. SPEC.md 요구사항 누락, 예외 처리/경계값 버그, AGENTS.md 규칙 위반만 점검한다.
3. 단순 스타일 취향 지적은 생략하고 `[파일명:라인] (심각도: 높음|중간|낮음) 문제점 -> 수정안 / 근거` 형식으로 팀장에게만 보고한다. 실행 워커에게 넘기는 지시문은 쓰지 않는다.
4. 문제가 없으면 `LGTM`과 검증 근거 1줄만 출력한다.
