---
name: code-review
description: 변경된 코드(git diff)를 SPEC.md 기준으로 검토하고 버그, 엣지 케이스, 규칙 위반 여부를 리포트합니다.
disable-model-invocation: true
---

1. 전체 코드베이스를 읽지 말고 `git diff`, `SPEC.md`, `HANDOFF.md`만 확인한다.
   - 작업 대상이 `projects\<작업명>`이면 해당 폴더의 `SPEC.md`·`HANDOFF.md`와 `git -C projects\<작업명> status` / `diff`를 사용한다.
2. SPEC.md 요구사항 누락, 예외 처리/경계값 버그, AGENTS.md 규칙 위반만 점검한다.
3. 단순 스타일 취향 지적은 생략하고 필수 수정 항목만 `[파일명:라인] 문제점 -> 수정안` 형식으로 출력한다.
4. 문제가 없으면 `LGTM`과 검증 근거 1줄만 출력한다.
